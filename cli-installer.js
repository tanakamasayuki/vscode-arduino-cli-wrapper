'use strict';
// Download, verify and install official arduino-cli release binaries.
// This module has no dependency on the VS Code API so it can be unit tested.
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const zlib = require('zlib');

const DOWNLOAD_BASE = 'https://downloads.arduino.cc/arduino-cli';
const RELEASE_BASE = 'https://github.com/arduino/arduino-cli/releases/download';
const USER_AGENT = 'vscode-arduino-cli-wrapper';

/**
 * Map a Node.js platform/arch pair to the release asset naming scheme.
 * @returns {{os: string, arch: string, ext: string, exeName: string}|null}
 */
function getPlatformTarget(platform = process.platform, arch = process.arch) {
  const archMap = {
    linux: { x64: '64bit', ia32: '32bit', arm64: 'ARM64', arm: 'ARMv7' },
    darwin: { x64: '64bit', arm64: 'ARM64' },
    win32: { x64: '64bit', ia32: '32bit', arm64: 'ARM64' }
  };
  const osMap = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };
  const mappedArch = archMap[platform] && archMap[platform][arch];
  if (!mappedArch) return null;
  const isWin = platform === 'win32';
  return { os: osMap[platform], arch: mappedArch, ext: isWin ? 'zip' : 'tar.gz', exeName: isWin ? 'arduino-cli.exe' : 'arduino-cli' };
}

function getArchiveName(version, target) {
  return `arduino-cli_${version}_${target.os}_${target.arch}.${target.ext}`;
}

function buildDownloadUrl(version, target) {
  return `${DOWNLOAD_BASE}/${getArchiveName(version, target)}`;
}

function buildLatestUrl(target) {
  return `${DOWNLOAD_BASE}/arduino-cli_latest_${target.os}_${target.arch}.${target.ext}`;
}

function buildChecksumsUrl(version) {
  return `${RELEASE_BASE}/v${version}/${version}-checksums.txt`;
}

/** Parse a `<sha256>  <file>` checksum list into a Map keyed by file name. */
function parseChecksums(text) {
  const result = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(\S+)$/);
    if (m) result.set(m[2], m[1].toLowerCase());
  }
  return result;
}

/** Extract `1.6.0` from a redirect target such as `.../arduino-cli_1.6.0_Linux_64bit.tar.gz`. */
function parseVersionFromLocation(location) {
  const m = String(location || '').match(/arduino-cli_(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)_/);
  return m ? m[1] : '';
}

