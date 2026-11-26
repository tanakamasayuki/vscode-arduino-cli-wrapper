'use strict';
// Build Check: compile every sketch.yaml profile with all warnings and show a report.
const path = require('path');
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: createCancellationError, detectBuildPathForCompile, embedAssetsForSketch, ensureCliReady, ensureCompileCommandsSetting, ensureLocalBuildPath, filterUrisOutsideBuild, formatDurationSeconds, generateSourceBackupForSketch, getConfig, getOutput, getPrimaryInoUri, isWorkspaceFile, needsPwshCallOperator, parseCompilerDiagnostics, quoteArg, readSketchYamlInfo, readTextFile, runArduinoCliUpdate, runCompileArgsViaGrpc, runWithNotificationProgress, showError, t, trackChildCancellation, updateCompileCommandsFromBuild, workspaceRelativePath
 * values: ANSI, PROGRESS_BUSY, PROGRESS_CANCELLED, _isJa, extContext, inspectorFeature, vscode
 */
module.exports = function createBuildCheck($) {
  function formatInspectorDiagnostic(...args) { return $.inspectorFeature.formatInspectorDiagnostic(...args); }

  async function commandBuildCheck() {
    if (!(await $.ensureCliReady())) return;
    try {
      await $.runArduinoCliUpdate({ auto: false, skipEnsure: true });
    } catch (err) {
      $.showError(err);
    }
    const folders = $.vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      $.vscode.window.showWarningMessage($.t('buildCheckNoWorkspace'));
      return;
    }
    const channel = $.getOutput();
    channel.show();
    channel.appendLine($.t('buildCheckStart'));

    const sketches = [];
    const seenDirs = new Set();
    for (const folder of folders) {
      const pattern = new $.vscode.RelativePattern(folder, '**/sketch.yaml');
      let matches = [];
      try { matches = $.filterUrisOutsideBuild(await $.vscode.workspace.findFiles(pattern)); } catch { matches = []; }
      for (const uri of matches) {
        const sketchDir = path.dirname(uri.fsPath);
        if (seenDirs.has(sketchDir)) continue;
        seenDirs.add(sketchDir);
        sketches.push({ sketchDir, uri, folder });
      }
    }

    if (sketches.length === 0) {
      channel.appendLine($.t('buildCheckNoSketchYaml'));
      return;
    }
    sketches.sort((a, b) => {
      const labelA = formatBuildCheckSketchLabel(a.sketchDir, a.uri, a.folder);
      const labelB = formatBuildCheckSketchLabel(b.sketchDir, b.uri, b.folder);
      const cmp = labelA.localeCompare(labelB, undefined, { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return a.sketchDir.localeCompare(b.sketchDir, undefined, { sensitivity: 'base' });
    });

    // Pre-read yamlInfo for all sketches to populate the selector UI
    const sketchInfos = [];
    for (const entry of sketches) {
      const yamlInfo = await $.readSketchYamlInfo(entry.sketchDir);
      const profiles = yamlInfo && Array.isArray(yamlInfo.profiles)
        ? Array.from(new Set(yamlInfo.profiles.filter(p => typeof p === 'string' && p.trim().length > 0)))
        : [];
      sketchInfos.push({
        sketchDir: entry.sketchDir,
        label: formatBuildCheckSketchLabel(entry.sketchDir, entry.uri, entry.folder),
        profiles,
        defaultProfile: (yamlInfo && yamlInfo.defaultProfile) || null,
        _entry: entry,
      });
    }

    const selection = await openBuildCheckSelector(sketchInfos);
    if (!selection) return;

    const selectedDirSet = new Set(selection.selectedDirs);
    const selectedSketches = sketches.filter(e => selectedDirSet.has(e.sketchDir));
    if (selectedSketches.length === 0) return;
    const profileMode = selection.profileMode;

    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const totals = { total: 0, success: 0, failed: 0, warnings: 0, errors: 0 };
    const report = { totals, results: [], generatedAt: '' };

    for (const entry of selectedSketches) {
      const { sketchDir, uri, folder } = entry;
      const sketchLabel = formatBuildCheckSketchLabel(sketchDir, uri, folder);

      const primaryIno = await $.getPrimaryInoUri(sketchDir);
      if (!primaryIno) {
        channel.appendLine($.t('buildCheckSkipNoIno', { sketch: sketchLabel }));
        continue;
      }

      const yamlInfo = await $.readSketchYamlInfo(sketchDir);
      const uniqueProfiles = yamlInfo && Array.isArray(yamlInfo.profiles)
        ? Array.from(new Set(yamlInfo.profiles.filter(p => typeof p === 'string' && p.trim().length > 0)))
        : [];
      let profiles = uniqueProfiles;
      if (yamlInfo && yamlInfo.defaultProfile && uniqueProfiles.includes(yamlInfo.defaultProfile)) {
        profiles = uniqueProfiles.filter(p => p !== yamlInfo.defaultProfile);
        profiles.push(yamlInfo.defaultProfile);
      }

      if (profileMode.mode === 'default') {
        const def = yamlInfo && yamlInfo.defaultProfile;
        profiles = def && profiles.includes(def) ? [def] : profiles.slice(0, 1);
      } else if (profileMode.mode === 'select') {
        const selectedSet = new Set(Array.isArray(profileMode.profiles) ? profileMode.profiles : []);
        profiles = profiles.filter(p => selectedSet.has(p));
      }

      if (!profiles || profiles.length === 0) {
        channel.appendLine($.t('buildCheckSkipNoProfiles', { sketch: sketchLabel }));
        continue;
      }

      for (const profile of profiles) {
        totals.total += 1;
        channel.appendLine($.t('buildCheckCompileStart', { sketch: sketchLabel, profile }));

        const detail = {
          sketchLabel,
          sketchDir,
          profile,
          success: false,
          warnings: 0,
          errors: 0,
          buildPath: '',
          platform: formatBuildReportPlatform(null),
          platformLabel: '',
          libraries: [],
          message: '',
          diagnostics: [],
          exitCode: null,
          compilerOut: '',
          compilerErr: '',
          compileDurationMs: 0
        };
        let detailPushed = false;
        let runResult;
        try {
          // Show a notification progress in the bottom-right while the
          // per-profile compile runs so long-running builds surface activity.
          runResult = await $.runWithNotificationProgress({
            location: $.vscode.ProgressLocation.Notification,
            title: $.t('buildCheckProgressTitle')
          }, async (progress) => {
            // Report a descriptive message in the notification.
            progress.report({ message: $.t('buildCheckCompileStart', { sketch: sketchLabel, profile }) });
            return await runBuildCheckCompile(exe, sketchDir, profile);
          });
          if (runResult === $.PROGRESS_BUSY) {
            // Another progress is active; abort the build check run.
            return;
          }
          if (runResult === $.PROGRESS_CANCELLED) {
            return;
          }
        } catch (err) {
          totals.failed += 1;
          if (err && typeof err.durationMs === 'number') {
            const seconds = $.formatDurationSeconds(err.durationMs);
            channel.appendLine($.t('buildCheckProfileDuration', { sketch: sketchLabel, profile, seconds }));
            detail.compileDurationMs = err.durationMs;
          }
          const codeText = err && typeof err.code !== 'undefined' ? String(err.code) : err && err.message ? err.message : 'spawn error';
          const errorMsg = $.t('buildCheckCliError', { sketch: sketchLabel, profile, code: codeText });
          channel.appendLine(errorMsg);
          detail.message = errorMsg;
          detail.exitCode = typeof err?.code === 'number' ? err.code : null;
          try {
            const diagMap = $.parseCompilerDiagnostics(stderrNormalized, {
              cwd: sketchDir,
              skipWarningsOutsideWorkspace: true,
              allowOutsideDiagnostics: true,
            });
            const fallbackDiagnostics = [];
            let fallbackWarnings = 0;
            let fallbackErrors = 0;
            for (const [fsPath, entries] of diagMap.entries()) {
              if (!entries || entries.length === 0) continue;
              for (const diagEntry of entries) {
                const isError = diagEntry.severity === $.vscode.DiagnosticSeverity.Error;
                if (isError) fallbackErrors += 1;
                else fallbackWarnings += 1;
                const range = diagEntry.range;
                const startPos = range && range.start ? range.start : null;
                const lineNumber = startPos ? startPos.line + 1 : undefined;
                const columnNumber = startPos ? startPos.character + 1 : undefined;
                fallbackDiagnostics.push({
                  severity: isError ? 'ERROR' : 'WARNING',
                  message: diagEntry.message,
                  file: fsPath,
                  relative: $.workspaceRelativePath(fsPath),
                  line: lineNumber,
                  column: columnNumber,
                });
              }
            }
            if (fallbackDiagnostics.length > 0) {
              detail.diagnostics = fallbackDiagnostics;
              detail.warnings = fallbackWarnings;
              detail.errors = fallbackErrors;
              totals.warnings += fallbackWarnings;
              totals.errors += fallbackErrors;
            }
          } catch (_) { /* ignore fallback parse errors */ }
          report.results.push(detail);
          detailPushed = true;
          continue;
        }

        if (runResult && typeof runResult.durationMs === 'number') {
          const seconds = $.formatDurationSeconds(runResult.durationMs);
          channel.appendLine($.t('buildCheckProfileDuration', { sketch: sketchLabel, profile, seconds }));
          detail.compileDurationMs = runResult.durationMs;
        }

        const { code, stdout, stderr } = runResult;
        detail.exitCode = typeof code === 'number' ? code : null;
        const stderrNormalized = typeof stderr === 'string' ? stderr.replace(/\r\n/g, '\n').trim() : '';
        const parsed = parseBuildCheckJson(stdout);
        if (!parsed.data) {
          totals.failed += 1;
          const parseMsg = $.t('buildCheckParseError', { sketch: sketchLabel, profile, msg: parsed.error || 'unknown' });
          channel.appendLine(parseMsg);
          detail.message = parseMsg;
          if (typeof code === 'number' && code !== 0) {
            const cliErrMsg = $.t('buildCheckCliError', { sketch: sketchLabel, profile, code: String(code) });
            channel.appendLine(cliErrMsg);
            detail.message = detail.message ? `${detail.message}\n${cliErrMsg}` : cliErrMsg;
          }
          if (stderrNormalized) {
            channel.append(stderrNormalized.endsWith('\n') ? stderrNormalized : `${stderrNormalized}\n`);
            detail.message = detail.message ? `${detail.message}\n${stderrNormalized}` : stderrNormalized;
          }
          report.results.push(detail);
          detailPushed = true;
          continue;
        }

        const data = parsed.data;
        const success = !!data.success;
        detail.success = success;
        if (success) totals.success += 1;
        else totals.failed += 1;

        const diagnostics = Array.isArray(data?.builder_result?.diagnostics)
          ? data.builder_result.diagnostics
          : [];
        const diagRecords = diagnostics.map(formatInspectorDiagnostic);
        const visibleDiagnostics = diagRecords.filter((d) => d.severity !== 'WARNING' || $.isWorkspaceFile(d.file));
        let warnCount = visibleDiagnostics.filter((d) => d.severity === 'WARNING').length;
        let errCount = visibleDiagnostics.filter((d) => d.severity === 'ERROR').length;
        const aggregatedDiagnostics = visibleDiagnostics.slice();

        if (!success && errCount === 0 && stderrNormalized) {
          try {
            const diagMap = $.parseCompilerDiagnostics(stderrNormalized, {
              cwd: sketchDir,
              skipWarningsOutsideWorkspace: true,
              allowOutsideDiagnostics: true,
            });
            let extraWarnings = 0;
            let extraErrors = 0;
            for (const [fsPath, entries] of diagMap.entries()) {
              if (!entries || entries.length === 0) continue;
              for (const diagEntry of entries) {
                const isError = diagEntry.severity === $.vscode.DiagnosticSeverity.Error;
                if (isError) extraErrors += 1;
                else extraWarnings += 1;
                const range = diagEntry.range;
                const startPos = range && range.start ? range.start : null;
                const lineNumber = startPos ? startPos.line + 1 : undefined;
                const columnNumber = startPos ? startPos.character + 1 : undefined;
                aggregatedDiagnostics.push({
                  severity: isError ? 'ERROR' : 'WARNING',
                  message: diagEntry.message,
                  file: fsPath,
                  relative: $.workspaceRelativePath(fsPath),
                  line: lineNumber,
                  column: columnNumber,
                });
              }
            }
            warnCount += extraWarnings;
            errCount += extraErrors;
          } catch (_) { /* ignore fallback parse errors */ }
        }

        detail.warnings = warnCount;
        detail.errors = errCount;
        detail.diagnostics = aggregatedDiagnostics;
        totals.warnings += warnCount;
        totals.errors += errCount;

        const statusLabel = $.t(success ? 'buildCheckStatusSuccess' : 'buildCheckStatusFailed');
        channel.appendLine($.t('buildCheckCompileResult', {
          sketch: sketchLabel,
          profile,
          status: statusLabel,
          warnings: warnCount,
          errors: errCount,
        }));

        const builder = data?.builder_result || {};
        detail.buildPath = typeof builder.build_path === 'string' ? builder.build_path.trim() : '';
        detail.platform = formatBuildReportPlatform(builder);
        detail.platformLabel = formatBuildReportPlatformLabel(detail.platform);
        detail.libraries = formatBuildReportLibraries(builder);
        detail.compilerOut = typeof data.compiler_out === 'string' ? data.compiler_out : '';
        detail.compilerErr = typeof data.compiler_err === 'string' ? data.compiler_err : '';

        if (success) {
          try {
            await $.ensureCompileCommandsSetting(sketchDir);
            let buildPath = detail.buildPath;
            if (!buildPath) {
              const detectArgs = ['compile', '--profile', profile, '--warnings=all', '--clean'];
              if (cfg.localBuildPath) {
                const overridePath = await $.ensureLocalBuildPath(sketchDir, profile, '');
                if (overridePath) {
                  detectArgs.push('--build-path', overridePath);
                }
              }
              detectArgs.push(sketchDir);
              buildPath = await $.detectBuildPathForCompile(exe, [], detectArgs, sketchDir);
            }
            if (!buildPath) {
              channel.appendLine($.t('compileCommandsBuildPathMissing'));
            } else {
              detail.buildPath = buildPath;
              const count = await $.updateCompileCommandsFromBuild(sketchDir, buildPath);
              if (count > 0) {
                channel.appendLine($.t('compileCommandsUpdated', { count }));
              } else if (count === 0) {
                channel.appendLine($.t('compileCommandsNoInoEntries'));
              }
            }
          } catch (err) {
            channel.appendLine(`[warn] ${err.message}`);
          }
        } else if (typeof code === 'number' && code !== 0) {
          channel.appendLine($.t('buildCheckCliError', { sketch: sketchLabel, profile, code: String(code) }));
        }

        const compilerErr = detail.compilerErr ? detail.compilerErr.trim() : '';
        if ((warnCount > 0 || errCount > 0 || !success) && compilerErr) {
          const normalized = compilerErr.replace(/\r\n/g, '\n');
          channel.append(normalized.endsWith('\n') ? normalized : `${normalized}\n`);
          if (!success) {
            detail.message = detail.message ? `${detail.message}\n${normalized}` : normalized;
          }
        } else if (!success && stderrNormalized) {
          channel.append(stderrNormalized.endsWith('\n') ? stderrNormalized : `${stderrNormalized}\n`);
          detail.message = detail.message ? `${detail.message}\n${stderrNormalized}` : stderrNormalized;
        }
        if (!success && !detail.message) {
          detail.message = statusLabel;
        }

        if (!detailPushed) {
          report.results.push(detail);
          detailPushed = true;
        }
      }
    }

    channel.appendLine($.t('buildCheckSummary', {
      total: totals.total,
      success: totals.success,
      failed: totals.failed,
      warnings: totals.warnings,
      errors: totals.errors,
    }));

    report.generatedAt = new Date().toISOString();
    if (report.results.length > 0) {
      openBuildCheckReport(report);
    }
  }

  function formatBuildCheckSketchLabel(sketchDir, uri, fallbackFolder) {
    const wsFolder = $.vscode.workspace.getWorkspaceFolder(uri) || fallbackFolder;
    if (!wsFolder || !wsFolder.uri || !wsFolder.uri.fsPath) {
      return sketchDir;
    }
    let relPath = path.relative(wsFolder.uri.fsPath, sketchDir);
    if (!relPath) relPath = '.';
    relPath = relPath.split(path.sep).join('/');
    return `${wsFolder.name}/${relPath}`;
  }

  function parseBuildCheckJson(raw) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return { data: null, error: 'empty output' };
    try {
      return { data: JSON.parse(text), error: '' };
    } catch (err) {
      const start = text.lastIndexOf('{');
      const end = text.lastIndexOf('}');
      if (start >= 0 && end >= start) {
        const candidate = text.slice(start, end + 1);
        try { return { data: JSON.parse(candidate), error: '' }; } catch (err2) {
          return { data: null, error: err2.message };
        }
      }
      return { data: null, error: err.message };
    }
  }

  async function runBuildCheckCompile(exe, sketchDir, profile) {
    const cfg = $.getConfig();
    await $.embedAssetsForSketch(sketchDir, { silent: true });
    await $.generateSourceBackupForSketch(sketchDir, { silent: true, profileName: profile, fqbn: '' });
    const args = ['compile', '--profile', profile, '--warnings=all', '--clean', '--json'];
    if (cfg.localBuildPath) {
      const buildPath = await $.ensureLocalBuildPath(sketchDir, profile, '');
      if (buildPath) {
        args.push('--build-path', buildPath);
      }
    }
    args.push(sketchDir);
    const channel = $.getOutput();
    const displayExe = $.needsPwshCallOperator() ? '& ' + $.quoteArg(exe) : $.quoteArg(exe);
    channel.appendLine($.ANSI.cyan + '$ ' + displayExe + ' ' + args.map($.quoteArg).join(' ') + $.ANSI.reset);
    channel.appendLine($.ANSI.dim + '(cwd: ' + sketchDir + ')' + $.ANSI.reset);
    const startTime = Date.now();
    const viaGrpc = await $.runCompileArgsViaGrpc(args);
    if (viaGrpc) return { code: viaGrpc.code, stdout: viaGrpc.stdout, stderr: viaGrpc.stderr, durationMs: Date.now() - startTime };
    return new Promise((resolve, reject) => {
      const child = cp.spawn(exe, args, { cwd: sketchDir, shell: false });
      const wasCancelled = $.trackChildCancellation(child);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('error', (err) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        if (err && typeof err === 'object') {
          err.durationMs = Date.now() - startTime;
        }
        reject(err);
      });
      child.on('close', (code) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        const durationMs = Date.now() - startTime;
        resolve({ code, stdout, stderr, durationMs });
      });
    });
  }

  function buildBuildReportStrings() {
    const keys = [
      'buildReportTitle',
      'buildReportSummaryHeading',
      'buildReportTotalsHeading',
      'buildReportGeneratedAt',
      'buildReportResultsHeading',
      'buildReportTableSketch',
      'buildReportTableProfile',
      'buildReportTableResult',
      'buildReportTableWarnings',
      'buildReportTableErrors',
      'buildReportTablePlatform',
      'buildReportTableLibraries',
      'buildReportTableDuration',
      'buildReportNoData',
      'buildReportResultSuccess',
      'buildReportResultFailure',
      'buildReportPlatformsHeading',
      'buildReportLibrariesHeading',
      'buildReportLibraryColumnName',
      'buildReportLibraryColumnVersion',
      'buildReportLibraryColumnSource',
      'buildReportSummaryWarnings',
      'buildReportSummaryErrors',
      'buildCheckStatusSuccess',
      'buildCheckStatusFailed',
    ];
    const result = {};
    for (const key of keys) {
      result[key] = $.t(key);
    }
    return result;
  }

  function buildBuildCheckSelectorStrings() {
    const keys = [
      'buildCheckSelectorTitle',
      'buildCheckSelectorSketchSection',
      'buildCheckSelectorSketch',
      'buildCheckSelectorProfiles',
      'buildCheckSelectorFilterPlaceholder',
      'buildCheckSelectorFilterApply',
      'buildCheckSelectorNoProfiles',
      'buildCheckSelectorSelectedCount',
      'buildCheckSelectorRun',
      'buildCheckSelectorCancel',
      'buildCheckPickSketchBtnAll',
      'buildCheckPickSketchBtnNone',
      'buildCheckPickProfileTitle',
      'buildCheckPickProfileAll',
      'buildCheckPickProfileAllDesc',
      'buildCheckPickProfileDefault',
      'buildCheckPickProfileDefaultDesc',
      'buildCheckPickProfileSelect',
      'buildCheckPickProfileSelectDesc',
      'buildCheckPickProfileSelectAll',
      'buildCheckPickProfileSelectNone',
    ];
    const result = {};
    for (const key of keys) result[key] = $.t(key);
    return result;
  }

  async function openBuildCheckSelector(sketchInfos) {
    return new Promise(async (resolve) => {
      let resolved = false;
      const done = (value) => {
        if (resolved) return;
        resolved = true;
        resolve(value);
      };

      let panel;
      try {
        panel = $.vscode.window.createWebviewPanel(
          'arduinoBuildCheckSelector',
          $.t('buildCheckSelectorTitle'),
          $.vscode.ViewColumn.Active,
          { enableScripts: true, retainContextWhenHidden: true }
        );
      } catch (err) {
        $.showError(err);
        done(null);
        return;
      }

      panel.onDidDispose(() => done(null));

      const htmlUri = $.vscode.Uri.joinPath($.extContext.extensionUri, 'html', 'build-check-selector.html');
      try {
        panel.webview.html = await $.readTextFile(htmlUri);
      } catch (err) {
        $.showError(err);
        panel.dispose();
        return;
      }

      const payload = {
        locale: $._isJa ? 'ja' : 'en',
        strings: buildBuildCheckSelectorStrings(),
        sketches: sketchInfos.map(info => ({
          sketchDir: info.sketchDir,
          label: info.label,
          profiles: info.profiles,
          defaultProfile: info.defaultProfile,
        })),
      };

      panel.webview.onDidReceiveMessage((msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          panel.webview.postMessage({ type: 'init', payload });
        } else if (msg.type === 'run') {
          const sel = msg.payload || {};
          done({ selectedDirs: sel.selectedDirs || [], profileMode: sel.profileMode || { mode: 'all', profiles: [] } });
          panel.dispose();
        } else if (msg.type === 'cancel') {
          done(null);
          panel.dispose();
        }
      });
    });
  }

  async function openBuildCheckReport(report) {
    try {
      const panel = $.vscode.window.createWebviewPanel(
        'arduinoBuildReport',
        $.t('buildReportTitle'),
        $.vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true }
      );
      const htmlUri = $.vscode.Uri.joinPath($.extContext.extensionUri, 'html', 'build-check.html');
      const html = await $.readTextFile(htmlUri);
      panel.webview.html = html;

      const payload = {
        locale: $._isJa ? 'ja' : 'en',
        strings: buildBuildReportStrings(),
        report,
      };

      panel.webview.onDidReceiveMessage((msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          panel.webview.postMessage({ type: 'report', payload });
        }
      });
    } catch (err) {
      $.showError(err);
    }
  }

  function formatBuildReportPlatform(builder) {
    const normalize = (plat) => ({
      id: plat && typeof plat.id === 'string' ? plat.id : '',
      version: plat && typeof plat.version === 'string' ? plat.version : '',
      packageUrl: plat && typeof plat.package_url === 'string' ? plat.package_url : '',
    });
    if (!builder || typeof builder !== 'object') {
      return { build: normalize(null), board: normalize(null) };
    }
    return {
      build: normalize(builder.build_platform),
      board: normalize(builder.board_platform),
    };
  }

  function formatBuildReportPlatformLabel(info) {
    if (!info || typeof info !== 'object') return '';
    const build = info.build || {};
    if (build.id) {
      return build.version ? `${build.id} @ ${build.version}` : build.id;
    }
    const board = info.board || {};
    if (board.id) {
      return board.version ? `${board.id} @ ${board.version}` : board.id;
    }
    return '';
  }

  function formatBuildReportLibraries(builder) {
    if (!builder || typeof builder !== 'object' || !Array.isArray(builder.used_libraries)) return [];
    return builder.used_libraries.map((lib) => {
      const name = lib && typeof lib.name === 'string' ? lib.name : '';
      const version = lib && typeof lib.version === 'string' ? lib.version : '';
      const location = lib && typeof lib.location === 'string' && lib.location
        ? lib.location
        : (lib && typeof lib.install_dir === 'string' ? lib.install_dir : '');
      const label = name ? (version ? `${name} @ ${version}` : name) : '';
      return { name, version, location, label };
    });
  }

  return {
    formatInspectorDiagnostic,
    commandBuildCheck,
    formatBuildCheckSketchLabel,
    parseBuildCheckJson,
    runBuildCheckCompile,
    buildBuildReportStrings,
    buildBuildCheckSelectorStrings,
    openBuildCheckSelector,
    openBuildCheckReport,
    formatBuildReportPlatform,
    formatBuildReportPlatformLabel,
    formatBuildReportLibraries
  };
};
