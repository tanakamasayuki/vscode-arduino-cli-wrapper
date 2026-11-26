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

/**
 * PlatformSearchResponse -> CLI-shaped JSON for `core search` and `core list`
 * ({platforms: [{id, maintainer, installed_version, latest_version, releases}]}).
 * `list` keeps only installed platforms.
 */
function platformSearchToCliJson(response) {
  const summaries = response && Array.isArray(response.searchOutput) ? response.searchOutput : [];
  const platforms = summaries.map((summary) => {
    const meta = (summary && summary.metadata) || {};
    const releases = {};
    for (const [version, rel] of Object.entries((summary && summary.releases) || {})) {
      releases[version] = { name: (rel && rel.name) || '', version: (rel && rel.version) || version, deprecated: !!(rel && rel.deprecated), compatible: !!(rel && rel.compatible) };
    }
    // Display name from the latest (or installed) release rather than an arbitrary old one.
    const named = releases[(summary && summary.latestVersion) || ''] || releases[(summary && summary.installedVersion) || ''];
    return {
      id: meta.id || '',
      title: named && named.name ? named.name : '',
      maintainer: meta.maintainer || '',
      website: meta.website || '',
      installed_version: (summary && summary.installedVersion) || '',
      latest_version: (summary && summary.latestVersion) || '',
      releases
    };
  }).filter(p => p.id);
  return { search: { platforms }, list: { platforms: platforms.filter(p => p.installed_version) } };
}

function libraryReleaseToCli(rel) {
  if (!rel) return undefined;
  return {
    author: rel.author || '',
    version: rel.version || '',
    maintainer: rel.maintainer || '',
    sentence: rel.sentence || '',
    paragraph: rel.paragraph || '',
    website: rel.website || '',
    category: rel.category || ''
  };
}

/** LibrarySearchResponse -> `lib search --json` shape ({libraries: [...]}). */
function librarySearchToCliJson(response) {
  const libs = response && Array.isArray(response.libraries) ? response.libraries : [];
  return {
    libraries: libs.filter(l => l && l.name).map((lib) => {
      const releases = {};
      for (const [version, rel] of Object.entries(lib.releases || {})) releases[version] = libraryReleaseToCli(rel);
      // With omit_releases_details only `latest` is sent; expose it as a release so
      // consumers reading author/sentence from releases still find them.
      if (lib.latest && lib.latest.version && !releases[lib.latest.version]) releases[lib.latest.version] = libraryReleaseToCli(lib.latest);
      return {
        name: lib.name,
        releases,
        latest: libraryReleaseToCli(lib.latest),
        available_versions: Array.isArray(lib.availableVersions) ? lib.availableVersions.slice() : []
      };
    })
  };
}

/** LibraryListResponse -> `lib list --json` shape ({installed_libraries: [{library, release}]}). */
function libraryListToCliJson(response) {
  const items = response && Array.isArray(response.installedLibraries) ? response.installedLibraries : [];
  return {
    installed_libraries: items.filter(i => i && i.library && i.library.name).map(item => ({
      library: { name: item.library.name, version: item.library.version || '', author: item.library.author || '', location: item.library.location || '' },
      release: libraryReleaseToCli(item.release)
    }))
  };
}

module.exports = { monitorSettingsFromGrpc, boardListToCliJson, platformSearchToCliJson, librarySearchToCliJson, libraryListToCliJson };