/** Compare dotted versions; returns <0, 0 or >0. Pre-release suffixes sort before the release. */
function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre = ''] = String(v || '').replace(/^v/, '').split('-', 2);
    return { nums: core.split('.').map(n => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i += 1) {
    const diff = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (diff) return diff;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * Minimal HTTPS client: follows redirects and returns the body as a Buffer.
 * With `followRedirects: false` it resolves with the first response instead.
 * @returns {Promise<{status: number, headers: object, body: Buffer}>}
 */
function httpsRequest(url, options = {}) {
  const { method = 'GET', followRedirects = true, maxRedirects = 5, onProgress, timeoutMs = 60000 } = options;
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers: { 'User-Agent': USER_AGENT } }, (res) => {
      const status = res.statusCode || 0;
      if (followRedirects && status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (maxRedirects <= 0) { reject(new Error(`Too many redirects: ${url}`)); return; }
        const next = new URL(res.headers.location, url).toString();
        httpsRequest(next, { ...options, maxRedirects: maxRedirects - 1 }).then(resolve, reject);
        return;
      }
      const total = Number.parseInt(res.headers['content-length'] || '0', 10) || 0;
      const chunks = [];
      let received = 0;
      res.on('data', (chunk) => {
        chunks.push(chunk);
        received += chunk.length;
        if (typeof onProgress === 'function') onProgress(received, total);
      });
      res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Request timed out: ${url}`)));
    req.on('error', reject);
    req.end();
  });
}

async function fetchBuffer(url, options = {}, request = httpsRequest) {
  const res = await request(url, options);
  if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.body;
}

/** Ask downloads.arduino.cc which version the `latest` alias points to. */
async function resolveLatestVersion(target, request = httpsRequest) {
  const url = buildLatestUrl(target);
  const res = await request(url, { method: 'HEAD', followRedirects: false });
  const version = parseVersionFromLocation(res.headers && res.headers.location);
  if (!version) throw new Error(`Unable to resolve the latest arduino-cli version (HTTP ${res.status})`);
  return version;
}

/** Return the contents of `exeName` from a .tar.gz archive. */
function extractFromTarGz(archive, exeName) {
  const tar = zlib.gunzipSync(archive);
  let offset = 0;
  let longName = '';
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(b => b === 0)) break;
    const readStr = (start, len) => header.subarray(start, start + len).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(readStr(124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const prefix = readStr(345, 155);
    let name = longName || (prefix ? `${prefix}/${readStr(0, 100)}` : readStr(0, 100));
    longName = '';
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if ((type === '0' || type === '\0') && path.posix.basename(name) === exeName) return Buffer.from(data);
  }
  throw new Error(`${exeName} not found in archive`);
}

/**
 * List the file entries of a .zip archive (stored or deflated).
 * @returns {{name: string, read: () => Buffer}[]}
 */
function listZipEntries(archive) {
  let eocd = -1;
  for (let i = archive.length - 22; i >= Math.max(0, archive.length - 65557); i -= 1) {
    if (archive.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Invalid zip archive');
  const count = archive.readUInt16LE(eocd + 10);
  let ptr = archive.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    if (archive.readUInt32LE(ptr) !== 0x02014b50) throw new Error('Invalid zip central directory');
    const method = archive.readUInt16LE(ptr + 10);
    const compressedSize = archive.readUInt32LE(ptr + 20);
    const nameLen = archive.readUInt16LE(ptr + 28);
    const extraLen = archive.readUInt16LE(ptr + 30);
    const commentLen = archive.readUInt16LE(ptr + 32);
    const localOffset = archive.readUInt32LE(ptr + 42);
    const name = archive.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    entries.push({
      name,
      read: () => {
        const localNameLen = archive.readUInt16LE(localOffset + 26);
        const localExtraLen = archive.readUInt16LE(localOffset + 28);
        const start = localOffset + 30 + localNameLen + localExtraLen;
        const data = archive.subarray(start, start + compressedSize);
        if (method === 0) return Buffer.from(data);
        if (method === 8) return zlib.inflateRawSync(data);
        throw new Error(`Unsupported zip compression method ${method}`);
      }
    });
  }
  return entries;
}

/** Return the contents of `exeName` from a .zip archive. */
function extractFromZip(archive, exeName) {
  const entry = listZipEntries(archive).find(e => path.posix.basename(e.name) === exeName);
  if (!entry) throw new Error(`${exeName} not found in archive`);
  return entry.read();
}

function extractExecutable(archive, ext, exeName) {
  return ext === 'zip' ? extractFromZip(archive, exeName) : extractFromTarGz(archive, exeName);
}

/**
 * Download, verify (SHA-256 from the release checksum list) and install one
 * arduino-cli version under `<installRoot>/<version>/`.
 * @returns {Promise<string>} Path to the installed executable.
 */
async function installVersion({ version, target, installRoot, onProgress, request = httpsRequest }) {
  if (!version || !target || !installRoot) throw new Error('installVersion: missing arguments');
  const archiveName = getArchiveName(version, target);
  const checksums = parseChecksums((await fetchBuffer(buildChecksumsUrl(version), {}, request)).toString('utf8'));
  const expected = checksums.get(archiveName);
  if (!expected) throw new Error(`No checksum published for ${archiveName}`);
  const archive = await fetchBuffer(buildDownloadUrl(version, target), { onProgress }, request);
  const actual = crypto.createHash('sha256').update(archive).digest('hex');
  if (actual !== expected) throw new Error(`Checksum mismatch for ${archiveName}`);
  const binary = extractExecutable(archive, target.ext, target.exeName);
  const versionDir = path.join(installRoot, version);
  await fs.promises.mkdir(versionDir, { recursive: true });
  const finalPath = path.join(versionDir, target.exeName);
  const tempPath = `${finalPath}.download-${process.pid}`;
  await fs.promises.writeFile(tempPath, binary, { mode: 0o755 });
  await fs.promises.rename(tempPath, finalPath);
  return finalPath;
}

function buildProtoUrl(version) {
  return `${RELEASE_BASE}/v${version}/arduino-cli_${version}_proto.zip`;
}

/**
 * Download and verify `arduino-cli_<version>_proto.zip` and extract its .proto
 * files under `<installRoot>/<version>/proto/`.
 * @returns {Promise<string>} The proto root directory.
 */
async function installProto({ version, installRoot, request = httpsRequest }) {
  if (!version || !installRoot) throw new Error('installProto: missing arguments');
  const zipName = `arduino-cli_${version}_proto.zip`;
  const checksums = parseChecksums((await fetchBuffer(buildChecksumsUrl(version), {}, request)).toString('utf8'));
  const expected = checksums.get(zipName);
  if (!expected) throw new Error(`No checksum published for ${zipName}`);
  const archive = await fetchBuffer(buildProtoUrl(version), {}, request);
  if (crypto.createHash('sha256').update(archive).digest('hex') !== expected) throw new Error(`Checksum mismatch for ${zipName}`);
  const protoRoot = path.join(installRoot, version, 'proto');
  const staging = `${protoRoot}.download-${process.pid}`;
  await fs.promises.rm(staging, { recursive: true, force: true });
  let count = 0;
  for (const entry of listZipEntries(archive)) {
    if (!entry.name.endsWith('.proto')) continue;
    const rel = path.posix.normalize(entry.name);
    if (rel.startsWith('..') || path.posix.isAbsolute(rel)) continue; // never write outside the target
    const dest = path.join(staging, ...rel.split('/'));
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.writeFile(dest, entry.read());
    count += 1;
  }
  if (!count) throw new Error(`${zipName} contains no .proto files`);
  await fs.promises.rm(protoRoot, { recursive: true, force: true });
  await fs.promises.rename(staging, protoRoot);
  return protoRoot;
}

/** Remove installed versions other than `keepVersion`. Errors are ignored (files may be in use). */
async function removeOtherVersions(installRoot, keepVersion) {
  let entries = [];
  try { entries = await fs.promises.readdir(installRoot, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keepVersion) continue;
    try { await fs.promises.rm(path.join(installRoot, entry.name), { recursive: true, force: true }); } catch { /* in use */ }
  }
}

module.exports = {
  getPlatformTarget,
  getArchiveName,
  buildDownloadUrl,
  buildLatestUrl,
  buildChecksumsUrl,
  parseChecksums,
  parseVersionFromLocation,
  compareVersions,
  httpsRequest,
  resolveLatestVersion,
  extractExecutable,
  installVersion,
  buildProtoUrl,
  installProto,
  removeOtherVersions
};
