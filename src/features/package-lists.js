'use strict';
// Build Command Center core/library lists from CLI-shaped JSON and compare versions (pure functions).

function compareVersionStrings(a, b) {
  if (a === b) return 0;
  const parse = (value) => {
    if (value === undefined || value === null) return [];
    return String(value)
      .trim()
      .split(/[\.-]/)
      .map((part) => (/^-?\d+$/.test(part) ? Number(part) : part.toLowerCase()));
  };
  const av = parse(a);
  const bv = parse(b);
  const len = Math.max(av.length, bv.length);
  for (let i = 0; i < len; i += 1) {
    const ai = av[i];
    const bi = bv[i];
    if (ai === undefined && bi === undefined) return 0;
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (typeof ai === 'number' && typeof bi === 'number') {
      if (ai !== bi) return ai - bi;
    } else if (typeof ai === 'number') {
      return -1;
    } else if (typeof bi === 'number') {
      return 1;
    } else {
      if (ai < bi) return -1;
      if (ai > bi) return 1;
    }
  }
  return 0;
}

function sortVersionsDesc(list) {
  const unique = Array.from(new Set((list || []).map((v) => String(v))));
  unique.sort((a, b) => compareVersionStrings(b, a));
  return unique;
}

function buildCommandCenterCoreList(searchText, installedText) {
  const coreMap = new Map();
  const installedMap = new Map();
  const normalizeName = (entry) => {
    if (!entry) return '';
    if (typeof entry.name === 'string' && entry.name.includes(':')) return entry.name;
    if (typeof entry.id === 'string' && entry.id.includes(':')) return entry.id;
    if (typeof entry.fqbn === 'string' && entry.fqbn.includes(':')) return entry.fqbn;
    if (typeof entry.ID === 'string' && entry.ID.includes(':')) return entry.ID;
    const pkg = entry.package || entry.packager || entry.packages || entry.pkg;
    const arch = entry.architecture || entry.arch || entry.platform;
    if (pkg && arch) return `${pkg}:${arch}`;
    return '';
  };
  try {
    const parsedInstalled = JSON.parse(installedText || '[]');
    const installedArray = Array.isArray(parsedInstalled)
      ? parsedInstalled
      : Array.isArray(parsedInstalled.cores)
        ? parsedInstalled.cores
        : Array.isArray(parsedInstalled.platforms)
          ? parsedInstalled.platforms
          : [];
    for (const item of installedArray) {
      const name = normalizeName(item);
      if (!name) continue;
      installedMap.set(name, {
        version: item.version || item.installed_version || item.installedVersion || '',
        latest: item.latest_version || item.latestVersion || '',
      });
    }
  } catch (_) { /* ignore */ }
  const addVersion = (info, version) => {
    if (!version) return;
    info.versionSet.add(String(version));
  };
  try {
    const parsed = JSON.parse(searchText || '[]');
    const entries = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.cores)
        ? parsed.cores
        : Array.isArray(parsed.platforms)
          ? parsed.platforms
          : Array.isArray(parsed.items)
            ? parsed.items
            : [];
    for (const entry of entries) {
      const name = normalizeName(entry);
      if (!name) continue;
      let info = coreMap.get(name);
      if (!info) {
        info = {
          name,
          title: entry.name || entry.title || '',
          maintainer: '',
          description: '',
          category: '',
          versionSet: new Set(),
          latestCandidates: new Set(),
          installedFromSearch: typeof entry.installed === 'string' ? entry.installed : (entry.installed_version || ''),
        };
        coreMap.set(name, info);
      }
      if (!info.title) {
        const platform = Array.isArray(entry.platforms) ? entry.platforms.find((p) => p && p.name) : undefined;
        info.title = (platform && platform.name) || entry.name || entry.title || entry.label || entry.displayName || '';
      }
      if (!info.maintainer && entry.maintainer) info.maintainer = entry.maintainer;
      if (!info.description) {
        const platform = Array.isArray(entry.platforms) ? entry.platforms.find((p) => p && p.description) : undefined;
        if (platform && platform.description) info.description = platform.description;
        else if (entry.description) info.description = entry.description;
      }
      if (!info.category && entry.category) info.category = entry.category;
      const latestCandidate = (entry.latest && (entry.latest.version || entry.latest)) || entry.latestVersion || entry.version;
      if (latestCandidate) info.latestCandidates.add(String(latestCandidate));
      if (Array.isArray(entry.versions)) {
        for (const ver of entry.versions) addVersion(info, ver);
      }
      if (entry.releases && typeof entry.releases === 'object') {
        for (const key of Object.keys(entry.releases)) {
          const rel = entry.releases[key];
          addVersion(info, rel && rel.version ? rel.version : key);
          if (rel && rel.latest) info.latestCandidates.add(String(rel.latest));
          if (!info.title && rel && rel.name) info.title = rel.name;
        }
      }
      if (Array.isArray(entry.platforms)) {
        for (const platform of entry.platforms) {
          addVersion(info, platform && (platform.version || platform.release_version));
          if (!info.description && platform && platform.category) info.description = platform.category;
        }
      }
    }
  } catch (_) { /* ignore */ }
  const output = [];
  coreMap.forEach((info, name) => {
    const versionsArray = sortVersionsDesc(Array.from(info.versionSet));
    let latestVersion = '';
    if (info.latestCandidates.size > 0) {
      latestVersion = sortVersionsDesc(Array.from(info.latestCandidates))[0] || '';
    } else if (versionsArray.length > 0) {
      latestVersion = versionsArray[0];
    }
    const installedEntry = installedMap.get(name);
    const installedVersion = installedEntry?.version || info.installedFromSearch || '';
    const versions = versionsArray.slice();
    if (installedVersion && !versions.includes(installedVersion)) versions.push(installedVersion);
    if (installedEntry?.latest && !versions.includes(installedEntry.latest)) versions.push(installedEntry.latest);
    if (latestVersion && !versions.includes(latestVersion)) versions.push(latestVersion);
    const normalizedVersions = sortVersionsDesc(versions);
    const normalizedLatest = latestVersion || installedEntry?.latest || normalizedVersions[0] || '';
    const installed = !!installedVersion;
    const updateAvailable = installed && normalizedLatest && compareVersionStrings(installedVersion, normalizedLatest) < 0;
    output.push({
      name,
      title: info.title || name,
      maintainer: info.maintainer || '',
      description: info.description || info.category || '',
      versions: normalizedVersions,
      latestVersion: normalizedLatest,
      installedVersion,
      installed,
      updateAvailable,
    });
  });
  installedMap.forEach((inst, name) => {
    if (output.some((core) => core.name === name)) return;
    const versions = sortVersionsDesc([inst.version, inst.latest].filter(Boolean));
    const latestVersion = inst.latest || versions[0] || inst.version || '';
    const installedVersion = inst.version || '';
    const updateAvailable = installedVersion && latestVersion && compareVersionStrings(installedVersion, latestVersion) < 0;
    output.push({
      name,
      title: name,
      maintainer: '',
      description: '',
      versions: versions.length > 0 ? versions : (installedVersion ? [installedVersion] : []),
      latestVersion,
      installedVersion,
      installed: !!installedVersion,
      updateAvailable,
    });
  });
  output.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  return output;
}

