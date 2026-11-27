'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/cli/debug-config');

/** Encode DebugOpenOCDServerConfiguration like protobuf would. */
function encodeOpenOcd({ path = '', scriptsDir = '', scripts = [] }) {
  const field = (num, text) => {
    const bytes = Buffer.from(text, 'utf8');
    return Buffer.concat([Buffer.from([(num << 3) | 2, bytes.length]), bytes]);
  };
  return Buffer.concat([path ? field(1, path) : Buffer.alloc(0), scriptsDir ? field(2, scriptsDir) : Buffer.alloc(0), ...scripts.map(s => field(3, s))]);
}
const anyOpenOcd = (cfg) => ({ typeUrl: 'type.googleapis.com/cc.arduino.cli.commands.v1.DebugOpenOCDServerConfiguration', value: encodeOpenOcd(cfg) });

test('OpenOCD server configuration is decoded from google.protobuf.Any', () => {
  const decoded = D.decodeOpenOcdConfiguration(anyOpenOcd({ path: 'openocd', scriptsDir: '/s', scripts: ['/s/a.cfg', '/s/b.cfg'] }));
  assert.deepEqual(decoded, { path: 'openocd', scriptsDir: '/s', scripts: ['/s/a.cfg', '/s/b.cfg'] });
  assert.equal(D.decodeOpenOcdConfiguration({ typeUrl: 'type.googleapis.com/other.Type', value: Buffer.from([10, 1, 65]) }), null);
  assert.equal(D.decodeOpenOcdConfiguration(undefined), null);
});

test('GetDebugConfig values replace the property-derived ones (legacy "script" included)', () => {
  const props = {
    'build.path': '/b',
    'debug.executable': '/old.elf',
    'debug.toolchain.prefix': 'riscv32-unknown-elf-',
    'debug.server.openocd.script': '/legacy.cfg',
    'debug.server.openocd.scripts.0': '/stale.cfg',
    'debug.cortex-debug.custom.foo': 'bar'
  };
  const merged = D.applyDebugConfigToProps(props, {
    executable: '/b/sketch.ino.elf', toolchain: 'gcc', toolchainPath: '/tc/bin/', toolchainPrefix: 'riscv32-unknown-elf',
    server: 'openocd', serverPath: 'openocd', svdFile: '/chip.svd',
    serverConfiguration: anyOpenOcd({ path: '/tools/openocd', scriptsDir: '/s', scripts: ['/s/target.cfg'] })
  });
  assert.equal(merged['debug.executable'], '/b/sketch.ino.elf');
  assert.equal(merged['debug.toolchain.prefix'], 'riscv32-unknown-elf');
  assert.equal(merged['debug.server.openocd.path'], '/tools/openocd');
  assert.equal(merged['debug.server.openocd.scripts.0'], '/s/target.cfg');
  assert.equal('debug.server.openocd.script' in merged, false);
  assert.equal(merged['debug.svd_file'], '/chip.svd');
  assert.equal(merged['debug.cortex-debug.custom.foo'], 'bar');
  assert.equal(props['debug.executable'], '/old.elf', 'input is not mutated');
});

test('the debug feature falls back to properties when GetDebugConfig fails', async () => {
  const lines = [];
  const feature = require('../src/features/debug')({
    vscode: {}, t: (k, v) => `${k}:${v && v.msg}`,
    getOutput: () => ({ appendLine: l => lines.push(l) }),
    getArduinoService: () => ({ getClient: async () => ({ unary: async () => { throw new Error('Compiled sketch not found'); } }), getInstance: async () => ({ instance: { id: 1 }, profile: null }) })
  });
  const props = { 'debug.executable': '/a.elf' };
  assert.equal(await feature.resolveDebugPropsViaGrpc(props, { profile: '', fqbn: 'a:b:c', sketchDir: '/s' }), props);
  assert.match(lines[0], /debugConfigFallback:Compiled sketch not found/);
});
