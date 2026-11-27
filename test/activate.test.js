'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

// Auto-mocking vscode: any API not listed returns a callable proxy, so activate()
// can run end to end without a VS Code host.
const disposable = { dispose() {} };
function auto(name) {
  const fn = function () { return auto(`${name}()`); };
  return new Proxy(fn, {
    get(target, prop) {
      if (prop === 'then') return undefined;
      if (prop === Symbol.toPrimitive) return () => name;
      if (prop === 'dispose') return () => {};
      if (prop === 'event') return () => disposable;
      if (!(prop in target)) target[prop] = auto(`${name}.${String(prop)}`);
      return target[prop];
    },
    apply() { return auto(`${name}()`); },
    construct() { return auto(`new ${name}`); }
  });
}
const withFallback = (obj, label, fallback) => new Proxy(obj, { get(t, p) { return p in t ? t[p] : fallback(`${label}.${String(p)}`, p); } });

test('activate() registers every command declared in package.json without throwing', async () => {
  const registered = [];
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'activate-'));
  const vscode = withFallback({
    env: { language: 'en' },
    Uri: { file: p => ({ fsPath: p, path: p, toString: () => `file://${p}` }), joinPath: (b, ...parts) => ({ fsPath: path.join(b.fsPath, ...parts) }) },
    EventEmitter: class { constructor() { this.event = () => disposable; } fire() {} dispose() {} },
    TreeItem: class {}, ThemeIcon: class {}, StatusBarAlignment: { Left: 1, Right: 2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    ProgressLocation: { Notification: 15, Window: 10 }, FileType: { File: 1, Directory: 2 },
    commands: { registerCommand: (id) => { registered.push(id); return disposable; }, executeCommand: async () => {} },
    window: withFallback({ createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }) }, 'window', (n) => auto(n)),
    workspace: withFallback({ workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined, update: async () => {} }), findFiles: async () => [] }, 'workspace', (n, p) => (String(p).startsWith('onDid') ? () => disposable : auto(n))),
    languages: withFallback({ createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {}, dispose() {}, forEach() {} }) }, 'languages', () => () => disposable)
  }, 'vscode', (n) => auto(n));
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, Intl, Date });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  const extensionContext = {
    subscriptions: [],
    globalState: { get: (k, d) => d, update: async () => {} },
    workspaceState: { get: (k, d) => d, update: async () => {} },
    extensionUri: { fsPath: process.cwd() },
    extensionPath: process.cwd(),
    globalStorageUri: { fsPath: storage }
  };
  try {
    context.module.exports.activate(extensionContext);
    await new Promise(r => setTimeout(r, 200));
    const declared = require('../package.json').contributes.commands.map(c => c.command);
    assert.deepEqual(declared.filter(c => !registered.includes(c)), [], 'commands declared but not registered');
    assert.deepEqual(registered.filter(c => !declared.includes(c)), [], 'commands registered but not declared');
  } finally {
    await context.module.exports.deactivate();
    fs.rmSync(storage, { recursive: true, force: true });
  }
});