function buildCommandCenterLibraryList(searchText, installedText) {
  const libraryMap = new Map();
  const installedMap = new Map();
  const normalizeName = (entry) => {
    if (!entry) return '';
    if (typeof entry.name === 'string' && entry.name.trim()) return entry.name.trim();
    if (typeof entry.library === 'string' && entry.library.trim()) return entry.library.trim();
    const libObj = entry.library && typeof entry.library === 'object' ? entry.library : undefined;
    if (libObj && typeof libObj.name === 'string' && libObj.name.trim()) return libObj.name.trim();
    return '';
  };
  const addVersion = (info, version) => {
    if (!version) return;
    info.versionSet.add(String(version));
  };
  try {
    const parsedInstalled = JSON.parse(installedText || '[]');
    const installedArray = Array.isArray(parsedInstalled)
      ? parsedInstalled
      : Array.isArray(parsedInstalled.installed_libraries)
        ? parsedInstalled.installed_libraries
        : [];
    for (const item of installedArray) {
      const libObj = item.library && typeof item.library === 'object' ? item.library : item;
      const name = normalizeName(libObj);
      if (!name) continue;
      installedMap.set(name, {
        version: libObj.version || item.version || '',
        latest: libObj.latest_version || item.latest_version || '',
      });
    }
  } catch (_) { /* ignore */ }
  try {
    const parsed = JSON.parse(searchText || '[]');
    const entries = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.libraries)
        ? parsed.libraries
        : [];
    for (const entry of entries) {
      const name = normalizeName(entry);
      if (!name) continue;
      let info = libraryMap.get(name);
      if (!info) {
        info = {
          name,
          title: entry.name || name,
          author: entry.author || '',
          maintainer: entry.maintainer || '',
          sentence: entry.sentence || '',
          paragraph: entry.paragraph || '',
          url: entry.website || entry.url || '',
          versionSet: new Set(),
          latestCandidates: new Set(),
          installedFromSearch: entry.installed_version || entry.installed || '',
        };
        libraryMap.set(name, info);
      }
      const releases = entry.releases && typeof entry.releases === 'object' ? entry.releases : {};
      for (const key of Object.keys(releases)) {
        const rel = releases[key];
        const version = rel && rel.version ? rel.version : key;
        addVersion(info, version);
        if (rel && rel.version) info.latestCandidates.add(String(rel.version));
        if (rel && rel.name && !info.title) info.title = rel.name;
        if (rel && rel.author && !info.author) info.author = rel.author;
        if (rel && rel.maintainer && !info.maintainer) info.maintainer = rel.maintainer;
        if (rel && rel.sentence && !info.sentence) info.sentence = rel.sentence;
        if (rel && rel.paragraph && !info.paragraph) info.paragraph = rel.paragraph;
        if (rel && rel.homepage && !info.url) info.url = rel.homepage;
      }
      const latestObj = entry.latest && typeof entry.latest === 'object' ? entry.latest : undefined;
      const latestValue = latestObj && latestObj.version
        ? latestObj.version
        : (typeof entry.latest === 'string' ? entry.latest : '') || entry.latest_version || '';
      if (latestValue) info.latestCandidates.add(String(latestValue));
      if (Array.isArray(entry.available_versions)) {
        for (const ver of entry.available_versions) addVersion(info, ver);
      }
      if (Array.isArray(entry.versions)) {
        for (const ver of entry.versions) addVersion(info, ver);
      }
    }
  } catch (_) { /* ignore */ }
  const output = [];
  libraryMap.forEach((info, name) => {
    const versionsArray = sortVersionsDesc(Array.from(info.versionSet));
    let latestVersion = '';
    if (info.latestCandidates.size > 0) {
      latestVersion = sortVersionsDesc(Array.from(info.latestCandidates))[0] || '';
    } else if (versionsArray.length > 0) {
      latestVersion = versionsArray[0];
    }
    const installedEntry = installedMap.get(name);
    const installedVersion = installedEntry?.version || info.installedFromSearch || '';
    const versions = versionsArray.slice();
    if (installedVersion && !versions.includes(installedVersion)) versions.push(installedVersion);
    if (installedEntry?.latest && !versions.includes(installedEntry.latest)) versions.push(installedEntry.latest);
    if (latestVersion && !versions.includes(latestVersion)) versions.push(latestVersion);
    const normalizedVersions = sortVersionsDesc(versions);
    const normalizedLatest = latestVersion || installedEntry?.latest || normalizedVersions[0] || '';
    const installed = !!installedVersion;
    const updateAvailable = installed && normalizedLatest && compareVersionStrings(installedVersion, normalizedLatest) < 0;
    output.push({
      name,
      title: info.title || name,
      author: info.author || '',
      maintainer: info.maintainer || '',
      sentence: info.sentence || '',
      paragraph: info.paragraph || '',
      url: info.url || '',
      versions: normalizedVersions,
      latestVersion: normalizedLatest,
      installedVersion,
      installed,
      updateAvailable,
    });
  });
  output.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  return output;
}

module.exports = {
  compareVersionStrings,
  sortVersionsDesc,
  buildCommandCenterCoreList,
  buildCommandCenterLibraryList
};
