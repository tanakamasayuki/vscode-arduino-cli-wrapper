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
