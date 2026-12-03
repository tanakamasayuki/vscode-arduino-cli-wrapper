'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const grpc = require('@grpc/grpc-js');
const { loadArduinoProto, readBundledProtoVersion, resolveProtoRoot, BUNDLED_PROTO_ROOT } = require('../src/cli/proto');
const { ArduinoDaemon, filterDaemonGlobalArgs, parseDaemonAddress } = require('../src/cli/daemon');
const { ArduinoService, instanceKey } = require('../src/cli/service');

/** Start an in-process ArduinoCoreService with the given handlers. */
async function startFakeServer(handlers) {
  const proto = loadArduinoProto();
  const server = new grpc.Server();
  const unimplemented = (call, cb) => cb({ code: grpc.status.UNIMPLEMENTED });
  const impl = {};
  for (const name of Object.keys(proto.ArduinoCoreService.service)) impl[name] = handlers[name] || unimplemented;
  server.addService(proto.ArduinoCoreService.service, impl);
  const port = await new Promise((resolve, reject) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, p) => (err ? reject(err) : resolve(p))));
  return { address: `127.0.0.1:${port}`, close: () => new Promise(r => server.tryShutdown(r)) };
}

/** Fake daemon object compatible with ArduinoService. */
function fakeDaemonFactory(address, log) {
  return ({ exe, globalArgs }) => {
    const d = new EventEmitter();
    d.running = true;
    log.push({ exe, globalArgs });
    d.start = async () => address;
    d.stop = async () => { d.running = false; d.emit('exit', { code: 0, signal: null, expected: true }); };
    d.crash = () => { d.running = false; d.emit('exit', { code: 2, signal: null, expected: false }); };
    return d;
  };
}

function coreHandlers(state) {
  return {
    Version: (call, cb) => cb(null, { version: '9.9.9' }),
    Create: (call, cb) => { state.created += 1; cb(null, { instance: { id: state.created } }); },
    Init: (call) => {
      state.inits.push(call.request);
      call.write({ initProgress: { taskProgress: { name: 'Loading index', message: '', completed: false, percent: 50 } } });
      if (state.initError) call.write({ error: { code: 5, message: state.initError } });
      if (call.request.profile) call.write({ profile: { name: call.request.profile, fqbn: 'arduino:avr:uno' } });
      call.end();
    }
  };
}

test('bundled proto files load and expose the core service', () => {
  const proto = loadArduinoProto();
  assert.equal(typeof proto.ArduinoCoreService, 'function');
  for (const rpc of ['Init', 'Compile', 'Upload', 'Monitor', 'BoardListWatch', 'EnumerateMonitorPortSettings', 'GetDebugConfig']) {
    assert.ok(proto.ArduinoCoreService.service[rpc], rpc);
  }
  assert.match(readBundledProtoVersion(), /^\d+\.\d+\.\d+$/);
  assert.equal(resolveProtoRoot(['/does/not/exist']), BUNDLED_PROTO_ROOT);
});

test('daemon global args keep only flags that apply to the daemon', () => {
  assert.deepEqual(filterDaemonGlobalArgs(['--config-file', '/x.yaml', '--fqbn', 'a:b:c', '--additional-urls=https://u', '--log', '--warnings', 'all', '--no-color']),
    ['--config-file', '/x.yaml', '--additional-urls=https://u', '--log', '--no-color']);
  assert.deepEqual(filterDaemonGlobalArgs(undefined), []);
});

test('daemon address is parsed from the --json banner', () => {
  assert.deepEqual(parseDaemonAddress('{"IP":"127.0.0.1","Port":"39865"}\n'), { host: '127.0.0.1', port: 39865 });
  assert.equal(parseDaemonAddress('starting...'), null);
  assert.equal(parseDaemonAddress('{"IP":"127.0.0.1","Port":"x"}'), null);
});

test('ArduinoDaemon starts a process, reports its address and stops it by closing stdin', async () => {
  // Fake daemon: prints the banner, then exits when stdin closes (like arduino-cli).
  const script = "process.stdout.write(JSON.stringify({IP:'127.0.0.1',Port:'4242'})+'\\n');process.stdin.resume();process.stdin.on('end',()=>process.exit(0));";
  const daemon = new ArduinoDaemon({ exe: process.execPath, startTimeoutMs: 10000, spawn: (exe, args, opts) => require('node:child_process').spawn(exe, ['-e', script, '--', ...args], opts) });
  const exits = [];
  daemon.on('exit', info => exits.push(info));
  assert.equal(await daemon.start(), '127.0.0.1:4242');
  assert.equal(daemon.running, true);
  await daemon.stop();
  assert.equal(daemon.running, false);
  assert.equal(exits[0].expected, true);
});

