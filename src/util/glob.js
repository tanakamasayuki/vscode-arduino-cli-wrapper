'use strict';
// Glob pattern matching and POSIX path normalization (pure functions).

function normalizeToPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function escapeRegexChar(ch) {
  if (/[.+^${}()|[\]\\]/.test(ch)) return `\\${ch}`;
  return ch;
}

function globToRegExp(pattern) {
  if (!pattern) return /^.*$/;
  const normalized = normalizeToPosix(pattern);
  let regexBody = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*') {
      regexBody += '.*';
    } else {
      regexBody += escapeRegexChar(ch);
    }
  }
  return new RegExp(`^${regexBody}$`, 'i');
}

function globMatches(pattern, value) {
  if (pattern === undefined || pattern === null || pattern === '') return true;
  const regex = globToRegExp(pattern);
  return regex.test(normalizeToPosix(value || ''));
}

function globToRegExpSource(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        source += '.*';
        i++;
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += escapeForRegExp(ch);
    }
  }
  return source;
}

function escapeForRegExp(ch) {
  return ch.replace(/[-\\^$+?.()|[\]{}]/g, '\\$&');
}

module.exports = {
  normalizeToPosix,
  escapeRegexChar,
  globToRegExp,
  globMatches,
  globToRegExpSource,
  escapeForRegExp
};
