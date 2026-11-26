'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const packageLists = require('../src/features/package-lists');

function load() {
  const lines = [];
  const vscode = {
    env: { language: 'en' }, EventEmitter: class { fire() {} dispose() {} }, TreeItem: class {}, Uri: { file: p => ({ fsPath: p }) },
    window: { createTreeView: () => ({}), createOutputChannel: () => ({ appendLine: l => lines.push(l), append() {}, show() {} }) },
    workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined }) },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  const state = { cli: [], reloads: 0, streams: [] };
  context.runCliCaptureOutput = async (args) => { state.cli.push(args.join(' ')); return { stdout: '' }; };
  context.getArduinoService = () => ({ reloadInstances: async () => { state.reloads += 1; } });
  context.getOutput = () => ({ appendLine: l => lines.push(l), append() {}, show() {} });
  return { context, state, lines };
}

const instance = { id: 1 };

test('package operations stream progress over gRPC and reload instances', async () => {
  const { context, state, lines } = load();
  context.withDefaultInstance = async (fn) => fn({
    serverStream: async (method, req, { onData }) => {
      state.streams.push([method, JSON.parse(JSON.stringify(req))]);
      onData({ progress: { start: { label: 'Downloading avr-gcc' } } });
      onData({ taskProgress: { name: 'Installing', message: 'arduino:avr@1.8.7', completed: true } });
      return [];
    }
  }, instance);
  await context.runPackageOperation({ grpcMethod: 'platformInstall', request: { ...context.splitPlatformId('arduino:avr'), version: '1.8.7' }, cliArgs: ['core', 'install', 'arduino:avr@1.8.7'] });
  assert.deepEqual(state.streams[0], ['platformInstall', { instance: { id: 1 }, platformPackage: 'arduino', architecture: 'avr', version: '1.8.7' }]);
  assert.equal(state.reloads, 1);
  assert.equal(state.cli.length, 0);
  assert.ok(lines.includes('Downloading avr-gcc...'));
  assert.ok(lines.includes('Installing arduino:avr@1.8.7 (done)'));
});

test('package operations fall back to the CLI only when the daemon is unavailable', async () => {
  const { context, state } = load();
  context.withDefaultInstance = async () => { throw new Error('spawn arduino-cli ENOENT'); };
  await context.runPackageOperation({ grpcMethod: 'libraryInstall', request: { name: 'ArduinoJson', version: '' }, cliArgs: ['lib', 'install', 'ArduinoJson'] });
  assert.deepEqual([...state.cli], ['lib install ArduinoJson']);

  const failing = load();
  failing.context.withDefaultInstance = async () => { throw Object.assign(new Error("Platform 'nosuch:arch' not found"), { grpc: true, code: 9 }); };
  await assert.rejects(failing.context.runPackageOperation({ grpcMethod: 'platformInstall', request: {}, cliArgs: ['core', 'install', 'nosuch:arch'] }), /not found/);
  assert.equal(failing.state.cli.length, 0);
});

test('Command Center data is loaded over gRPC and index download failures become a warning', async () => {
  const { context } = load();
  context.updateIndexesViaGrpc = async () => { throw Object.assign(new Error('index failed'), { indexFailed: true }); };
  const calls = [];
  context.withDefaultInstance = async (fn) => fn({
    unary: async (method, req) => {
      calls.push([method, !!req.omitReleasesDetails]);
      if (method === 'platformSearch') return { searchOutput: [{ metadata: { id: 'arduino:avr' }, installedVersion: '1.8.7', latestVersion: '1.8.7', releases: { '1.8.7': { name: 'Arduino AVR Boards', version: '1.8.7' } } }] };
      if (method === 'librarySearch') return { libraries: [{ name: 'ArduinoJson', latest: { version: '7.4.2' }, availableVersions: ['7.4.2'] }] };
      return { installedLibraries: [] };
    }
  }, instance);
  const cores = await context.loadCommandCenterPackagesViaGrpc('cores');
  assert.equal(cores.updateError.message, 'index failed');
  assert.equal(packageLists.buildCommandCenterCoreList(cores.search, cores.list)[0].installedVersion, '1.8.7');
  const libs = await context.loadCommandCenterPackagesViaGrpc('libraries');
  assert.equal(packageLists.buildCommandCenterLibraryList(libs.search, libs.list)[0].latestVersion, '7.4.2');
  assert.deepEqual(calls, [['platformSearch', false], ['librarySearch', true], ['libraryList', false]]);
});

test('Command Center falls back to the CLI when the daemon cannot start', async () => {
  const { context } = load();
  context.updateIndexesViaGrpc = async () => { throw new Error('spawn arduino-cli ENOENT'); };
  assert.equal(await context.loadCommandCenterPackagesViaGrpc('cores'), null);
});