test('ArduinoDaemon rejects when the process exits before reporting a port', async () => {
  const daemon = new ArduinoDaemon({ exe: process.execPath, spawn: (exe, args, opts) => require('node:child_process').spawn(exe, ['-e', "console.log('bad flag');process.exit(3)"], opts) });
  await assert.rejects(daemon.start(), /exited before it was ready \(code 3\).*bad flag/);
});

test('service reuses the client and caches instances per profile', async (t) => {
  const state = { created: 0, inits: [] };
  const server = await startFakeServer(coreHandlers(state));
  t.after(server.close);
  const spawned = [];
  const svc = new ArduinoService({ resolveExe: () => 'arduino-cli', createDaemon: fakeDaemonFactory(server.address, spawned) });
  t.after(() => svc.dispose());
  const client = await svc.getClient();
  assert.equal((await client.unary('version')).version, '9.9.9');
  assert.equal(await svc.getClient(), client);

  const progress = [];
  const a = await svc.getInstance({}, { onProgress: p => progress.push(p) });
  const b = await svc.getInstance({});
  assert.equal(a.instance.id, b.instance.id);
  assert.equal(progress[0].taskProgress.name, 'Loading index');

  const p = await svc.getInstance({ profile: 'uno', sketchPath: '/s' });
  assert.notEqual(p.instance.id, a.instance.id);
  assert.equal(p.profile.fqbn, 'arduino:avr:uno');
  assert.equal(state.inits[1].profile, 'uno');
  assert.equal(state.inits[1].sketchPath, '/s');
  assert.equal(spawned.length, 1);
  assert.equal(instanceKey({ profile: 'uno', sketchPath: '/s' }), 'uno|/s');
});

test('init errors are reported without failing the instance', async (t) => {
  const state = { created: 0, inits: [], initError: 'Error loading index' };
  const server = await startFakeServer(coreHandlers(state));
  t.after(server.close);
  const svc = new ArduinoService({ resolveExe: () => 'arduino-cli', createDaemon: fakeDaemonFactory(server.address, []) });
  t.after(() => svc.dispose());
  const { instance, errors } = await svc.getInstance();
  assert.equal(instance.id, 1);
  assert.deepEqual([...errors], ['Error loading index']);
});

test('a crashed daemon is restarted and its instances are recreated', async (t) => {
  const state = { created: 0, inits: [] };
  const server = await startFakeServer(coreHandlers(state));
  t.after(server.close);
  const spawned = [];
  const factory = fakeDaemonFactory(server.address, spawned);
  let current;
  const svc = new ArduinoService({ resolveExe: () => 'arduino-cli', createDaemon: (o) => (current = factory(o)) });
  t.after(() => svc.dispose());
  const first = await svc.getInstance();
  current.crash();
  const second = await svc.getInstance();
  assert.equal(spawned.length, 2);
  assert.notEqual(first.instance.id, second.instance.id);
});

test('repeated crashes stop automatic restarts', async (t) => {
  const state = { created: 0, inits: [] };
  const server = await startFakeServer(coreHandlers(state));
  t.after(server.close);
  const factory = fakeDaemonFactory(server.address, []);
  let current;
  const svc = new ArduinoService({ resolveExe: () => 'arduino-cli', createDaemon: (o) => (current = factory(o)) });
  t.after(() => svc.dispose());
  for (let i = 0; i < 3; i += 1) {
    await svc.getClient();
    current.crash();
  }
  await assert.rejects(svc.getClient(), /crashed 3 times/);
});

test('changing the executable restarts the daemon', async (t) => {
  const state = { created: 0, inits: [] };
  const server = await startFakeServer(coreHandlers(state));
  t.after(server.close);
  const spawned = [];
  let exe = '/a/arduino-cli';
  const svc = new ArduinoService({ resolveExe: () => exe, createDaemon: fakeDaemonFactory(server.address, spawned) });
  t.after(() => svc.dispose());
  await svc.getClient();
  exe = '/b/arduino-cli';
  await svc.getClient();
  assert.deepEqual(spawned.map(s => s.exe), ['/a/arduino-cli', '/b/arduino-cli']);
});

test('forgetInstances drops matching instances and destroys them on the daemon', async (t) => {
  const state = { created: 0, inits: [], destroyed: [] };
  const handlers = coreHandlers(state);
  handlers.Destroy = (call, cb) => { state.destroyed.push(call.request.instance.id); cb(null, {}); };
  const server = await startFakeServer(handlers);
  t.after(server.close);
  const svc = new ArduinoService({ resolveExe: () => 'arduino-cli', createDaemon: fakeDaemonFactory(server.address, []) });
  t.after(() => svc.dispose());
  const def = await svc.getInstance();
  const prof = await svc.getInstance({ profile: 'p', sketchPath: '/s' });
  assert.equal(await svc.forgetInstances(key => key !== '|'), 1);
  assert.deepEqual(state.destroyed, [prof.instance.id]);
  assert.equal((await svc.getInstance()).instance.id, def.instance.id);
  assert.notEqual((await svc.getInstance({ profile: 'p', sketchPath: '/s' })).instance.id, prof.instance.id);
});

