'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createDebug = require('../src/features/debug');

test('OpenOCD availability: absolute paths are checked, bare names are looked up on PATH', async () => {
  const debug = createDebug({});
  assert.equal(await debug.isExecutableAvailable(process.execPath), true);
  assert.equal(await debug.isExecutableAvailable('/nonexistent/bin/openocd'), false);
  assert.equal(await debug.isExecutableAvailable('node'), true);
  assert.equal(await debug.isExecutableAvailable('openocd-not-installed-xyz'), false);
  assert.equal(await debug.isExecutableAvailable(''), false);
});

test('on Windows, tool paths reported without ".exe" resolve to the .exe file', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocd-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'openocd.exe'), '');
    const debug = createDebug({});
    const winOptions = { platform: 'win32', env: { PATHEXT: '.COM;.EXE;.BAT', PATH: path.join(dir, 'bin') } };
    assert.equal(await debug.resolveExecutablePath(path.join(dir, 'bin', 'openocd'), winOptions), path.join(dir, 'bin', 'openocd.exe'));
    assert.equal(await debug.resolveExecutablePath('openocd', winOptions), path.join(dir, 'bin', 'openocd.exe'));
    assert.equal(await debug.resolveExecutablePath(path.join(dir, 'bin', 'openocd'), { platform: 'linux', env: {} }), '');
    assert.equal(await debug.resolveExecutablePath(path.join(dir, 'bin'), winOptions), '', 'directories are not executables');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cppdbg connects with a longer GDB remote timeout (OpenOCD answers slowly on ESP32)', () => {
  const debug = createDebug({});
  assert.deepEqual(debug.withRemoteTimeout([{ text: 'thb setup' }]), [{ text: 'set remotetimeout 30' }, { text: 'thb setup' }]);
  assert.deepEqual(debug.withRemoteTimeout([{ text: 'set remotetimeout 5' }]), [{ text: 'set remotetimeout 5' }]);
  assert.deepEqual(debug.withRemoteTimeout(undefined), [{ text: 'set remotetimeout 30' }]);
});

test('without Cortex-Debug, only this profile\'s cortex-debug entry is removed from a shared launch.json', async () => {
  let written = '';
  const existing = {
    version: '0.2.0',
    configurations: [
      { name: 'Arduino Debug a (p1) (cortex-debug)', type: 'cortex-debug' },
      { name: 'Arduino Debug b (p2) (cortex-debug)', type: 'cortex-debug' },
      { name: 'My own cortex config', type: 'cortex-debug' },
      { name: 'Arduino Debug a (p1) (cppdbg)', type: 'cppdbg', program: 'old' }
    ]
  };
  const debug = createDebug({
    vscode: { Uri: { file: (p) => ({ fsPath: p }) }, workspace: { fs: { createDirectory: async () => { } } } },
    pathExists: async () => true,
    readTextFile: async () => JSON.stringify(existing),
    writeTextFile: async (uri, text) => { written = text; },
    getOutput: () => ({ appendLine() { } })
  });
  await debug.updateLaunchJson({ uri: { fsPath: '/w' } }, [{ name: 'Arduino Debug a (p1) (cppdbg)', type: 'cppdbg', program: 'new', svdPath: '/x.svd' }],
    { removeNames: ['Arduino Debug a (p1) (cortex-debug)'] });
  const names = JSON.parse(written).configurations.map(c => `${c.name}|${c.program || ''}`);
  assert.deepEqual(names, ['Arduino Debug b (p2) (cortex-debug)|', 'My own cortex config|', 'Arduino Debug a (p1) (cppdbg)|new']);
});

test('cppdbg starts from a reset done by OpenOCD, like the Arduino IDE', () => {
  const debug = createDebug({});
  const texts = (list) => list.map(e => e.text);
  // No platform commands (e.g. ESP32-P4): no breakpoint is added behind cpptools' back.
  const plain = debug.buildCppdbgCommands([]);
  assert.deepEqual(texts(plain.setupCommands), ['set remotetimeout 30']);
  assert.deepEqual(texts(plain.postRemoteConnectCommands), []);
  assert.equal(debug.buildCppdbgCommands(['monitor arm semihosting enable']).postRemoteConnectCommands.every(e => e.ignoreFailures === true), true);
  // ESP32-S3 style list: settings before connecting; resets, gdb_sync and "c" dropped (OpenOCD resets before GDB connects).
  const esp = debug.buildCppdbgCommands(['set remote hardware-watchpoint-limit 2', 'monitor reset halt', 'monitor gdb_sync', 'flushregs', 'thb setup', 'c']);
  assert.deepEqual(texts(esp.setupCommands), ['set remotetimeout 30', 'set remote hardware-watchpoint-limit 2']);
  assert.deepEqual(texts(esp.postRemoteConnectCommands), []);
  assert.deepEqual(texts(debug.buildCppdbgCommands(['monitor gdb sync', 'mon reset']).postRemoteConnectCommands), []);
  // Connection commands are left to cppdbg; breakpoints cpptools did not set are dropped
  // (a stop there shows as an exception, "Hit breakpoint N at 0x...").
  assert.deepEqual(texts(debug.buildCppdbgCommands(['target extended-remote :3333', 'break main', 'monitor arm semihosting enable']).postRemoteConnectCommands), ['monitor arm semihosting enable']);
});

test('the selected port is passed to GetDebugConfig so {debug.port} is filled', () => {
  const debug = createDebug({});
  assert.deepEqual(debug.debugPortForRequest('wchlink://BC5F4B9407F3'), { address: 'wchlink://BC5F4B9407F3', protocol: 'wchlink' });
  assert.deepEqual(debug.debugPortForRequest('COM5'), { address: 'COM5', protocol: 'serial' });
  assert.deepEqual(debug.debugPortForRequest('/dev/ttyACM0'), { address: '/dev/ttyACM0', protocol: 'serial' });
  assert.deepEqual(debug.debugPortForRequest('192.168.1.20'), { address: '192.168.1.20', protocol: 'network' });
  assert.equal(debug.debugPortForRequest(''), undefined);
});
