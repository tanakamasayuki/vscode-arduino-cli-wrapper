'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function load({ registered }) {
  const updates = [];
  const lines = [];
  const config = {
    inspect: (key) => (registered ? { key, defaultValue: '' } : undefined),
    get: () => '',
    update: async (key, value) => { if (!registered) throw new Error(`${key} は登録済みの構成ではない`); updates.push([key, value]); }
  };
  const vscode = {
    env: { language: 'en' }, EventEmitter: class { fire() {} dispose() {} }, TreeItem: class {}, Uri: { file: p => ({ fsPath: p }) },
    ConfigurationTarget: { Workspace: 2, WorkspaceFolder: 3 },
    window: { createTreeView: () => ({}), createOutputChannel: () => ({ appendLine() {}, append() {} }) },
    workspace: { workspaceFolders: [], getWorkspaceFolder: () => ({ uri: { fsPath: '/w' } }), getConfiguration: () => config },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  context.getOutput = () => ({ appendLine: l => lines.push(l), append() {}, show() {} });
  return { context, updates, lines };
}

test('compileCommands is configured when the C/C++ extension registers the setting', async () => {
  const { context, updates, lines } = load({ registered: true });
  assert.equal(await context.ensureCompileCommandsSetting('/w/sketch'), true);
  assert.deepEqual(updates, [['C_Cpp.default.compileCommands', '.vscode/compile_commands.json']]);
  assert.equal(lines.length, 0);
});

test('without the C/C++ extension the write is skipped with a one-time note instead of a warning', async () => {
  const { context, updates, lines } = load({ registered: false });
  assert.equal(await context.ensureCompileCommandsSetting('/w/sketch'), false);
  assert.equal(await context.ensureCompileCommandsSetting('/w/sketch'), false);
  assert.equal(updates.length, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /C\/C\+\+ extension/);
  assert.equal(lines.some(l => l.includes('[warn]')), false);
});
