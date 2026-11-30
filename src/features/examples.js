'use strict';
// Examples Browser: list, preview and copy examples from the board platform and libraries.
const path = require('path');
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: t, createCancellationError, detectSketchDirForStatus, ensureCliReady, ensureDir, ensureLocalBuildPath, getConfig, pathExists, pickInoFromWorkspace, readSketchYamlInfo, readTextFile, resolveCompileCommandsOutput, runCompileArgsViaGrpc, showError, trackChildCancellation
 * values: BUILD_DIR_NAME, STATE_FQBN, extContext, sketchTool, vscode
 */
module.exports = function createExamples($) {
  async function getLibrariesFromSketchYaml(sketchDir, profileName) {
    try {
      const tool = await $.sketchTool.getTool();
      const text = await $.readTextFile($.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml')));
      return tool.listSketchProfiles($.sketchTool.profileTemplate(text, profileName)).profiles.find(p => p.name === profileName)?.libraries.filter(l => l.kind === 'library').map(l => ({ name: l.name, version: l.version })) || [];
    } catch { return []; }
  }

  /**
   * Open a webview that lists Arduino examples from:
   * - Platform path detected via `compile --show-properties` (runtime.platform.path/build.board.platform.path)
   * - Libraries listed in sketch.yaml, mapped via compile_commands.json include paths
   * Provides filtering, grep, preview, and copy-to-project features.
   */
  async function commandOpenExamplesBrowser(ctx) {
    const panel = $.vscode.window.createWebviewPanel(
      'arduinoExamplesBrowser',
      'Arduino Examples',
      $.vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    try {
      const htmlUri = $.vscode.Uri.joinPath($.extContext.extensionUri, 'html', 'examples.html');
      let html = await $.readTextFile(htmlUri);
      panel.webview.html = html;
    } catch (e) {
      $.showError(e);
    }

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (!msg || !msg.type) return;
        switch (msg.type) {
          case 'requestExamples': {
            const examples = await collectExamplesForCurrentSketch(ctx && ctx.sketchDir ? String(ctx.sketchDir) : '');
            panel.webview.postMessage({ type: 'examples', items: examples });
            break;
          }
          case 'readFile': {
            const p = String(msg.path || '');
            if (!p) return;
            let text = '';
            try {
              text = await $.readTextFile($.vscode.Uri.file(p));
            } catch {
              text = '';
            }
            const siblings = await gatherExampleSiblingFiles(p);
            panel.webview.postMessage({ type: 'fileContent', path: p, content: text, siblings });
            break;
          }
          case 'grep': {
            const pattern = String(msg.pattern || '').trim();
            const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
            if (!pattern || files.length === 0) { panel.webview.postMessage({ type: 'grepResult', matches: [] }); return; }
            const re = makeGrepRegex(pattern);
            const matches = [];
            for (const f of files) {
              try {
                const text = await $.readTextFile($.vscode.Uri.file(f));
                if (re.test(text)) matches.push(f);
              } catch { }
            }
            panel.webview.postMessage({ type: 'grepResult', matches });
            break;
          }
          case 'copyToClipboard': {
            const text = typeof msg.content === 'string' ? msg.content : '';
            const clipPath = String(msg.path || '');
            try {
              await $.vscode.env.clipboard.writeText(text);
              panel.webview.postMessage({ type: 'clipboardCopied', path: clipPath });
              const baseLabel = clipPath ? clipPath.split(/[\\/]/).pop() || '' : '';
              const statusMsg = baseLabel ? 'Copied to clipboard: ' + baseLabel : 'Copied sketch to clipboard';
              $.vscode.window.setStatusBarMessage(statusMsg, 2000);
            } catch (err) {
              $.showError(err);
            }
            break;
          }
          case 'copyToProject': {
            const inoPath = String(msg.path || '');
            if (!inoPath) return;
            const dest = await copyExampleToProject(inoPath);
            if (dest) {
              await refreshAfterCopy();
              $.vscode.window.setStatusBarMessage($.t('examplesCopiedTo', { dest }), 2000);
              panel.webview.postMessage({ type: 'copied', dest });
            }
            break;
          }
        }
      } catch (e) { $.showError(e); }
    });
  }

  function makeGrepRegex(pattern) {
    // Simple: if pattern looks like /foo/i use as regex; else escape
    try {
      const m = String(pattern).match(/^\s*\/(.*)\/([a-z]*)\s*$/i);
      if (m) return new RegExp(m[1], m[2]);
    } catch { }
    const esc = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(esc, 'i');
  }

  async function collectExamplesForCurrentSketch(preferSketchDir = '') {
    let sketchDir = '';
    if (preferSketchDir) {
      sketchDir = preferSketchDir;
    } else {
      const picked = await $.pickInoFromWorkspace();
      if (!picked) return [];
      sketchDir = path.dirname(picked);
    }
    const list = [];
    // Platform examples via show-properties
    try {
      const props = await getShowProperties(sketchDir);
      const platformRoots = [];
      if (props['runtime.platform.path']) platformRoots.push(props['runtime.platform.path']);
      if (props['build.board.platform.path'] && props['build.board.platform.path'] !== props['runtime.platform.path']) {
        platformRoots.push(props['build.board.platform.path']);
      }
      for (const root of platformRoots) {
        const items = await scanExamplesUnderRoot(root, 'platform');
        for (const it of items) list.push(it);
      }
    } catch { }
    // Library examples via sketch.yaml libraries + compile_commands.json include paths
    try {
      const libRoots = await detectLibraryRootsFromCompileCommands(sketchDir);
      for (const r of libRoots) {
        const items = await scanExamplesUnderRoot(r, 'library');
        for (const it of items) list.push(it);
      }
    } catch { }
    // Dedup by absolute path
    const seen = new Set();
    return list.filter(it => { const k = it.path; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  async function getShowProperties(sketchDir) {
    if (!(await $.ensureCliReady())) return {};
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const args = [...baseArgs, 'compile'];
    const yamlInfo = await $.readSketchYamlInfo(sketchDir);
    if (yamlInfo && yamlInfo.profiles.length > 0) {
      const profile = yamlInfo.defaultProfile || yamlInfo.profiles[0];
      args.push('--profile', profile);
    } else {
      const fqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '');
      if (fqbn) args.push('--fqbn', fqbn);
    }
    args.push('--show-properties');
    if (cfg.localBuildPath) {
      const profileName = yamlInfo && yamlInfo.profiles.length > 0 ? (yamlInfo.defaultProfile || yamlInfo.profiles[0]) : '';
      const fqbn = yamlInfo && yamlInfo.profiles.length > 0 ? '' : ($.extContext?.workspaceState.get($.STATE_FQBN, '') || '');
      const buildDir = await $.ensureLocalBuildPath(sketchDir, profileName, fqbn);
      if (buildDir) {
        args.push('--build-path', buildDir);
      }
    }
    args.push(sketchDir);
    let out = '';
    const viaGrpc = await $.runCompileArgsViaGrpc(args);
    if (viaGrpc) out = viaGrpc.stdout; // non-zero exits are tolerated like the CLI path below
    if (!viaGrpc) await new Promise((resolve, reject) => {
      const child = cp.spawn(exe, args, { shell: false, cwd: sketchDir });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', d => { out += d.toString(); });
      child.stderr.on('data', () => { /* ignore */ });
      child.on('error', (err) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        reject(err);
      });
      child.on('close', code => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        code === 0 ? resolve() : resolve(); // tolerate non-zero
      });
    });
    const props = {};
    for (const line of String(out).split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i > 0) props[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return props;
  }

  async function scanExamplesUnderRoot(rootPath, kind) {
    const results = [];
    const root = String(rootPath || '').trim();
    if (!root) return results;
    const rootUri = $.vscode.Uri.file(root);
    const exists = await $.pathExists(rootUri);
    if (!exists) return results;
    // Find directories named 'examples'
    const exampleDirs = await findDirectoriesNamed(rootUri, 'examples', 4); // limit depth a bit
    for (const exUri of exampleDirs) {
      const parent = path.basename(path.dirname(exUri.fsPath));
      const inoFiles = await findFilesWithExtension(exUri, '.ino', 4);
      for (const f of inoFiles) {
        const rel = path.relative(exUri.fsPath, f.fsPath).replace(/\\/g, '/');
        results.push({
          kind,
          parent,
          relUnderExamples: rel,
          label: `${parent} : ${rel}`,
          path: f.fsPath
        });
      }
    }
    return results;
  }

  async function findDirectoriesNamed(baseUri, name, maxDepth = 5, depth = 0) {
    const out = [];
    try {
      if (depth > maxDepth) return out;
      const entries = await $.vscode.workspace.fs.readDirectory(baseUri);
      for (const [fname, ftype] of entries) {
        if (ftype === $.vscode.FileType.Directory) {
          const child = $.vscode.Uri.joinPath(baseUri, fname);
          if (fname.toLowerCase() === name.toLowerCase()) out.push(child);
          else {
            // Skip heavy dirs
            if (/^(tools|docs|test|tests|examples|build|out|dist|\.git|\.build)$/i.test(fname)) continue;
            const nested = await findDirectoriesNamed(child, name, maxDepth, depth + 1);
            for (const u of nested) out.push(u);
          }
        }
      }
    } catch { }
    return out;
  }

  async function findFilesWithExtension(baseUri, ext, maxDepth = 5, depth = 0) {
    const out = [];
    try {
      if (depth > maxDepth) return out;
      const entries = await $.vscode.workspace.fs.readDirectory(baseUri);
      for (const [fname, ftype] of entries) {
        const child = $.vscode.Uri.joinPath(baseUri, fname);
        if (ftype === $.vscode.FileType.File) {
          if (fname.toLowerCase().endsWith(ext.toLowerCase())) out.push(child);
        } else if (ftype === $.vscode.FileType.Directory) {
          if (fname === $.BUILD_DIR_NAME) continue;
          const nested = await findFilesWithExtension(child, ext, maxDepth, depth + 1);
          for (const u of nested) out.push(u);
        }
      }
    } catch { }
    return out;
  }

  async function detectLibraryRootsFromCompileCommands(sketchDir) {
    const roots = new Set();
    // Read libraries from sketch.yaml
    let libs = [];
    try {
      const info = await $.readSketchYamlInfo(sketchDir);
      const profile = info?.defaultProfile || (info?.profiles && info.profiles[0]) || '';
      if (profile) libs = await getLibrariesFromSketchYaml(sketchDir, profile);
    } catch { }
    const libNames = libs.map(x => String(x.name || '').trim()).filter(Boolean);
    if (libNames.length === 0) return Array.from(roots);
    const libNamesLower = libNames.map(name => name.toLowerCase());
    const outputInfo = $.resolveCompileCommandsOutput(sketchDir);
    const commandsUri = outputInfo.destUri;
    let entries = [];
    try {
      const raw = await $.readTextFile(commandsUri);
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) entries = parsed;
    } catch { entries = []; }

    const cleanToken = (token) => String(token || '').replace(/^"|"$/g, '');
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const baseDir = typeof entry.directory === 'string' && entry.directory ? entry.directory : sketchDir;
      let tokens = [];
      if (Array.isArray(entry.arguments)) {
        tokens = entry.arguments.map(cleanToken);
      } else if (typeof entry.command === 'string') {
        tokens = (entry.command.match(/(?:"[^"\r\n]*"|[^\s"\r\n]+)/g) || []).map(cleanToken);
      }
      if (tokens.length === 0) continue;
      for (let i = 0; i < tokens.length; i++) {
        let tok = tokens[i];
        if (!tok) continue;
        let includePath = '';
        if (tok === '-I' || tok === '-isystem') {
          includePath = tokens[i + 1] || '';
          i++;
        } else if (tok.startsWith('-I')) {
          includePath = tok.slice(2);
        } else if (tok.startsWith('-isystem')) {
          includePath = tok.slice(8);
        }
        if (!includePath) continue;
        includePath = cleanToken(includePath);
        if (!includePath) continue;
        let absolute = includePath;
        if (!path.isAbsolute(absolute)) {
          try { absolute = path.resolve(baseDir, absolute); } catch { absolute = includePath; }
        }
        const preferForwardSlash = absolute.includes('/') && !absolute.includes('\\');
        absolute = path.normalize(absolute).replace(/[\\/]+$/, '');
        if (!absolute) continue;
        const segments = absolute.split(/[\\/]+/);
        const segmentsLower = segments.map(s => s.toLowerCase());
        for (const nameLower of libNamesLower) {
          if (segmentsLower.includes(nameLower)) {
            let rootCandidate = absolute;
            const withoutSrcSuffix = absolute.replace(/([\\/]+src)+$/i, '');
            if (withoutSrcSuffix && withoutSrcSuffix !== absolute) {
              rootCandidate = withoutSrcSuffix;
            } else {
              const idxSrc = segmentsLower.lastIndexOf('src');
              if (idxSrc >= 0) {
                const joiner = preferForwardSlash ? '/' : path.sep;
                const trimmedSegments = segments.slice(0, idxSrc);
                const rebuilt = trimmedSegments.join(joiner);
                if (rebuilt) rootCandidate = rebuilt;
              }
            }
            const normalizedRoot = path.normalize(rootCandidate);
            if (normalizedRoot) roots.add(normalizedRoot);
          }
        }
      }
    }

    const verified = [];
    for (const r of roots) {
      try {
        const uri = $.vscode.Uri.file(r);
        if (await $.pathExists(uri)) verified.push(r);
      } catch { }
    }
    return verified;
  }

  async function copyExampleToProject(inoPath) {
    const folders = $.vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) { $.vscode.window.showWarningMessage($.t('noWorkspaceFolder')); return ''; }
    const projectRoot = folders[0].uri.fsPath;
    const examplesDest = path.join(projectRoot, 'examples');
    const srcDir = path.dirname(inoPath);
    const baseName = path.basename(srcDir);
    await $.ensureDir($.vscode.Uri.file(examplesDest));
    // Resolve unique folder name
    let destDir = path.join(examplesDest, baseName);
    let suffix = 1;
    while (await $.pathExists($.vscode.Uri.file(destDir))) {
      suffix++;
      destDir = path.join(examplesDest, `${baseName}_${suffix}`);
    }
    await copyDirectoryRecursive($.vscode.Uri.file(srcDir), $.vscode.Uri.file(destDir));
    // Rename primary .ino to match dest folder
    try {
      const files = await $.vscode.workspace.fs.readDirectory($.vscode.Uri.file(destDir));
      const ino = files.find(([n, t]) => t === $.vscode.FileType.File && /\.ino$/i.test(n));
      if (ino) {
        const oldPath = $.vscode.Uri.file(path.join(destDir, ino[0]));
        const newPath = $.vscode.Uri.file(path.join(destDir, path.basename(destDir) + '.ino'));
        try { await $.vscode.workspace.fs.rename(oldPath, newPath, { overwrite: false }); } catch { }
      }
    } catch { }
    // Also copy the sketch.yaml used by the current project into the copied example
    try {
      let sketchDir = await $.detectSketchDirForStatus();
      if (!sketchDir) {
        const inoPick = await $.pickInoFromWorkspace();
        if (inoPick) sketchDir = path.dirname(inoPick);
      }
      if (sketchDir) {
        const yamlSrc = $.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml'));
        if (await $.pathExists(yamlSrc)) {
          const yamlDstDefault = $.vscode.Uri.file(path.join(destDir, 'sketch.yaml'));
          if (!(await $.pathExists(yamlDstDefault))) {
            const data = await $.vscode.workspace.fs.readFile(yamlSrc);
            await $.vscode.workspace.fs.writeFile(yamlDstDefault, data);
          } else {
            const yamlDstAlt = $.vscode.Uri.file(path.join(destDir, 'sketch.project.yaml'));
            const data = await $.vscode.workspace.fs.readFile(yamlSrc);
            await $.vscode.workspace.fs.writeFile(yamlDstAlt, data);
          }
        }
      }
    } catch { }
    return destDir;
  }

  /**
   * Show the copied example in this extension's view and the Explorer. The view is
   * not file-watched, and the Explorer can miss changes on WSL `/mnt/<drive>` folders.
   */
  async function refreshAfterCopy() {
    for (const command of ['arduino-cli.refreshView', 'workbench.files.action.refreshFilesExplorer']) {
      try { await $.vscode.commands.executeCommand(command); } catch (_) { /* command unavailable */ }
    }
  }

  async function copyDirectoryRecursive(src, dst) {
    await $.ensureDir(dst);
    const entries = await $.vscode.workspace.fs.readDirectory(src);
    for (const [name, type] of entries) {
      const s = $.vscode.Uri.joinPath(src, name);
      const d = $.vscode.Uri.joinPath(dst, name);
      if (type === $.vscode.FileType.Directory) {
        await copyDirectoryRecursive(s, d);
      } else if (type === $.vscode.FileType.File) {
        const data = await $.vscode.workspace.fs.readFile(s);
        await $.vscode.workspace.fs.writeFile(d, data);
      }
    }
  }

  async function gatherExampleSiblingFiles(primaryPath) {
    const fullPath = String(primaryPath || '').trim();
    if (!fullPath) return [];
    const dir = path.dirname(fullPath);
    const primaryName = path.basename(fullPath);
    const items = [];
    try {
      const entries = await $.vscode.workspace.fs.readDirectory($.vscode.Uri.file(dir));
      for (const [name, type] of entries) {
        if (type !== $.vscode.FileType.File) continue;
        const full = path.join(dir, name);
        items.push({
          path: full,
          name,
          isIno: /\.ino$/i.test(name)
        });
      }
    } catch {
      // If we cannot read the directory, fall back to the primary file only.
    }
    if (!items.length || !items.some((it) => it.path === fullPath)) {
      items.unshift({
        path: fullPath,
        name: primaryName,
        isIno: /\.ino$/i.test(primaryName)
      });
    }
    items.sort((a, b) => {
      if (a.isIno && !b.isIno) return -1;
      if (!a.isIno && b.isIno) return 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    return items;
  }

  return {
    getLibrariesFromSketchYaml,
    commandOpenExamplesBrowser,
    makeGrepRegex,
    collectExamplesForCurrentSketch,
    getShowProperties,
    scanExamplesUnderRoot,
    findDirectoriesNamed,
    findFilesWithExtension,
    detectLibraryRootsFromCompileCommands,
    copyExampleToProject,
    refreshAfterCopy,
    copyDirectoryRecursive,
    gatherExampleSiblingFiles
  };
};
