'use strict';
// Parse esptool upload patterns, build properties and partition tables (pure functions).
const path = require('path');

function getBuildPropertyValue(list, key) {
  if (!Array.isArray(list) || !key) return '';
  const prefix = `${key}=`;
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    if (entry.startsWith(prefix)) {
      return entry.slice(prefix.length);
    }
  }
  return '';
}

function stripWrappingQuotes(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\'') && trimmed.endsWith('\''))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function tokenizeCliArgs(text) {
  const tokens = [];
  if (typeof text !== 'string' || !text.trim()) return tokens;
  const regex = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    let token = match[1] != null ? match[1] : (match[2] != null ? match[2] : match[3]);
    if (typeof token === 'string') {
      token = token.replace(/\\(["'\\])/g, '$1');
    }
    tokens.push(token);
  }
  return tokens;
}

function parseEsptoolPatternArgs(raw) {
  const tokens = tokenizeCliArgs(raw);
  if (!tokens.length) {
    return { named: {}, shortFlags: [], commands: [], segments: [] };
  }
  const named = Object.create(null);
  const shortFlags = [];
  const commands = [];
  const segments = [];
  const hexOffset = /^0x[0-9a-fA-F]+$/;
  const isFlag = (token) => typeof token === 'string' && token.startsWith('--') && token.length > 2;
  const isShortFlag = (token) => typeof token === 'string' && token.startsWith('-') && !token.startsWith('--') && token.length > 1;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    if (isFlag(token)) {
      const key = token.slice(2);
      const next = tokens[i + 1];
      if (next && !next.startsWith('-')) {
        named[key] = next;
        i += 1;
      } else {
        named[key] = true;
      }
      continue;
    }
    if (isShortFlag(token)) {
      const next = tokens[i + 1];
      if (next && !next.startsWith('-')) {
        shortFlags.push({ flag: token, value: next });
        i += 1;
      } else {
        shortFlags.push({ flag: token, value: true });
      }
      continue;
    }
    if (hexOffset.test(token)) {
      const next = tokens[i + 1];
      if (next) {
        segments.push({
          offset: token,
          fileName: path.basename(next),
          sourcePath: next
        });
        i += 1;
      } else {
        segments.push({
          offset: token,
          fileName: '',
          sourcePath: ''
        });
      }
      continue;
    }
    commands.push(token);
  }
  return { named, shortFlags, commands, segments };
}

function parsePartitionsCsvText(text) {
  const result = {
    headers: ['Name', 'Type', 'SubType', 'Offset', 'Size', 'Flags'],
    rows: []
  };
  if (!text) return result;
  const lines = String(text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    if (!rawLine) continue;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const headerLine = trimmed.replace(/^#+\s*/, '').trim();
      if (headerLine) {
        const headerParts = headerLine.split(',').map((part) => part.trim()).filter(Boolean);
        if (headerParts.length >= 3) {
          result.headers = headerParts;
        }
      }
      continue;
    }
    const parts = rawLine.split(',').map((part) => part.trim());
    if (!parts.length) continue;
    while (parts.length < 6) parts.push('');
    const [name = '', type = '', subType = '', offsetRaw = '', sizeRaw = ''] = parts;
    const remaining = parts.slice(5).filter((value) => value && value.length > 0);
    const flags = remaining.join(', ');
    const offsetInfo = parsePartitionNumeric(offsetRaw);
    const sizeInfo = parsePartitionNumeric(sizeRaw);
    result.rows.push({
      name,
      type,
      subType,
      offsetRaw,
      offsetHex: offsetInfo.hex,
      offsetDec: offsetInfo.dec,
      sizeRaw,
      sizeHex: sizeInfo.hex,
      sizeDec: sizeInfo.dec,
      flags
    });
  }
  return result;
}

function parsePartitionNumeric(value) {
  const raw = String(value || '').trim();
  if (!raw) {
    return { raw: '', hex: '', dec: null };
  }
  let dec = Number.NaN;
  if (/^0x[0-9a-f]+$/i.test(raw)) {
    dec = Number.parseInt(raw, 16);
  } else if (/^[+-]?\d+$/.test(raw)) {
    dec = Number.parseInt(raw, 10);
  } else {
    const hexMatch = raw.match(/0x[0-9a-f]+/i);
    if (hexMatch) {
      dec = Number.parseInt(hexMatch[0], 16);
    } else {
      const decMatch = raw.match(/[+-]?\d+/);
      if (decMatch) {
        dec = Number.parseInt(decMatch[0], 10);
      }
    }
  }
  if (!Number.isFinite(dec)) {
    return { raw, hex: raw, dec: null };
  }
  const hex = `0x${dec.toString(16).toUpperCase()}`;
  return { raw, hex, dec };
}

module.exports = {
  getBuildPropertyValue,
  stripWrappingQuotes,
  tokenizeCliArgs,
  parseEsptoolPatternArgs,
  parsePartitionsCsvText,
  parsePartitionNumeric
};
