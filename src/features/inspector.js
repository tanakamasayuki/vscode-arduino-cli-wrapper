'use strict';
// Inspector: analyze build output (sections, map file, defines, libraries) in a webview.
const path = require('path');
const cp = require('child_process');
const { parsePartitionsCsvText } = require('./esp-tools');
const { parseMapEntries } = require('./inspector-map');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: appendExtraFlagsFromFile, commandSetFqbn, createCancellationError, ensureCliReady, ensureLocalBuildPath, ensureTimezoneDefines, findSketches, getConfig, getOutput, isWorkspaceFile, needsPwshCallOperator, parseBuildCheckJson, pathExists, pathExistsSafe, quoteArg, readSketchYamlInfo, readTextFile, rememberSelectedProfile, runCommandCapture, runCompileArgsViaGrpc, runWithNotificationProgress, showError, stripArgumentQuotes, t, trackChildCancellation, windowsDrivePathToWsl, workspaceRelativePath
 * values: ANSI, ARGUMENT_TOKEN_PATTERN, INLINE_PATH_FLAG_PREFIXES, PROGRESS_BUSY, PROGRESS_CANCELLED, SEPARATE_PATH_FLAGS, STATE_FQBN, _isJa, _isWslEnv, extContext, vscode
 */
module.exports = function createInspector($) {
  /**
   * Open the sketch inspector webview and provide memory/build analysis.
   * @param {{sketchDir?:string, profile?:string}|undefined} ctx
   */
  async function commandOpenInspector(ctx) {
    const panel = $.vscode.window.createWebviewPanel(
      'arduinoCliInspector',
      $.t('inspectorPanelTitle'),
      $.vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    const requestedSketchDir = ctx && typeof ctx.sketchDir === 'string' ? ctx.sketchDir : '';
    const requestedProfile = ctx && typeof ctx.profile === 'string' ? ctx.profile : '';
    if (requestedSketchDir && requestedProfile) {
      await $.rememberSelectedProfile(requestedSketchDir, requestedProfile);
    }
    const initialContext = {
      sketchDir: requestedSketchDir,
      profile: requestedProfile,
      autoRun: !!(requestedSketchDir && requestedProfile),
      clean: false
    };
    const state = {
      running: false,
      lastFiles: {}
    };
    let disposed = false;
    panel.onDidDispose(() => {
      disposed = true;
      state.running = false;
      state.lastFiles = {};
    });

    try {
      const htmlUri = $.vscode.Uri.joinPath($.extContext.extensionUri, 'html', 'inspector.html');
      const html = await $.readTextFile(htmlUri);
      panel.webview.html = html;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      panel.webview.html = `<html><body><h3>${$.t('inspectorPanelTitle')}</h3><pre>${escapeHtml(msg)}</pre></body></html>`;
      $.showError(err);
    }

    const sendInit = async () => {
      if (disposed) return;
      try {
        const sketches = await collectInspectorSketches(initialContext.sketchDir);
        panel.webview.postMessage({
          type: 'init',
          locale: $._isJa ? 'ja' : 'en',
          strings: buildInspectorStrings(),
          sketches,
          context: initialContext
        });
        if (initialContext.autoRun) initialContext.autoRun = false;
      } catch (err) {
        $.showError(err);
        panel.webview.postMessage({ type: 'initError', message: err && err.message ? err.message : String(err) });
      }
    };

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (disposed || !msg || typeof msg !== 'object') return;
      try {
        switch (msg.type) {
          case 'ready':
          case 'requestRefresh':
            await sendInit();
            break;
          case 'requestAnalysis': {
            if (state.running) {
              panel.webview.postMessage({ type: 'analysisDenied', reason: 'busy', message: $.t('inspectorRequestInProgress') });
              return;
            }
            const sketchDir = typeof msg.sketchDir === 'string' ? msg.sketchDir : '';
            if (!sketchDir) {
              panel.webview.postMessage({ type: 'analysisDenied', reason: 'noSketch', message: $.t('inspectorNoSelectionWarn') });
              return;
            }
            const profile = typeof msg.profile === 'string' ? msg.profile : '';
            const inoPath = typeof msg.inoPath === 'string' ? msg.inoPath : '';
            const clean = typeof msg.clean === 'boolean' ? msg.clean : false;
            const requestId = typeof msg.requestId === 'number' ? msg.requestId : Date.now();
            state.running = true;
            panel.webview.postMessage({ type: 'analysisStatus', status: 'start', requestId });
            try {
              const progressTitle = $.t('inspectorProgressTitle');
              const sketchLabel = $.workspaceRelativePath(sketchDir) || sketchDir;
              const progressMessage = profile
                ? $.t('inspectorProgressMessageProfile', { sketch: sketchLabel, profile })
                : $.t('inspectorProgressMessage', { sketch: sketchLabel });
              const outcome = await $.runWithNotificationProgress({
                location: $.vscode.ProgressLocation.Notification,
                title: progressTitle
              }, async (progress) => {
                if (progressMessage) {
                  progress.report({ message: progressMessage });
                }
                return await runInspectorAnalysis({ sketchDir, profile, inoPath, clean });
              });
              if (outcome === $.PROGRESS_BUSY) {
                panel.webview.postMessage({
                  type: 'analysisResult',
                  requestId,
                  success: false,
                  message: $.t('progressBusyWarn')
                });
                return;
              }
              if (outcome === $.PROGRESS_CANCELLED) {
                panel.webview.postMessage({
                  type: 'analysisResult',
                  requestId,
                  success: false,
                  message: $.t('progressCancelledMessage')
                });
                return;
              }
              const result = outcome || {};
              state.lastFiles = result.filesMeta || {};
              panel.webview.postMessage({ type: 'analysisResult', requestId, ...result.payload });
            } catch (err) {
              panel.webview.postMessage({
                type: 'analysisResult',
                requestId,
                success: false,
                message: err && err.message ? err.message : String(err)
              });
            } finally {
              state.running = false;
            }
            break;
          }
          case 'requestFile': {
            const key = typeof msg.key === 'string' ? msg.key : '';
            if (!key) return;
            const info = state.lastFiles[key];
            if (!info || !info.path) {
              panel.webview.postMessage({ type: 'fileContent', key, error: $.t('inspectorFileLoadError', { name: key }) });
              return;
            }
            try {
              const content = await $.readTextFile($.vscode.Uri.file(info.path));
              const payload = {
                type: 'fileContent',
                key,
                content,
                path: info.path,
                size: info.size || content.length
              };
              if (key === 'partitions') {
                payload.partitions = parsePartitionsCsvText(content);
              }
              panel.webview.postMessage(payload);
            } catch (err) {
              const detail = err && err.message ? err.message : String(err);
              panel.webview.postMessage({ type: 'fileContent', key, error: `${$.t('inspectorFileLoadError', { name: key })} ${detail}`.trim() });
            }
            break;
          }
          case 'openFile': {
            const key = typeof msg.key === 'string' ? msg.key : '';
            let target = '';
            if (key && state.lastFiles[key] && state.lastFiles[key].path) {
              target = state.lastFiles[key].path;
            } else if (typeof msg.path === 'string') {
              target = msg.path;
            }
            const lineValue = typeof msg.line === 'number' ? msg.line : (typeof msg.line === 'string' ? Number(msg.line) : NaN);
            const columnValue = typeof msg.column === 'number' ? msg.column : (typeof msg.column === 'string' ? Number(msg.column) : NaN);
            if (!target) return;
            try {
              const doc = await $.vscode.workspace.openTextDocument($.vscode.Uri.file(target));
              const hasLine = Number.isFinite(lineValue) && lineValue > 0;
              const hasColumn = Number.isFinite(columnValue) && columnValue > 0;
              let selection;
              if (hasLine) {
                const lineIndex = Math.max(0, Math.floor(lineValue - 1));
                const columnIndex = hasColumn ? Math.max(0, Math.floor(columnValue - 1)) : 0;
                const position = new $.vscode.Position(lineIndex, columnIndex);
                selection = new $.vscode.Range(position, position);
              }
              const editor = await $.vscode.window.showTextDocument(doc, selection ? { preview: false, selection } : { preview: false });
              if (selection) {
                editor.revealRange(selection, $.vscode.TextEditorRevealType.InCenter);
              }
            } catch (err) {
              $.showError(err);
            }
            break;
          }
          case 'copyText': {
            const text = typeof msg.text === 'string' ? msg.text : '';
            const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
            if (!text) {
              if (requestId) {
                panel.webview.postMessage({ type: 'copyResult', requestId, success: false, message: 'No text to copy.' });
              }
              return;
            }
            try {
              await $.vscode.env.clipboard.writeText(text);
              if (requestId) {
                panel.webview.postMessage({ type: 'copyResult', requestId, success: true });
              }
            } catch (err) {
              const detail = err && err.message ? err.message : String(err);
              if (requestId) {
                panel.webview.postMessage({ type: 'copyResult', requestId, success: false, message: detail });
              }
            }
            break;
          }
        }
      } catch (err) {
        $.showError(err);
      }
    });
  }

  /** Build localized UI strings for the inspector webview. */
  function buildInspectorStrings() {
    const keys = ['open',
      'inspectorPanelTitle',
      'inspectorSelectSketch',
      'inspectorSelectProfile',
      'inspectorProfileNone',
      'inspectorRunButton',
      'inspectorCleanOptionLabel',
      'inspectorStatusIdle',
      'inspectorStatusNoSketch',
      'inspectorStatusPreparing',
      'inspectorStatusRunning',
      'inspectorAnalysisSuccess',
      'inspectorAnalysisFailed',
      'inspectorTabSummary',
      'inspectorTabDiagnostics',
      'inspectorTabMap',
      'inspectorTabSections',
      'inspectorTabSymbols',
      'inspectorTabLibraries',
      'inspectorTabBuildProps',
      'inspectorTabPartitions',
      'inspectorTabSdkconfig',
      'inspectorTabRawJson',
      'inspectorTabDefines',
      'inspectorSummaryBuildPath',
      'inspectorSummarySketch',
      'inspectorSummaryProfile',
      'inspectorSummaryWarnings',
      'inspectorSummaryErrors',
      'inspectorSummaryFlash',
      'inspectorSummaryData',
      'inspectorSummaryUnknown',
      'inspectorTableNoData',
      'inspectorDiagnosticsHeaderSeverity',
      'inspectorDiagnosticsHeaderMessage',
      'inspectorDiagnosticsHeaderLocation',
      'inspectorMapHeaderSymbol',
      'inspectorMapHeaderSize',
      'inspectorMapHeaderObject',
      'inspectorMapHeaderSection',
      'inspectorSectionsHeaderName',
      'inspectorSectionsHeaderUsed',
      'inspectorSectionsHeaderMax',
      'inspectorLibrariesHeaderName',
      'inspectorLibrariesHeaderVersion',
      'inspectorLibrariesHeaderLocation',
      'inspectorBuildPropsHeaderKey',
      'inspectorBuildPropsHeaderValue',
      'inspectorFileLoadError',
      'inspectorRequestInProgress',
      'inspectorNoSelectionWarn',
      'inspectorMapMissing',
      'inspectorMapParseFailed',
      'inspectorMapNoSymbols',
      'inspectorOpenInEditor',
      'inspectorDefinesNoData',
      'inspectorDefinesCopy',
      'inspectorDefinesCommand',
      'inspectorDefinesSource',
      'inspectorDefinesError',
      'inspectorDefinesCount',
      'inspectorCopySuccess'
    ];
    const result = {};
    for (const key of keys) {
      result[key] = $.t(key);
    }
    return result;
  }

  async function collectInspectorSketches(preferSketchDir = '') {
    const sketches = await $.findSketches();
    const preferNormalized = preferSketchDir ? path.normalize(preferSketchDir) : '';
    const items = [];
    for (const sketch of sketches) {
      const dir = sketch.dir;
      if (!dir) continue;
      const dirUri = $.vscode.Uri.file(dir);
      const inos = [];
      try {
        const entries = await $.vscode.workspace.fs.readDirectory(dirUri);
        for (const [name, kind] of entries) {
          if (kind === $.vscode.FileType.File && name.toLowerCase().endsWith('.ino')) {
            inos.push({ path: path.join(dir, name), name });
          }
        }
      } catch (_) { }
      if (inos.length === 0) continue;
      const yamlInfo = await $.readSketchYamlInfo(dir);
      const profiles = yamlInfo && Array.isArray(yamlInfo.profiles)
        ? yamlInfo.profiles.filter(Boolean).map(String)
        : [];
      const defaultProfile = yamlInfo && typeof yamlInfo.defaultProfile === 'string' ? yamlInfo.defaultProfile : '';
      items.push({
        sketchDir: dir,
        label: sketch.name || path.basename(dir),
        relative: $.workspaceRelativePath(dir),
        inos,
        defaultIno: inos[0]?.path || '',
        profiles,
        defaultProfile,
        preferred: preferNormalized && path.normalize(dir) === preferNormalized
      });
    }
    items.sort((a, b) => {
      if (a.preferred && !b.preferred) return -1;
      if (!a.preferred && b.preferred) return 1;
      return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
    });
    return items;
  }

  function flushInspectorCliOutput(channel, stdout, stderr) {
    if (!channel) return;
    const trimmedStdout = typeof stdout === 'string' ? stdout.trim() : '';
    const trimmedStderr = typeof stderr === 'string' ? stderr.trim() : '';
    if (!trimmedStdout && !trimmedStderr) return;
    channel.appendLine(`${$.ANSI.dim}[inspector] --- arduino-cli output ---${$.ANSI.reset}`);
    if (trimmedStdout) {
      channel.appendLine(`${$.ANSI.dim}[inspector] [stdout]${$.ANSI.reset}`);
      channel.append(stdout);
      if (!stdout.endsWith('\n')) {
        channel.appendLine('');
      }
    }
    if (trimmedStderr) {
      channel.appendLine(`${$.ANSI.dim}[inspector] [stderr]${$.ANSI.reset}`);
      channel.append(stderr);
      if (!stderr.endsWith('\n')) {
        channel.appendLine('');
      }
    }
  }

  async function runInspectorAnalysis({ sketchDir, profile, inoPath, clean }) {
    if (!(await $.ensureCliReady())) {
      throw new Error($.t('cliCheckFail', {}));
    }
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra.slice() : [];
    const cleanCompile = !!clean;
    const args = ['compile', '--warnings=all', '--json'];
    if (cleanCompile) {
      args.push('--clean');
    }
    let usedProfile = '';
    let usedFqbn = '';
    if (profile) {
      args.push('--profile', profile);
      usedProfile = profile;
    } else {
      let fqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
      if (!fqbn) {
        const set = await $.commandSetFqbn(true);
        if (!set) throw new Error($.t('setFqbnUnsetWarn'));
        fqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
        if (!fqbn) throw new Error($.t('setFqbnUnsetWarn'));
      }
      args.push('--fqbn', fqbn);
      usedFqbn = fqbn;
    }
    let localBuildPath = '';
    if (cfg.localBuildPath) {
      try {
        localBuildPath = await $.ensureLocalBuildPath(sketchDir, usedProfile, usedFqbn);
      } catch (_) {
        localBuildPath = '';
      }
    }
    if (localBuildPath) {
      const applyBuildPathOverride = (list) => {
        if (!Array.isArray(list)) return false;
        for (let i = 0; i < list.length; i += 1) {
          const value = list[i];
          if (value === '--build-path') {
            if (i + 1 < list.length) {
              list[i + 1] = localBuildPath;
            } else {
              list.push(localBuildPath);
            }
            return true;
          }
          if (typeof value === 'string' && value.startsWith('--build-path=')) {
            list[i] = `--build-path=${localBuildPath}`;
            return true;
          }
        }
        return false;
      };
      let applied = applyBuildPathOverride(baseArgs);
      if (!applied) {
        applied = applyBuildPathOverride(args);
      }
      if (!applied) {
        args.push('--build-path', localBuildPath);
      }
    }
    args.push(sketchDir);
    const channel = $.getOutput();
    channel.show();
    await $.appendExtraFlagsFromFile(args, baseArgs, sketchDir, channel, exe);
    await $.ensureTimezoneDefines(args, baseArgs, sketchDir, cfg, exe);
    const finalArgs = [...baseArgs, ...args];
    const displayExe = $.needsPwshCallOperator() ? `& ${$.quoteArg(exe)}` : $.quoteArg(exe);
    channel.appendLine(`${$.ANSI.cyan}[inspector] $ ${displayExe} ${finalArgs.map($.quoteArg).join(' ')}${$.ANSI.reset}`);
    channel.appendLine(`${$.ANSI.dim}[inspector] (cwd: ${sketchDir})${$.ANSI.reset}`);
    let stdout = '';
    let stderr = '';
    let outputFlushed = false;
    const viaGrpc = await $.runCompileArgsViaGrpc(finalArgs);
    if (viaGrpc) {
      stdout = viaGrpc.stdout;
      stderr = viaGrpc.stderr;
    }
    const code = viaGrpc ? viaGrpc.code : await new Promise((resolve, reject) => {
      const child = cp.spawn(exe, finalArgs, { cwd: sketchDir, shell: false });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      child.on('error', (err) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        reject(err);
      });
      child.on('close', (code) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        resolve(code);
      });
    });
    if (code !== 0) {
      flushInspectorCliOutput(channel, stdout, stderr);
      outputFlushed = true;
    }
    const parsed = $.parseBuildCheckJson(stdout);
    if (!parsed.data) {
      if (!outputFlushed) {
        flushInspectorCliOutput(channel, stdout, stderr);
        outputFlushed = true;
      }
      const fallback = stderr && stderr.trim() ? stderr.trim() : (stdout && stdout.trim() ? stdout.trim() : '');
      const detail = parsed.error || fallback || `exit ${code}`;
      throw new Error($.t('inspectorAnalysisFailed', { msg: detail }));
    }
    const data = parsed.data;
    if (!data.success && !outputFlushed) {
      flushInspectorCliOutput(channel, stdout, stderr);
      outputFlushed = true;
    }
    const builder = data && typeof data === 'object' ? data.builder_result || {} : {};
    const buildPath = typeof builder.build_path === 'string' ? builder.build_path : '';
    const diagnostics = Array.isArray(builder.diagnostics) ? builder.diagnostics : [];
    const diagRecords = diagnostics.map(formatInspectorDiagnostic);
    const visibleDiagnostics = diagRecords.filter((d) => d.severity !== 'WARNING' || $.isWorkspaceFile(d.file));
    const warnings = visibleDiagnostics.filter((d) => d.severity === 'WARNING').length;
    const errors = visibleDiagnostics.filter(d => d.severity === 'ERROR').length;
    const sections = Array.isArray(builder.executable_sections_size)
      ? builder.executable_sections_size.map(cleanSectionSize)
      : [];
    const mapInfo = await analyzeInspectorMap(buildPath, sketchDir);
    const libraries = Array.isArray(builder.used_libraries)
      ? builder.used_libraries.map(formatInspectorLibrary)
      : [];
    const buildProps = Array.isArray(builder.build_properties)
      ? builder.build_properties.map(formatBuildProp).filter(Boolean)
      : [];
    const filesMeta = await gatherInspectorFiles(buildPath, mapInfo.mapPath);
    const payload = {
      success: !!data.success,
      message: data.success ? $.t('inspectorAnalysisSuccess') : $.t('inspectorAnalysisFailed', { msg: stderr.trim() || `exit ${code}` }),
      summary: {
        sketchDir,
        inoPath,
        profile,
        usedProfile,
        usedFqbn,
        buildPath,
        clean: cleanCompile,
        warnings,
        errors,
        exitCode: code,
        relativeSketch: $.workspaceRelativePath(sketchDir)
      },
      diagnostics: visibleDiagnostics,
      sections,
      map: mapInfo.payload,
      libraries,
      buildProps,
      compilerOut: typeof data.compiler_out === 'string' ? data.compiler_out : '',
      compilerErr: typeof data.compiler_err === 'string' ? data.compiler_err : '',
      rawJson: JSON.stringify(data, null, 2),
      files: filesMeta.public
    };
    if (buildPath) {
      try {
        payload.defines = await collectInspectorDefines({ buildPath });
      } catch (err) {
        payload.defines = {
          success: false,
          error: err && err.message ? err.message : String(err || 'unknown')
        };
      }
    } else {
      payload.defines = {
        success: false,
        error: 'build path unavailable'
      };
    }
    return { payload, filesMeta: filesMeta.private };
  }

  async function collectInspectorDefines({ buildPath }) {
    const result = { success: false, macros: '', command: '', source: '', error: '', language: '', stderr: '' };
    if (!buildPath) {
      result.error = 'build path unavailable';
      return result;
    }
    const commandsUri = $.vscode.Uri.file(path.join(buildPath, 'compile_commands.json'));
    if (!(await $.pathExists(commandsUri))) {
      result.error = 'compile_commands.json not found';
      return result;
    }
    let entries;
    try {
      const raw = await $.readTextFile(commandsUri);
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        result.error = 'compile_commands.json has unexpected format';
        return result;
      }
      entries = parsed;
    } catch (err) {
      result.error = err && err.message ? err.message : String(err || 'unknown');
      return result;
    }
    const commandInfo = pickInoCompileCommand(entries);
    if (!commandInfo) {
      result.error = 'ino compile command not found';
      return result;
    }
    const prepared = await prepareDefineCommand(commandInfo, buildPath);
    if (!prepared.success) {
      result.error = prepared.error || 'Unable to prepare define command';
      return result;
    }
    result.command = prepared.display;
    result.source = prepared.sourceDisplay || commandInfo.sourcePath;
    result.language = prepared.language;
    const execResult = await $.runCommandCapture(prepared.executable, prepared.args, prepared.cwd);
    if (execResult.error) {
      result.stderr = execResult.stderr || '';
      result.error = execResult.error && execResult.error.message ? execResult.error.message : String(execResult.error || 'unknown');
      return result;
    }
    if (typeof execResult.code === 'number' && execResult.code !== 0) {
      const stderrText = execResult.stderr ? execResult.stderr.trim() : '';
      result.stderr = execResult.stderr || '';
      result.error = stderrText || `exit ${execResult.code}`;
      return result;
    }
    result.success = true;
    result.macros = execResult.stdout || '';
    result.stderr = execResult.stderr || '';
    return result;
  }

  function pickInoCompileCommand(entries) {
    if (!Array.isArray(entries)) return null;
    let fallback = null;
    for (const entry of entries) {
      const tokens = extractCompileCommandTokens(entry);
      if (tokens.length < 2) continue;
      const sourceInfo = findSourceIndexInTokens(tokens);
      if (!sourceInfo) continue;
      const record = {
        tokens,
        sourceIndex: sourceInfo.index,
        sourcePath: sourceInfo.path,
        directory: typeof entry?.directory === 'string' ? entry.directory : '',
        executable: tokens[0]
      };
      const lower = sourceInfo.path.toLowerCase();
      if (lower.endsWith('.ino') || lower.endsWith('.ino.cpp')) return record;
      if (!fallback && (lower.endsWith('.cpp') || lower.endsWith('.cxx') || lower.endsWith('.cc'))) {
        fallback = record;
      }
    }
    return fallback;
  }

  function extractCompileCommandTokens(entry) {
    if (!entry || typeof entry !== 'object') return [];
    if (Array.isArray(entry.arguments) && entry.arguments.length > 0) {
      return entry.arguments.map((tok) => (typeof tok === 'string' ? $.stripArgumentQuotes(tok) : String(tok ?? '')));
    }
    if (typeof entry.command === 'string' && entry.command.trim()) {
      const matches = entry.command.match($.ARGUMENT_TOKEN_PATTERN);
      if (matches) return matches.map($.stripArgumentQuotes);
    }
    return [];
  }

  function findSourceIndexInTokens(tokens) {
    if (!Array.isArray(tokens) || tokens.length < 2) return null;
    for (let i = tokens.length - 1; i >= 1; i -= 1) {
      const token = tokens[i];
      if (!token) continue;
      if (token.startsWith('-') || token.startsWith('@')) continue;
      const lower = token.toLowerCase();
      if (lower.endsWith('.ino') || lower.endsWith('.ino.cpp') || lower.endsWith('.cpp') || lower.endsWith('.cxx') || lower.endsWith('.cc') || (lower.endsWith('.c') && !lower.endsWith('.cpp'))) {
        return { index: i, path: token };
      }
    }
    return null;
  }

  async function prepareDefineCommand(commandInfo, buildPath) {
    const tokens = Array.isArray(commandInfo?.tokens) ? commandInfo.tokens.slice() : [];
    if (tokens.length < 2 || typeof commandInfo.sourceIndex !== 'number' || commandInfo.sourceIndex <= 0 || commandInfo.sourceIndex >= tokens.length) {
      return { success: false, error: 'Invalid compile command tokens' };
    }
    const sourcePath = commandInfo.sourcePath;
    const executableOriginal = tokens[0];
    const language = detectCommandLanguage(sourcePath, executableOriginal);
    const sanitized = [];
    const dropFlags = new Set(['-c', '-mmd', '-md', '-mg', '-mp']);
    const dropAndConsumeNext = new Set(['-mf', '-mt', '-mq', '-o', '-x']);
    const dropInlinePrefixes = ['-mf', '-mt', '-mq'];
    const dropStandalone = new Set(['-dm', '-e']);
    let skipNext = false;
    for (let i = 1; i < tokens.length; i += 1) {
      if (i === commandInfo.sourceIndex) continue;
      if (skipNext) {
        skipNext = false;
        continue;
      }
      let token = tokens[i];
      if (typeof token !== 'string') token = String(token ?? '');
      if (!token) continue;
      const lower = token.toLowerCase();
      if (dropFlags.has(lower) || dropStandalone.has(lower)) continue;
      if (dropAndConsumeNext.has(lower)) {
        skipNext = true;
        continue;
      }
      let shouldSkip = false;
      for (const prefix of dropInlinePrefixes) {
        if (lower.startsWith(prefix) && lower.length > prefix.length) {
          shouldSkip = true;
          break;
        }
      }
      if (shouldSkip) continue;
      const normalized = normalizeTokenForEnvironment(token, sanitized.length ? sanitized[sanitized.length - 1] : null);
      sanitized.push(normalized);
    }
    const sourceArg = normalizeTokenForEnvironment(sourcePath, sanitized.length ? sanitized[sanitized.length - 1] : null);
    sanitized.push(sourceArg);
    const finalArgs = ['-dM', '-E', '-x', language, ...sanitized];
    const executable = await resolveExecutableForDefine(executableOriginal);
    if (!executable) {
      return { success: false, error: 'Compiler executable not found' };
    }
    const cwd = await resolveWorkingDirectoryForDefine(commandInfo.directory, buildPath);
    const displayCommand = `${$.quoteArg(executable)} ${finalArgs.map($.quoteArg).join(' ')}`.trim();
    return {
      success: true,
      executable,
      args: finalArgs,
      cwd,
      display: displayCommand,
      language,
      sourceDisplay: sourcePath
    };
  }

  function detectCommandLanguage(sourcePath, executablePath) {
    const lowerSource = typeof sourcePath === 'string' ? sourcePath.toLowerCase() : '';
    if (lowerSource.endsWith('.ino') || lowerSource.endsWith('.ino.cpp') || lowerSource.endsWith('.cpp') || lowerSource.endsWith('.cxx') || lowerSource.endsWith('.cc')) {
      return 'c++';
    }
    if (lowerSource.endsWith('.c')) {
      return 'c';
    }
    const execLower = typeof executablePath === 'string' ? executablePath.toLowerCase() : '';
    if (execLower.includes('g++') || execLower.includes('clang++')) return 'c++';
    return 'c';
  }

  async function resolveExecutableForDefine(originalPath) {
    if (typeof originalPath !== 'string' || !originalPath) return '';
    let candidate = originalPath;
    if ($._isWslEnv && /^[A-Za-z]:[\\/]/.test(candidate)) {
      let converted = $.windowsDrivePathToWsl(candidate);
      if (converted && await $.pathExistsSafe(converted)) {
        candidate = converted;
      } else if (converted && !converted.toLowerCase().endsWith('.exe') && await $.pathExistsSafe(`${converted}.exe`)) {
        candidate = `${converted}.exe`;
      } else if (converted) {
        candidate = converted;
      }
    }
    return candidate;
  }

  async function resolveWorkingDirectoryForDefine(directory, buildPath) {
    const primary = typeof directory === 'string' && directory ? directory : (buildPath || '');
    if (!primary) return undefined;
    const converted = $._isWslEnv ? $.windowsDrivePathToWsl(primary) : primary;
    if (!converted) return undefined;
    if (await $.pathExistsSafe(converted)) return converted;
    return undefined;
  }

  function normalizeTokenForEnvironment(token, previousToken) {
    if (!$._isWslEnv || typeof token !== 'string') return token;
    const winPathPattern = /^[A-Za-z]:[\\/]/;
    const lower = token.toLowerCase();
    if (winPathPattern.test(token)) {
      return $.windowsDrivePathToWsl(token);
    }
    if (token.startsWith('@')) {
      const target = token.slice(1);
      if (winPathPattern.test(target)) {
        return `@${$.windowsDrivePathToWsl(target)}`;
      }
    }
    for (const prefix of $.INLINE_PATH_FLAG_PREFIXES) {
      if (lower.startsWith(prefix) && token.length > prefix.length) {
        const suffix = token.slice(prefix.length);
        if (winPathPattern.test(suffix)) {
          const converted = $.windowsDrivePathToWsl(suffix);
          return token.slice(0, prefix.length) + converted;
        }
      }
    }
    if (previousToken) {
      const prevLower = String(previousToken).toLowerCase();
      if ($.SEPARATE_PATH_FLAGS.has(prevLower) && winPathPattern.test(token)) {
        return $.windowsDrivePathToWsl(token);
      }
    }
    const eqIndex = token.indexOf('=');
    if (eqIndex > 0) {
      const value = token.slice(eqIndex + 1);
      if (winPathPattern.test(value)) {
        const convertedValue = $.windowsDrivePathToWsl(value);
        return `${token.slice(0, eqIndex + 1)}${convertedValue}`;
      }
    }
    return token;
  }

  function formatInspectorDiagnostic(diag) {
    let severity = String(diag?.severity || '').trim().toUpperCase();
    if (severity.includes('ERROR') || severity.includes('FATAL')) severity = 'ERROR';
    else if (severity.includes('WARN')) severity = 'WARNING';
    else if (severity.includes('NOTE')) severity = 'NOTE';
    const message = String(diag?.message || '').trim();
    const location = diag?.location || {};
    const file = typeof location.file === 'string'
      ? location.file
      : (typeof diag?.file === 'string' ? diag.file : '');
    const line = typeof location.line === 'number'
      ? location.line
      : (typeof diag?.line === 'number' ? diag.line : undefined);
    const column = typeof location.column === 'number'
      ? location.column
      : (typeof diag?.column === 'number' ? diag.column : undefined);
    return {
      severity,
      message,
      file,
      relative: file ? $.workspaceRelativePath(file) : '',
      line,
      column
    };
  }

  function formatInspectorLibrary(lib) {
    return {
      name: String(lib?.name || ''),
      version: String(lib?.version || ''),
      location: String(lib?.location || ''),
      sourceDir: String(lib?.source_dir || ''),
      installDir: String(lib?.install_dir || '')
    };
  }

  function formatBuildProp(entry) {
    const text = String(entry || '');
    const idx = text.indexOf('=');
    if (idx <= 0) return null;
    const key = text.slice(0, idx).trim();
    const value = text.slice(idx + 1).trim();
    if (!key) return null;
    return { key, value };
  }

  function cleanSectionSize(entry) {
    return {
      name: String(entry?.name || ''),
      size: Number(entry?.size || 0),
      max: Number(entry?.max_size || 0)
    };
  }

  async function gatherInspectorFiles(buildPath, mapPath) {
    const privateMap = {};
    const publicMap = {};
    if (buildPath) {
      const targets = [
        { key: 'partitions', name: 'partitions.csv' },
        { key: 'sdkconfig', name: 'sdkconfig' }
      ];
      for (const target of targets) {
        const full = path.join(buildPath, target.name);
        try {
          const uri = $.vscode.Uri.file(full);
          const stat = await $.vscode.workspace.fs.stat(uri);
          privateMap[target.key] = { path: full, size: stat.size || 0 };
          publicMap[target.key] = { path: full, size: stat.size || 0 };
        } catch (_) { }
      }
    }
    if (mapPath) {
      try {
        const stat = await $.vscode.workspace.fs.stat($.vscode.Uri.file(mapPath));
        privateMap.map = { path: mapPath, size: stat.size || 0 };
        publicMap.map = { path: mapPath, size: stat.size || 0 };
      } catch (_) { }
    }
    return { private: privateMap, public: publicMap };
  }

  async function analyzeInspectorMap(buildPath, sketchDir) {
    const warnings = [];
    if (!buildPath) {
      warnings.push($.t('inspectorMapMissing'));
      return { mapPath: '', payload: { sections: [], topSymbols: [], topObjects: [], warnings } };
    }
    let mapPath = '';
    try {
      const entries = await $.vscode.workspace.fs.readDirectory($.vscode.Uri.file(buildPath));
      for (const [name, kind] of entries) {
        if (kind === $.vscode.FileType.File && name.toLowerCase().endsWith('.map')) {
          mapPath = path.join(buildPath, name);
          break;
        }
      }
    } catch (_) { }
    if (!mapPath) {
      warnings.push($.t('inspectorMapMissing'));
      return { mapPath: '', payload: { sections: [], topSymbols: [], topObjects: [], warnings } };
    }
    let text = '';
    try {
      text = await $.readTextFile($.vscode.Uri.file(mapPath));
    } catch (err) {
      warnings.push($.t('inspectorMapParseFailed', { msg: err && err.message ? err.message : String(err) }));
      return { mapPath, payload: { sections: [], topSymbols: [], topObjects: [], warnings } };
    }
    const entries = parseMapEntries(text);
    if (!entries.length) {
      warnings.push($.t('inspectorMapNoSymbols'));
      return { mapPath, payload: { sections: [], topSymbols: [], topObjects: [], warnings } };
    }
    const bySection = new Map();
    const byObject = new Map();
    for (const entry of entries) {
      const sec = bySection.get(entry.root) || { name: entry.root, size: 0, count: 0 };
      sec.size += entry.size;
      sec.count += 1;
      bySection.set(entry.root, sec);
      const objKey = entry.objectFile;
      const obj = byObject.get(objKey) || { objectFile: objKey, size: 0, count: 0 };
      obj.size += entry.size;
      obj.count += 1;
      byObject.set(objKey, obj);
    }
    const sections = Array.from(bySection.values()).sort((a, b) => b.size - a.size);
    const topSymbols = entries
      .slice()
      .sort((a, b) => b.size - a.size)
      .slice(0, 50)
      .map((entry) => ({
        symbol: entry.symbol,
        section: entry.root,
        size: entry.size,
        object: $.workspaceRelativePath(entry.objectFile)
      }));
    const topObjects = Array.from(byObject.values())
      .sort((a, b) => b.size - a.size)
      .slice(0, 30)
      .map((entry) => ({
        object: $.workspaceRelativePath(entry.objectFile),
        size: entry.size,
        count: entry.count
      }));
    return {
      mapPath,
      payload: {
        sections,
        topSymbols,
        topObjects,
        warnings
      }
    };
  }

  function escapeHtml(text) {
    return String(text || '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch] || ch));
  }

  return {
    commandOpenInspector,
    buildInspectorStrings,
    collectInspectorSketches,
    flushInspectorCliOutput,
    runInspectorAnalysis,
    collectInspectorDefines,
    pickInoCompileCommand,
    extractCompileCommandTokens,
    findSourceIndexInTokens,
    prepareDefineCommand,
    detectCommandLanguage,
    resolveExecutableForDefine,
    resolveWorkingDirectoryForDefine,
    normalizeTokenForEnvironment,
    formatInspectorDiagnostic,
    formatInspectorLibrary,
    formatBuildProp,
    cleanSectionSize,
    gatherInspectorFiles,
    analyzeInspectorMap,
    escapeHtml
  };
};
