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

/** In-memory workspace for copyExampleToProject. */
function fakeWorkspace(files) {
  const path = require('node:path');
  const store = new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]));
  const dirs = new Set(['/proj']);
  const uri = (p) => ({ fsPath: p });
  const exists = (p) => store.has(p) || dirs.has(p) || [...store.keys()].some(k => k.startsWith(`${p}/`));
  const vscode = {
    Uri: { file: uri, joinPath: (u, name) => uri(path.join(u.fsPath, name)) },
    FileType: { File: 1, Directory: 2 },
    workspace: {
      workspaceFolders: [{ uri: uri('/proj') }],
      fs: {
        readDirectory: async (u) => {
          const names = new Map();
          for (const k of [...store.keys(), ...dirs]) {
            if (!k.startsWith(`${u.fsPath}/`)) continue;
            const [first, ...rest] = k.slice(u.fsPath.length + 1).split('/');
            names.set(first, rest.length || dirs.has(k) ? 2 : 1);
          }
          return [...names];
        },
        readFile: async (u) => store.get(u.fsPath),
        writeFile: async (u, data) => { store.set(u.fsPath, Buffer.from(data)); },
        rename: async (a, b) => { if (a.fsPath === b.fsPath) return; store.set(b.fsPath, store.get(a.fsPath)); store.delete(a.fsPath); }
      }
    },
    window: { showWarningMessage() { } }
  };
  const picks = [];
  const examples = createExamples({
    vscode,
    t: (k) => k,
    ensureDir: async (u) => { dirs.add(u.fsPath); },
    pathExists: async (u) => exists(u.fsPath),
    detectSketchDirForStatus: async () => '/proj',
    pickInoFromWorkspace: async () => { picks.push(1); return '/proj/proj.ino'; }
  });
  return { examples, store, picks };
}

test('a copied example keeps its own sketch.yaml and no sketch.project.yaml is written', async () => {
  const { examples, store, picks } = fakeWorkspace({
    '/proj/sketch.yaml': 'project',
    '/lib/ex/Blink/Blink.ino': 'ino',
    '/lib/ex/Blink/sketch.yaml': 'example'
  });
  const dest = await examples.copyExampleToProject('/lib/ex/Blink/Blink.ino');
  assert.equal(dest, '/proj/examples/Blink');
  assert.equal(store.get('/proj/examples/Blink/sketch.yaml').toString(), 'example');
  assert.equal(store.has('/proj/examples/Blink/sketch.project.yaml'), false);
  assert.equal(picks.length, 0);
});

test('a copied example without sketch.yaml gets the project one', async () => {
  const { examples, store } = fakeWorkspace({
    '/proj/sketch.yaml': 'project',
    '/lib/ex/Blink/Blink.ino': 'ino'
  });
  await examples.copyExampleToProject('/lib/ex/Blink/Blink.ino');
  assert.equal(store.get('/proj/examples/Blink/sketch.yaml').toString(), 'project');
  assert.equal(store.get('/proj/examples/Blink/Blink.ino').toString(), 'ino');
});
