'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createUploadData = require('../src/features/upload-data');
const { MSG } = require('../src/i18n/messages');

function deps(choice) {
  const calls = { created: [], warnings: [], infos: [] };
  const t = (key, vars) => MSG.en[key].replace(/\{(\w+)\}/g, (_, k) => vars[k]);
  const $ = {
    t,
    ensureCliReady: async () => true,
    pickInoFromWorkspace: async () => '/w/sketch/sketch.ino',
    getOutput: () => ({ appendLine() {}, append() {}, show() {} }),
    pathExists: async () => false,
    vscode: {
      Uri: { file: (p) => ({ fsPath: p }) },
      workspace: { fs: { createDirectory: async (uri) => { calls.created.push(uri.fsPath); } } },
      commands: { executeCommand: async () => { } },
      window: {
        showWarningMessage: async (msg, ...items) => { calls.warnings.push([msg, items]); return choice === 'create' ? items[0] : undefined; },
        showInformationMessage: (msg) => { calls.infos.push(msg); },
        showErrorMessage: () => { throw new Error('no error expected'); }
      }
    }
  };
  return { $, calls };
}

test('Upload Data without a data folder offers to create it', async () => {
  const { $, calls } = deps('create');
  await createUploadData($).commandUploadData();
  assert.match(calls.warnings[0][0], /There is no data folder in the sketch \(\/w\/sketch\/data\)/);
  assert.deepEqual(calls.warnings[0][1], ['Create data folder']);
  assert.deepEqual(calls.created, ['/w/sketch/data']);
  assert.match(calls.infos[0], /Created \/w\/sketch\/data/);
});

test('dismissing the prompt creates nothing', async () => {
  const { $, calls } = deps(undefined);
  await createUploadData($).commandUploadData();
  assert.deepEqual(calls.created, []);
  assert.deepEqual(calls.infos, []);
});
