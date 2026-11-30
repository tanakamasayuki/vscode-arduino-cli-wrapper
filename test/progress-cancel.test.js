'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadExtension(warnings) {
  const vscode = {
    env: { language: 'en' }, EventEmitter: class { fire() {} dispose() {} }, TreeItem: class {}, Uri: { file: p => ({ fsPath: p }) },
    ProgressLocation: { Notification: 15 },
    window: {
      createTreeView: () => ({}), createOutputChannel: () => ({ appendLine() {}, append() {} }),
      showWarningMessage: (m) => { warnings.push(m); },
      withProgress: async (opts, fn) => fn({ report() {} }, vscode.__token)
    },
    workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined }) },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  return { context, vscode };
}

function makeToken() {
  const listeners = [];
  return {
    isCancellationRequested: false,
    onCancellationRequested(fn) { listeners.push(fn); return { dispose() {} }; },
    cancel() { this.isCancellationRequested = true; listeners.forEach(fn => fn()); }
  };
}

test('cancelling a task that ignores the token releases the busy flag', async () => {
  const warnings = [];
  const { context, vscode } = loadExtension(warnings);
  const token = makeToken();
  vscode.__token = token;
  const started = Date.now();
  const pending = context.runWithNotificationProgress({ title: 'stuck' }, () => new Promise(() => { }));
  setTimeout(() => token.cancel(), 50);
  const result = await pending;
  assert.equal(context.progressWasAborted(result), true);
  assert.ok(Date.now() - started < 5000);
  vscode.__token = makeToken();
  assert.equal(await context.runWithNotificationProgress({ title: 'next' }, async () => 'ok'), 'ok');
  assert.deepEqual(warnings, []);
});

test('a running task still blocks a second command', async () => {
  const warnings = [];
  const { context, vscode } = loadExtension(warnings);
  vscode.__token = makeToken();
  let finish;
  const first = context.runWithNotificationProgress({ title: 'a' }, () => new Promise(r => { finish = r; }));
  await new Promise(r => setTimeout(r, 10));
  const second = await context.runWithNotificationProgress({ title: 'b' }, async () => 'b');
  assert.equal(context.progressWasAborted(second), true);
  assert.equal(warnings.length, 1);
  finish('a');
  assert.equal(await first, 'a');
});
