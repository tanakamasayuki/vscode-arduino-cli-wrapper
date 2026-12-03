'use strict';
// Manages one arduino-cli daemon, its gRPC client and the instances created on it.
const { EventEmitter } = require('events');
const fsp = require('fs').promises;
const path = require('path');
const { ArduinoDaemon } = require('./daemon');
const { ArduinoClient } = require('./client');
const protoModule = require('./proto');

const RESTART_WINDOW_MS = 60000;
const MAX_RESTARTS_IN_WINDOW = 3;

function instanceKey({ profile = '', sketchPath = '' } = {}) {
  return profile ? `${profile}|${sketchPath}` : '|';
}

/** Collect human-readable errors from InitResponse messages. */
function collectInitErrors(messages) {
  const errors = [];
  for (const msg of messages || []) {
    if (msg && msg.error && (msg.error.message || msg.error.code)) errors.push(msg.error.message || `code ${msg.error.code}`);
  }
  return errors;
}

/**
 * High-level access to arduino-cli over gRPC.
 * - Starts the daemon lazily and restarts it when the executable changes or it crashes.
 * - Creates and initializes instances, cached per (profile, sketchPath).
 * Events: 'log' (text from the daemon), 'exit' ({code, signal, expected}).
 */
class ArduinoService extends EventEmitter {
  /**
   * @param {object} options
   * @param {() => string} options.resolveExe executable to run as daemon
   * @param {() => string[]} [options.resolveGlobalArgs] additional CLI args (filtered to global flags)
   * @param {() => string} [options.resolveProtoRoot] proto root directory
   * @param {(opts: object) => ArduinoDaemon} [options.createDaemon]
   * @param {(address: string, proto: object) => ArduinoClient} [options.createClient]
   * @param {(address: string) => Promise<{address: string, close: () => void}>} [options.createTunnel]
   *   optional relay between the daemon address and the client (Windows daemon from WSL)
   * @param {(daemonPath: string) => string} [options.toLocalPath] maps a sketch path the
   *   daemon uses to one this process can read (Windows daemon from WSL)
   * @param {(file: string) => Promise<{mtimeMs: number, size: number}>} [options.stat]
   * @param {(dir: string) => Promise<string[]>} [options.readdir]
   * @param {number} [options.installStateIntervalMs] how often installed platforms,
   *   tools, libraries and indexes are checked for changes made outside this daemon
   */
  constructor({ resolveExe, resolveGlobalArgs = () => [], resolveProtoRoot = () => protoModule.BUNDLED_PROTO_ROOT, createDaemon, createClient, createTunnel, toLocalPath = (p) => p, stat = (file) => fsp.stat(file), readdir = (dir) => fsp.readdir(dir), installStateIntervalMs = 3000 } = {}) {
    super();
    this.resolveExe = resolveExe;
    this.resolveGlobalArgs = resolveGlobalArgs;
    this.resolveProtoRoot = resolveProtoRoot;
    this.createDaemon = createDaemon || ((opts) => new ArduinoDaemon(opts));
    this.createClient = createClient || ((address, proto) => new ArduinoClient(address, proto));
    this.createTunnel = createTunnel || null;
    this.tunnel = null;
    this.daemon = null;
    this.client = null;
    this.signature = '';
    this.instances = new Map();
    this.toLocalPath = toLocalPath;
    this.stat = stat;
    /** sketch.yaml stamp each profile instance was initialized with (key -> stamp). */
    this.profileStamps = new Map();
    this.readdir = readdir;
    this.installStateIntervalMs = installStateIntervalMs;
    this.installDirs = null;
    this.installStamp = null;
    this.installCheckedAt = 0;
    this.installCheck = null;
    this.connectPromise = null;
    this.crashes = [];
    this.disposed = false;
  }

  /** Return a connected client, starting or restarting the daemon as needed. */
  async getClient() {
    if (this.disposed) throw new Error('ArduinoService is disposed');
    const exe = this.resolveExe();
    const globalArgs = this.resolveGlobalArgs() || [];
    const signature = JSON.stringify([exe, globalArgs]);
    if (this.client && this.signature === signature && this.daemon && this.daemon.running) return this.client;
    if (this.connectPromise && this.signature === signature) return this.connectPromise;
    if (this.daemon) await this.stop();
    const recent = this.crashes.filter(ts => Date.now() - ts < RESTART_WINDOW_MS);
    if (recent.length >= MAX_RESTARTS_IN_WINDOW) {
      throw new Error(`arduino-cli daemon crashed ${recent.length} times in the last minute; not restarting`);
    }
    this.signature = signature;
    this.connectPromise = this.connect(exe, globalArgs).finally(() => { this.connectPromise = null; });
    return this.connectPromise;
  }

