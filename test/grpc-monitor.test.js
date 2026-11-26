'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const M = require('../src/cli/monitor');

/** Fake bidi call: records writes; the test drives responses with emit(). */
function fakeClient(onWrite) {
  const call = new EventEmitter();
  call.writes = [];
  call.write = (msg) => { call.writes.push(msg); if (onWrite) onWrite(msg, call); };
  call.end = () => { setImmediate(() => call.emit('end')); };
  return { call, client: { bidiStream: (method) => { call.method = method; return call; } } };
}

test('monitor sessions open with port, FQBN and settings, then stream data both ways', async () => {
  const { call, client } = fakeClient((msg, c) => { if (msg.openRequest) setImmediate(() => c.emit('data', { success: true })); });
  const session = new M.MonitorSession({ client, instance: { id: 2 }, port: { address: 'COM5', protocol: 'serial' }, fqbn: 'esp32:esp32:esp32', settings: { baudrate: '115200', dtr: 'off', parity: '' } });
  const received = [];
  session.on('data', b => received.push(b.toString()));
  await session.open();
  assert.equal(call.method, 'monitor');
  assert.deepEqual(call.writes[0].openRequest.portConfiguration, { settings: [{ settingId: 'baudrate', value: '115200' }, { settingId: 'dtr', value: 'off' }] });
  assert.equal(call.writes[0].openRequest.fqbn, 'esp32:esp32:esp32');
  call.emit('data', { rxData: Buffer.from('hello\n') });
  session.send('ping\n');
  session.configure({ baudrate: '9600' });
  assert.deepEqual(received, ['hello\n']);
  assert.equal(call.writes[1].txData.toString(), 'ping\n');
  assert.deepEqual(call.writes[2].updatedConfiguration, { settings: [{ settingId: 'baudrate', value: '9600' }] });
  const closed = new Promise(r => session.once('close', r));
  session.close();
  await closed;
  assert.deepEqual(call.writes[3], { close: true });
});

test('an error reply rejects open()', async () => {
  const { client } = fakeClient((msg, c) => { if (msg.openRequest) setImmediate(() => c.emit('data', { error: 'Port busy' })); });
  const session = new M.MonitorSession({ client, instance: {}, port: { address: 'COM5', protocol: 'serial' } });
  await assert.rejects(session.open(), /Port busy/);
});

test('a stream failure before open rejects, and later errors are emitted', async () => {
  const { call, client } = fakeClient((msg, c) => { if (msg.openRequest) setImmediate(() => c.emit('error', Object.assign(new Error('Port monitor error'), { code: 13 }))); });
  const session = new M.MonitorSession({ client, instance: {}, port: { address: '/dev/x', protocol: 'serial' } });
  await assert.rejects(session.open(), /Port monitor error/);
  assert.equal(session.closed, true);
  assert.ok(call.writes.length >= 1);
});

test('the line editor echoes, edits and sends lines like the CLI monitor', () => {
  const echoed = [];
  const sent = [];
  let interrupted = 0;
  const editor = M.createLineEditor({ echo: t => echoed.push(t), send: l => sent.push(l), interrupt: () => { interrupted += 1; } });
  editor.handle('abx');
  editor.handle('\x7f');
  editor.handle('c\r');
  editor.handle('\x1b[A');
  editor.handle('日本\r');
  assert.deepEqual(sent, ['abc\n', '日本\n']);
  assert.equal(echoed.join(''), 'abx\b \bc\r\n日本\r\n');
  editor.handle('\x03');
  assert.equal(interrupted, 1);
  assert.equal(M.toTerminalText('a\nb\r\nc'), 'a\r\nb\r\nc');
});

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadExtension() {
  const terminals = [];
  class Emitter { constructor() { this.listeners = []; this.event = (fn) => { this.listeners.push(fn); return { dispose() {} }; }; } fire(v) { for (const fn of this.listeners) fn(v); } dispose() {} }
  const vscode = {
    env: { language: 'en' }, EventEmitter: Emitter, TreeItem: class {}, Uri: { file: p => ({ fsPath: p }) },
    window: { createTreeView: () => ({}), createOutputChannel: () => ({ appendLine() {}, append() {} }), createTerminal: (opts) => { const term = { opts, show() {}, dispose() {} }; terminals.push(term); return term; } },
    workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined }) },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  context.getOutput = () => ({ appendLine() {}, append() {}, show() {} });
  context.resolveMonitorFqbn = async () => '';
  return { context, terminals };
}

test('the gRPC monitor opens a pseudoterminal and falls back to the CLI when it cannot be used', async () => {
  const { context, terminals } = loadExtension();
  const { call, client } = fakeClient((msg, c) => { if (msg.openRequest) setImmediate(() => c.emit('data', { success: true })); });
  client.unary = async () => ({ ports: [] });
  context.getArduinoService = () => ({ getClient: async () => client, getInstance: async () => ({ instance: { id: 1 }, errors: [] }) });
  assert.equal(await context.openGrpcMonitorTerminal({ port: '/dev/ttyUSB0', baud: '115200', overrides: { dtr: 'off' } }), true);
  const pty = terminals[0].opts.pty;
  const output = [];
  pty.onDidWrite(t => output.push(t));
  pty.open();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(call.writes[0].openRequest.port)), { address: '/dev/ttyUSB0', protocol: 'serial' });
  assert.ok(output.join('').includes('/dev/ttyUSB0'));
  pty.handleInput('hi\r');
  assert.equal(call.writes[1].txData.toString(), 'hi\n');

  // Unknown protocol (not detected, protocol-prefixed address) -> CLI monitor.
  assert.equal(await context.openGrpcMonitorTerminal({ port: 'wchlink://0123456789AB', baud: '115200' }), false);
  // Daemon unavailable -> CLI monitor.
  context.getArduinoService = () => ({ getClient: async () => { throw new Error('spawn ENOENT'); } });
  assert.equal(await context.openGrpcMonitorTerminal({ port: '/dev/ttyUSB0', baud: '115200' }), false);
});
