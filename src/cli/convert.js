'use strict';
// Convert gRPC responses into the shapes the extension already uses for CLI JSON output.

/**
 * EnumerateMonitorPortSettingsResponse -> [{id, label, type, values, defaultValue}]
 * (same shape as parseMonitorDescribeJson in extension.js).
 */
function monitorSettingsFromGrpc(response) {
  const list = response && Array.isArray(response.settings) ? response.settings : [];
  const result = [];
  for (const raw of list) {
    const id = raw && typeof raw.settingId === 'string' ? raw.settingId.trim() : '';
    if (!id) continue;
    result.push({
      id,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id,
      type: typeof raw.type === 'string' ? raw.type : '',
      values: Array.isArray(raw.enumValues) ? raw.enumValues.map(String) : [],
      defaultValue: raw.value != null ? String(raw.value) : ''
    });
  }
  return result;
}

module.exports = { monitorSettingsFromGrpc };