  async connect(exe, globalArgs) {
    const daemon = this.createDaemon({ exe, globalArgs });
    this.daemon = daemon;
    daemon.on('log', (text) => this.emit('log', text));
    daemon.on('exit', (info) => {
      if (this.daemon !== daemon) return;
      if (!info.expected) this.crashes.push(Date.now());
      this.resetConnection();
      this.emit('exit', info);
    });
    let address = await daemon.start();
    let tunnel = null;
    if (this.createTunnel) {
      try {
        tunnel = await this.createTunnel(address);
      } catch (err) {
        await daemon.stop();
        throw err;
      }
      address = tunnel.address;
    }
    const proto = protoModule.loadArduinoProto(this.resolveProtoRoot());
    const client = this.createClient(address, proto);
    try {
      await client.waitForReady();
    } catch (err) {
      client.close();
      if (tunnel) tunnel.close();
      await daemon.stop();
      throw err;
    }
    this.tunnel = tunnel;
    this.client = client;
    return client;
  }

  resetConnection() {
    if (this.client) this.client.close();
    if (this.tunnel) this.tunnel.close();
    this.client = null;
    this.tunnel = null;
    this.daemon = null;
    this.instances.clear();
    this.profileStamps.clear();
    this.installStamp = null;
    this.installDirs = null;
  }

  /**
   * Return an initialized instance for an optional sketch profile.
   * Init progress (index/tool downloads for profiles) is reported via onProgress.
   * @returns {Promise<{instance: object, errors: string[], profile: object|null}>}
   */
  async getInstance(selector = {}, { onProgress } = {}) {
    const client = await this.getClient();
    await this.reloadIfInstallChanged(client);
    const key = instanceKey(selector);
    // A profile instance keeps the sketch.yaml it was initialized with; when the file
    // changed since (edited, versions updated), build a new one. File watchers are not
    // relied on: they miss changes, for example on /mnt/c from WSL.
    const stamp = selector.profile ? await this.sketchYamlStamp(selector.sketchPath) : '';
    if (this.instances.has(key)) {
      if (!selector.profile || this.profileStamps.get(key) === stamp) return this.instances.get(key);
      await this.forgetInstances((k) => k === key);
    }
    if (selector.profile) this.profileStamps.set(key, stamp);
    const pending = (async () => {
      const { instance } = await client.unary('create', {});
      const result = await this.runInit(client, instance, selector, onProgress);
      return { instance, ...result };
    })();
    this.instances.set(key, pending);
    try {
      return await pending;
    } catch (err) {
      if (this.instances.get(key) === pending) this.instances.delete(key);
      throw err;
    }
  }

  /**
   * Instances keep the platforms, tools, libraries and indexes they loaded. When those
   * change outside this daemon (Arduino IDE, a terminal arduino-cli, another window),
   * reload the instances so new platforms and their discoveries are used. Checked at
   * most every `installStateIntervalMs`; errors only skip the check.
   */
  async reloadIfInstallChanged(client) {
    if (!(this.installStateIntervalMs > 0)) return;
    if (this.installCheck) return this.installCheck;
    if (Date.now() - this.installCheckedAt < this.installStateIntervalMs) return;
    this.installCheck = (async () => {
      try {
        const stamp = await this.installStateStamp(client);
        if (this.installStamp !== null && stamp !== this.installStamp && this.instances.size) {
          this.emit('installChanged');
          await this.reloadInstances();
        }
        this.installStamp = stamp;
      } catch (_) { /* unknown directories: skip */ }
      this.installCheckedAt = Date.now();
    })().finally(() => { this.installCheck = null; });
    return this.installCheck;
  }

  /** Data and user directories of the daemon, readable from this process. */
  async resolveInstallDirs(client) {
    if (this.installDirs && this.installDirs.client === client) return this.installDirs;
    const read = async (key) => {
      const res = await client.unary('settingsGetValue', { key, valueFormat: 'json' }, { timeoutMs: 10000 });
      const value = JSON.parse(res.encodedValue || '""');
      return typeof value === 'string' && value ? this.toLocalPath(value) || value : '';
    };
    const [dataDir, userDir] = await Promise.all([read('directories.data'), read('directories.user')]);
    this.installDirs = { client, dataDir, userDir };
    return this.installDirs;
  }

