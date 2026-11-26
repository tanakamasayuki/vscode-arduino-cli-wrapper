'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const tz = require('../src/features/timezone');

function withTz(zone, fn) {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try { return fn(); } finally { if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved; }
}

test('timezone metadata produces POSIX TZ strings and offsets', () => {
  const tokyo = withTz('Asia/Tokyo', () => tz.computeTimezoneMetadata());
  assert.equal(tokyo.iana, 'Asia/Tokyo');
  assert.equal(tokyo.posix, 'JST-9');
  assert.equal(tokyo.offsetIso, '+09:00');
  const berlin = withTz('Europe/Berlin', () => tz.computeTimezoneMetadata());
  assert.equal(berlin.posix, 'CET-1CEST,M3.5.0/2,M10.5.0/3');
});

test('the define payload contains every CLI_BUILD_TZ_* macro', () => {
  const payload = withTz('Asia/Tokyo', () => tz.buildTimezoneDefinePayload());
  const text = JSON.stringify(payload);
  for (const name of ['CLI_BUILD_TZ_IANA', 'CLI_BUILD_TZ_POSIX', 'CLI_BUILD_TZ_OFFSET_SEC', 'CLI_BUILD_TZ_OFFSET_ISO', 'CLI_BUILD_TZ_ABBR']) {
    assert.ok(text.includes(name), name);
  }
});
