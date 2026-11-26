'use strict';
// Serial monitor over the gRPC Monitor bidirectional stream.
const { EventEmitter } = require('events');

/** {id: value} -> MonitorPortConfiguration */
function toPortConfiguration(settings) {
  const list = [];
  for (const [settingId, value] of Object.entries(settings || {})) {
    if (!settingId || value === undefined || value === null || value === '') continue;
    list.push({ settingId, value: String(value) });
  }
  return { settings: list };
}

/**
 * One open monitor connection.
 * Events: 'open', 'data' (Buffer), 'settings' ({id: value}), 'error' (message), 'close'.
 */
class MonitorSession extends EventEmitter {
  constructor({ client, instance, port, fqbn = '', settings = {} }) {
    super();
    this.client = client;
    this.instance = instance;
    this.port = port;
    this.fqbn = fqbn;
    this.settings = settings;
    this.call = null;
    this.closed = false;
  }

  /** Open the port; resolves when the daemon reports success, rejects on an error message. */
  open() {
    return new Promise((resolve, reject) => {
      let opened = false;
      const call = this.client.bidiStream('monitor');
      this.call = call;
      call.on('data', (msg) => {
        if (!msg) return;
        if (msg.error) {
          if (!opened) { opened = true; reject(new Error(msg.error)); this.close(); return; }
          this.emit('error', msg.error);
          return;
        }
        if (msg.success && !opened) { opened = true; this.emit('open'); resolve(); return; }
        if (msg.rxData && msg.rxData.length) this.emit('data', Buffer.from(msg.rxData));
        if (msg.appliedSettings) {
          const applied = {};
          for (const s of msg.appliedSettings.settings || []) applied[s.settingId] = s.value;
          this.emit('settings', applied);
        }
      });
      const finish = (err) => {
        if (!opened) { opened = true; reject(err || new Error('monitor closed before it opened')); }
        if (!this.closed) { this.closed = true; this.emit('close', err); }
      };
      call.on('error', (err) => finish(err && err.code === 1 /* CANCELLED */ ? undefined : err));
      call.on('end', () => finish());
      call.write({
        openRequest: {
          instance: this.instance,
          port: this.port,
          fqbn: this.fqbn,
          portConfiguration: toPortConfiguration(this.settings)
        }
      });
    });
  }

  /** Send bytes to the device. */
  send(data) {
    if (!this.call || this.closed) return;
    this.call.write({ txData: Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8') });
  }

  /** Change settings (baudrate, dtr, ...) without closing the port. */
  configure(settings) {
    if (!this.call || this.closed) return;
    this.call.write({ updatedConfiguration: toPortConfiguration(settings) });
  }

  close() {
    if (!this.call || this.closed) return;
    try { this.call.write({ close: true }); } catch (_) { /* stream already gone */ }
    try { this.call.end(); } catch (_) { /* ignore */ }
  }
}

/**
 * Minimal line editor for a pseudoterminal, matching the CLI monitor's
 * line-buffered input: printable characters are echoed and buffered, Enter
 * sends the line with "\n", Backspace edits, Ctrl+C asks to quit.
 * @param {{echo: (text: string) => void, send: (line: string) => void, interrupt: () => void}} io
 */
function createLineEditor({ echo, send, interrupt }) {
  let buffer = '';
  return {
    handle(data) {
      for (const ch of String(data)) {
        if (ch === '\r' || ch === '\n') {
          echo('\r\n');
          send(`${buffer}\n`);
          buffer = '';
        } else if (ch === '\x7f' || ch === '\b') {
          if (buffer) {
            buffer = Array.from(buffer).slice(0, -1).join('');
            echo('\b \b');
          }
        } else if (ch === '\x03') {
          interrupt();
          return;
        } else if (ch === '\x1b') {
          // Ignore escape sequences (arrow keys etc.); the rest of the sequence is dropped below.
          return;
        } else if (ch >= ' ' || ch === '\t') {
          buffer += ch;
          echo(ch);
        }
      }
    },
    get pending() { return buffer; }
  };
}

/** Convert received text to terminal line endings (lone LF -> CRLF). */
function toTerminalText(text) {
  return String(text).replace(/\r?\n/g, '\r\n');
}

module.exports = { MonitorSession, createLineEditor, toPortConfiguration, toTerminalText };
