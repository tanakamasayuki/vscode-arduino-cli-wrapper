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

/**
 * BoardListResponse -> the `arduino-cli board list --json` shape
 * ({detected_ports: [{port: {...}, matching_boards: [...]}]}).
 */
function boardListToCliJson(response) {
  const ports = response && Array.isArray(response.ports) ? response.ports : [];
  return {
    detected_ports: ports.map((dp) => {
      const port = (dp && dp.port) || {};
      return {
        port: {
          address: port.address || '',
          label: port.label || '',
          protocol: port.protocol || '',
          protocol_label: port.protocolLabel || '',
          hardware_id: port.hardwareId || ''
        },
        matching_boards: (Array.isArray(dp && dp.matchingBoards) ? dp.matchingBoards : [])
          .map(b => ({ name: b.name || '', fqbn: b.fqbn || '' }))
      };
    })
  };
}

module.exports = { monitorSettingsFromGrpc, boardListToCliJson };
