'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');
const grpc = require('@grpc/grpc-js');
const { loadArduinoProto } = require('../src/cli/proto');
const { ArduinoService } = require('../src/cli/service');
const { RELAY_SCRIPT, portFromAddress, createWindowsRelay } = require('../src/cli/wsl-relay');

// Stand-in for the PowerShell relay: a Node process that pipes stdin/stdout to the port.
const NODE_RELAY = "const s=require('net').connect(+process.env.ACW_RELAY_PORT,'127.0.0.1');process.stdin.pipe(s);s.pipe(process.stdout);s.on('close',()=>process.exit(0));process.stdin.on('end',()=>s.end());";

function nodeSpawn(calls) {
  return (exe, args, opts) => {
    calls.push({ exe, args, port: opts.env.ACW_RELAY_PORT, wslenv: opts.env.WSLENV });
    return cp.spawn(process.execPath, ['-e', NODE_RELAY], { env: opts.env, stdio: opts.stdio });
  };
}

async function startFakeServer() {
  const proto = loadArduinoProto();
  const server = new grpc.Server();
  const impl = {};
  for (const name of Object.keys(proto.ArduinoCoreService.service)) impl[name] = (call, cb) => cb({ code: grpc.status.UNIMPLEMENTED });
  impl.Version = (call, cb) => cb(null, { version: '1.2.3' });
  impl.Create = (call, cb) => cb(null, { instance: { id: 7 } });
  impl.Init = (call) => call.end();
  impl.BoardList = (call, cb) => cb(null, { ports: [{ port: { address: 'COM5', protocol: 'serial', label: 'COM5' } }] });
  server.addService(proto.ArduinoCoreService.service, impl);
  const port = await new Promise((resolve, reject) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, p) => (err ? reject(err) : resolve(p))));
  return { address: `127.0.0.1:${port}`, close: () => new Promise(r => server.tryShutdown(r)) };
}

test('relay script and address parsing', () => {
  assert.equal(portFromAddress('127.0.0.1:55570'), 55570);
  assert.equal(portFromAddress('bad'), 0);
  assert.match(RELAY_SCRIPT, /ACW_RELAY_PORT/);
  assert.match(RELAY_SCRIPT, /WaitAny/);
});

test('relay rejects an invalid daemon address', async () => {
  await assert.rejects(createWindowsRelay('nope'), /Invalid daemon address/);
});

test('service reaches the daemon through the relay tunnel', async (t) => {
  const server = await startFakeServer();
  t.after(() => server.close());
  const calls = [];
  const tunnels = [];
  const service = new ArduinoService({
    resolveExe: () => 'C:\\arduino-cli.exe',
    createDaemon: () => {
      const d = new EventEmitter();
      d.running = true;
      d.start = async () => server.address;
      d.stop = async () => { d.running = false; d.emit('exit', { code: 0, signal: null, expected: true }); };
      return d;
    },
    createTunnel: async (address) => {
      const tunnel = await createWindowsRelay(address, { spawn: nodeSpawn(calls) });
      tunnels.push(tunnel);
      return tunnel;
    }
  });
  t.after(() => service.dispose());
  const client = await service.getClient();
  assert.notEqual(client.address, server.address, 'client talks to the local relay');
  const { instance } = await service.getInstance();
  const response = await client.unary('boardList', { instance, timeout: '1000' });
  assert.equal(response.ports[0].port.address, 'COM5');
  assert.equal(calls[0].exe, 'powershell.exe');
  assert.equal(calls[0].port, server.address.split(':')[1]);
  assert.match(calls[0].wslenv, /ACW_RELAY_PORT/);
  assert.equal(tunnels.length, 1);
});

test('tunnel failure stops the daemon and rejects', async () => {
  let stopped = false;
  const service = new ArduinoService({
    resolveExe: () => 'x.exe',
    createDaemon: () => {
      const d = new EventEmitter();
      d.running = true;
      d.start = async () => '127.0.0.1:1';
      d.stop = async () => { stopped = true; d.running = false; };
      return d;
    },
    createTunnel: async () => { throw new Error('no powershell'); }
  });
  await assert.rejects(service.getClient(), /no powershell/);
  assert.equal(stopped, true);
});
