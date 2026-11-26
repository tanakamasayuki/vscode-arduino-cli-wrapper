'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function load({ settings = {}, globalState = {} } = {}) {
  const store = { ...globalState };
  const messages = [];
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-cli-'));
  const vscode = {
    env: { language: 'en' },
    EventEmitter: class { fire() {} dispose() {} },
    TreeItem: class {},
    Uri: { file: p => ({ fsPath: p }) },
    ProgressLocation: { Notification: 15, Window: 10 },
    window: {
      createTreeView: () => ({}),
      createOutputChannel: () => ({ appendLine: m => messages.push(m), append() {} }),
      withProgress: async (opts, fn) => fn({ report() {} }),
      showInformationMessage: async m => { messages.push(m); },
      showWarningMessage: async m => { messages.push(m); },
      setStatusBarMessage() {}
    },
    workspace: {
      workspaceFolders: [],
      getConfiguration: () => ({
        get: (key, def) => (key in settings ? settings[key] : def),
        inspect: () => undefined
      })
    },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: name => name === 'vscode' ? vscode : requireLocal(name), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  context.testState = { get: (k, d) => (k in store ? store[k] : d), update: async (k, v) => { store[k] = v; } };
  context.testStorage = { fsPath: storageDir };
  vm.runInContext('extContext = { globalState: testState, workspaceState: testState, globalStorageUri: testStorage };', context);
  const calls = { latest: 0, install: [] };
  context.fakeInstaller = {
    latest: '1.6.0',
    fail: false,
    resolveLatestVersion: async () => { calls.latest += 1; return context.fakeInstaller.latest; },
    installVersion: async ({ version, installRoot }) => {
      calls.install.push(version);
      if (context.fakeInstaller.fail) throw new Error('network down');
      const dir = path.join(installRoot, version);
      fs.mkdirSync(dir, { recursive: true });
      const exe = path.join(dir, 'arduino-cli');
      fs.writeFileSync(exe, 'bin');
      return exe;
    }
  };
  vm.runInContext(`
    cliInstaller.resolveLatestVersion = (...a) => fakeInstaller.resolveLatestVersion(...a);
    cliInstaller.installVersion = (...a) => fakeInstaller.installVersion(...a);
    cliInstaller.getPlatformTarget = (platform) => (platform === 'win32'
      ? { os: 'Windows', arch: '64bit', ext: 'zip', exeName: 'arduino-cli.exe' }
      : { os: 'Linux', arch: '64bit', ext: 'tar.gz', exeName: 'arduino-cli' });
  `, context);
  const cleanup = () => fs.rmSync(storageDir, { recursive: true, force: true });
  return { context, store, calls, messages, storageDir, cleanup };
}

test('getConfig prefers an explicit path, then the managed CLI, then PATH', (t) => {
  const explicit = load({ settings: { 'arduino-cli-wrapper.path': '/opt/arduino-cli' } });
  t.after(explicit.cleanup);
  vm.runInContext("managedCliExe = '/managed/arduino-cli';", explicit.context);
  assert.equal(explicit.context.getConfig().exe, '/opt/arduino-cli');
  assert.equal(explicit.context.isManagedCliEnabled(), false);

  const managed = load();
  t.after(managed.cleanup);
  assert.equal(managed.context.isManagedCliEnabled(), true);
  assert.equal(managed.context.getConfig().exe, 'arduino-cli');
  vm.runInContext("managedCliExe = '/managed/arduino-cli';", managed.context);
  assert.equal(managed.context.getConfig().exe, '/managed/arduino-cli');
});

test('first run downloads the latest CLI and records it', async (t) => {
  const env = load();
  t.after(env.cleanup);
  assert.equal(await env.context.ensureManagedCli(), true);
  const state = env.store['arduino-cli.managedCli'];
  assert.equal(state.version, '1.6.0');
  assert.equal(state.path, path.join(env.storageDir, 'arduino-cli', '1.6.0', 'arduino-cli'));
  assert.equal(env.context.getConfig().exe, state.path);
  assert.deepEqual([...env.calls.install], ['1.6.0']);
});

