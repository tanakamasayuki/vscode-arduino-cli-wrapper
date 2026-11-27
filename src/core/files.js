'use strict';
// Workspace and file helpers (read/write via vscode.workspace.fs, sketch discovery, build-dir filtering).
const path = require('path');
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: createCancellationError, normalizeIncludePath, t, trackChildCancellation
 * values: BUILD_DIR_NAME, vscode
 */
module.exports = function createFiles($) {
  function getPathSegments(fsPath) {
    if (!fsPath) return [];
    return path.normalize(String(fsPath)).split(/[\\/]+/).filter(Boolean);
  }

  function isHiddenDirectorySegment(segment) {
    return typeof segment === 'string' && segment.length > 1 && segment.startsWith('.');
  }

  function containsHiddenDirectory(fsPath) {
    const segments = getPathSegments(fsPath);
    if (segments.length === 0) return false;
    // Ignore the last segment assuming it is the filename
    segments.pop();
    return segments.some(isHiddenDirectorySegment);
  }

  function isPathInsideBuildDir(fsPath) {
    return getPathSegments(fsPath).includes($.BUILD_DIR_NAME);
  }

  function filterUrisOutsideBuild(uris) {
    if (!Array.isArray(uris)) return [];
    return uris.filter((uri) => {
      if (!uri) return false;
      const fsPath = typeof uri === 'string' ? uri : uri.fsPath;
      if (!fsPath) return false;
      return !isPathInsideBuildDir(fsPath) && !containsHiddenDirectory(fsPath);
    });
  }

  function getDocumentLines(document) {
    if (!document) return [];
    let text = '';
    try { text = document.getText(); } catch { text = ''; }
    if (!text) return [];
    return text.split(/\r?\n/);
  }

  // Get the base path used to test existence when the path contains globs.
  function getGlobBase(p) {
    if (!p) return '';
    const s = $.normalizeIncludePath(p);
    const idx = s.search(/[\*\?\[]/);
    const base = idx >= 0 ? s.slice(0, idx) : s;
    return base || '';
  }

  /**
   * Determine the relevant workspace folder based on the active editor
   * or a user pick when multiple workspace folders are present.
   */
  async function getRelevantWorkspaceFolder() {
    const folders = $.vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) {
      $.vscode.window.showErrorMessage($.t('workspaceNotOpen'));
      return undefined;
    }
    const active = $.vscode.window.activeTextEditor;
    if (active?.document?.uri) {
      const wf = $.vscode.workspace.getWorkspaceFolder(active.document.uri);
      if (wf) return wf;
    }
    if (folders.length === 1) return folders[0];
    const picked = await $.vscode.window.showQuickPick(
      folders.map(f => ({ label: f.name, description: f.uri.fsPath, id: f.index })),
      { placeHolder: $.t('selectWorkspace') }
    );
    if (!picked) return undefined;
    return folders.find(f => f.index === picked.id);
  }

  /**
   * Find .ino files under the chosen workspace folder.
   * Prioritize the active editor if it is an .ino.
   * If there are multiple .ino files, ask the user to pick one.
   */
  async function pickInoFromWorkspace() {
    const wf = await getRelevantWorkspaceFolder();
    if (!wf) return undefined;
    const ignore = '{node_modules,.git,build,out,dist,.vscode,.build}';
    let files = await $.vscode.workspace.findFiles(
      new $.vscode.RelativePattern(wf, '**/*.ino'),
      new $.vscode.RelativePattern(wf, `**/${ignore}/**`),
      200
    );

    if (!files || files.length === 0) {
      $.vscode.window.showWarningMessage($.t('noInoFound', { name: wf.name }));
      return undefined;
    }

    files = files.filter((u) => !containsHiddenDirectory(u.fsPath) && !isPathInsideBuildDir(u.fsPath));

    if (files.length === 0) {
      $.vscode.window.showWarningMessage($.t('noInoFound', { name: wf.name }));
      return undefined;
    }

    // Prefer the active .ino file if present
    const active = $.vscode.window.activeTextEditor?.document?.uri;
    const activeInList = active && files.find(f => f.fsPath === active.fsPath);
    if (activeInList) return active.fsPath;

    if (files.length === 1) return files[0].fsPath;

    const items = files.map(u => {
      const rel = path.relative(wf.uri.fsPath, u.fsPath) || path.basename(u.fsPath);
      return { label: rel, description: u.fsPath, value: u.fsPath };
    }).sort((a, b) => a.label.localeCompare(b.label));

    const pick = await $.vscode.window.showQuickPick(items, { placeHolder: $.t('pickIno') });
    return pick?.value;
  }

  /**
   * Test if a VS Code Uri exists.
   */
  async function pathExists(uri) {
    try { await $.vscode.workspace.fs.stat(uri); return true; } catch { return false; }
  }

  /**
   * Write UTF-8 text to a VS Code Uri.
   */
  async function writeTextFile(uri, text) {
    const enc = new TextEncoder();
    await $.vscode.workspace.fs.writeFile(uri, enc.encode(text));
  }

  /**
   * Read UTF-8 text from a VS Code Uri.
   */
  async function readTextFile(uri) {
    const dec = new TextDecoder();
    const data = await $.vscode.workspace.fs.readFile(uri);
    return dec.decode(data);
  }

  function workspaceRelativePath(fsPath) {
    try {
      const folders = $.vscode.workspace.workspaceFolders || [];
      for (const folder of folders) {
        if (!folder || !folder.uri) continue;
        const rel = path.relative(folder.uri.fsPath, fsPath);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          return `${folder.name}/${rel.split(path.sep).join('/')}`;
        }
      }
    } catch (_) { }
    return fsPath;
  }

  function isWorkspaceFile(fsPath) {
    if (!fsPath) return true;
    try {
      const normalized = path.normalize(fsPath);
      if (!path.isAbsolute(normalized)) {
        return true;
      }
      const folders = $.vscode.workspace.workspaceFolders || [];
      for (const folder of folders) {
        if (!folder || !folder.uri) continue;
        const rel = path.relative(folder.uri.fsPath, normalized);
        if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
          return true;
        }
      }
    } catch (_) { }
    return false;
  }

  async function runCommandCapture(executable, args, cwd) {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      try {
        const child = cp.spawn(executable, Array.isArray(args) ? args : [], { shell: false, cwd: cwd || undefined });
        const wasCancelled = $.trackChildCancellation(child);
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', (error) => {
          if (settled) return;
          settled = true;
          if (wasCancelled()) {
            resolve({ code: null, stdout, stderr, error: $.createCancellationError() });
            return;
          }
          resolve({ code: null, stdout, stderr, error });
        });
        child.on('close', (code) => {
          if (settled) return;
          settled = true;
          if (wasCancelled()) {
            resolve({ code: null, stdout, stderr, error: $.createCancellationError() });
            return;
          }
          resolve({ code, stdout, stderr, error: null });
        });
      } catch (error) {
        if (settled) return;
        settled = true;
        resolve({ code: null, stdout, stderr, error });
      }
    });
  }

  async function ensureDir(uri) {
    try { await $.vscode.workspace.fs.createDirectory(uri); } catch { }
  }

  async function getPrimaryInoUri(sketchDir) {
    const preferred = $.vscode.Uri.file(path.join(sketchDir, `${path.basename(sketchDir)}.ino`));
    if (await pathExists(preferred)) return preferred;
    try {
      const dirEntries = await $.vscode.workspace.fs.readDirectory($.vscode.Uri.file(sketchDir));
      for (const [name, type] of dirEntries) {
        if (type === $.vscode.FileType.File && name.toLowerCase().endsWith('.ino')) {
          return $.vscode.Uri.file(path.join(sketchDir, name));
        }
      }
    } catch { }
    return null;
  }

  return {
    getPathSegments,
    isHiddenDirectorySegment,
    containsHiddenDirectory,
    isPathInsideBuildDir,
    filterUrisOutsideBuild,
    getDocumentLines,
    getGlobBase,
    getRelevantWorkspaceFolder,
    pickInoFromWorkspace,
    pathExists,
    writeTextFile,
    readTextFile,
    workspaceRelativePath,
    isWorkspaceFile,
    runCommandCapture,
    ensureDir,
    getPrimaryInoUri
  };
};
