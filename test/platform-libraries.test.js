'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/features/platform-libraries');

const provided = new Map([['arduino:zephyr', { version: '1.1.0', libraries: ['Arduino_RouterBridge', 'MsgPack'] }]]);
const yaml = [
  'profiles:',
  '  unoq:',
  '    fqbn: arduino:zephyr:unoq',
  '    platforms:',
  '      - platform: arduino:zephyr',
  '    libraries:',
  '      - Arduino_RouterBridge (0.4.4)',
  '      - ArduinoJson (7.4.2)',
  '      - dir: ./local/MsgPack',
  '  pinned:',
  '    fqbn: arduino:zephyr:unoq',
  '    platforms:',
  '      - platform: arduino:zephyr (1.1.0)',
  '    libraries:',
  '      - MsgPack (0.4.2)',
  ''
].join('\n');

test('library entries and platforms are parsed', () => {
  assert.deepEqual(P.parseLibraryEntry('ArduinoJson (7.4.2)'), { name: 'ArduinoJson', version: '7.4.2' });
  assert.deepEqual(P.parseLibraryEntry('Servo'), { name: 'Servo', version: '' });
  assert.deepEqual(P.parsePlatformEntry('arduino:zephyr (1.1.0)'), { id: 'arduino:zephyr', version: '1.1.0' });
});

test('only libraries pinned under an unpinned platform are reported, with their location', () => {
  const findings = P.findShadowedPlatformLibraries(yaml, provided);
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.profile, 'unoq');
  assert.equal(f.library, 'Arduino_RouterBridge');
  assert.equal(f.platform, 'arduino:zephyr');
  assert.equal(yaml.slice(f.start, f.end), 'Arduino_RouterBridge (0.4.4)');
});

test('nothing is reported without platform data or for invalid YAML', () => {
  assert.deepEqual(P.findShadowedPlatformLibraries(yaml, new Map()), []);
  assert.deepEqual(P.findShadowedPlatformLibraries('profiles: [', provided), []);
});

test('provided libraries come from the installed release in PlatformSearch', () => {
  const map = P.providedLibrariesFromPlatformSearch({ searchOutput: [
    { metadata: { id: 'arduino:zephyr' }, installedVersion: '1.0.0', releases: { '1.0.0': { libraryDependencies: [{ name: 'MsgPack', version: '0.4.2' }] }, '1.1.0': { libraryDependencies: [{ name: 'Other' }] } } },
    { metadata: { id: 'arduino:avr' }, installedVersion: '1.8.6', releases: { '1.8.6': { libraryDependencies: [] } } },
    { metadata: { id: 'arduino:mbed_nicla' }, installedVersion: '', releases: { '4.6.0': { libraryDependencies: [{ name: 'Arduino_SE05X' }] } } }
  ] });
  assert.deepEqual([...map.keys()], ['arduino:zephyr']);
  assert.deepEqual(map.get('arduino:zephyr'), { version: '1.0.0', libraries: ['MsgPack'] });
});

test('sketch.yaml diagnostics mark the shadowing library line', async () => {
  const sets = [];
  const vscode = {
    Range: class { constructor(a, b) { this.start = a; this.end = b; } },
    Diagnostic: class { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
    DiagnosticSeverity: { Warning: 1 },
    languages: { createDiagnosticCollection: () => ({ set: (uri, d) => sets.push([uri, d]), delete() {}, dispose() {} }) },
    workspace: { onDidOpenTextDocument: () => ({}), onDidSaveTextDocument: () => ({}), onDidChangeTextDocument: () => ({}), onDidCloseTextDocument: () => ({}), textDocuments: [] }
  };
  let calls = 0;
  const lint = require('../src/features/sketch-yaml-lint')({
    vscode,
    t: (key, v) => `${key}:${v.library}@${v.platform}`,
    withDefaultInstance: async (fn) => { calls += 1; return fn({ unary: async () => ({ searchOutput: [{ metadata: { id: 'arduino:zephyr' }, installedVersion: '1.1.0', releases: { '1.1.0': { libraryDependencies: [{ name: 'Arduino_RouterBridge' }] } } }] }) }, { id: 1 }); }
  });
  lint.setupSketchYamlLint({ subscriptions: [] });
  const doc = { uri: { fsPath: '/s/sketch.yaml', toString: () => 'file:///s/sketch.yaml' }, getText: () => yaml, positionAt: (offset) => offset };
  const diags = await lint.lintSketchYamlDocument(doc);
  assert.equal(diags.length, 1);
  assert.equal(diags[0].message, 'platformLibraryShadowed:Arduino_RouterBridge@arduino:zephyr');
  assert.equal(yaml.slice(diags[0].range.start, diags[0].range.end), 'Arduino_RouterBridge (0.4.4)');
  await lint.lintSketchYamlDocument(doc);
  assert.equal(calls, 1, 'platform data is cached');
  assert.deepEqual(await lint.lintSketchYamlDocument({ uri: { fsPath: '/s/other.yaml' } }), []);
});
