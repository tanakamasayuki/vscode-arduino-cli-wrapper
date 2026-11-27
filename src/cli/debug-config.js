'use strict';
// Use GetDebugConfig (the same resolution as `arduino-cli debug --info`) as the
// source of debug.* values: programmer overrides, debug.additional_config, the
// legacy openocd "script" property and toolchain prefix normalization are applied
// by arduino-cli itself.

/** Read a protobuf varint at `pos`; returns [value, nextPos]. */
function readVarint(buf, pos) {
  let value = 0;
  let shift = 0;
  let byte;
  do {
    byte = buf[pos++];
    value += (byte & 0x7f) * 2 ** shift;
    shift += 7;
  } while (byte & 0x80 && pos < buf.length);
  return [value, pos];
}

/**
 * Decode DebugOpenOCDServerConfiguration (path=1, scripts_dir=2, repeated scripts=3)
 * from a google.protobuf.Any as delivered by @grpc/proto-loader ({type_url, value}).
 * @returns {{path: string, scriptsDir: string, scripts: string[]}|null}
 */
function decodeOpenOcdConfiguration(any) {
  if (!any || !any.value) return null;
  const typeUrl = String(any.typeUrl || any.type_url || '');
  if (typeUrl && !typeUrl.endsWith('DebugOpenOCDServerConfiguration')) return null;
  const buf = Buffer.from(any.value);
  const result = { path: '', scriptsDir: '', scripts: [] };
  let pos = 0;
  while (pos < buf.length) {
    let tag;
    [tag, pos] = readVarint(buf, pos);
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      const text = buf.subarray(pos, pos + len).toString('utf8');
      pos += len;
      if (field === 1) result.path = text;
      else if (field === 2) result.scriptsDir = text;
      else if (field === 3) result.scripts.push(text);
    } else if (wire === 0) {
      [, pos] = readVarint(buf, pos);
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      break; // unknown wire type: stop rather than misread
    }
  }
  return result;
}

/**
 * Overlay a GetDebugConfigResponse onto `--show-properties` values (a copy is returned)
 * so the existing launch configuration builder sees the CLI's resolution.
 */
function applyDebugConfigToProps(props, response) {
  const out = { ...(props || {}) };
  if (!response) return out;
  const set = (key, value) => { if (value !== undefined && value !== null && String(value) !== '') out[key] = String(value); };
  set('debug.executable', response.executable);
  set('debug.toolchain', response.toolchain);
  set('debug.toolchain.path', response.toolchainPath);
  if (response.toolchainPrefix !== undefined) out['debug.toolchain.prefix'] = String(response.toolchainPrefix || '');
  set('debug.server', response.server);
  set('debug.svd_file', response.svdFile);
  if (response.server === 'openocd') {
    const openocd = decodeOpenOcdConfiguration(response.serverConfiguration);
    set('debug.server.openocd.path', (openocd && openocd.path) || response.serverPath);
    if (openocd) {
      set('debug.server.openocd.scripts_dir', openocd.scriptsDir);
      for (const key of Object.keys(out)) {
        if (key === 'debug.server.openocd.script' || key === 'debug.server.openocd.scripts' || key.startsWith('debug.server.openocd.scripts.')) delete out[key];
      }
      openocd.scripts.forEach((script, index) => { out[`debug.server.openocd.scripts.${index}`] = script; });
    }
  }
  return out;
}

module.exports = { decodeOpenOcdConfiguration, applyDebugConfigToProps };
