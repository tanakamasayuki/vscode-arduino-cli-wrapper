'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const U = require('../src/cli/upload');

test('upload arguments are parsed, including OTA upload fields', () => {
  const p = U.parseUploadArgs(['--config-file', '/c', 'upload', '--verbose', '--profile', 'esp32', '-p', '192.168.1.5', '--upload-field', 'password=s3cret', '/sketch', '--input-dir', '/build']);
  assert.equal(p.ok, true);
  assert.equal(p.profile, 'esp32');
  assert.equal(p.port, '192.168.1.5');
  assert.deepEqual(p.userFields, { password: 's3cret' });
  assert.equal(p.inputDir, '/build');
  assert.equal(p.sketchPath, '/sketch');
  assert.equal(U.parseUploadArgs(['upload', '--discovery-timeout', '5s', '/s']).ok, false);
});

test('upload ports are resolved like the CLI', async () => {
  const detected = { address: 'COM5', protocol: 'serial', label: 'COM5', properties: { vid: '0x303A' } };
  const find = async (address) => (address === 'COM5' ? detected : null);
  assert.equal(await U.resolveUploadPort(U.parseUploadArgs(['upload', '-p', 'COM5', '/s']), null, find), detected);
  assert.deepEqual(await U.resolveUploadPort(U.parseUploadArgs(['upload', '-p', '/dev/ttyUSB9', '/s']), null, find), { address: '/dev/ttyUSB9', protocol: 'serial' });
  assert.deepEqual(await U.resolveUploadPort(U.parseUploadArgs(['upload', '-p', '10.0.0.2', '-l', 'network', '/s']), null, find), { address: '10.0.0.2', protocol: 'network' });
  assert.deepEqual(await U.resolveUploadPort(U.parseUploadArgs(['upload', '/s']), null, find), { protocol: 'default' });
  assert.equal(await U.resolveUploadPort(U.parseUploadArgs(['upload', '/s']), { port: 'COM5' }, find), detected);
});

test('upload requests take FQBN and programmer from the profile', () => {
  const req = U.buildUploadRequest(U.parseUploadArgs(['upload', '--profile', 'p', '/s']), { instance: { id: 1 }, profile: { fqbn: 'a:b:c', programmer: 'esptool' }, port: { protocol: 'default' } });
  assert.equal(req.fqbn, 'a:b:c');
  assert.equal(req.programmer, 'esptool');
  assert.equal(U.buildUploadRequest(U.parseUploadArgs(['upload', '-b', 'x:y:z', '-P', 'usbasp', '/s']), { instance: {}, profile: { fqbn: 'a:b:c', programmer: 'esptool' }, port: {} }).programmer, 'usbasp');
  assert.equal(U.findPortInBoardList({ ports: [{ port: { address: 'COM3', protocol: 'serial' } }] }, 'COM3', 'network'), null);
});

function loadExtension() {
  const lines = [];
  const vscode = {
    env: { language: 'en' }, EventEmitter: class { fire() {} dispose() {} }, TreeItem: class {}, Uri: { file: p => ({ fsPath: p }) },
    window: { createTreeView: () => ({}), createOutputChannel: () => ({ appendLine() {}, append() {} }) },
    workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined }) },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  context.getOutput = () => ({ appendLine: l => lines.push(l), append: t => lines.push(t), show() {} });
  return { context, lines };
}

test('runUploadArgsViaGrpc uploads over gRPC and hides the OTA password in the log', async () => {
  const { context, lines } = loadExtension();
  const requests = [];
  context.getArduinoService = () => ({
    getClient: async () => ({
      unary: async () => ({ ports: [] }),
      serverStream: async (method, req, { onData }) => { requests.push([method, JSON.parse(JSON.stringify(req))]); onData({ outStream: Buffer.from('Uploading...\n') }); return []; }
    }),
    getInstance: async () => ({ instance: { id: 4 }, errors: [], profile: { fqbn: 'esp32:esp32:esp32' } })
  });
  const res = await context.runUploadArgsViaGrpc(['upload', '--profile', 'esp32', '-p', '10.0.0.9', '--upload-field', 'password=s3cret', '/s'],
    { displayArgs: ['upload', '--profile', 'esp32', '-p', '10.0.0.9', '--upload-field', 'password=$ARDUINO_CLI_OTA_PASSWORD', '/s'] });
  assert.equal(res.code, 0);
  assert.equal(requests[0][0], 'upload');
  assert.equal(requests[0][1].fqbn, 'esp32:esp32:esp32');
  assert.deepEqual(requests[0][1].userFields, { password: 's3cret' });
  assert.deepEqual(requests[0][1].port, { address: '10.0.0.9', protocol: 'serial' });
  assert.ok(lines.some(l => l.includes('Uploading...')));
  assert.equal(lines.some(l => l.includes('s3cret')), false);
});

test('runUploadArgsViaGrpc reports failures and falls back only when the daemon is unusable', async () => {
  const { context, lines } = loadExtension();
  context.getArduinoService = () => ({
    getClient: async () => ({ unary: async () => ({ ports: [] }), serverStream: async () => { throw Object.assign(new Error('Failed uploading: no device'), { grpc: true, code: 13 }); } }),
    getInstance: async () => ({ instance: { id: 1 }, errors: [], profile: null })
  });
  assert.deepEqual({ ...(await context.runUploadArgsViaGrpc(['upload', '-b', 'a:b:c', '-p', 'COM1', '/s'])) }, { code: 1 });
  assert.ok(lines.includes('Error during Upload: Failed uploading: no device'));
  context.getArduinoService = () => ({ getClient: async () => { throw new Error('spawn ENOENT'); } });
  assert.equal(await context.runUploadArgsViaGrpc(['upload', '-b', 'a:b:c', '/s']), null);
});
