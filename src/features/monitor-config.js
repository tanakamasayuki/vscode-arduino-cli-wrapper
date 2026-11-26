'use strict';
// Monitor settings helpers (arduino-cli monitor --describe / --config / sketch.yaml port_config).
const YAML = require('yaml');

/**
 * Parse the JSON printed by `arduino-cli monitor --describe --json`.
 * @param {string} text
 * @returns {{id: string, label: string, type: string, values: string[], defaultValue: string}[]}
 */
function parseMonitorDescribeJson(text) {
  let parsed;
  try { parsed = JSON.parse(String(text || '')); } catch { return []; }
  const list = parsed && Array.isArray(parsed.settings) ? parsed.settings : [];
  const result = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.setting_id === 'string' ? raw.setting_id.trim() : '';
    if (!id) continue;
    const values = Array.isArray(raw.enum_values) ? raw.enum_values.map(v => String(v)) : [];
    result.push({
      id,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id,
      type: typeof raw.type === 'string' ? raw.type : '',
      values,
      defaultValue: raw.value != null ? String(raw.value) : ''
    });
  }
  return result;
}

/** True when a monitor setting id/value can be passed safely via `--config`. */
function isValidMonitorConfigToken(token) {
  return typeof token === 'string' && /^[^\s,=]+$/.test(token);
}

/**
 * Normalize stored monitor settings (excluding baudrate) into a plain
 * string-to-string map with ids sorted for stable output.
 * @param {any} raw
 * @returns {Record<string, string>}
 */
function normalizeMonitorConfig(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const key of Object.keys(raw).sort()) {
    const id = String(key).trim();
    if (!id || id === 'baudrate') continue;
    const value = raw[key] == null ? '' : String(raw[key]).trim();
    if (!isValidMonitorConfigToken(id) || !isValidMonitorConfigToken(value)) continue;
    result[id] = value;
  }
  return result;
}

/**
 * Build the value passed to `arduino-cli monitor --config`.
 * @param {string} baud
 * @param {Record<string, string>} overrides
 */
function buildMonitorConfigArg(baud, overrides) {
  const parts = [`baudrate=${baud}`];
  const normalized = normalizeMonitorConfig(overrides);
  for (const id of Object.keys(normalized)) parts.push(`${id}=${normalized[id]}`);
  return parts.join(',');
}

/**
 * Compact status bar summary for non-default monitor settings, e.g. "7E2 DTR:off".
 * Returns an empty string when nothing is overridden.
 * @param {Record<string, string>} overrides
 */
function formatMonitorConfigSummary(overrides) {
  const cfg = normalizeMonitorConfig(overrides);
  const parts = [];
  if (cfg.bits || cfg.parity || cfg.stop_bits) {
    const parityMap = { none: 'N', even: 'E', odd: 'O', mark: 'M', space: 'S' };
    const parity = cfg.parity ? (parityMap[cfg.parity.toLowerCase()] || cfg.parity) : 'N';
    parts.push(`${cfg.bits || '8'}${parity}${cfg.stop_bits || '1'}`);
  }
  for (const id of Object.keys(cfg)) {
    if (id === 'bits' || id === 'parity' || id === 'stop_bits') continue;
    if (id === 'dtr' || id === 'rts') parts.push(`${id.toUpperCase()}:${cfg[id]}`);
    else parts.push(`${id}=${cfg[id]}`);
  }
  return parts.join(' ');
}

/**
 * Read `profiles.<name>.port_config` from sketch.yaml text.
 * @returns {Record<string, string>|null} null when the profile has no port_config.
 */
function getPortConfigFromSketchYamlText(text, profileName) {
  try {
    const doc = YAML.parse(String(text || ''));
    const portConfig = doc && doc.profiles && doc.profiles[profileName] ? doc.profiles[profileName].port_config : undefined;
    if (!portConfig || typeof portConfig !== 'object' || Array.isArray(portConfig)) return null;
    const result = {};
    for (const key of Object.keys(portConfig)) {
      if (portConfig[key] == null) continue;
      result[String(key)] = String(portConfig[key]);
    }
    return result;
  } catch {
    return null;
  }
}

module.exports = {
  parseMonitorDescribeJson,
  isValidMonitorConfigToken,
  normalizeMonitorConfig,
  buildMonitorConfigArg,
  formatMonitorConfigSummary,
  getPortConfigFromSketchYamlText
};
