'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const createMonitor = require('../src/features/monitor');
const grpcConvert = require('../src/cli/convert');
const grpcMonitor = require('../src/cli/monitor');
const grpcUpload = require('../src/cli/upload');

const FQBN = 'esp32:esp32:esp32p4:ChipVariant=prev3';
const UNKNOWN = Object.assign(new Error('5 NOT_FOUND: Unknown FQBN: platform esp32:esp32 is not installed'), { grpc: true, code: 5 });

/** Fake daemon where only the profile instance (id 2) knows the esp32 platform. */
function makeService(log, bidi) {
  const client = {
    unary: async (method, req) => {
      log.push([method, req.instance.id, req.fqbn]);
      if (method === 'boardList') return { ports: [] };
      if (method === 'enumerateMonitorPortSettings') {
        if (req.fqbn && req.instance.id !== 2) throw UNKNOWN;
        return { settings: [{ settingId: 'baudrate', label: 'Baudrate', type: 'enum', enumValues: ['9600', '115200'], value: '9600' }] };
      }
      throw new Error(`unexpected ${method}`);
    },
    bidiStream: () => bidi()
  };
  return {
    getClient: async () => client,
    getInstance: async (selector = {}) => ({ instance: { id: selector.profile ? 2 : 1 }, errors: [], profile: null })
  };
}

function makeDeps(overrides) {
  const output = [];
  const terminals = [];
  return {
    output,
    terminals,
    $: {
      t: (key, vars) => `${key}${vars ? ' ' + JSON.stringify(vars) : ''}`,
      ANSI: { dim: '', red: '', reset: '', bold: '', green: '', cyan: '' },
      OUTPUT_NAME: 'Arduino CLI',
      grpcConvert, grpcMonitor, grpcUpload,
      getOutput: () => ({ appendLine: (l) => output.push(l) }),
      getConfig: () => ({ exe: 'arduino-cli', extra: [] }),
      getStoredPortInfo: () => ({ cliPort: '/dev/ttyACM0' }),
      isNoPortSelected: () => false,
      shouldUseWindowsSerial: () => false,
      portContainsIpAddress: () => false,
      resolveMonitorFqbn: async () => FQBN,
      getSelectedProfileState: () => ({ sketchDir: '/s', profile: 'esp32p4' }),
      runCliForJson: async () => { throw new Error('CLI must not be used'); },
      vscode: {
        EventEmitter: class { constructor() { this.l = []; this.event = (fn) => this.l.push(fn); } fire(v) { this.l.forEach(fn => fn(v)); } },
        window: { createTerminal: (opts) => { terminals.push(opts); return { show() {} }; } }
      },
      ...overrides
    }
  };
}

test('monitor settings use the selected profile instance so profile-only platforms resolve', async () => {
  const log = [];
  const { $ } = makeDeps({ getArduinoService: () => makeService(log) });
  const settings = await createMonitor($).describeMonitorSettings({ force: true });
  assert.equal(settings[0].id, 'baudrate');
  assert.deepEqual(log, [['enumerateMonitorPortSettings', 2, FQBN]]);
});

test('monitor settings retry without the FQBN when no instance knows the platform', async () => {
  const log = [];
  const { $ } = makeDeps({ getArduinoService: () => makeService(log), getSelectedProfileState: () => ({}) });
  const settings = await createMonitor($).describeMonitorSettings({ force: true });
  assert.equal(settings[0].id, 'baudrate');
  assert.deepEqual(log, [['enumerateMonitorPortSettings', 1, FQBN], ['enumerateMonitorPortSettings', 1, '']]);
});

test('the monitor reopens without the FQBN after an unknown-FQBN error', async () => {
  const opens = [];
  const bidi = () => {
    const call = new EventEmitter();
    call.write = (msg) => {
      if (!msg.openRequest) return;
      opens.push(msg.openRequest.fqbn);
      setImmediate(() => {
        if (msg.openRequest.fqbn) call.emit('error', UNKNOWN);
        else call.emit('data', { success: true });
      });
    };
    call.end = () => { };
    return call;
  };
  const { $, terminals } = makeDeps({ getArduinoService: () => makeService([], bidi), getSelectedProfileState: () => ({}) });
  assert.equal(await createMonitor($).openGrpcMonitorTerminal({ port: '/dev/ttyACM0', baud: '115200' }), true);
  const written = [];
  terminals[0].pty.onDidWrite((text) => written.push(text));
  terminals[0].pty.open();
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(opens, [FQBN, '']);
  const text = written.join('');
  assert.match(text, /monitorRetryWithoutFqbn/);
  assert.doesNotMatch(text, /monitorOpenFailed/);
  assert.doesNotMatch(text, /monitorClosed/);
});
