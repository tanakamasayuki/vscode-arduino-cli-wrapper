'use strict';
// CHANGELOG.md release helper for `npm version`.
//   node scripts/changelog-release.js --check   (preversion) fail when Unreleased is empty
//   node scripts/changelog-release.js           (version)    add the new version's heading
// The new heading goes right below "## Unreleased", so the entries collected there become
// the release's entries and Unreleased starts empty again.
const fs = require('fs');
const path = require('path');

const UNRELEASED = '## Unreleased';

/** Entry lines (non-blank) between "## Unreleased" and the next heading. */
function unreleasedEntries(text) {
  const lines = String(text).split(/\r?\n/);
  const start = lines.indexOf(UNRELEASED);
  if (start < 0) throw new Error(`CHANGELOG.md has no "${UNRELEASED}" heading`);
  const entries = [];
  for (let i = start + 1; i < lines.length && !lines[i].startsWith('## '); i += 1) {
    if (lines[i].trim()) entries.push(lines[i]);
  }
  return entries;
}

/** Insert "## <version>" below "## Unreleased" (with a blank line in between). */
function addReleaseHeading(text, version) {
  if (!version) throw new Error('version is required');
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text).split(/\r?\n/);
  if (lines.includes(`## ${version}`)) throw new Error(`CHANGELOG.md already has "## ${version}"`);
  if (!unreleasedEntries(text).length) throw new Error(`"${UNRELEASED}" in CHANGELOG.md has no entries`);
  const start = lines.indexOf(UNRELEASED);
  let next = start + 1;
  while (next < lines.length && !lines[next].trim()) next += 1;
  lines.splice(start + 1, next - (start + 1), '', `## ${version}`);
  return lines.join(eol);
}

function main(argv) {
  const root = path.join(__dirname, '..');
  const file = path.join(root, 'CHANGELOG.md');
  const text = fs.readFileSync(file, 'utf8');
  if (argv.includes('--check')) {
    if (!unreleasedEntries(text).length) throw new Error(`"${UNRELEASED}" in CHANGELOG.md has no entries; nothing to release`);
    return;
  }
  // npm has already written the new version to package.json when the "version" script runs.
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  fs.writeFileSync(file, addReleaseHeading(text, version));
  console.log(`CHANGELOG.md: added "## ${version}"`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(`changelog-release: ${err.message}`); process.exit(1); }
}

module.exports = { unreleasedEntries, addReleaseHeading };
