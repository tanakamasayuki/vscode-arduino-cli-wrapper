'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const pkg = require('../package.json');
const lock = require('../package-lock.json');
const { unreleasedEntries, addReleaseHeading } = require('../scripts/changelog-release');

test('package-lock.json matches package.json (version and dependency specs)', () => {
  const root = lock.packages[''];
  assert.equal(lock.version, pkg.version, 'package-lock.json "version"');
  assert.equal(root.version, pkg.version, 'package-lock.json packages[""].version');
  for (const kind of ['dependencies', 'devDependencies']) {
    assert.deepEqual(root[kind] || {}, pkg[kind] || {}, `${kind}: run "npm install" and commit package-lock.json`);
    for (const [name, version] of Object.entries(pkg[kind] || {})) {
      assert.equal(lock.packages[`node_modules/${name}`]?.version, version, `${name} locked version`);
    }
  }
});

test('dependencies are pinned to exact versions', () => {
  for (const kind of ['dependencies', 'devDependencies']) {
    for (const [name, version] of Object.entries(pkg[kind] || {})) {
      assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.]+)?$/, `${kind}.${name} = ${version}`);
    }
  }
});

test('npm version adds the release heading below Unreleased', () => {
  const before = '# Changelog\n\n## Unreleased\n- (EN) a\n- (JA) b\n\n## 2.0.2\n- (EN) old\n';
  assert.deepEqual(unreleasedEntries(before), ['- (EN) a', '- (JA) b']);
  const after = addReleaseHeading(before, '2.0.3');
  assert.equal(after, '# Changelog\n\n## Unreleased\n\n## 2.0.3\n- (EN) a\n- (JA) b\n\n## 2.0.2\n- (EN) old\n');
  assert.deepEqual(unreleasedEntries(after), []);
  // CRLF files keep CRLF.
  assert.equal(addReleaseHeading(before.replace(/\n/g, '\r\n'), '2.0.3'), after.replace(/\n/g, '\r\n'));
});

test('npm version refuses an empty Unreleased or an existing version', () => {
  assert.throws(() => addReleaseHeading('## Unreleased\n\n## 2.0.2\n- x\n', '2.0.3'), /no entries/);
  assert.throws(() => addReleaseHeading('## Unreleased\n- y\n\n## 2.0.3\n- x\n', '2.0.3'), /already has/);
  assert.throws(() => unreleasedEntries('# Changelog\n'), /no "## Unreleased"/);
});
