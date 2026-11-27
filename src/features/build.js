'use strict';
// Build: compile with IntelliSense updates (compile_commands.json, diagnostics, build flags injection).
const path = require('path');
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: commandSetFqbn, createCancellationError, detectBuildPathForCompile, embedAssetsForSketch, ensureCliReady, ensureLocalBuildPath, ensureTimezoneDefines, filterUrisOutsideBuild, generateSourceBackupForSketch, getAnsiLogTerminal, getConfig, getEmbedAssetTool, getOutput, getPrimaryInoUri, isWorkspaceFile, needsPwshCallOperator, pathExists, pickInoFromWorkspace, quoteArg, readSketchYamlInfo, readTextFile, rememberSelectedProfile, resolveCompileProperties, resolveProfileName, runCompileArgsViaGrpc, runWithNotificationProgress, showError, stripArgumentQuotes, t, trackChildCancellation, writeTextFile
 * values: ANSI, ARGUMENT_TOKEN_PATTERN, DEFAULT_ASSETS_DIR, EXTRA_FLAGS_FILENAME, SOURCE_PATH_PATTERN, STATE_FQBN, VALID_WARNING_LEVELS, assetsDiagTargets, assetsDiagnostics, compileDiagnostics, cpptoolsMissingNotified, extContext, vscode
 */
