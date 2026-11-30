'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createSourceBackup = require('../src/features/source-backup');

test('embedded blob puts alignas before GNU attributes (required by clang)', () => {
  const sb = createSourceBackup({});
  const text = sb.buildSourceBackupSourceContent(Buffer.from([1, 2]), { embed: { retain: true, section: '.rodata.sourcebackup', align: 8, progmem: true } }, null);
  assert.ok(text.includes('alignas(8) __attribute__((used)) __attribute__((section(".rodata.sourcebackup")))\nconst uint8_t blob[] PROGMEM = {'));
  const plain = sb.buildSourceBackupSourceContent(Buffer.from([1]), { embed: {} }, null);
  assert.ok(plain.includes('alignas(4)\nconst uint8_t blob[] = {'));
  assert.equal(/__attribute__\([^\n]*\n?alignas/.test(text), false);
});
