'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const esp = require('../src/features/esp-tools');
const lists = require('../src/features/package-lists');

test('build properties and quoted values are read like the CLI prints them', () => {
  const props = ['build.fqbn="esp32:esp32:esp32"', 'tools.esptool_py.upload.pattern_args=--chip esp32'];
  assert.equal(esp.getBuildPropertyValue(props, 'build.fqbn'), '"esp32:esp32:esp32"');
  assert.equal(esp.stripWrappingQuotes('"esp32:esp32:esp32"'), 'esp32:esp32:esp32');
  assert.equal(esp.getBuildPropertyValue(props, 'missing'), '');
});

test('partition tables are parsed with offsets and sizes', () => {
  const table = esp.parsePartitionsCsvText('# Name, Type, SubType, Offset, Size\nnvs, data, nvs, 0x9000, 0x5000\nspiffs, data, spiffs, 0x290000, 0x160000\n');
  assert.deepEqual(table.headers, ['Name', 'Type', 'SubType', 'Offset', 'Size']);
  const spiffs = table.rows.find(r => r.name === 'spiffs');
  assert.ok(spiffs);
  assert.equal(spiffs.offsetDec, 0x290000);
  assert.equal(spiffs.sizeDec, 0x160000);
});

test('version helpers sort numerically', () => {
  assert.deepEqual(lists.sortVersionsDesc(['1.2.0', '1.10.0', '1.9.3']), ['1.10.0', '1.9.3', '1.2.0']);
  assert.ok(lists.compareVersionStrings('1.10.0', '1.9.0') > 0);
});
