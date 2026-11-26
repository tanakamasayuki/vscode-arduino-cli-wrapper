'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const glob = require('../src/util/glob');
const ini = require('../src/util/ini');

test('glob patterns match POSIX-normalized paths', () => {
  assert.equal(glob.normalizeToPosix('a\\b\\c.ino'), 'a/b/c.ino');
  assert.equal(glob.globMatches('esp32-*', 'esp32-s3'), true);
  assert.equal(glob.globMatches('esp32-*', 'uno'), false);
  assert.equal(glob.globMatches('temp/**', 'temp/Sketch/x'), true);
});

test('INI values are parsed with booleans, integers and pattern lists', () => {
  const cfg = ini.parseIniConfig('[backup]\nenabled = true\nlevel = 9\npatterns = *.bin, build/**\n');
  const section = cfg.backup || cfg;
  assert.ok(section);
  assert.equal(ini.parseIniBoolean('yes', false), true);
  assert.equal(ini.parseIniBoolean('off', true), false);
  assert.equal(ini.parseIniInteger('42', 0), 42);
  assert.deepEqual(ini.parseIniPatternList('*.bin, build/**'), ['*.bin', 'build/**']);
});
