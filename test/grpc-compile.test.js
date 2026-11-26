'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const C = require('../src/cli/compile');

test('compile arguments are parsed, including global flags handled by the daemon', () => {
  const p = C.parseCompileArgs(['--config-file', '/c.yaml', 'compile', '--profile', 'esp32', '--warnings', 'all', '--build-property', 'compiler.c.extra_flags=-Og -g3', '--build-property=build.defines=-DX', '--build-path', '/b', '--verbose', '--clean', '--export-binaries', '--json', '/sketch']);
  assert.equal(p.ok, true);
  assert.equal(p.profile, 'esp32');
  assert.equal(p.sketchPath, '/sketch');
  assert.deepEqual(p.buildProperties, ['compiler.c.extra_flags=-Og -g3', 'build.defines=-DX']);
  assert.equal(p.buildPath, '/b');
  assert.ok(p.verbose && p.clean && p.exportBinaries && p.json);
  const props = C.parseCompileArgs(['compile', '-b', 'arduino:avr:uno', '--show-properties=unexpanded', '/s']);
  assert.equal(props.fqbn, 'arduino:avr:uno');
  assert.equal(props.showProperties, true);
  assert.equal(props.expandProperties, false);
});

test('unknown compile flags are reported so the CLI is used instead', () => {
  const lib = C.parseCompileArgs(['compile', '--libraries', '/l', '/s']);
  assert.equal(lib.ok, false);
  assert.ok(lib.unsupported.includes('--libraries'));
  assert.equal(C.parseCompileArgs(['compile', '--format', 'text', '/s']).ok, false);
  assert.equal(C.parseCompileArgs(['upload', '/s']).ok, false);
  assert.equal(C.parseCompileArgs(['compile']).ok, false);
});

test('the request takes the FQBN from the profile unless one was given', () => {
  const p = C.parseCompileArgs(['compile', '--profile', 'x', '--show-properties', '/s']);
  const req = C.buildCompileRequest(p, { instance: { id: 3 }, profileFqbn: 'esp32:esp32:esp32' });
  assert.equal(req.fqbn, 'esp32:esp32:esp32');
  assert.equal(req.showProperties, true);
  assert.equal(req.doNotExpandBuildProperties, false);
  assert.equal(C.buildCompileRequest(C.parseCompileArgs(['compile', '-b', 'a:b:c', '/s']), { instance: {}, profileFqbn: 'x:y:z' }).fqbn, 'a:b:c');
});

test('CLI-compatible stdout is produced for --json and --show-properties', () => {
  const result = { buildPath: '/b', executableSectionsSize: [{ name: 'text', size: '724', maxSize: '63488' }], buildProperties: ['a=1', 'b=2'], usedLibraries: [], diagnostics: [], boardPlatform: { id: 'x:y', version: '1', installDir: '/i', packageUrl: 'u' } };
  const json = JSON.parse(C.cliStdoutFor(C.parseCompileArgs(['compile', '--json', '/s']), { out: 'o', err: 'e', result, success: true }));
  assert.deepEqual(Object.keys(json), ['compiler_out', 'compiler_err', 'builder_result', 'upload_result', 'success']);
  assert.deepEqual(json.builder_result.executable_sections_size, [{ name: 'text', size: 724, max_size: 63488 }]);
  assert.equal('used_libraries' in json.builder_result, false);
  assert.equal(json.builder_result.board_platform.install_dir, '/i');
  assert.equal(C.cliStdoutFor(C.parseCompileArgs(['compile', '--show-properties', '/s']), { result }), 'a=1\nb=2\n');
  assert.equal(C.cliStdoutFor(C.parseCompileArgs(['compile', '/s']), { out: 'Sketch uses 724 bytes' }), 'Sketch uses 724 bytes');
});

test('streamCompile forwards output and keeps it on failure', async () => {
  const client = (fail) => ({
    serverStream: async (method, req, { onData }) => {
      onData({ outStream: Buffer.from('out1\n') });
      onData({ errStream: Buffer.from('warning: x\n') });
      onData({ result: { buildPath: '/b' } });
      if (fail) throw Object.assign(new Error('Compilation failed'), { grpc: true, code: 13 });
      return [];
    }
  });
  const seen = [];
  const ok = await C.streamCompile(client(false), {}, { onOut: t => seen.push(['out', t]), onErr: t => seen.push(['err', t]) });
  assert.equal(ok.out, 'out1\n');
  assert.equal(ok.err, 'warning: x\n');
  assert.equal(ok.result.buildPath, '/b');
  assert.equal(seen.length, 2);
  await assert.rejects(C.streamCompile(client(true), {}), (e) => e.out === 'out1\n' && e.err === 'warning: x\n' && e.result.buildPath === '/b');
});

test('re-initialization errors are recognized by detail type or message', () => {
  assert.equal(C.needsReinitialization({ statusDetails: '...type.googleapis.com/cc.arduino.cli.commands.v1.InstanceNeedsReinitializationError' }), true);
  assert.equal(C.needsReinitialization({ message: 'The instance is no longer valid and needs to be reinitialized' }), true);
  assert.equal(C.needsReinitialization({ message: 'Compilation failed' }), false);
});

