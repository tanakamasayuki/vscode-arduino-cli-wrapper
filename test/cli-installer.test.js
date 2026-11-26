'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const installer = require('../src/cli/installer');

/** Build a minimal ustar archive (gzip-compressed) from {name: Buffer}. */
function makeTarGz(files) {
  const blocks = [];
  for (const [name, data] of Object.entries(files)) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 'utf8');
    header.write('0000755\0', 100);
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    header.write('0', 156);
    header.write('ustar\0', 257);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

/** Build a minimal zip archive from {name: Buffer} using deflate. */
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBuf = Buffer.from(name);
    const compressed = zlib.deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, compressed);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

test('platform targets follow the release asset names', () => {
  assert.deepEqual({ ...installer.getPlatformTarget('linux', 'x64') }, { os: 'Linux', arch: '64bit', ext: 'tar.gz', exeName: 'arduino-cli' });
  assert.deepEqual({ ...installer.getPlatformTarget('darwin', 'arm64') }, { os: 'macOS', arch: 'ARM64', ext: 'tar.gz', exeName: 'arduino-cli' });
  assert.deepEqual({ ...installer.getPlatformTarget('win32', 'x64') }, { os: 'Windows', arch: '64bit', ext: 'zip', exeName: 'arduino-cli.exe' });
  assert.equal(installer.getPlatformTarget('linux', 'arm').arch, 'ARMv7');
  assert.equal(installer.getPlatformTarget('freebsd', 'x64'), null);
  const target = installer.getPlatformTarget('linux', 'x64');
  assert.equal(installer.buildDownloadUrl('1.6.0', target), 'https://downloads.arduino.cc/arduino-cli/arduino-cli_1.6.0_Linux_64bit.tar.gz');
  assert.equal(installer.buildLatestUrl(target), 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Linux_64bit.tar.gz');
  assert.equal(installer.buildChecksumsUrl('1.6.0'), 'https://github.com/arduino/arduino-cli/releases/download/v1.6.0/1.6.0-checksums.txt');
});

test('versions are compared numerically and parsed from redirect targets', () => {
  assert.ok(installer.compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(installer.compareVersions('1.6.0', '1.6.0') === 0);
  assert.ok(installer.compareVersions('1.6.0-rc1', '1.6.0') < 0);
  assert.ok(installer.compareVersions('v1.5.1', '1.6.0') < 0);
  assert.equal(installer.parseVersionFromLocation('https://downloads.arduino.cc/arduino-cli/arduino-cli_1.6.0_Windows_64bit.zip'), '1.6.0');
  assert.equal(installer.parseVersionFromLocation(''), '');
});

test('resolveLatestVersion reads the latest alias redirect without following it', async () => {
  const calls = [];
  const request = async (url, options) => {
    calls.push([url, options.method, options.followRedirects]);
    return { status: 302, headers: { location: 'https://downloads.arduino.cc/arduino-cli/arduino-cli_1.6.0_Linux_64bit.tar.gz' }, body: Buffer.alloc(0) };
  };
  assert.equal(await installer.resolveLatestVersion(installer.getPlatformTarget('linux', 'x64'), request), '1.6.0');
  assert.deepEqual(calls[0], ['https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Linux_64bit.tar.gz', 'HEAD', false]);
  await assert.rejects(installer.resolveLatestVersion(installer.getPlatformTarget('linux', 'x64'), async () => ({ status: 404, headers: {} })));
});

test('parseChecksums maps file names to lowercase digests', () => {
  const map = installer.parseChecksums('ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789  arduino-cli_1.6.0_Linux_64bit.tar.gz\nnot a line\n');
  assert.equal(map.get('arduino-cli_1.6.0_Linux_64bit.tar.gz'), 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789');
  assert.equal(map.size, 1);
});

test('executables are extracted from tar.gz and zip archives', () => {
  const exe = Buffer.from('#!fake-binary\n'.repeat(100));
  const tgz = makeTarGz({ 'LICENSE.txt': Buffer.from('license'), 'arduino-cli': exe });
  assert.ok(installer.extractExecutable(tgz, 'tar.gz', 'arduino-cli').equals(exe));
  const zip = makeZip({ 'LICENSE.txt': Buffer.from('license'), 'arduino-cli.exe': exe });
  assert.ok(installer.extractExecutable(zip, 'zip', 'arduino-cli.exe').equals(exe));
  assert.throws(() => installer.extractExecutable(tgz, 'tar.gz', 'missing'), /not found/);
});

function mockRelease(version, target, archive, digest = sha256(archive)) {
  const archiveName = installer.getArchiveName(version, target);
  const urls = [];
  const request = async (url) => {
    urls.push(url);
    if (url === installer.buildChecksumsUrl(version)) return { status: 200, headers: {}, body: Buffer.from(`${digest}  ${archiveName}\n`) };
    if (url === installer.buildDownloadUrl(version, target)) return { status: 200, headers: {}, body: archive };
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  };
  return { request, urls };
}

test('installVersion verifies the checksum and installs an executable file', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-installer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = installer.getPlatformTarget('linux', 'x64');
  const exe = Buffer.from('binary-content');
  const { request } = mockRelease('1.6.0', target, makeTarGz({ 'arduino-cli': exe }));
  const installed = await installer.installVersion({ version: '1.6.0', target, installRoot: root, request });
  assert.equal(installed, path.join(root, '1.6.0', 'arduino-cli'));
  assert.ok(fs.readFileSync(installed).equals(exe));
  if (process.platform !== 'win32') assert.ok(fs.statSync(installed).mode & 0o100);
  assert.deepEqual(fs.readdirSync(path.join(root, '1.6.0')), ['arduino-cli']);
});

test('installVersion refuses archives whose checksum does not match', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-installer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = installer.getPlatformTarget('win32', 'x64');
  const { request } = mockRelease('1.6.0', target, makeZip({ 'arduino-cli.exe': Buffer.from('x') }), '0'.repeat(64));
  await assert.rejects(installer.installVersion({ version: '1.6.0', target, installRoot: root, request }), /Checksum mismatch/);
  assert.equal(fs.existsSync(path.join(root, '1.6.0', 'arduino-cli.exe')), false);
});

test('removeOtherVersions keeps only the requested version', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-installer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const v of ['1.5.1', '1.6.0']) fs.mkdirSync(path.join(root, v));
  await installer.removeOtherVersions(root, '1.6.0');
  assert.deepEqual(fs.readdirSync(root), ['1.6.0']);
  await installer.removeOtherVersions(path.join(root, 'missing'), '1.6.0');
});