module.exports = function createBuild($) {
  function containsWarningsFlag(list) {
    if (!Array.isArray(list)) return false;
    for (let i = 0; i < list.length; i += 1) {
      const value = String(list[i] ?? '');
      if (value === '--warnings' || value.startsWith('--warnings=')) return true;
    }
    return false;
  }

  /**
   * Normalize a path for includePath/cpp_properties usage:
   * - remove quotes
   * - convert backslashes to forward slashes
   * - collapse duplicate slashes (except UNC prefix)
   * - keep Windows drive letters intact
   */
  function normalizeIncludePath(p) {
    if (!p) return p;
    let s = String(p).trim().replace(/"/g, '');
    s = s.replace(/\\/g, '/');
    // Fix Windows drive letter like C:// -> C:/
    s = s.replace(/^([A-Za-z]:)\/+/, '$1/');
    // Preserve UNC prefix //server/share but collapse other duplicate slashes
    if (s.startsWith('//')) {
      s = '//' + s.slice(2).replace(/\/{2,}/g, '/');
    } else {
      s = s.replace(/\/{2,}/g, '/');
    }
    return s;
  }

  // Resolve include path to absolute when given a relative path.
  function resolveIncludePath(baseDir, p) {
    if (!p) return p;
    const raw = String(p).trim().replace(/"/g, '');
    // Normalize slashes early to simplify checks
    let s = raw.replace(/\\/g, '/');
    const isWinAbs = /^[A-Za-z]:\//.test(s);
    const isPosixAbs = s.startsWith('/');
    const isUnc = s.startsWith('//');
    if (isWinAbs || isPosixAbs || isUnc) return normalizeIncludePath(s);
    try {
      return normalizeIncludePath(path.resolve(baseDir || '', raw));
    } catch (_) {
      return normalizeIncludePath(raw);
    }
  }

  /**
   * Manually refresh IntelliSense by invoking a compile that exports
   * compile_commands.json without uploading.
   */
  async function commandConfigureIntelliSense() {
    if (!(await $.ensureCliReady())) return;
    const ino = await $.pickInoFromWorkspace();
    if (!ino) return;
    const sketchDir = path.dirname(ino);
    const cfg = $.getConfig();

    const yamlInfo = await $.readSketchYamlInfo(sketchDir);
    const args = ['compile'];
    if (cfg.verbose) args.push('--verbose');
    let selectedProfile = '';
    let resolvedFqbn = '';
    if (yamlInfo && yamlInfo.profiles.length > 0) {
      selectedProfile = await $.resolveProfileName(yamlInfo);
      if (!selectedProfile) return;
      args.push('--profile', selectedProfile);
      await $.rememberSelectedProfile(sketchDir, selectedProfile);
    } else {
      resolvedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
      if (!resolvedFqbn) {
        const set = await $.commandSetFqbn(true);
        if (!set) return;
        resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || '';
      }
      args.push('--fqbn', resolvedFqbn);
    }
    args.push(sketchDir);
    try {
      const opts = selectedProfile ? { profileName: selectedProfile } : { fqbn: resolvedFqbn };
      await compileWithIntelliSense(sketchDir, args, opts);
    } catch (e) {
      $.showError(e);
    }
  }

  function parseShowPropertiesOutput(text) {
    const props = {};
    if (!text) return props;
    const lines = String(text).split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      if (!key) continue;
      const value = line.slice(idx + 1).trim();
      props[key] = value;
    }
    return props;
  }

  function hasBuildExtraFlagsArg(args) {
    if (!Array.isArray(args)) return false;
    for (let i = 0; i < args.length; i += 1) {
      const value = args[i];
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (trimmed === '--build-property') {
        const next = args[i + 1];
        if (typeof next === 'string' && /^build\.extra_flags=/.test(next.trim())) {
          return true;
        }
        continue;
      }
      if (trimmed.startsWith('--build-property=')) {
        if (trimmed.includes('build.extra_flags=')) {
          return true;
        }
        continue;
      }
      if (/^build\.extra_flags=/.test(trimmed)) {
        return true;
      }
    }
    return false;
  }

  async function appendExtraFlagsFromFile(originalArgs, baseArgs, sketchDir, channel, exe) {
    if (!sketchDir) return;
    const extraPath = path.join(sketchDir, $.EXTRA_FLAGS_FILENAME);
    const extraUri = $.vscode.Uri.file(extraPath);
    let exists = false;
    try {
      exists = await $.pathExists(extraUri);
    } catch {
      exists = false;
    }
    if (!exists) return;

    let raw = '';
    try {
      raw = await $.readTextFile(extraUri);
    } catch (err) {
      if (channel) {
        channel.appendLine($.t('compileExtraFlagsReadError', {
          file: $.EXTRA_FLAGS_FILENAME,
          msg: err && err.message ? err.message : String(err || 'unknown')
        }));
      }
      return;
    }
    const flags = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !line.startsWith('//'))
      .join(' ')
      .trim();
    if (!flags) {
      if (channel) {
        channel.appendLine($.t('compileExtraFlagsEmpty', { file: $.EXTRA_FLAGS_FILENAME }));
      }
      return;
    }
    if (hasBuildExtraFlagsArg(baseArgs) || hasBuildExtraFlagsArg(originalArgs)) {
      if (channel) {
        channel.appendLine($.t('compileExtraFlagsSkipExisting', { file: $.EXTRA_FLAGS_FILENAME }));
      }
      return;
    }
    const props = await $.resolveCompileProperties(exe, baseArgs, originalArgs, sketchDir, channel);
    if (!props) return;
    const target = decideFlagTarget(props);
    injectBuildFlags(originalArgs, sketchDir, target.key, flags, target.base, null);
    if (channel) {
      channel.appendLine($.t('compileExtraFlagsAppliedTarget', {
        file: $.EXTRA_FLAGS_FILENAME,
        target: target.key
      }));
    }
  }

  function joinBuildFlagValue(existing, addition) {
    const cur = (existing || '').trim();
    return cur ? `${cur} ${addition}` : addition;
  }

  function buildShowPropertiesArgs(originalArgs, sketchDir) {
    const out = ['compile'];
    if (Array.isArray(originalArgs)) {
      for (let i = 0; i < originalArgs.length; i += 1) {
        const v = originalArgs[i];
        if (typeof v !== 'string') continue;
        if (v === '--fqbn' || v === '--profile' || v === '--build-path') {
          const next = originalArgs[i + 1];
          if (typeof next === 'string') { out.push(v, next); i += 1; }
          continue;
        }
        if (v.startsWith('--fqbn=') || v.startsWith('--profile=') || v.startsWith('--build-path=')) {
          out.push(v);
        }
      }
    }
    out.push('--show-properties', sketchDir);
    return out;
  }

  // Decide which build property to inject user flags into, based on the platform's
  // resolved properties (from --show-properties):
  //   - build.extra_flags empty                          -> overwrite build.extra_flags (it was empty)
  //   - build.extra_flags non-empty + build.defines slot -> append to build.defines (e.g. ESP32)
  //   - build.extra_flags non-empty + no build.defines   -> append to build.extra_flags's current value
  // In every non-empty case the platform's existing value is preserved, never clobbered.
  function decideFlagTarget(props) {
    const extra = props && typeof props['build.extra_flags'] === 'string'
      ? props['build.extra_flags'].trim()
      : '';
    if (!extra) return { key: 'build.extra_flags', base: '' };
    if (props && Object.prototype.hasOwnProperty.call(props, 'build.defines')) {
      const defines = typeof props['build.defines'] === 'string' ? props['build.defines'].trim() : '';
      return { key: 'build.defines', base: defines };
    }
    return { key: 'build.extra_flags', base: extra };
  }

  // Inject `addition` into build property `key`. If a `--build-property key=...`
  // already exists in `arr`, merge into it; otherwise splice a new entry whose value
  // is `base` (the platform's current value) followed by `addition`, so a non-empty
  // platform value is preserved rather than overwritten. When `marker` is provided
  // the call is idempotent (skipped if the marker already appears in `arr`).
  function injectBuildFlags(arr, sketchDir, key, addition, base, marker) {
    if (!Array.isArray(arr) || !addition) return false;
    if (marker && arr.some((e) => typeof e === 'string' && e.includes(marker))) return false;
    const prefix = `${key}=`;
    for (let i = 0; i < arr.length; i += 1) {
      const entry = arr[i];
      if (typeof entry !== 'string') continue;
      if (entry === '--build-property') {
        const next = arr[i + 1];
        if (typeof next === 'string' && next.startsWith(prefix)) {
          arr[i + 1] = `${prefix}${joinBuildFlagValue(next.slice(prefix.length), addition)}`;
          return true;
        }
        continue;
      }
      if (entry.startsWith('--build-property=')) {
        const inner = entry.slice('--build-property='.length);
        if (inner.startsWith(prefix)) {
          arr[i] = `--build-property=${prefix}${joinBuildFlagValue(inner.slice(prefix.length), addition)}`;
          return true;
        }
        continue;
      }
      if (entry.startsWith(prefix)) {
        arr[i] = `${prefix}${joinBuildFlagValue(entry.slice(prefix.length), addition)}`;
        return true;
      }
    }
    const sketchIdx = typeof sketchDir === 'string' && sketchDir ? arr.lastIndexOf(sketchDir) : -1;
    const insertIdx = sketchIdx >= 0 ? sketchIdx : arr.length;
    arr.splice(insertIdx, 0, '--build-property', `${prefix}${joinBuildFlagValue(base, addition)}`);
    return true;
  }

  // Run compile and update IntelliSense by exporting compile_commands.json.
  async function compileWithIntelliSense(sketchDir, args, opts = {}) {
    const { profileName = '', fqbn = '', skipLocalBuildPath = false } = opts || {};
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra.slice() : [];
    const originalArgs = Array.isArray(args) ? args.slice() : [];
    const startTime = Date.now();
    if (originalArgs.length === 0 || originalArgs[0] !== 'compile') {
      originalArgs.unshift('compile');
    }
    if (!originalArgs.includes(sketchDir)) {
      originalArgs.push(sketchDir);
    }
    try {
      await $.embedAssetsForSketch(sketchDir, { silent: true });
    } catch (err) {
      throw err;
    }
    try {
      await $.generateSourceBackupForSketch(sketchDir, { silent: true, profileName, fqbn });
    } catch (err) {
      throw err;
    }
    const normalizedWarnings = typeof cfg.warnings === 'string' ? cfg.warnings.toLowerCase() : '';
    const warningsLevel = $.VALID_WARNING_LEVELS.has(normalizedWarnings) ? normalizedWarnings : '';
    const workspaceWarningsOnly = warningsLevel === 'workspace';
    const warningsArg = workspaceWarningsOnly ? 'all' : warningsLevel;
    if (warningsArg && !containsWarningsFlag(baseArgs) && !containsWarningsFlag(originalArgs)) {
      const sketchIdx = originalArgs.lastIndexOf(sketchDir);
      const insertIdx = sketchIdx >= 0 ? sketchIdx : originalArgs.length;
      originalArgs.splice(insertIdx, 0, '--warnings', warningsArg);
    }

    const channel = $.getOutput();
    let localBuildPath = '';
    if (cfg.localBuildPath && !skipLocalBuildPath) {
      try {
        localBuildPath = await $.ensureLocalBuildPath(sketchDir, profileName, fqbn);
      } catch (_) {
        localBuildPath = '';
      }
      if (localBuildPath) {
        let replaced = false;
        for (let i = 0; i < originalArgs.length; i += 1) {
          const value = originalArgs[i];
          if (value === '--build-path') {
            if (i + 1 < originalArgs.length) {
              originalArgs[i + 1] = localBuildPath;
              replaced = true;
            }
            break;
          }
          if (typeof value === 'string' && value.startsWith('--build-path=')) {
            originalArgs[i] = `--build-path=${localBuildPath}`;
            replaced = true;
            break;
          }
        }
        if (!replaced) {
          const sketchIdx = originalArgs.lastIndexOf(sketchDir);
          const insertIdx = sketchIdx >= 0 ? sketchIdx : originalArgs.length;
          originalArgs.splice(insertIdx, 0, '--build-path', localBuildPath);
        }
      }
    }

    await appendExtraFlagsFromFile(originalArgs, baseArgs, sketchDir, channel, exe);
    await $.ensureTimezoneDefines(originalArgs, baseArgs, sketchDir, cfg, exe);

    const compileArgs = originalArgs.slice();

    const finalArgs = [...baseArgs, ...compileArgs];
    if ($.compileDiagnostics) {
      try { $.compileDiagnostics.clear(); } catch (_) { }
    }
    const term = $.getAnsiLogTerminal();
    term.terminal.show(true);
    const displayExe = $.needsPwshCallOperator() ? `& ${$.quoteArg(exe)}` : `${$.quoteArg(exe)}`;
    term.write(`${$.ANSI.cyan}$ ${displayExe} ${finalArgs.map($.quoteArg).join(' ')}${$.ANSI.reset}\r\n`);
    term.write(`${$.ANSI.dim}(cwd: ${sketchDir})${$.ANSI.reset}\r\n`);

    const writeToTerminal = (raw) => {
      term.write(String(raw).replace(/\r?\n/g, '\r\n'));
    };

    // Shared post-processing for the gRPC and the CLI path: diagnostics,
    // compile_commands.json and the result/error object callers expect.
    const finishCompile = async (code, stdoutBuffer, stderrBuffer, knownBuildPath = '') => {
      const durationMs = Date.now() - startTime;
      term.write(`\r\n${$.ANSI.bold}${(code === 0 ? $.ANSI.green : $.ANSI.red)}[exit ${code}]${$.ANSI.reset}\r\n`);
      let diagSummary = { files: 0, diagnostics: 0 };
      try {
        const result = updateCompileDiagnosticsFromStderr(stderrBuffer, {
          cwd: sketchDir,
          skipWarningsOutsideWorkspace: workspaceWarningsOnly,
          allowOutsideDiagnostics: !workspaceWarningsOnly
        });
        if (result && typeof result === 'object') {
          diagSummary = result;
        }
      } catch (err) {
        channel.appendLine(`[warn] Failed to parse diagnostics: ${err.message}`);
      }
      if (diagSummary.diagnostics > 0) {
        try {
          await $.vscode.commands.executeCommand('workbench.actions.view.problems');
        } catch (_) { }
      }

      let buildPath = localBuildPath || knownBuildPath;
      let compileCommandCount = -1;
      try {
        await ensureCompileCommandsSetting(sketchDir);
        if (!buildPath) {
          buildPath = await $.detectBuildPathForCompile(exe, baseArgs, originalArgs, sketchDir);
        }
        if (!buildPath) {
          channel.appendLine($.t('compileCommandsBuildPathMissing'));
        } else {
          compileCommandCount = await updateCompileCommandsFromBuild(sketchDir, buildPath);
          if (compileCommandCount > 0) {
            channel.appendLine($.t('compileCommandsUpdated', { count: compileCommandCount }));
          } else if (compileCommandCount === 0) {
            channel.appendLine($.t('compileCommandsNoInoEntries'));
          }
        }
      } catch (err) {
        channel.appendLine(`[warn] ${err.message}`);
      }
      if (code === 0) {
        return { code, stdout: stdoutBuffer, stderr: stderrBuffer, durationMs, buildPath };
      }
      const err = new Error(`arduino-cli exited with code ${code}`);
      err.code = code;
      err.stdout = stdoutBuffer;
      err.stderr = stderrBuffer;
      err.durationMs = durationMs;
      throw err;
    };

    const runCompileViaCli = () => new Promise((resolve, reject) => {
      const child = cp.spawn(exe, finalArgs, { cwd: sketchDir, shell: false });
      const wasCancelled = $.trackChildCancellation(child);
      let stderrBuffer = '';
      let stdoutBuffer = '';
      child.stdout.on('data', (chunk) => {
        const raw = chunk.toString();
        stdoutBuffer += raw;
        writeToTerminal(raw);
      });
      child.stderr.on('data', (chunk) => {
        const raw = chunk.toString();
        stderrBuffer += raw;
        writeToTerminal(raw);
      });
      child.on('error', (err) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        if (err && typeof err === 'object') {
          err.durationMs = Date.now() - startTime;
        }
        channel.appendLine(`[error] ${err.message}`);
        reject(err);
      });
      child.on('close', (code) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        finishCompile(code, stdoutBuffer, stderrBuffer).then(resolve, reject);
      });
    });

    const runCompile = async () => {
      const viaGrpc = await $.runCompileArgsViaGrpc(finalArgs, { onOut: writeToTerminal, onErr: writeToTerminal, onInfo: (line) => writeToTerminal(`${$.ANSI.dim}${line}${$.ANSI.reset}\n`) });
      if (viaGrpc) return finishCompile(viaGrpc.code, viaGrpc.stdout, viaGrpc.stderr, viaGrpc.buildPath);
      return runCompileViaCli();
    };

    if (opts && opts.skipProgress === true) {
      return runCompile();
    }
    const progressTitle = $.t('compileProgressTitle');
    const progressMessage = profileName
      ? $.t('compileProgressMessageProfile', { profile: profileName })
      : (fqbn
        ? $.t('compileProgressMessageFqbn', { fqbn })
        : $.t('compileProgressMessage'));
    const progressResult = await $.runWithNotificationProgress({
      location: $.vscode.ProgressLocation.Notification,
      title: progressTitle
    }, async (progress) => {
      if (progressMessage) progress.report({ message: progressMessage });
      return runCompile();
    });
    return progressResult;
  }

  async function ensureCompileCommandsSetting(sketchDir) {
    try {
      const sketchUri = $.vscode.Uri.file(sketchDir);
      const folder = $.vscode.workspace.getWorkspaceFolder(sketchUri);
      const target = folder ? $.vscode.ConfigurationTarget.WorkspaceFolder : $.vscode.ConfigurationTarget.Workspace;
      const config = $.vscode.workspace.getConfiguration(undefined, folder ? folder.uri : sketchUri);
      // The setting is contributed by the Microsoft C/C++ extension; when it is not
      // installed/enabled in this environment (e.g. only on the Windows side of WSL),
      // VS Code rejects the write. compile_commands.json is still generated.
      if (!config.inspect('C_Cpp.default.compileCommands')) {
        if (!$.cpptoolsMissingNotified) {
          $.cpptoolsMissingNotified = true;
          $.getOutput().appendLine($.t('compileCommandsCpptoolsMissing'));
        }
        return false;
      }
      const current = config.get('C_Cpp.default.compileCommands');
      if (current === '.vscode/compile_commands.json') return false;
      await config.update('C_Cpp.default.compileCommands', '.vscode/compile_commands.json', target);
      return true;
    } catch (err) {
      const channel = $.getOutput();
      channel.appendLine(`[warn] Failed to update settings: ${err.message}`);
      return false;
    }
  }

  function updateCompileDiagnosticsFromStderr(stderrText, options = {}) {
    if (!$.compileDiagnostics) {
      return { files: 0, diagnostics: 0 };
    }
    const diagnosticsByFile = parseCompilerDiagnostics(stderrText, options);
    $.compileDiagnostics.clear();
    let fileCount = 0;
    let totalDiagnostics = 0;
    for (const [fsPath, entries] of diagnosticsByFile.entries()) {
      if (!entries || entries.length === 0) continue;
      try {
        const uri = $.vscode.Uri.file(fsPath);
        $.compileDiagnostics.set(uri, entries);
        fileCount += 1;
        totalDiagnostics += entries.length;
      } catch (_) { }
    }
    return { files: fileCount, diagnostics: totalDiagnostics };
  }

  function parseCompilerDiagnostics(stderrText, options = {}) {
    const {
      cwd = '',
      skipWarningsOutsideWorkspace = false,
      allowOutsideDiagnostics = false,
    } = options;
    const normalized = String(stderrText || '').replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const diagPattern = /:(\d+)(?::(\d+))?:\s+(fatal error|error|warning|note):\s+/i;
    /** @type {Map<string, vscode.Diagnostic[]>} */
    const result = new Map();
    for (const raw of lines) {
      const line = raw.trimEnd();
      if (!line) continue;
      const match = diagPattern.exec(line);
      if (!match) continue;
      const filePart = line.slice(0, match.index).trim();
      if (!filePart) continue;
      if (/^In file included from\s/i.test(filePart) || /^from\s/i.test(filePart)) continue;
      let lineNum = Number.parseInt(match[1], 10);
      if (!Number.isFinite(lineNum) || lineNum < 1) lineNum = 1;
      let colNum = Number.parseInt(match[2], 10);
      if (!Number.isFinite(colNum) || colNum < 1) colNum = 1;
      const severityLabel = match[3].toLowerCase();
      if (severityLabel === 'note') continue;
      const message = line.slice(match.index + match[0].length).trim();
      if (!message) continue;
      const resolvedPath = normalizeCompilerDiagnosticPath(filePart, cwd);
      if (!resolvedPath) continue;
      let severity = $.vscode.DiagnosticSeverity.Warning;
      if (severityLabel.includes('error')) {
        severity = $.vscode.DiagnosticSeverity.Error;
      }
      const isWarning = severity === $.vscode.DiagnosticSeverity.Warning;
      const isWorkspace = $.isWorkspaceFile(resolvedPath);
      if (!isWorkspace) {
        if (isWarning) {
          if (skipWarningsOutsideWorkspace) {
            continue;
          }
          if (!allowOutsideDiagnostics) {
            continue;
          }
        } else if (!allowOutsideDiagnostics && severity !== $.vscode.DiagnosticSeverity.Error) {
          continue;
        }
      }
      const position = new $.vscode.Position(Math.max(0, lineNum - 1), Math.max(0, colNum - 1));
      const range = new $.vscode.Range(position, position);
      const diagnostic = new $.vscode.Diagnostic(range, message, severity);
      diagnostic.source = 'arduino-cli';
      const warnCode = extractWarningCodeFromMessage(message);
      if (warnCode) diagnostic.code = warnCode;
      if (result.has(resolvedPath)) {
        result.get(resolvedPath).push(diagnostic);
      } else {
        result.set(resolvedPath, [diagnostic]);
      }
    }
    return result;
  }

  function normalizeCompilerDiagnosticPath(rawPath, cwd) {
    if (!rawPath) return '';
    let value = String(rawPath).trim();
    value = value.replace(/^['"]+|['"]+$/g, '');
    if (!value) return '';
    try {
      if (/^[A-Za-z]:$/.test(value)) return '';
      const resolved = path.isAbsolute(value)
        ? value
        : (cwd ? path.resolve(cwd, value) : path.resolve(value));
      return path.normalize(resolved);
    } catch (_) {
      return '';
    }
  }

  function extractWarningCodeFromMessage(message) {
    if (!message) return undefined;
    const match = message.match(/\[-W([^\]]+)\]/i);
    if (!match) return undefined;
    return match[1];
  }

  function joinIprefixPath(prefix, suffix) {
    if (!prefix) return suffix || '';
    if (!suffix) return prefix;
    if (suffix.startsWith('/') || suffix.startsWith('\\')) return prefix + suffix;
    const last = prefix[prefix.length - 1];
    if (last === '/' || last === '\\') return prefix + suffix;
    const sep = prefix.includes('\\') && !prefix.includes('/') ? '\\' : '/';
    return `${prefix}${sep}${suffix}`;
  }

  function needsCommandQuoting(token) {
    return token === '' || /[\s"]/.test(token);
  }

  function quoteCommandToken(token) {
    if (token === '') return '""';
    if (!needsCommandQuoting(token)) return token;
    return '"' + token.replace(/(["\\])/g, '\\$1') + '"';
  }

  function stringifyCommandTokens(tokens) {
    return tokens.map(quoteCommandToken).join(' ');
  }

  function ensureArduinoIncludeDirective(tokens) {
    if (!Array.isArray(tokens)) return tokens;
    let found = false;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === '-include') {
        const next = tokens[i + 1] || '';
        if (next === 'Arduino.h' || $.stripArgumentQuotes(next) === 'Arduino.h') {
          found = true;
          break;
        }
      }
    }
    if (!found) {
      const insertAt = tokens.length > 0 ? 1 : 0;
      tokens.splice(insertAt, 0, '-include', 'Arduino.h');
    }
    return tokens;
  }

  function resolveCompileCommandsOutput(sketchDir) {
    const sketchUri = $.vscode.Uri.file(sketchDir);
    const folder = $.vscode.workspace.getWorkspaceFolder(sketchUri);
    const root = folder ? folder.uri.fsPath : sketchDir;
    const vscodeDir = path.join(root, '.vscode');
    return {
      root,
      vscodeDir,
      destPath: path.join(vscodeDir, 'compile_commands.json'),
      destUri: $.vscode.Uri.file(path.join(vscodeDir, 'compile_commands.json')),
    };
  }

  async function readResponseFileArgs(ref, baseDir) {
    let target = typeof ref === 'string' ? ref : '';
    if (!target) return [];
    if (target.startsWith('@')) target = target.slice(1);
    target = $.stripArgumentQuotes(target);
    if (!target) return [];
    let resolved = target;
    try {
      if (baseDir && !path.isAbsolute(resolved)) {
        resolved = path.resolve(baseDir, resolved);
      }
    } catch { }
    try {
      const uri = $.vscode.Uri.file(resolved);
      const content = await $.readTextFile(uri);
      const matches = content.match($.ARGUMENT_TOKEN_PATTERN);
      if (!matches) return [];
      return matches.map($.stripArgumentQuotes);
    } catch {
      return [];
    }
  }

  async function expandIprefixInTokens(tokens, baseDir) {
    if (!Array.isArray(tokens) || tokens.length === 0) return tokens || [];
    const out = tokens.map((tok) => {
      if (typeof tok === 'string') return tok;
      if (tok === undefined || tok === null) return '';
      return String(tok);
    });
    const iprefixKey = '-iprefix';
    const iwithKey = '-iwithprefixbefore';
    for (let i = 0; i < out.length;) {
      const current = out[i];
      if (typeof current !== 'string') { out[i] = String(current || ''); continue; }
      let prefix = '';
      let consume = 0;
      if (current === iprefixKey) {
        prefix = $.stripArgumentQuotes(out[i + 1] || '');
        consume = 2;
      } else if (current.startsWith(iprefixKey)) {
        prefix = $.stripArgumentQuotes(current.slice(iprefixKey.length));
        if (prefix.startsWith('=')) prefix = prefix.slice(1);
        consume = 1;
      }
      if (consume === 0) { i++; continue; }
      out.splice(i, consume);
      if (!prefix) continue;
      let scan = i;
      while (scan < out.length) {
        let tok = out[scan];
        if (typeof tok !== 'string') {
          tok = String(tok || '');
          out[scan] = tok;
        }
        if (tok.startsWith('@')) {
          const resp = await readResponseFileArgs(tok, baseDir);
          if (resp.length > 0) {
            out.splice(scan, 1, ...resp);
            continue;
          }
          out.splice(scan, 1);
          continue;
        }
        if (tok === iwithKey) {
          const next = out[scan + 1];
          const suffix = $.stripArgumentQuotes(next || '');
          const removeCount = next === undefined ? 1 : 2;
          out.splice(scan, removeCount);
          if (suffix) {
            out.splice(scan, 0, `-I${joinIprefixPath(prefix, suffix)}`);
            scan++;
          }
          continue;
        }
        if (tok.startsWith(iwithKey)) {
          let suffix = $.stripArgumentQuotes(tok.slice(iwithKey.length));
          if (suffix.startsWith('=')) suffix = suffix.slice(1);
          out.splice(scan, 1);
          if (suffix) {
            out.splice(scan, 0, `-I${joinIprefixPath(prefix, suffix)}`);
            scan++;
          }
          continue;
        }
        break;
      }
    }
    return out;
  }

  async function normalizeCompileCommandEntry(entry) {
    if (!entry || typeof entry !== 'object') return;
    const baseDir = typeof entry.directory === 'string' ? entry.directory : '';
    const hasArguments = Array.isArray(entry.arguments);
    const hasCommand = typeof entry.command === 'string' && entry.command.trim().length > 0;
    let tokens = [];
    if (hasArguments) {
      tokens = entry.arguments.map((tok) => (typeof tok === 'string' ? tok : (tok === undefined || tok === null) ? '' : String(tok)));
    } else if (hasCommand) {
      const matches = entry.command.match($.ARGUMENT_TOKEN_PATTERN);
      if (matches) tokens = matches.map($.stripArgumentQuotes);
    }
    if (tokens.length === 0) return;
    const expanded = await expandIprefixInTokens(tokens, baseDir);
    ensureArduinoIncludeDirective(expanded);
    if (hasArguments) entry.arguments = expanded;
    if (hasCommand) {
      entry.command = stringifyCommandTokens(expanded);
    } else if (!hasArguments) {
      entry.command = stringifyCommandTokens(expanded);
    }
  }

  function findSourcePathFromArgs(args) {
    if (!Array.isArray(args)) return '';
    for (let i = args.length - 1; i >= 0; i -= 1) {
      let value = args[i];
      if (typeof value !== 'string') {
        value = value == null ? '' : String(value);
      }
      const trimmed = value.trim();
      if (!trimmed) continue;
      if ($.SOURCE_PATH_PATTERN.test(trimmed)) {
        return trimmed;
      }
    }
    return '';
  }

  function normalizeCompileTaskArgs(args, compileInfo) {
    if (!Array.isArray(args)) return [];
    const normalized = [];
    const skipTokens = new Set(['-E', '-CC', '-w']);
    const objectPathRaw = compileInfo && typeof compileInfo.object_path === 'string'
      ? compileInfo.object_path.trim()
      : '';
    for (let i = 0; i < args.length; i += 1) {
      let token = args[i];
      if (typeof token !== 'string') {
        token = token == null ? '' : String(token);
      }
      if (!token) {
        continue;
      }
      if (skipTokens.has(token)) {
        continue;
      }
      if (token === '-o') {
        let target = objectPathRaw;
        if (!target) {
          const next = i + 1 < args.length ? args[i + 1] : '';
          target = typeof next === 'string' ? next : String(next || '');
        }
        if (target && target !== '/dev/null') {
          normalized.push('-o');
          normalized.push(target);
        }
        if (i + 1 < args.length) {
          i += 1;
        }
        continue;
      }
      if (objectPathRaw && token === '/dev/null') {
        continue;
      }
      normalized.push(token);
    }
    return normalized;
  }

  async function rebuildCompileCommandsFromCache(sketchDir, buildPath) {
    if (!buildPath) return [];
    const includesUri = $.vscode.Uri.file(path.join(buildPath, 'includes.cache'));
    if (!(await $.pathExists(includesUri))) return [];
    let payloadText = '';
    try {
      payloadText = await $.readTextFile(includesUri);
    } catch (_) {
      return [];
    }
    let payload;
    try {
      payload = JSON.parse(payloadText);
    } catch (_) {
      return [];
    }
    if (!Array.isArray(payload)) return [];
    let baseDirectory = typeof sketchDir === 'string' && sketchDir ? sketchDir : '';
    try {
      const optionsUri = $.vscode.Uri.file(path.join(buildPath, 'build.options.json'));
      if (await $.pathExists(optionsUri)) {
        const raw = await $.readTextFile(optionsUri);
        const json = JSON.parse(raw);
        if (json && typeof json.sketchLocation === 'string' && json.sketchLocation.trim()) {
          baseDirectory = json.sketchLocation.trim();
        }
      }
    } catch (_) {
      // Ignore build.options.json failures and fall back to sketchDir.
    }
    const results = [];
    for (const entry of payload) {
      if (!entry || typeof entry !== 'object') continue;
      const task = entry.compile_task;
      const compileInfo = entry.compile || {};
      if (!task || typeof task !== 'object') continue;
      const args = Array.isArray(task.args) ? task.args : [];
      if (args.length === 0) continue;
      const sourcePath = typeof compileInfo.source_path === 'string' && compileInfo.source_path.trim()
        ? compileInfo.source_path.trim()
        : findSourcePathFromArgs(args);
      if (!sourcePath) continue;
      const normalizedArgs = normalizeCompileTaskArgs(args, compileInfo);
      if (normalizedArgs.length === 0) continue;
      let resolvedSource = sourcePath;
      try {
        resolvedSource = path.normalize(sourcePath);
      } catch (_) {
        resolvedSource = sourcePath;
      }
      let resolvedDir = baseDirectory;
      if (!resolvedDir) {
        try {
          resolvedDir = path.dirname(resolvedSource);
        } catch (_) {
          resolvedDir = sketchDir || '';
        }
      }
      results.push({
        directory: resolvedDir,
        arguments: normalizedArgs.map((value) => {
          if (typeof value === 'string') return value;
          if (value == null) return '';
          return String(value);
        }),
        file: resolvedSource
      });
    }
    return results;
  }

  async function updateCompileCommandsFromBuild(sketchDir, buildPath) {
    try {
      const sourcePath = path.join(buildPath, 'compile_commands.json');
      const sourceUri = $.vscode.Uri.file(sourcePath);
      const sourceExists = await $.pathExists(sourceUri);
      let parsed;
      let invalidFormat = false;
      let usedFallback = false;
      try {
        if (sourceExists) {
          const raw = await $.readTextFile(sourceUri);
          parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) {
            invalidFormat = true;
          }
        }
      } catch (err) {
        $.getOutput().appendLine($.t('compileCommandsParseError', { msg: err.message }));
      }

      if (!Array.isArray(parsed)) {
        const fallback = await rebuildCompileCommandsFromCache(sketchDir, buildPath);
        if (Array.isArray(fallback) && fallback.length > 0) {
          parsed = fallback;
          usedFallback = true;
        } else {
          if (!sourceExists) {
            $.getOutput().appendLine($.t('compileCommandsSourceMissing', { path: sourcePath }));
          } else if (invalidFormat) {
            $.getOutput().appendLine($.t('compileCommandsInvalidFormat'));
          }
          return -1;
        }
      }
      const filtered = [];
      let workspaceInoMapPromise;
      const getWorkspaceInoMap = async () => {
        if (!workspaceInoMapPromise) {
          workspaceInoMapPromise = (async () => {
            const map = new Map();
            try {
              const files = $.filterUrisOutsideBuild(await $.vscode.workspace.findFiles('**/*.ino'));
              for (const uri of files) {
                try {
                  const fsPath = path.normalize(uri.fsPath);
                  const base = path.basename(fsPath).toLowerCase();
                  if (!map.has(base)) {
                    map.set(base, fsPath);
                  }
                } catch (_) { }
              }
            } catch (_) { }
            return map;
          })();
        }
        return workspaceInoMapPromise;
      };
      const resolveWorkspaceIno = async (inoName) => {
        if (!inoName) return '';
        try {
          const map = await getWorkspaceInoMap();
          return map.get(inoName.toLowerCase()) || '';
        } catch (_) {
          return '';
        }
      };
      const normalizeForCompare = (p) => path.normalize(p || '').replace(/\\+/g, '/').toLowerCase();
      const buildRootNorm = buildPath ? normalizeForCompare(buildPath) : '';
      const buildRootWithSep = buildRootNorm && !buildRootNorm.endsWith('/') ? `${buildRootNorm}/` : buildRootNorm;

      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const fileValue = typeof entry.file === 'string' ? entry.file : '';
        if (!fileValue) continue;
        const dirValue = typeof entry.directory === 'string' ? entry.directory : '';
        let absFile = '';
        try {
          if (path.isAbsolute(fileValue)) absFile = path.normalize(fileValue);
          else if (dirValue) absFile = path.normalize(path.resolve(dirValue, fileValue));
          else absFile = path.normalize(path.resolve(fileValue));
        } catch {
          absFile = '';
        }

        const normalizedFile = absFile || (path.isAbsolute(fileValue) ? path.normalize(fileValue) : '');
        const compareFile = normalizedFile ? normalizeForCompare(normalizedFile) : '';
        const workspaceFile = normalizedFile ? $.isWorkspaceFile(normalizedFile) : false;
        const inBuildPath = buildRootNorm && compareFile
          ? (compareFile === buildRootNorm || (buildRootWithSep && compareFile.startsWith(buildRootWithSep)))
          : false;

        if (!workspaceFile && !inBuildPath) continue;

        let targetFile = normalizedFile || path.normalize(fileValue);
        if (!targetFile) continue;
        if (/\.ino\.cpp$/i.test(targetFile)) {
          const resolved = await resolveWorkspaceIno(path.basename(targetFile).replace(/\.cpp$/i, ''));
          if (!resolved) continue;
          targetFile = path.normalize(resolved);
        }
        const clone = JSON.parse(JSON.stringify(entry));
        await normalizeCompileCommandEntry(clone);
        const outputFile = path.basename(targetFile) || path.basename(fileValue);
        if (!outputFile) continue;
        clone.file = outputFile;
        filtered.push(clone);
      }
      if (filtered.length === 0) {
        return 0;
      }

      if (usedFallback) {
        $.getOutput().appendLine($.t('compileCommandsRebuiltFromCache', { count: filtered.length }));
      }

      const outputInfo = resolveCompileCommandsOutput(sketchDir);
      const vscodeDirUri = $.vscode.Uri.file(outputInfo.vscodeDir);
      try { await $.vscode.workspace.fs.createDirectory(vscodeDirUri); } catch { }
      const destUri = outputInfo.destUri;

      let existing = [];
      if (await $.pathExists(destUri)) {
        try {
          const raw = await $.readTextFile(destUri);
          const arr = JSON.parse(raw);
          if (Array.isArray(arr)) existing = arr;
        } catch {
          existing = [];
        }
      }

      const result = [];
      const indexByKey = new Map();
      const makeKey = (entry) => {
        const dir = typeof entry.directory === 'string' ? entry.directory : '';
        const file = typeof entry.file === 'string' ? entry.file : '';
        const normDir = dir ? path.normalize(dir) : '';
        const normFile = file ? path.normalize(file) : '';
        return `${normDir}||${normFile}`;
      };
      const pushEntry = (entry, overwrite = true) => {
        const key = makeKey(entry);
        if (!key) return;
        if (indexByKey.has(key)) {
          if (overwrite) {
            result[indexByKey.get(key)] = entry;
          }
        } else {
          indexByKey.set(key, result.length);
          result.push(entry);
        }
      };

      for (const entry of filtered) {
        pushEntry(entry, true);
      }

      for (const entry of existing) {
        if (!entry || typeof entry !== 'object') continue;
        const fileValue = typeof entry.file === 'string' ? entry.file : '';
        if (!fileValue) continue;
        const dirValue = typeof entry.directory === 'string' ? entry.directory : '';
        let absFile = '';
        try {
          if (path.isAbsolute(fileValue)) absFile = path.normalize(fileValue);
          else if (dirValue) absFile = path.normalize(path.resolve(dirValue, fileValue));
          else absFile = path.normalize(path.resolve(fileValue));
        } catch {
          absFile = '';
        }
        const normalizedFile = absFile || (path.isAbsolute(fileValue) ? path.normalize(fileValue) : path.normalize(fileValue));
        let workspaceFile = absFile ? $.isWorkspaceFile(absFile) : false;
        const isBareIno = /\.ino$/i.test(normalizedFile);
        const isInoCpp = /\.ino\.cpp$/i.test(normalizedFile);

        if (!workspaceFile && isBareIno) {
          const resolved = await resolveWorkspaceIno(path.basename(normalizedFile));
          if (!resolved) continue;
          absFile = resolved;
          workspaceFile = true;
        }

        if (!workspaceFile && isInoCpp) {
          const resolved = await resolveWorkspaceIno(path.basename(normalizedFile).replace(/\.cpp$/i, ''));
          if (!resolved) continue;
          absFile = resolved;
          workspaceFile = true;
        }

        if (!workspaceFile) continue;

        const clone = JSON.parse(JSON.stringify(entry));
        if (absFile) clone.file = absFile;
        await normalizeCompileCommandEntry(clone);
        const outputFile = path.basename(absFile || normalizedFile) || path.basename(fileValue);
        if (!outputFile) continue;
        clone.file = outputFile;
        pushEntry(clone, false);
      }

      await $.writeTextFile(destUri, JSON.stringify(result, null, 2) + '\n');
      return filtered.length;
    } catch (err) {
      $.getOutput().appendLine(`[warn] ${err.message}`);
      return -1;
    }
  }

  async function reportAssetsEmbedDiagnostics(sketchDir) {
    if (!$.assetsDiagnostics) return;
    const sketchKey = normalizeSketchKey(sketchDir);
    const { detectSketchAssetFolders, inspectAssetFolder } = await $.getEmbedAssetTool();
    const folders = await detectSketchAssetFolders(sketchDir);
    if (!folders.length) {
      clearUnusedAssetDiagnostics(sketchKey);
      return;
    }
    const processed = new Set();
    for (const folderName of folders) {
      const assetsPath = path.join(sketchDir, folderName);
      const inspected = await inspectAssetFolder(assetsPath);
      const headerUri = $.vscode.Uri.file(inspected.headerPath);
      const diagKey = makeAssetsDiagKey(sketchKey, folderName);
      processed.add(diagKey);
      const entries = inspected.entries;
      if (!entries.length) {
        clearAssetsDiagnostic(diagKey);
        continue;
      }
      let newest = 0;
      let newestFile = entries[0]?.relative || '';
      for (const entry of entries) {
        const mtime = entry.mtime || 0;
        if (mtime > newest) {
          newest = mtime;
          newestFile = entry.relative;
        }
      }
      let headerExists = await $.pathExists(headerUri);
      let headerMtime = 0;
      if (headerExists) {
        try {
          const stat = await $.vscode.workspace.fs.stat(headerUri);
          headerMtime = stat && typeof stat.mtime === 'number' ? stat.mtime : 0;
        } catch {
          headerExists = false;
          headerMtime = 0;
        }
      }
      if (!headerExists || headerMtime < newest) {
        let targetUri = headerExists ? headerUri : await $.getPrimaryInoUri(sketchDir);
        if (!targetUri) targetUri = headerUri;
        const message = headerExists
          ? $.t('embedAssetsOutdated', { file: newestFile, folder: folderName, header: headerUri.fsPath })
          : $.t('embedAssetsMissing', { file: newestFile, folder: folderName, header: headerUri.fsPath });
        setAssetsDiagnostic(diagKey, targetUri, message);
      } else {
        clearAssetsDiagnostic(diagKey);
      }
    }
    clearUnusedAssetDiagnostics(sketchKey, processed);
  }

  function normalizeSketchKey(sketchDir) {
    return path.normalize(String(sketchDir || '')).toLowerCase();
  }

  function makeAssetsDiagKey(sketchKey, folderName) {
    return `${sketchKey}::${String(folderName || $.DEFAULT_ASSETS_DIR).toLowerCase()}`;
  }

  function setAssetsDiagnostic(key, targetUri, message) {
    try {
      const prevPath = $.assetsDiagTargets.get(key);
      const targetPath = targetUri.fsPath;
      if (prevPath && prevPath !== targetPath) {
        $.assetsDiagnostics.delete($.vscode.Uri.file(prevPath));
      }
      const diagnostic = new $.vscode.Diagnostic(
        new $.vscode.Range(new $.vscode.Position(0, 0), new $.vscode.Position(0, 1)),
        message,
        $.vscode.DiagnosticSeverity.Warning
      );
      diagnostic.source = 'arduino-cli-wrapper';
      $.assetsDiagnostics.set(targetUri, [diagnostic]);
      $.assetsDiagTargets.set(key, targetPath);
    } catch { }
  }

  function clearAssetsDiagnostic(key) {
    try {
      const prevPath = $.assetsDiagTargets.get(key);
      if (prevPath) {
        $.assetsDiagnostics.delete($.vscode.Uri.file(prevPath));
        $.assetsDiagTargets.delete(key);
      }
    } catch { }
  }

  function clearUnusedAssetDiagnostics(sketchKey, keepKeys) {
    try {
      const prefix = `${sketchKey}::`;
      const removals = [];
      for (const key of $.assetsDiagTargets.keys()) {
        if (!key.startsWith(prefix)) continue;
        if (keepKeys && keepKeys.has(key)) continue;
        removals.push(key);
      }
      for (const key of removals) {
        const prevPath = $.assetsDiagTargets.get(key);
        if (prevPath) {
          $.assetsDiagnostics.delete($.vscode.Uri.file(prevPath));
        }
        $.assetsDiagTargets.delete(key);
      }
    } catch { }
  }

  return {
    containsWarningsFlag,
    normalizeIncludePath,
    resolveIncludePath,
    commandConfigureIntelliSense,
    parseShowPropertiesOutput,
    hasBuildExtraFlagsArg,
    appendExtraFlagsFromFile,
    joinBuildFlagValue,
    buildShowPropertiesArgs,
    decideFlagTarget,
    injectBuildFlags,
    compileWithIntelliSense,
    ensureCompileCommandsSetting,
    updateCompileDiagnosticsFromStderr,
    parseCompilerDiagnostics,
    normalizeCompilerDiagnosticPath,
    extractWarningCodeFromMessage,
    joinIprefixPath,
    needsCommandQuoting,
    quoteCommandToken,
    stringifyCommandTokens,
    ensureArduinoIncludeDirective,
    resolveCompileCommandsOutput,
    readResponseFileArgs,
    expandIprefixInTokens,
    normalizeCompileCommandEntry,
    findSourcePathFromArgs,
    normalizeCompileTaskArgs,
    rebuildCompileCommandsFromCache,
    updateCompileCommandsFromBuild,
    reportAssetsEmbedDiagnostics,
    normalizeSketchKey,
    makeAssetsDiagKey,
    setAssetsDiagnostic,
    clearAssetsDiagnostic,
    clearUnusedAssetDiagnostics
  };
};
