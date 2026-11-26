'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

test('useDaemon=false sends every gRPC path to its CLI fallback', async () => {
  const settings = { 'arduino-cli-wrapper.useDaemon': false };
  const vscode = {
    env: { language: 'en' }, EventEmitter: class { fire() {} dispose() {} }, TreeItem: class {}, Uri: { file: p => ({ fsPath: p }) },
    window: { createTreeView: () => ({}), createOutputChannel: () => ({ appendLine() {}, append() {} }) },
    workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d), inspect: () => undefined }) },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  const logged = [];
  context.getOutput = () => ({ appendLine: l => logged.push(l), append() {}, show() {} });
  assert.throws(() => context.getArduinoService(), /disabled/);
  assert.equal(await context.runCompileArgsViaGrpc(['compile', '-b', 'a:b:c', '/s']), null);
  assert.equal(await context.runUploadArgsViaGrpc(['upload', '-b', 'a:b:c', '/s']), null);
  assert.equal(await context.openGrpcMonitorTerminal({ port: '/dev/ttyUSB0', baud: '115200' }), false);
  assert.equal(await context.loadCommandCenterPackagesViaGrpc('cores'), null);
  assert.ok(logged.some(l => /useDaemon/.test(l)));
});
