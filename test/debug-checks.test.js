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
