'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const convert = require('../src/cli/convert');

test('BoardList responses are converted to the board list --json shape', () => {
  const json = convert.boardListToCliJson({
    ports: [
      { port: { address: '/dev/ttyACM0', label: '/dev/ttyACM0', protocol: 'serial', protocolLabel: 'Serial Port (USB)', hardwareId: 'ABC' }, matchingBoards: [{ name: 'Arduino Uno', fqbn: 'arduino:avr:uno' }] },
      { port: { address: 'ch32rv-bootloader://WAIT_FOR_BOOT', label: 'USB bootloader', protocol: 'ch32rv-bootloader', protocolLabel: 'CH32RV USB bootloader' }, matchingBoards: [] }
    ]
  });
  assert.deepEqual(json.detected_ports[0], {
    port: { address: '/dev/ttyACM0', label: '/dev/ttyACM0', protocol: 'serial', protocol_label: 'Serial Port (USB)', hardware_id: 'ABC' },
    matching_boards: [{ name: 'Arduino Uno', fqbn: 'arduino:avr:uno' }]
  });
  assert.deepEqual(json.detected_ports[1].matching_boards, []);
  assert.deepEqual(convert.boardListToCliJson(undefined), { detected_ports: [] });
});

test('monitor settings are converted to the --describe shape', () => {
  const settings = convert.monitorSettingsFromGrpc({ settings: [{ settingId: 'rts', label: '', type: 'enum', enumValues: ['on', 'off'], value: 'on' }, { settingId: '' }] });
  assert.deepEqual(settings, [{ id: 'rts', label: 'rts', type: 'enum', values: ['on', 'off'], defaultValue: 'on' }]);
});

const progress = require('../src/cli/progress');

test('download progress is formatted like the CLI', () => {
  const state = {};
  const pct = [];
  assert.equal(progress.formatDownloadProgress({ start: { url: 'https://x/i.json', label: 'Downloading index: i.json' } }, state), 'Downloading index: i.json...');
  assert.equal(progress.formatDownloadProgress({ update: { downloaded: '50', totalSize: '200' } }, state, p => pct.push(p)), '');
  assert.deepEqual(pct, [25]);
  assert.equal(progress.formatDownloadProgress({ end: { success: true } }, state), 'Downloading index: i.json: done');
  assert.equal(progress.formatDownloadProgress({ start: { url: 'https://x/t.tar.bz2', label: '' } }, state), 'Downloading https://x/t.tar.bz2...');
  assert.equal(progress.formatDownloadProgress({ end: { success: false, message: '404' } }, state), 'Download failed (Downloading https://x/t.tar.bz2): 404');
  assert.equal(progress.formatDownloadProgress(undefined, state), '');
});

test('index reports are listed and failures detected', () => {
  const reports = [{ indexUrl: 'https://a/package_index.json', status: 'STATUS_UPDATED' }, { indexUrl: 'https://b/x.json', status: 'STATUS_FAILED' }];
  assert.deepEqual(progress.formatIndexReports(reports), ['https://a/package_index.json: updated', 'https://b/x.json: FAILED']);
  assert.equal(progress.hasFailedIndex(reports), true);
  assert.equal(progress.hasFailedIndex(reports.slice(0, 1)), false);
  assert.equal(progress.formatTaskProgress({ name: 'Installing', message: 'avr-gcc', completed: true }), 'Installing avr-gcc (done)');
});

test('PlatformSearch is converted to core search/list JSON with the latest release name', () => {
  const json = convert.platformSearchToCliJson({ searchOutput: [
    { metadata: { id: 'arduino:avr', maintainer: 'Arduino' }, installedVersion: '1.8.6', latestVersion: '1.8.7', releases: { '1.8.6': { name: 'Arduino AVR Boards (old)', version: '1.8.6' }, '1.8.7': { name: 'Arduino AVR Boards', version: '1.8.7' } } },
    { metadata: { id: 'esp32:esp32', maintainer: 'Espressif' }, installedVersion: '', latestVersion: '3.3.0', releases: { '3.3.0': { name: 'esp32', version: '3.3.0' } } },
    { metadata: {}, releases: {} }
  ] });
  assert.equal(json.search.platforms.length, 2);
  assert.equal(json.search.platforms[0].title, 'Arduino AVR Boards');
  assert.deepEqual(Object.keys(json.search.platforms[0].releases), ['1.8.6', '1.8.7']);
  assert.deepEqual(json.list.platforms.map(p => `${p.id}@${p.installed_version}`), ['arduino:avr@1.8.6']);
});

test('LibrarySearch without release details still exposes the latest release', () => {
  const json = convert.librarySearchToCliJson({ libraries: [
    { name: 'ArduinoJson', releases: {}, latest: { version: '7.4.2', author: 'Benoit', sentence: 'JSON', maintainer: 'Benoit' }, availableVersions: ['7.4.1', '7.4.2'] },
    { name: '' }
  ] });
  assert.equal(json.libraries.length, 1);
  assert.deepEqual(json.libraries[0].available_versions, ['7.4.1', '7.4.2']);
  assert.equal(json.libraries[0].releases['7.4.2'].author, 'Benoit');
  const list = convert.libraryListToCliJson({ installedLibraries: [{ library: { name: 'ArduinoJson', version: '7.4.1', location: 'LIBRARY_LOCATION_USER' }, release: { version: '7.4.2' } }, { library: {} }] });
  assert.deepEqual(list.installed_libraries.map(l => `${l.library.name}@${l.library.version}`), ['ArduinoJson@7.4.1']);
});