test('installProto verifies proto.zip and extracts only .proto files inside the target', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-installer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const zip = makeZip({
    'cc/arduino/cli/commands/v1/commands.proto': Buffer.from('syntax = "proto3";'),
    'google/rpc/status.proto': Buffer.from('syntax = "proto3";'),
    'README.md': Buffer.from('ignored'),
    '../escape.proto': Buffer.from('must not be written')
  });
  const request = async (url) => {
    if (url === installer.buildChecksumsUrl('1.6.0')) return { status: 200, headers: {}, body: Buffer.from(`${sha256(zip)}  arduino-cli_1.6.0_proto.zip\n`) };
    if (url === installer.buildProtoUrl('1.6.0')) return { status: 200, headers: {}, body: zip };
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  };
  const protoRoot = await installer.installProto({ version: '1.6.0', installRoot: root, request });
  assert.equal(protoRoot, path.join(root, '1.6.0', 'proto'));
  assert.ok(fs.existsSync(path.join(protoRoot, 'cc', 'arduino', 'cli', 'commands', 'v1', 'commands.proto')));
  assert.ok(fs.existsSync(path.join(protoRoot, 'google', 'rpc', 'status.proto')));
  assert.equal(fs.existsSync(path.join(protoRoot, 'README.md')), false);
  assert.equal(fs.existsSync(path.join(root, '1.6.0', 'escape.proto')), false);
  assert.equal(fs.existsSync(path.join(root, 'escape.proto')), false);
});

test('installProto rejects a proto.zip with a wrong checksum', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-installer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const zip = makeZip({ 'a.proto': Buffer.from('x') });
  const request = async (url) => (url === installer.buildChecksumsUrl('1.6.0')
    ? { status: 200, headers: {}, body: Buffer.from(`${'0'.repeat(64)}  arduino-cli_1.6.0_proto.zip\n`) }
    : { status: 200, headers: {}, body: zip });
  await assert.rejects(installer.installProto({ version: '1.6.0', installRoot: root, request }), /Checksum mismatch/);
});