function loadExtension() {
  const vscode = {
    env: { language: 'en' }, EventEmitter: class { fire() {} dispose() {} }, TreeItem: class {}, Uri: { file: p => ({ fsPath: p }) },
    window: { createTreeView: () => ({}), createOutputChannel: () => ({ appendLine() {}, append() {} }) },
    workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (k, d) => d, inspect: () => undefined }) },
    commands: { executeCommand: async () => {} }
  };
  const requireLocal = createRequire(path.resolve('extension.js'));
  const context = vm.createContext({ require: n => n === 'vscode' ? vscode : requireLocal(n), module: { exports: {} }, exports: {}, process, Buffer, TextDecoder, TextEncoder, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController });
  new vm.Script(fs.readFileSync('extension.js', 'utf8'), { filename: 'extension.js' }).runInContext(context);
  context.getOutput = () => ({ appendLine() {}, append() {}, show() {} });
  return context;
}

function fakeService(compileImpl, log = []) {
  let instanceId = 0;
  return {
    reloads: 0,
    getClient: async () => ({ serverStream: async (method, req, opts) => { log.push(JSON.parse(JSON.stringify({ ...req, instance: req.instance }))); return compileImpl(req, opts); } }),
    getInstance: async (selector) => ({ instance: { id: ++instanceId }, errors: [], profile: selector.profile ? { fqbn: 'esp32:esp32:esp32' } : null }),
    async reloadInstances() { this.reloads += 1; }
  };
}

test('runCompileArgsViaGrpc builds with the profile instance and returns CLI-like results', async () => {
  const context = loadExtension();
  const log = [];
  context.getArduinoService = () => fakeService(async (req, { onData }) => {
    onData({ outStream: Buffer.from('Sketch uses 1 bytes\n') });
    onData({ result: { buildPath: '/build' } });
    return [];
  }, log);
  const out = [];
  const res = await context.runCompileArgsViaGrpc(['compile', '--profile', 'esp32', '--warnings', 'all', '/s'], { onOut: t => out.push(t) });
  assert.equal(res.code, 0);
  assert.equal(res.stdout, 'Sketch uses 1 bytes\n');
  assert.equal(res.buildPath, '/build');
  assert.equal(log[0].fqbn, 'esp32:esp32:esp32');
  assert.equal(log[0].warnings, 'all');
  assert.deepEqual(out, ['Sketch uses 1 bytes\n']);
});

test('runCompileArgsViaGrpc reports compile failures like the CLI (exit code 1)', async () => {
  const context = loadExtension();
  context.getArduinoService = () => fakeService(async (req, { onData }) => {
    onData({ errStream: Buffer.from('/s/s.ino:3:1: error: x\n') });
    throw Object.assign(new Error('Compilation failed'), { grpc: true, code: 13 });
  });
  const res = await context.runCompileArgsViaGrpc(['compile', '-b', 'a:b:c', '/s']);
  assert.equal(res.code, 1);
  assert.equal(res.stderr, '/s/s.ino:3:1: error: x\nError during build: Compilation failed\n');
});

test('runCompileArgsViaGrpc returns null for unsupported flags or an unusable daemon', async () => {
  const context = loadExtension();
  context.getArduinoService = () => { throw new Error('must not be called'); };
  assert.equal(await context.runCompileArgsViaGrpc(['compile', '--libraries', '/l', '/s']), null);
  context.getArduinoService = () => ({ getClient: async () => { throw new Error('spawn ENOENT'); } });
  assert.equal(await context.runCompileArgsViaGrpc(['compile', '-b', 'a:b:c', '/s']), null);
});

test('runCompileArgsViaGrpc reloads instances once when the daemon asks for it', async () => {
  const context = loadExtension();
  let calls = 0;
  const svc = fakeService(async (req, { onData }) => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('The instance is no longer valid and needs to be reinitialized'), { grpc: true, code: 3 });
    onData({ result: { buildPath: '/b' } });
    return [];
  });
  context.getArduinoService = () => svc;
  const res = await context.runCompileArgsViaGrpc(['compile', '-b', 'a:b:c', '/s']);
  assert.equal(res.code, 0);
  assert.equal(svc.reloads, 1);
  assert.equal(calls, 2);
});

test('build properties are read over gRPC by the --show-properties helpers', async () => {
  const context = loadExtension();
  const seen = [];
  context.runCompileArgsViaGrpc = async (args) => { seen.push(args.join(' ')); return { code: 0, stdout: 'build.path=/b\nruntime.platform.path=/p\n', stderr: '' }; };
  context.ensureCliReady = async () => true;
  context.readSketchYamlInfo = async () => ({ profiles: ['dev'], defaultProfile: 'dev' });
  context.getConfig = () => ({ exe: 'arduino-cli', extra: [], localBuildPath: false });
  const props = await context.getShowProperties('/s');
  assert.equal(props['build.path'], '/b');
  assert.equal(props['runtime.platform.path'], '/p');
  assert.deepEqual(seen, ['compile --profile dev --show-properties /s']);
});
