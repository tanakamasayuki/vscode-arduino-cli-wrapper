'use strict';
// Run `node --check` on every JavaScript source shipped with the extension.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const files = ['extension.js', 'sketch-tool-adapter.js', 'sketch-document.js'];
const walk = (dir) => {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel);
    else if (entry.name.endsWith('.js')) files.push(rel);
  }
};
walk('src');
for (const file of files) execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'inherit' });
console.log(`syntax ok: ${files.length} files`);