  /** Modification times of index files, installed platform/tool folders and user libraries. */
  async installStateStamp(client) {
    const { dataDir, userDir } = await this.resolveInstallDirs(client);
    const list = async (dir) => { try { return (await this.readdir(dir)).sort(); } catch (_) { return []; } };
    const files = [];
    if (dataDir) {
      // Read the folders in parallel: from WSL, Windows folders are slow to list one by one.
      const packages = path.join(dataDir, 'packages');
      const [top, vendors] = await Promise.all([list(dataDir), list(packages)]);
      for (const name of top) if (/\.json$/i.test(name)) files.push(path.join(dataDir, name));
      const dirs = vendors.flatMap((vendor) => ['hardware', 'tools'].map((kind) => path.join(packages, vendor, kind)));
      const listed = await Promise.all(dirs.map(list));
      dirs.forEach((dir, i) => { for (const name of listed[i]) files.push(path.join(dir, name)); });
    }
    if (userDir) files.push(path.join(userDir, 'libraries'));
    const parts = await Promise.all(files.map(async (file) => {
      try { const st = await this.stat(file); return `${file}:${st.mtimeMs}:${st.size}`; } catch (_) { return `${file}:-`; }
    }));
    return parts.join('\n');
  }

  /** Modification stamp of a sketch's sketch.yaml (or sketch.yml); '' when unreadable. */
  async sketchYamlStamp(sketchPath) {
    if (!sketchPath) return '';
    let dir = sketchPath;
    try { dir = this.toLocalPath(sketchPath) || sketchPath; } catch (_) { /* keep as is */ }
    for (const name of ['sketch.yaml', 'sketch.yml']) {
      try {
        const st = await this.stat(path.join(dir, name));
        return `${name}:${st.mtimeMs}:${st.size}`;
      } catch (_) { /* try the next name */ }
    }
    return '';
  }

  async runInit(client, instance, selector, onProgress) {
    const request = { instance };
    if (selector.profile) {
      request.profile = selector.profile;
      request.sketchPath = selector.sketchPath || '';
    } else if (selector.sketchPath) {
      request.sketchPath = selector.sketchPath;
    }
    let profile = null;
    const messages = await client.serverStream('init', request, {
      onData: (msg) => {
        if (msg && msg.profile) profile = msg.profile;
        if (msg && msg.initProgress && typeof onProgress === 'function') onProgress(msg.initProgress);
      }
    });
    return { errors: collectInitErrors(messages), profile };
  }

  /**
   * Re-run Init on every cached instance (after index updates or installs).
   */
  async reloadInstances() {
    if (!this.client) return;
    const client = this.client;
    // Changes made by this reload (and the update or install before it) are now loaded.
    if (this.installStateIntervalMs > 0) {
      try { this.installStamp = await this.installStateStamp(client); this.installCheckedAt = Date.now(); } catch (_) { /* skip */ }
    }
    for (const [key, pending] of this.instances) {
      try {
        const entry = await pending;
        const [profile, sketchPath] = key === '|' ? ['', ''] : key.split('|');
        if (profile) this.profileStamps.set(key, await this.sketchYamlStamp(sketchPath));
        const result = await this.runInit(client, entry.instance, { profile, sketchPath });
        // A new object for the same instance: Init restarts its board discoveries, and
        // callers key "discovery already running" on the instance object.
        this.instances.set(key, Promise.resolve({ instance: { ...entry.instance }, ...result }));
      } catch (_) {
        this.instances.delete(key);
      }
    }
  }

  /**
   * Forget cached instances (e.g. profile instances after sketch.yaml changed)
   * and destroy them on the daemon. `filter(key)` selects keys ('profile|sketchPath', '|' = default).
   */
  async forgetInstances(filter = () => true) {
    const client = this.client;
    const victims = [];
    for (const [key, pending] of this.instances) {
      if (!filter(key)) continue;
      this.instances.delete(key);
      this.profileStamps.delete(key);
      victims.push(pending);
    }
    if (!client) return victims.length;
    for (const pending of victims) {
      try {
        const entry = await pending;
        await client.unary('destroy', { instance: entry.instance }, { timeoutMs: 10000 });
      } catch (_) { /* already gone */ }
    }
    return victims.length;
  }

  /** Stop the daemon (instances die with it). */
  async stop() {
    const daemon = this.daemon;
    this.resetConnection();
    if (daemon) await daemon.stop();
  }

  async dispose() {
    this.disposed = true;
    await this.stop();
  }
}

module.exports = { ArduinoService, instanceKey, collectInitErrors };
