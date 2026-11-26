'use strict';
// Minimal INI parsing for project config files such as .sourcebackupconfig (pure functions).

function parseIniConfig(text) {
  const sections = {};
  let current = 'general';
  const lines = String(text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      current = sectionMatch[1].trim().toLowerCase();
      if (!sections[current]) sections[current] = {};
      continue;
    }
    const kv = line.match(/^([^=]+)=(.*)$/);
    if (kv) {
      const key = kv[1].trim().toLowerCase();
      const value = stripIniValue(kv[2]);
      if (!sections[current]) sections[current] = {};
      sections[current][key] = value;
    }
  }
  return sections;
}

function parseIniBoolean(value, defaultValue) {
  if (value === undefined || value === null || value === '') return !!defaultValue;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return !!defaultValue;
}

function parseIniInteger(value, defaultValue) {
  const n = Number(value);
  if (!Number.isFinite(n)) return defaultValue || 0;
  return Math.max(0, Math.floor(n));
}

function parseIniPatternList(value) {
  if (value === undefined || value === null) return [];
  return String(value)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => !!part);
}

function stripIniValue(source) {
  if (source === undefined || source === null) return '';
  let text = String(source);
  let cutoff = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ';' || ch === '#') {
      const prev = i > 0 ? text[i - 1] : '';
      if (!prev || /\s/.test(prev)) {
        cutoff = i;
        break;
      }
    }
  }
  if (cutoff >= 0) text = text.slice(0, cutoff);
  return text.trim();
}

module.exports = {
  parseIniConfig,
  parseIniBoolean,
  parseIniInteger,
  parseIniPatternList,
  stripIniValue
};
