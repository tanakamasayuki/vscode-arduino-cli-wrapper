'use strict';
// Detect sketch.yaml library pins that shadow libraries provided by the platform.
//
// arduino-cli adds a platform's `libraryDependencies` (package index, exposed over
// gRPC since 1.6.0) only for profiles whose platform is NOT pinned to a version,
// and a library listed in the profile overrides that injected copy. Listing such a
// library therefore freezes it so it no longer follows platform updates.
const YAML = require('yaml');

/** "ArduinoJson (7.4.2)" -> {name, version}; local "dir:" entries return null. */
function parseLibraryEntry(value) {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^(.+?)\s*(?:\(([^)]*)\))?$/);
  if (!m) return null;
  return { name: m[1].trim(), version: (m[2] || '').trim() };
}

/** "arduino:zephyr (1.1.0)" -> {id, version} */
function parsePlatformEntry(value) {
  const parsed = parseLibraryEntry(value);
  return parsed ? { id: parsed.name, version: parsed.version } : null;
}

/**
 * Map of installed platform id -> provided library names, from a PlatformSearch response.
 * Uses the installed release (that is what an unpinned profile builds with).
 * @returns {Map<string, {version: string, libraries: string[]}>}
 */
function providedLibrariesFromPlatformSearch(response) {
  const result = new Map();
  for (const summary of (response && response.searchOutput) || []) {
    const id = summary && summary.metadata && summary.metadata.id;
    const installed = summary && summary.installedVersion;
    if (!id || !installed) continue;
    const release = (summary.releases || {})[installed];
    const libraries = ((release && release.libraryDependencies) || []).map(d => d && d.name).filter(Boolean);
    if (libraries.length) result.set(id, { version: installed, libraries });
  }
  return result;
}

/**
 * Find library entries that shadow platform-provided libraries.
 * @param {string} text sketch.yaml contents
 * @param {Map<string, {version: string, libraries: string[]}>} provided
 * @returns {{profile: string, library: string, platform: string, platformVersion: string, start: number, end: number}[]}
 *   start/end are character offsets of the library entry in `text`.
 */
function findShadowedPlatformLibraries(text, provided) {
  const findings = [];
  if (!provided || !provided.size) return findings;
  let doc;
  try { doc = YAML.parseDocument(String(text || '')); } catch { return findings; }
  if (doc.errors && doc.errors.length) return findings;
  const profiles = doc.get('profiles', true);
  if (!YAML.isMap(profiles)) return findings;
  for (const pair of profiles.items) {
    const profileName = String(pair.key && pair.key.value);
    const profile = pair.value;
    if (!YAML.isMap(profile)) continue;
    const platforms = profile.get('platforms', true);
    const libraries = profile.get('libraries', true);
    if (!YAML.isSeq(platforms) || !YAML.isSeq(libraries)) continue;
    // Platforms without a version use the installed release, which injects its libraries.
    const unpinned = [];
    for (const item of platforms.items) {
      const value = YAML.isMap(item) ? item.get('platform') : (YAML.isScalar(item) ? item.value : null);
      const platform = parsePlatformEntry(value);
      if (platform && !platform.version && provided.has(platform.id)) unpinned.push(platform.id);
    }
    if (!unpinned.length) continue;
    for (const item of libraries.items) {
      if (!YAML.isScalar(item)) continue; // "- dir: ..." local libraries are never injected
      const lib = parseLibraryEntry(item.value);
      if (!lib) continue;
      for (const platformId of unpinned) {
        const info = provided.get(platformId);
        const match = info.libraries.find(name => name.toLowerCase() === lib.name.toLowerCase());
        if (!match) continue;
        const range = item.range || [0, 0];
        findings.push({ profile: profileName, library: lib.name, platform: platformId, platformVersion: info.version, start: range[0], end: range[1] });
      }
    }
  }
  return findings;
}

module.exports = { parseLibraryEntry, parsePlatformEntry, providedLibrariesFromPlatformSearch, findShadowedPlatformLibraries };