test('an installed CLI is reused without network access until the daily check is due', async (t) => {
  const env = load();
  t.after(env.cleanup);
  await env.context.ensureManagedCli();
  env.calls.latest = 0;
  assert.equal(await env.context.ensureManagedCli(), true);
  assert.equal(env.calls.latest, 0);
});

test('a due check installs a newer release and removes the old one', async (t) => {
  const env = load();
  t.after(env.cleanup);
  await env.context.ensureManagedCli();
  env.store['arduino-cli.managedCli'].checkedAt = 0;
  env.context.fakeInstaller.latest = '1.7.0';
  await env.context.ensureManagedCli();
  assert.equal(env.store['arduino-cli.managedCli'].version, '1.7.0');
  assert.deepEqual(fs.readdirSync(path.join(env.storageDir, 'arduino-cli')), ['1.7.0']);
});

test('auto update can be disabled, and a forced check still updates', async (t) => {
  const env = load({ settings: { 'arduino-cli-wrapper.cliAutoUpdate': false } });
  t.after(env.cleanup);
  await env.context.ensureManagedCli();
  env.store['arduino-cli.managedCli'].checkedAt = 0;
  env.context.fakeInstaller.latest = '1.7.0';
  await env.context.ensureManagedCli();
  assert.equal(env.store['arduino-cli.managedCli'].version, '1.6.0');
  await env.context.ensureManagedCli({ force: true });
  assert.equal(env.store['arduino-cli.managedCli'].version, '1.7.0');
});

test('a failed update keeps the installed CLI', async (t) => {
  const env = load();
  t.after(env.cleanup);
  await env.context.ensureManagedCli();
  const before = env.store['arduino-cli.managedCli'].path;
  env.context.fakeInstaller.latest = '1.7.0';
  env.context.fakeInstaller.fail = true;
  assert.equal(await env.context.ensureManagedCli({ force: true }), true);
  assert.equal(env.context.getConfig().exe, before);
  assert.ok(env.messages.some(m => /Failed to install arduino-cli 1\.7\.0/.test(m)));
});

test('nothing is downloaded when an explicit path is configured', async (t) => {
  const env = load({ settings: { 'arduino-cli-wrapper.path': 'arduino-cli' } });
  t.after(env.cleanup);
  assert.equal(await env.context.ensureManagedCli({ force: true }), false);
  assert.equal(env.calls.latest, 0);
  assert.equal(env.calls.install.length, 0);
});

test('the Windows variant installs arduino-cli.exe under %LOCALAPPDATA% with its own state', async (t) => {
  const env = load();
  t.after(env.cleanup);
  const localAppData = path.join(env.storageDir, 'win-localappdata');
  env.context.getWindowsLocalAppDataFromWsl = async () => localAppData;
  const targets = [];
  env.context.fakeInstaller.installVersion = async ({ version, installRoot, target }) => {
    targets.push(target);
    const dir = path.join(installRoot, version);
    fs.mkdirSync(dir, { recursive: true });
    const exe = path.join(dir, target.exeName);
    fs.writeFileSync(exe, 'bin');
    return exe;
  };
  const ok = await vm.runInContext('runEnsureManagedCli(MANAGED_CLI_FLAVORS.windows)', env.context);
  assert.equal(ok, true);
  assert.equal(targets[0].os, 'Windows');
  assert.equal(targets[0].exeName, 'arduino-cli.exe');
  const state = env.store['arduino-cli.managedWindowsCli'];
  assert.equal(state.path, path.join(localAppData, 'arduino-cli-wrapper', 'arduino-cli', '1.6.0', 'arduino-cli.exe'));
  assert.equal(vm.runInContext('managedWindowsCliExe', env.context), state.path);
  assert.equal(env.store['arduino-cli.managedCli'], undefined);
});

test('the Windows variant is skipped when %LOCALAPPDATA% cannot be resolved', async (t) => {
  const env = load();
  t.after(env.cleanup);
  env.context.getWindowsLocalAppDataFromWsl = async () => '';
  const ok = await vm.runInContext('runEnsureManagedCli(MANAGED_CLI_FLAVORS.windows)', env.context);
  assert.equal(ok, false);
  assert.equal(env.calls.install.length, 0);
});
