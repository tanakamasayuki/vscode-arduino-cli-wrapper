'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MSG } = require('../src/i18n/messages');

test('every message exists in both English and Japanese', () => {
  const en = Object.keys(MSG.en);
  const ja = Object.keys(MSG.ja);
  assert.deepEqual(en.filter(k => !(k in MSG.ja)), [], 'missing Japanese translations');
  assert.deepEqual(ja.filter(k => !(k in MSG.en)), [], 'missing English messages');
});

test('English and Japanese messages use the same placeholders', () => {
  const placeholders = s => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
  const mismatched = Object.keys(MSG.en).filter(k => k in MSG.ja && placeholders(MSG.en[k]) !== placeholders(MSG.ja[k]));
  assert.deepEqual(mismatched, []);
});
