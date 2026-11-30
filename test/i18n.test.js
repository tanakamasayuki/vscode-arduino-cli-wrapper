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

test('every t() key used in the code has a message', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const files = ['extension.js'];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.js')) files.push(rel);
    }
  };
  walk('src');
  const missing = new Set();
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const m of text.matchAll(/\bt\(\s*['"]([A-Za-z0-9_.]+)['"]/g)) {
      if (!(m[1] in MSG.en)) missing.add(`${m[1]} (${file})`);
    }
  }
  assert.deepEqual([...missing], []);
});

test('user-facing notifications do not use hard-coded strings', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const files = ['extension.js'];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.js')) files.push(rel);
    }
  };
  walk('src');
  const offenders = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (/\b(?:show(?:Error|Warning|Information)Message|setStatusBarMessage)\(\s*['"`]/.test(line)) offenders.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'use t() with messages in src/i18n/messages.js');
});