test('a profile instance is rebuilt when sketch.yaml changed, without a file watcher', async (t) => {
  const state = { created: 0, inits: [], destroyed: [] };
  const handlers = coreHandlers(state);
  handlers.Destroy = (call, cb) => { state.destroyed.push(call.request.instance.id); cb(null, {}); };
  const server = await startFakeServer(handlers);
  t.after(server.close);
  const files = { '/mnt/c/s/sketch.yaml': { mtimeMs: 1, size: 10 } };
  const statted = [];
  const stat = async (file) => {
    statted.push(file);
    if (!files[file]) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return files[file];
  };
  // Windows daemon from WSL: the daemon's sketch path is mapped before reading the file.
  const svc = new ArduinoService({ resolveExe: () => 'arduino-cli', createDaemon: fakeDaemonFactory(server.address, []), stat, toLocalPath: (p) => p.replace(/^C:\\/, '/mnt/c/').replace(/\\/g, '/') });
  t.after(() => svc.dispose());
  const sel = { profile: 'p', sketchPath: 'C:\\s' };
  const first = await svc.getInstance(sel);
  assert.equal((await svc.getInstance(sel)).instance.id, first.instance.id);
  assert.ok(statted.includes('/mnt/c/s/sketch.yaml'));
  files['/mnt/c/s/sketch.yaml'] = { mtimeMs: 2, size: 12 };
  const second = await svc.getInstance(sel);
  assert.notEqual(second.instance.id, first.instance.id);
  assert.deepEqual(state.destroyed, [first.instance.id]);
  assert.equal(state.inits.filter(r => r.profile === 'p').length, 2);
  // The default instance does not look at sketch.yaml.
  const before = statted.length;
  await svc.getInstance();
  assert.equal(statted.length, before);
});

test('instances are reloaded when platforms are installed outside the daemon', async (t) => {
  const state = { created: 0, inits: [] };
  const handlers = coreHandlers(state);
  handlers.SettingsGetValue = (call, cb) => cb(null, { encodedValue: JSON.stringify(call.request.key === 'directories.data' ? 'C:\\A15' : 'C:\\Docs') });
  const server = await startFakeServer(handlers);
  t.after(server.close);
  const tree = { '/mnt/c/A15': ['package_index.json', 'packages'], '/mnt/c/A15/packages': ['ch32'], '/mnt/c/A15/packages/ch32/hardware': ['ch32rv'], '/mnt/c/A15/packages/ch32/tools': [] };
  const mtimes = { '/mnt/c/A15/packages/ch32/hardware/ch32rv': 1 };
  const svc = new ArduinoService({
    resolveExe: () => 'arduino-cli',
    createDaemon: fakeDaemonFactory(server.address, []),
    toLocalPath: (p) => p.replace(/^C:\\/, '/mnt/c/').replace(/\\/g, '/'),
    readdir: async (dir) => { if (!tree[dir]) throw new Error('ENOENT'); return tree[dir].slice(); },
    stat: async (file) => ({ mtimeMs: mtimes[file] || 0, size: 0 }),
    installStateIntervalMs: 1
  });
  t.after(() => svc.dispose());
  const changed = [];
  svc.on('installChanged', () => changed.push(1));
  const first = await svc.getInstance();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(await svc.getInstance(), await svc.getInstance());
  assert.equal(state.inits.length, 1);
  // A new platform version appears (installed by the Arduino IDE, for example).
  mtimes['/mnt/c/A15/packages/ch32/hardware/ch32rv'] = 2;
  await new Promise(r => setTimeout(r, 5));
  const second = await svc.getInstance();
  assert.equal(changed.length, 1);
  assert.equal(state.inits.length, 2);
  assert.equal(second.instance.id, first.instance.id);
  // A new object, so "discovery already running" bookkeeping starts over.
  assert.notEqual(second.instance, first.instance);
  // Our own reload (after an update) does not trigger a second one.
  mtimes['/mnt/c/A15/packages/ch32/hardware/ch32rv'] = 3;
  await svc.reloadInstances();
  await new Promise(r => setTimeout(r, 5));
  await svc.getInstance();
  assert.equal(changed.length, 1);
  assert.equal(state.inits.length, 3);
});
