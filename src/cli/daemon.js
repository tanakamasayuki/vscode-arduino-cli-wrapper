'use strict';
// Lifecycle of an `arduino-cli daemon` child process.
const cp = require('child_process');
const { EventEmitter } = require('events');

/** Global CLI flags that are meaningful for the daemon (taking a value). */
const VALUE_FLAGS = new Set(['--config-file', '--config-dir', '--additional-urls', '--log-level', '--log-file', '--log-format']);
/** Global boolean flags that are meaningful for the daemon. */
const BOOL_FLAGS = new Set(['--log', '--no-color']);

/**
 * Keep only global flags from `arduino-cli-wrapper.additionalArgs` that apply
 * to the daemon; command-specific flags (e.g. compile options) are dropped.
 * @param {string[]} args
 * @returns {string[]}
 */
function filterDaemonGlobalArgs(args) {
  const result = [];
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i];
    const eq = arg.indexOf('=');
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    if (VALUE_FLAGS.has(name)) {
      if (eq > 0) result.push(arg);
      else if (i + 1 < list.length) { result.push(arg, list[i + 1]); i += 1; }
    } else if (BOOL_FLAGS.has(name)) {
      result.push(arg);
    }
  }
  return result;
}

/**
 * Parse the first JSON object printed by `daemon --json`, e.g. {"IP":"127.0.0.1","Port":"39865"}.
 * @returns {{host: string, port: number}|null}
 */
function parseDaemonAddress(text) {
  const match = String(text || '').match(/\{[^{}]*\}/);
  if (!match) return null;
  try {
    const info = JSON.parse(match[0]);
    const port = Number.parseInt(info.Port ?? info.port, 10);
    if (!Number.isFinite(port) || port <= 0) return null;
    return { host: String(info.IP || info.ip || '127.0.0.1'), port };
  } catch {
    return null;
  }
}

/**
 * Runs `arduino-cli [globalArgs] daemon --port 0 --json`.
 * The daemon exits when its stdin is closed, so the pipe is kept open for the
 * lifetime of the process and closed by stop().
 * Events: 'log' (text), 'exit' ({code, signal, expected}).
 */
class ArduinoDaemon extends EventEmitter {
  constructor({ exe, globalArgs = [], startTimeoutMs = 30000, spawn = cp.spawn } = {}) {
    super();
    this.exe = exe;
    this.globalArgs = filterDaemonGlobalArgs(globalArgs);
    this.startTimeoutMs = startTimeoutMs;
    this.spawnImpl = spawn;
    this.child = null;
    this.address = '';
    this.stopping = false;
  }

  get running() {
    return !!this.child && this.child.exitCode === null && !this.child.killed;
  }

  /** Start the daemon and resolve with its `host:port`. */
  start() {
    if (this.startPromise) return this.startPromise;
    this.stopping = false;
    const args = [...this.globalArgs, 'daemon', '--port', '0', '--json'];
    this.startPromise = new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnImpl(this.exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false });
      } catch (err) {
        reject(err);
        return;
      }
      this.child = child;
      let settled = false;
      let buffer = '';
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`arduino-cli daemon did not report its port within ${this.startTimeoutMs} ms`));
        this.stop();
      }, this.startTimeoutMs);
      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        if (!settled) {
          buffer += text;
          const addr = parseDaemonAddress(buffer);
          if (addr) {
            settled = true;
            clearTimeout(timer);
            this.address = `${addr.host}:${addr.port}`;
            resolve(this.address);
          }
          return;
        }
        this.emit('log', text);
      });
      child.stderr.on('data', (chunk) => this.emit('log', chunk.toString()));
      child.on('error', (err) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
      });
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        const expected = this.stopping;
        this.child = null;
        this.address = '';
        this.startPromise = null;
        if (!settled) {
          settled = true;
          reject(new Error(`arduino-cli daemon exited before it was ready (code ${code}${signal ? `, ${signal}` : ''})${buffer ? `: ${buffer.trim()}` : ''}`));
        }
        this.emit('exit', { code, signal, expected });
      });
    });
    return this.startPromise;
  }

  /** Stop the daemon by closing stdin; kill it if it does not exit in time. */
  stop(timeoutMs = 3000) {
    const child = this.child;
    if (!child) return Promise.resolve();
    this.stopping = true;
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) { /* already gone */ }
        resolve();
      }, timeoutMs);
      child.once('exit', done);
      try { child.stdin.end(); } catch (_) { try { child.kill(); } catch (_) { /* ignore */ } }
    });
  }
}

module.exports = { ArduinoDaemon, filterDaemonGlobalArgs, parseDaemonAddress };
