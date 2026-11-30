'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createExamples = require('../src/features/examples');

test('copied examples refresh the extension view and the Explorer', async () => {
  const calls = [];
  const examples = createExamples({
    vscode: { commands: { executeCommand: async (cmd) => { calls.push(cmd); if (cmd === 'arduino-cli.refreshView') throw new Error('not registered'); } } }
  });
  await examples.refreshAfterCopy();
  assert.deepEqual(calls, ['arduino-cli.refreshView', 'workbench.files.action.refreshFilesExplorer']);
});
