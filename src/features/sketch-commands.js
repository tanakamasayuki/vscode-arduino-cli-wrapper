'use strict';
// Compile / Upload / Clean Compile / Export Binaries commands (palette and tree actions).
const path = require('path');
const { getBuildPropertyValue, parseEsptoolPatternArgs, stripWrappingQuotes } = require('./esp-tools');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: commandMonitor, commandSetFqbn, compileWithIntelliSense, convertPathForWindowsCli, createCancellationError, detectBuildPathForCompile, ensureCliReady, ensureLocalBuildPath, findSketchYamlEntries, formatDurationSeconds, getArduinoService, getConfig, getOutput, getSelectedProfileState, getStoredPortInfo, isDaemonUnavailableError, isNoPortSelected, parseBuildCheckJson, pathExists, pathExistsSafe, pickInoFromWorkspace, portContainsIpAddress, progressWasAborted, quoteArg, readSketchYamlInfo, rememberSelectedProfile, resolveProfileName, runArduinoCliUpdate, runCli, runWindowsCli, runWithNotificationProgress, sanitizeProfileFolderName, shouldUseWindowsSerial, showError, t, windowsDrivePathToWsl, withWindowsInstance, writeTextFile
 * values: ANSI, PROGRESS_BUSY, PROGRESS_CANCELLED, STATE_FQBN, _isWslEnv, extContext, grpcCompile, grpcProgress, grpcUpload, monitorTerminal, notificationProgressToken, vscode
 */
module.exports = function createSketchCommands($) {
  function hasUploadPasswordField(args) {
    if (!Array.isArray(args) || args.length === 0) return false;
    for (let i = 0; i < args.length; i += 1) {
      const token = args[i];
      if (token === '--upload-field') {
        const next = args[i + 1];
        if (typeof next === 'string' && next.startsWith('password=')) return true;
      } else if (typeof token === 'string' && token.startsWith('--upload-field=')) {
        if (token.includes('password=')) return true;
      }
    }
    return false;
  }

  function hasInputDirFlag(args) {
    for (let i = 0; i < args.length; i += 1) {
      const value = args[i];
      if (value === '--input-dir') return true;
      if (typeof value === 'string' && value.startsWith('--input-dir=')) return true;
    }
    return false;
  }

  /**
   * Compile the current sketch directory.
   * Prefers sketch.yaml profiles when available; otherwise uses FQBN.
   * While compiling, parse include paths and update IntelliSense.
   */
  async function commandCompile(options = {}) {
    const { exportBinaries = false, jsonOutput = false } = options || {};
    if (!(await $.ensureCliReady())) return;
    // If a sketch/profile is selected via status bar, use it directly to avoid
    // prompting the user each time. Otherwise fall back to picking an .ino.
    let sketchDir;
    try {
      const sel = $.getSelectedProfileState();
      if (sel && sel.sketchDir) {
        sketchDir = sel.sketchDir;
      }
    } catch (_) { /* ignore */ }
    if (!sketchDir) {
      const ino = await $.pickInoFromWorkspace();
      if (!ino) return;
      sketchDir = path.dirname(ino);
    }
    const cfg = $.getConfig();
    const channel = $.getOutput();

    // Prefer sketch.yaml profile if present
    const yamlInfo = await $.readSketchYamlInfo(sketchDir);
    let args = ['compile'];
    if (cfg.verbose) args.push('--verbose');
    let selectedProfile = '';
    let resolvedFqbn = '';
    if (yamlInfo && yamlInfo.profiles.length > 0) {
      // If user previously selected a profile via status bar and it matches
      // this sketch, prefer that without prompting.
      const sel = $.getSelectedProfileState();
      if (sel && sel.sketchDir === sketchDir && sel.profile && yamlInfo.profiles.indexOf(sel.profile) >= 0) {
        selectedProfile = sel.profile;
      } else {
        selectedProfile = await $.resolveProfileName(yamlInfo);
        if (!selectedProfile) return; // user cancelled
      }
      channel.appendLine(`[compile] Using profile from sketch.yaml: ${selectedProfile}`);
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
    if (exportBinaries) {
      if (!args.includes('--export-binaries')) args.push('--export-binaries');
      channel.appendLine($.t('compileExportBinariesNotice'));
    }
    if (jsonOutput && !args.includes('--json')) {
      args.push('--json');
    }
    args.push(sketchDir);
    try {
      const opts = selectedProfile
        ? { profileName: selectedProfile }
        : { fqbn: resolvedFqbn };
      const durationLabel = exportBinaries ? $.t('compileExportBinariesDurationLabel') : 'compile';
      const result = await $.compileWithIntelliSense(sketchDir, args, opts);
      if (exportBinaries && result && !$.progressWasAborted(result)) {
        await handleExportBinariesArtifacts({
          sketchDir,
          channel,
          compileResult: result,
          profileName: selectedProfile,
          fqbnHint: resolvedFqbn
        });
      }
      if (result && typeof result.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: durationLabel,
          seconds: $.formatDurationSeconds(result.durationMs)
        }));
      }
      return result;
    } catch (e) {
      const durationLabel = exportBinaries ? $.t('compileExportBinariesDurationLabel') : 'compile';
      if (exportBinaries && e && e.stdout && typeof e.stdout === 'string') {
        try {
          await handleExportBinariesArtifacts({
            sketchDir,
            channel,
            compileResult: { stdout: e.stdout, stderr: e.stderr || '', durationMs: e.durationMs },
            profileName: selectedProfile,
            fqbnHint: resolvedFqbn
          });
        } catch (_) { /* ignore secondary errors */ }
      }
      if (e && typeof e.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: durationLabel,
          seconds: $.formatDurationSeconds(e.durationMs)
        }));
      }
      $.showError(e);
    }
  }

  async function commandCompileExportBinaries() {
    return commandCompile({ exportBinaries: true, jsonOutput: true });
  }

  /**
   * Upload the current sketch: builds first (with streaming IntelliSense
   * updates), then runs `arduino-cli upload` with profile/FQBN and port.
   */
  async function commandUpload() {
    if (!(await $.ensureCliReady())) return;
    // Prefer selected profile/sketch from status bar when available so
    // status-bar Upload uses the displayed profile without asking again.
    let sketchDir;
    try {
      const sel = $.getSelectedProfileState();
      if (sel && sel.sketchDir) sketchDir = sel.sketchDir;
    } catch (_) { /* ignore */ }
    if (!sketchDir) {
      const ino = await $.pickInoFromWorkspace();
      if (!ino) return;
      sketchDir = path.dirname(ino);
    }
    const cfg = $.getConfig();
    const channel = $.getOutput();

    // Require port selection before proceeding (fail fast)
    const storedPortInfo = $.getStoredPortInfo();
    const noPortSelected = $.isNoPortSelected(storedPortInfo);
    const currentPort = storedPortInfo.cliPort;
    if (!currentPort && !noPortSelected) {
      $.vscode.window.showErrorMessage($.t('portUnsetWarn'));
      return;
    }

    // Prefer sketch.yaml profile if present
    const yamlInfo = await $.readSketchYamlInfo(sketchDir);
    // Build first before upload
    const compileArgs = ['compile'];
    if (cfg.verbose) compileArgs.push('--verbose');
    let selectedProfile = '';
    let resolvedFqbn = '';
    if (yamlInfo && yamlInfo.profiles.length > 0) {
      // Prefer status-bar selected profile if it matches this sketch.
      const sel = $.getSelectedProfileState();
      if (sel && sel.sketchDir === sketchDir && sel.profile && yamlInfo.profiles.indexOf(sel.profile) >= 0) {
        selectedProfile = sel.profile;
      } else {
        selectedProfile = await $.resolveProfileName(yamlInfo);
        if (!selectedProfile) return;
      }
      channel.appendLine(`[upload] Using profile from sketch.yaml: ${selectedProfile}`);
      compileArgs.push('--profile', selectedProfile);
      await $.rememberSelectedProfile(sketchDir, selectedProfile);
    } else {
      resolvedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
      if (!resolvedFqbn) {
        const set = await $.commandSetFqbn(true);
        if (!set) return;
        resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || '';
      }
      compileArgs.push('--fqbn', resolvedFqbn);
    }
    compileArgs.push(sketchDir);

    // Prepare arguments for upload
    const uploadArgs = ['upload', '--verbose'];
    if (yamlInfo && yamlInfo.profiles.length > 0) {
      // Use profile already chosen above, or fallback to lastResolved or a prompt.
      const profile = selectedProfile || yamlInfo.lastResolved || await $.resolveProfileName(yamlInfo);
      if (!profile) return;
      uploadArgs.push('--profile', profile);
      // If a port is already selected, pass it explicitly even when using profile
      const selectedPortInfo = $.getStoredPortInfo();
      const selectedPort = selectedPortInfo.cliPort;
      if (selectedPort) uploadArgs.push('-p', selectedPort);
    } else {
      let portInfo = $.getStoredPortInfo();
      let port = portInfo.cliPort;
      if (!resolvedFqbn) {
        const set = await $.commandSetFqbn(true);
        if (!set) return;
        resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || '';
      }
      if (resolvedFqbn) uploadArgs.push('--fqbn', resolvedFqbn);
      if (port) uploadArgs.push('-p', port);
    }
    try {
      if (noPortSelected) {
        channel.appendLine($.t('uploadNoSerialInfo'));
      }
      // Update IntelliSense during compile
      const compileOpts = selectedProfile ? { profileName: selectedProfile } : { fqbn: resolvedFqbn };
      const compileResult = await $.compileWithIntelliSense(sketchDir, compileArgs, compileOpts);
      if ($.progressWasAborted(compileResult)) return;
      if (compileResult && typeof compileResult.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'upload',
          seconds: $.formatDurationSeconds(compileResult.durationMs)
        }));
      }

      // If a serial monitor is open, close it before upload to avoid port conflicts
      let reopenMonitorAfter = false;
      if ($.monitorTerminal) {
        try { $.monitorTerminal.dispose(); } catch (_) { }
        $.monitorTerminal = undefined;
        reopenMonitorAfter = true;
      }

      const uploadProgressTitle = $.t('uploadProgressTitle');
      const uploadProgressMessage = selectedProfile
        ? $.t('uploadProgressMessageProfile', { profile: selectedProfile })
        : (resolvedFqbn
          ? $.t('uploadProgressMessageFqbn', { fqbn: resolvedFqbn })
          : $.t('uploadProgressMessage'));
      const uploadParams = {
        sketchDir,
        baseArgs: uploadArgs,
        compileArgs,
        buildProfile: selectedProfile,
        buildFqbn: resolvedFqbn,
        buildPath: compileResult && compileResult.buildPath ? compileResult.buildPath : '',
        yamlInfo,
        cfg
      };
      const uploadOutcome = await $.runWithNotificationProgress({
        location: $.vscode.ProgressLocation.Notification,
        title: uploadProgressTitle
      }, async (progress) => {
        if (uploadProgressMessage) progress.report({ message: uploadProgressMessage });
        await performUploadWithPortStrategy(uploadParams);
      });
      if ($.progressWasAborted(uploadOutcome)) {
        if (reopenMonitorAfter) {
          try { await $.commandMonitor(); } catch (_) { }
        }
        return;
      }

      if (reopenMonitorAfter) {
        // After upload, wait a bit for the port to settle before reopening monitor
        await new Promise((res) => setTimeout(res, 1500));
        await $.commandMonitor();
      }
    } catch (e) {
      if (e && typeof e.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'upload',
          seconds: $.formatDurationSeconds(e.durationMs)
        }));
      }
      $.showError(e);
    }
  }

  async function performUploadWithPortStrategy(params) {
    const { sketchDir } = params;
    if (!sketchDir) throw new Error('Sketch directory is required for upload');
    const cfg = params.cfg || $.getConfig();
    const baseArgs = Array.isArray(params.baseArgs) ? params.baseArgs.slice() : ['upload'];
    if (baseArgs.length === 0 || baseArgs[0] !== 'upload') baseArgs.unshift('upload');
    if (!baseArgs.includes('--verbose')) baseArgs.splice(1, 0, '--verbose');
    const displayBaseArgs = baseArgs.slice();
    const compileArgs = Array.isArray(params.compileArgs) ? params.compileArgs.slice() : ['compile', sketchDir];
    const buildProfile = params.buildProfile || '';
    const buildFqbn = params.buildFqbn || '';

    // The compile step reports its build path; otherwise resolve it like before.
    let buildPath = params.buildPath || '';
    if (!buildPath && cfg.localBuildPath) {
      try {
        buildPath = await $.ensureLocalBuildPath(sketchDir, buildProfile, buildFqbn);
      } catch (_) {
        buildPath = '';
      }
    }
    if (!buildPath) {
      try {
        buildPath = await $.detectBuildPathForCompile(cfg.exe || 'arduino-cli', Array.isArray(cfg.extra) ? cfg.extra : [], compileArgs, sketchDir);
      } catch (_) {
        buildPath = '';
      }
    }

    const portInfo = $.getStoredPortInfo();
    const otaPortCandidate = portInfo?.cliPort || '';
    let otaPasswordDisplayToken = '';
    let otaPasswordDisplayTokenLinux = '';
    let otaPasswordDisplayTokenWindows = '';
    const otaDisplayFieldInjected = $.portContainsIpAddress(otaPortCandidate) && !hasUploadPasswordField(baseArgs);
    if (otaDisplayFieldInjected) {
      const otaPasswordValue = Object.prototype.hasOwnProperty.call(process.env, 'ARDUINO_CLI_OTA_PASSWORD')
        ? String(process.env.ARDUINO_CLI_OTA_PASSWORD || '')
        : '';
      baseArgs.push('--upload-field');
      baseArgs.push(`password=${otaPasswordValue}`);
      displayBaseArgs.push('--upload-field');
      otaPasswordDisplayTokenLinux = 'password=$ARDUINO_CLI_OTA_PASSWORD';
      otaPasswordDisplayTokenWindows = 'password=%ARDUINO_CLI_OTA_PASSWORD%';
      otaPasswordDisplayToken = process.platform === 'win32' ? otaPasswordDisplayTokenWindows : otaPasswordDisplayTokenLinux;
      displayBaseArgs.push(otaPasswordDisplayToken);
    }
    const windowsCandidate = $.shouldUseWindowsSerial(portInfo);

    if (windowsCandidate) {
      const sketchWinPath = await $.convertPathForWindowsCli(sketchDir);
      const buildWinPath = buildPath ? await $.convertPathForWindowsCli(buildPath) : '';
      if (sketchWinPath && buildWinPath) {
        const options = baseArgs.slice(1);
        const displayOptions = displayBaseArgs.slice(1).map((arg) => {
          if (!otaDisplayFieldInjected) return arg;
          if (arg === otaPasswordDisplayToken || arg === otaPasswordDisplayTokenLinux) {
            return otaPasswordDisplayTokenWindows || 'password=%ARDUINO_CLI_OTA_PASSWORD%';
          }
          return arg;
        });
        const windowsArgs = ['upload', sketchWinPath, ...options];
        const windowsDisplayArgs = ['upload', sketchWinPath, ...displayOptions];
        if (!hasInputDirFlag(windowsArgs) && buildWinPath) {
          windowsArgs.push('--input-dir', buildWinPath);
          windowsDisplayArgs.push('--input-dir', buildWinPath);
        }
        // Resident Windows daemon first (paths are already converted for Windows).
        const viaWindowsGrpc = await runUploadArgsViaGrpc(windowsArgs, { displayArgs: windowsDisplayArgs, windows: true });
        if (viaWindowsGrpc) {
          if (viaWindowsGrpc.code !== 0) throw new Error(`arduino-cli exited with code ${viaWindowsGrpc.code}`);
          return;
        }
        try {
          await $.runWindowsCli(windowsArgs, { logArgs: windowsDisplayArgs });
          return;
        } catch (err) {
          const msg = err && err.message ? err.message : String(err || 'unknown');
          $.getOutput().appendLine($.t('cliWindowsUploadFallback', { msg }));
        }
      }
    }

    const linuxArgs = baseArgs.slice();
    linuxArgs.push(sketchDir);
    const displayLinuxArgs = displayBaseArgs.slice().map((arg) => {
      if (!otaDisplayFieldInjected) return arg;
      if (arg === otaPasswordDisplayTokenWindows && process.platform !== 'win32') {
        return otaPasswordDisplayTokenLinux || 'password=$ARDUINO_CLI_OTA_PASSWORD';
      }
      return arg;
    });
    displayLinuxArgs.push(sketchDir);
    if (!hasInputDirFlag(linuxArgs) && buildPath) {
      linuxArgs.push('--input-dir', buildPath);
      displayLinuxArgs.push('--input-dir', buildPath);
    }
    const viaGrpc = await runUploadArgsViaGrpc([...(Array.isArray(cfg.extra) ? cfg.extra : []), ...linuxArgs], { displayArgs: displayLinuxArgs });
    if (viaGrpc) {
      if (viaGrpc.code !== 0) throw new Error(`arduino-cli exited with code ${viaGrpc.code}`);
      return;
    }
    await $.runCli(linuxArgs, { cwd: sketchDir, forceSpawn: true, logArgs: displayLinuxArgs });
  }

  /**
   * Run a CLI-style upload argument list over gRPC, printing to the output
   * channel like runCli (displayArgs hide secrets such as the OTA password).
   * Returns null when gRPC cannot be used, otherwise {code} (1 on failure).
   */
  async function runUploadArgsViaGrpc(finalArgs, { displayArgs, windows = false } = {}) {
    const parsed = $.grpcUpload.parseUploadArgs(finalArgs);
    if (!parsed.ok) return null;
    const channel = $.getOutput();
    const selector = parsed.profile ? { profile: parsed.profile, sketchPath: parsed.sketchPath } : {};
    let client;
    let entry;
    const op = windows ? 'upload (Windows)' : 'upload';
    // Show the command first: initializing a profile instance can download
    // platforms/tools (e.g. the first upload through the Windows daemon).
    channel.show();
    channel.appendLine(`${$.ANSI.cyan}$ arduino-cli ${(displayArgs || finalArgs).map($.quoteArg).join(' ')} (gRPC${windows ? ', Windows' : ''})${$.ANSI.reset}`);
    const progressState = {};
    const onProgress = (p) => {
      const line = $.grpcProgress.formatDownloadProgress(p && p.downloadProgress, progressState) || $.grpcProgress.formatTaskProgress(p && p.taskProgress);
      if (line) channel.appendLine(line);
    };
    try {
      if (windows) {
        await $.withWindowsInstance((c, instance, e) => { client = c; entry = e; }, selector, { onProgress });
      } else {
        const service = $.getArduinoService();
        client = await service.getClient();
        entry = await service.getInstance(selector, { onProgress });
      }
    } catch (err) {
      channel.appendLine($.t('daemonFallback', { op, msg: err && err.message ? err.message : String(err) }));
      return null;
    }
    const token = $.notificationProgressToken;
    const controller = new AbortController();
    let cancelDisposable;
    if (token && typeof token.onCancellationRequested === 'function') {
      if (token.isCancellationRequested) controller.abort();
      else cancelDisposable = token.onCancellationRequested(() => controller.abort());
    }
    try {
      const port = await $.grpcUpload.resolveUploadPort(parsed, entry.profile, async (address, protocol) => {
        try {
          const list = await client.unary('boardList', { instance: entry.instance, timeout: '1000' });
          return $.grpcUpload.findPortInBoardList(list, address, protocol);
        } catch (_) {
          return null;
        }
      });
      const request = $.grpcUpload.buildUploadRequest(parsed, { instance: entry.instance, profile: entry.profile, port });
      const write = (text) => channel.append(text);
      await $.grpcCompile.streamOutputCall(client, 'upload', request, { onOut: write, onErr: write, signal: controller.signal });
      channel.appendLine(`${$.ANSI.bold}${$.ANSI.green}[exit 0]${$.ANSI.reset}`);
      return { code: 0 };
    } catch (err) {
      if (controller.signal.aborted) throw $.createCancellationError();
      if ($.isDaemonUnavailableError(err) && !err.out && !err.err) {
        channel.appendLine($.t('daemonFallback', { op, msg: err && err.message ? err.message : String(err) }));
        return null;
      }
      channel.appendLine(`Error during Upload: ${err && err.message ? err.message : String(err)}`);
      channel.appendLine(`${$.ANSI.bold}${$.ANSI.green}[exit 1]${$.ANSI.reset}`);
      return { code: 1 };
    } finally {
      if (cancelDisposable && typeof cancelDisposable.dispose === 'function') cancelDisposable.dispose();
    }
  }

  // Run helpers for explicit profile
  async function runCompileFor(sketchDir, profile) {
    if (!(await $.ensureCliReady())) return;
    if (sketchDir && profile) {
      await $.rememberSelectedProfile(sketchDir, profile);
    }
    const cfg = $.getConfig();
    const channel = $.getOutput();
    const args = ['compile'];
    if (cfg.verbose) args.push('--verbose');
    let resolvedFqbn = '';
    if (profile) {
      args.push('--profile', profile);
    } else {
      // fallback to FQBN/state
      resolvedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
      if (!resolvedFqbn) { const set = await $.commandSetFqbn(true); if (!set) return; resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || ''; }
      args.push('--fqbn', resolvedFqbn);
    }
    args.push(sketchDir);
    const opts = profile ? { profileName: profile } : { fqbn: resolvedFqbn };
    try {
      const result = await $.compileWithIntelliSense(sketchDir, args, opts);
      if (result && typeof result.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'compile',
          seconds: $.formatDurationSeconds(result.durationMs)
        }));
      }
    } catch (e) {
      if (e && typeof e.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'compile',
          seconds: $.formatDurationSeconds(e.durationMs)
        }));
      }
      throw e;
    }
  }

  async function runExportBinariesFor(sketchDir, profile) {
    if (!(await $.ensureCliReady())) return;
    if (sketchDir && profile) {
      await $.rememberSelectedProfile(sketchDir, profile);
    }
    const cfg = $.getConfig();
    const channel = $.getOutput();
    const args = ['compile'];
    if (cfg.verbose) args.push('--verbose');
    args.push('--export-binaries', '--json');
    channel.appendLine($.t('compileExportBinariesNotice'));
    let resolvedFqbn = '';
    if (profile) {
      args.push('--profile', profile);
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
    const opts = profile ? { profileName: profile } : { fqbn: resolvedFqbn };
    const durationLabel = $.t('compileExportBinariesDurationLabel');
    try {
      const result = await $.compileWithIntelliSense(sketchDir, args, opts);
      if (result && !$.progressWasAborted(result)) {
        await handleExportBinariesArtifacts({
          sketchDir,
          channel,
          compileResult: result,
          profileName: profile,
          fqbnHint: resolvedFqbn
        });
      }
      if (result && typeof result.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: durationLabel,
          seconds: $.formatDurationSeconds(result.durationMs)
        }));
      }
    } catch (e) {
      if (e && e.stdout && typeof e.stdout === 'string') {
        try {
          await handleExportBinariesArtifacts({
            sketchDir,
            channel,
            compileResult: { stdout: e.stdout, stderr: e.stderr || '', durationMs: e.durationMs },
            profileName: profile,
            fqbnHint: resolvedFqbn
          });
        } catch (_) { /* ignore secondary errors */ }
      }
      if (e && typeof e.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: durationLabel,
          seconds: $.formatDurationSeconds(e.durationMs)
        }));
      }
      throw e;
    }
  }

  async function runCleanCompileFor(sketchDir, profile) {
    if (!(await $.ensureCliReady())) return;
    if (sketchDir && profile) {
      await $.rememberSelectedProfile(sketchDir, profile);
    }
    const cfg = $.getConfig();
    const channel = $.getOutput();
    const args = ['compile', '--clean'];
    if (cfg.verbose) args.push('--verbose');
    let resolvedFqbn = '';
    if (profile) {
      args.push('--profile', profile);
    } else {
      resolvedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
      if (!resolvedFqbn) { const set = await $.commandSetFqbn(true); if (!set) return; resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || ''; }
      args.push('--fqbn', resolvedFqbn);
    }
    args.push(sketchDir);
    const opts = profile
      ? { emptyIncludePath: true, profileName: profile }
      : { emptyIncludePath: true, fqbn: resolvedFqbn };
    try {
      const result = await $.compileWithIntelliSense(sketchDir, args, opts);
      if (result && typeof result.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'clean-compile',
          seconds: $.formatDurationSeconds(result.durationMs)
        }));
      }
    } catch (e) {
      if (e && typeof e.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'clean-compile',
          seconds: $.formatDurationSeconds(e.durationMs)
        }));
      }
      throw e;
    }
  }

  async function runUploadFor(sketchDir, profile) {
    if (!(await $.ensureCliReady())) return;
    if (sketchDir && profile) {
      await $.rememberSelectedProfile(sketchDir, profile);
    }
    const cfg = $.getConfig();
    const channel = $.getOutput();
    // Require port
    const portInfoInitial = $.getStoredPortInfo();
    const noPortSelected = $.isNoPortSelected(portInfoInitial);
    const currentPort = portInfoInitial.cliPort;
    if (!currentPort && !noPortSelected) { $.vscode.window.showErrorMessage($.t('portUnsetWarn')); return; }
    // Build args
    const cArgs = ['compile']; if (cfg.verbose) cArgs.push('--verbose');
    const uArgs = ['upload', '--verbose'];
    let yamlInfo;
    try { yamlInfo = await $.readSketchYamlInfo(sketchDir); } catch { yamlInfo = null; }
    let resolvedFqbn = '';
    if (profile) {
      cArgs.push('--profile', profile); uArgs.push('--profile', profile);
    } else {
      resolvedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
      if (!resolvedFqbn) { const set = await $.commandSetFqbn(true); if (!set) return; resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || ''; }
      cArgs.push('--fqbn', resolvedFqbn); uArgs.push('--fqbn', resolvedFqbn);
    }
    const portInfo = $.getStoredPortInfo();
    const port = portInfo.cliPort;
    if (port) uArgs.push('-p', port);
    cArgs.push(sketchDir);
    const opts = profile ? { profileName: profile } : { fqbn: resolvedFqbn };
    let compiledBuildPath = '';
    try {
      if (noPortSelected) {
        channel.appendLine($.t('uploadNoSerialInfo'));
      }
      const result = await $.compileWithIntelliSense(sketchDir, cArgs, opts);
      if ($.progressWasAborted(result)) return;
      if (result && result.buildPath) compiledBuildPath = result.buildPath;
      if (result && typeof result.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'upload',
          seconds: $.formatDurationSeconds(result.durationMs)
        }));
      }
    } catch (e) {
      if (e && typeof e.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'upload',
          seconds: $.formatDurationSeconds(e.durationMs)
        }));
      }
      throw e;
    }
    let reopenMonitorAfter = false;
    if ($.monitorTerminal) { try { $.monitorTerminal.dispose(); } catch (_) { } $.monitorTerminal = undefined; reopenMonitorAfter = true; }
    const uploadProgressTitle = $.t('uploadProgressTitle');
    const uploadProgressMessage = profile
      ? $.t('uploadProgressMessageProfile', { profile })
      : (resolvedFqbn
        ? $.t('uploadProgressMessageFqbn', { fqbn: resolvedFqbn })
        : $.t('uploadProgressMessage'));
    const uploadParams = {
      sketchDir,
      baseArgs: uArgs,
      compileArgs: cArgs,
      buildProfile: profile,
      buildFqbn: resolvedFqbn,
      buildPath: compiledBuildPath,
      cfg,
      yamlInfo
    };
    const uploadOutcome = await $.runWithNotificationProgress({
      location: $.vscode.ProgressLocation.Notification,
      title: uploadProgressTitle
    }, async (progress) => {
      if (uploadProgressMessage) progress.report({ message: uploadProgressMessage });
      await performUploadWithPortStrategy(uploadParams);
    });
    if ($.progressWasAborted(uploadOutcome)) {
      if (reopenMonitorAfter) {
        try { await $.commandMonitor(); } catch (_) { }
      }
      return;
    }
    if (reopenMonitorAfter) { await new Promise(r => setTimeout(r, 1500)); await $.commandMonitor(); }
  }

  /**
   * Perform a clean build by invoking `arduino-cli compile --clean`.
   * Uses profile when available; otherwise requires FQBN.
   */
  /**
   * Compile every profile defined in each sketch.yaml under the workspace.
   * Ignores user compile settings and forces --warnings=all with JSON diagnostics.
   */
  async function deleteSketchBuildFolder(sketchDir, channel) {
    if (!sketchDir) return;
    const buildDir = path.join(sketchDir, 'build');
    const buildUri = $.vscode.Uri.file(buildDir);
    let exists = false;
    try {
      exists = await $.pathExists(buildUri);
    } catch (_) {
      exists = false;
    }
    if (!exists) return;
    channel.appendLine($.t('exportAllDeletingBuild', { path: buildDir }));
    try {
      await $.vscode.workspace.fs.delete(buildUri, { recursive: true, useTrash: false });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err || 'unknown');
      channel.appendLine($.t('exportAllDeleteFailed', { path: buildDir, msg }));
    }
  }

  async function commandExportAllBinaries() {
    if (!(await $.ensureCliReady())) return;
    try {
      await $.runArduinoCliUpdate({ auto: false, skipEnsure: true });
    } catch (err) {
      $.showError(err);
    }
    const folders = $.vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      $.vscode.window.showWarningMessage($.t('exportAllNoWorkspace'));
      return;
    }
    const channel = $.getOutput();
    channel.show();
    const entries = await $.findSketchYamlEntries();
    if (!entries || entries.length === 0) {
      channel.appendLine($.t('exportAllNoSketchYaml'));
      return;
    }
    channel.appendLine($.t('exportAllStart'));
    const totals = { total: 0, success: 0, failed: 0 };
    for (const entry of entries) {
      const { sketchDir, uri, folder } = entry;
      const wsFolder = $.vscode.workspace.getWorkspaceFolder(uri) || folder;
      let sketchLabel = sketchDir;
      if (wsFolder) {
        let rel = path.relative(wsFolder.uri.fsPath, sketchDir);
        if (!rel) rel = '.';
        sketchLabel = `${wsFolder.name}/${rel.split(path.sep).join('/')}`;
      }
      await deleteSketchBuildFolder(sketchDir, channel);
      const yamlInfo = await $.readSketchYamlInfo(sketchDir);
      const profilesRaw = yamlInfo && Array.isArray(yamlInfo.profiles) ? yamlInfo.profiles : [];
      const uniqueProfiles = Array.from(new Set(profilesRaw.filter((p) => typeof p === 'string' && p.trim().length > 0)));
      let profiles = uniqueProfiles;
      if (yamlInfo && yamlInfo.defaultProfile && profiles.includes(yamlInfo.defaultProfile)) {
        profiles = uniqueProfiles.filter((p) => p !== yamlInfo.defaultProfile);
        profiles.push(yamlInfo.defaultProfile);
      }
      if (!profiles || profiles.length === 0) {
        channel.appendLine($.t('exportAllProfileNoProfiles', { sketch: sketchLabel }));
        continue;
      }
      for (const profile of profiles) {
        totals.total += 1;
        channel.appendLine($.t('exportAllProfileStart', { sketch: sketchLabel, profile }));
        try {
          const result = await runExportBinariesFor(sketchDir, profile);
          if (result === $.PROGRESS_BUSY) {
            $.vscode.window.showWarningMessage($.t('progressBusyWarn'));
            return;
          }
          if (result === $.PROGRESS_CANCELLED) {
            return;
          }
          totals.success += 1;
          channel.appendLine($.t('exportAllProfileSuccess', { sketch: sketchLabel, profile }));
        } catch (err) {
          totals.failed += 1;
          const msg = err && err.message ? err.message : String(err || 'unknown');
          channel.appendLine($.t('exportAllProfileFailed', { sketch: sketchLabel, profile, msg }));
        }
      }
    }
    channel.appendLine($.t('exportAllSummary', totals));
  }

  function extractBaseFqbn(fqbn) {
    if (!fqbn) return '';
    const parts = String(fqbn).split(':').filter(Boolean);
    if (parts.length === 0) return '';
    if (parts.length <= 3) return parts.join(':');
    return parts.slice(0, 3).join(':');
  }

  function deriveExportFolderName(fqbn, profileName) {
    const baseFqbn = extractBaseFqbn(fqbn);
    if (baseFqbn) {
      const normalized = baseFqbn.replace(/:/g, '.');
      return $.sanitizeProfileFolderName(normalized);
    }
    if (profileName && typeof profileName === 'string' && profileName.trim()) {
      return $.sanitizeProfileFolderName(profileName);
    }
    return $.sanitizeProfileFolderName('default');
  }

  function normalizeHostFsPath(fsPath) {
    if (typeof fsPath !== 'string' || !fsPath) return '';
    if ($._isWslEnv) {
      return $.windowsDrivePathToWsl(fsPath);
    }
    return fsPath;
  }

  async function ensureExportArtifactsAvailability(segments, exportDir, buildPath, channel) {
    if (!Array.isArray(segments) || !segments.length) return;
    const normalizedBuildPath = buildPath ? normalizeHostFsPath(buildPath) : '';
    for (const segment of segments) {
      if (!segment || !segment.fileName) continue;
      const destPath = path.join(exportDir, segment.fileName);
      if (await $.pathExistsSafe(destPath)) continue;
      const candidates = [];
      if (segment.sourcePath) {
        const normalizedSource = normalizeHostFsPath(segment.sourcePath);
        if (normalizedSource && path.isAbsolute(normalizedSource)) {
          candidates.push(normalizedSource);
        }
      }
      if (normalizedBuildPath && path.isAbsolute(normalizedBuildPath)) {
        candidates.push(path.join(normalizedBuildPath, segment.fileName));
      }
      let source = '';
      for (const candidate of candidates) {
        if (!candidate) continue;
        if (await $.pathExistsSafe(candidate)) {
          source = candidate;
          break;
        }
      }
      if (!source) {
        channel.appendLine($.t('compileExportManifestCopyMissing', { file: segment.fileName }));
        continue;
      }
      try {
        await $.vscode.workspace.fs.copy($.vscode.Uri.file(source), $.vscode.Uri.file(destPath), { overwrite: false });
        channel.appendLine($.t('compileExportManifestCopied', { file: segment.fileName }));
      } catch (err) {
        const msg = err && err.message ? err.message : String(err || 'unknown');
        channel.appendLine($.t('compileExportManifestCopyFailed', { file: segment.fileName, msg }));
      }
    }
  }

  function buildExportManifestPayload({ fqbn, pattern, parsedArgs }) {
    const namedFlags = parsedArgs && parsedArgs.named ? parsedArgs.named : {};
    const shortFlags = parsedArgs && Array.isArray(parsedArgs.shortFlags) ? parsedArgs.shortFlags.slice() : [];
    const commands = parsedArgs && Array.isArray(parsedArgs.commands) ? parsedArgs.commands.slice() : [];
    const segments = parsedArgs && Array.isArray(parsedArgs.segments)
      ? parsedArgs.segments.map((seg) => ({ offset: seg.offset, file: seg.fileName }))
      : [];
    const manifest = {
      version: 1,
      generatedAt: new Date().toISOString(),
      fqbn: fqbn || '',
      tool: 'esptool_py',
      pattern: pattern || '',
      flags: { ...namedFlags },
      shortFlags: shortFlags.map((entry) => ({ flag: entry.flag, value: entry.value })),
      commands,
      segments
    };
    if (shortFlags.some((entry) => entry && entry.flag === '-z')) {
      manifest.compress = true;
    }
    return manifest;
  }

  async function handleExportBinariesArtifacts({ sketchDir, channel, compileResult, profileName = '', fqbnHint = '' }) {
    if (!compileResult || $.progressWasAborted(compileResult)) return;
    const parsed = $.parseBuildCheckJson(compileResult.stdout || '');
    if (!parsed.data) {
      if (parsed.error) {
        channel.appendLine($.t('compileExportManifestParseFailed', { msg: parsed.error }));
      }
      return;
    }
    const data = parsed.data;
    const builder = data && typeof data === 'object' ? (data.builder_result || {}) : {};
    const buildProps = Array.isArray(builder.build_properties) ? builder.build_properties : [];
    const rawPatternArgs = getBuildPropertyValue(buildProps, 'tools.esptool_py.upload.pattern_args');
    if (!rawPatternArgs) {
      channel.appendLine($.t('compileExportManifestSkip'));
      return;
    }
    const patternArgs = stripWrappingQuotes(rawPatternArgs);
    if (!patternArgs) {
      channel.appendLine($.t('compileExportManifestSkip'));
      return;
    }
    const rawPattern = getBuildPropertyValue(buildProps, 'tools.esptool_py.upload.pattern');
    const rawFqbn = stripWrappingQuotes(getBuildPropertyValue(buildProps, 'build.fqbn')) || fqbnHint || '';
    const fqbn = extractBaseFqbn(rawFqbn);
    const buildPath = typeof builder.build_path === 'string' ? stripWrappingQuotes(builder.build_path) : '';
    let parsedArgs;
    try {
      parsedArgs = parseEsptoolPatternArgs(patternArgs);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err || 'unknown');
      channel.appendLine($.t('compileExportManifestParseFailed', { msg }));
      return;
    }
    const exportFolder = deriveExportFolderName(fqbn, profileName);
    const exportDir = path.join(sketchDir, 'build', exportFolder);
    try {
      await $.vscode.workspace.fs.createDirectory($.vscode.Uri.file(exportDir));
    } catch (_) { /* ignore directory creation errors */ }
    await ensureExportArtifactsAvailability(parsedArgs.segments, exportDir, buildPath, channel);
    const manifest = buildExportManifestPayload({
      fqbn,
      pattern: stripWrappingQuotes(rawPattern),
      parsedArgs
    });
    if (rawFqbn && fqbn && rawFqbn !== fqbn) {
      manifest.originalFqbn = rawFqbn;
    }
    const manifestUri = $.vscode.Uri.file(path.join(exportDir, 'manifest.json'));
    try {
      await $.writeTextFile(manifestUri, JSON.stringify(manifest, null, 2) + '\n');
      const count = Array.isArray(manifest.segments) ? manifest.segments.length : 0;
      if (count > 0) {
        channel.appendLine($.t('compileExportManifestSaved', { count }));
      } else {
        channel.appendLine($.t('compileExportManifestNoSegments'));
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err || 'unknown');
      channel.appendLine($.t('compileExportManifestWriteFailed', { msg }));
    }
  }

  async function commandCleanCompile() {
    if (!(await $.ensureCliReady())) return;
    const ino = await $.pickInoFromWorkspace();
    if (!ino) return;
    const sketchDir = path.dirname(ino);
    const cfg = $.getConfig();
    const channel = $.getOutput();

    // Prefer sketch.yaml profile if present
    const yamlInfo = await $.readSketchYamlInfo(sketchDir);
    let args = ['compile'];
    if (cfg.verbose) args.push('--verbose');
    args.push('--clean');
    let resolvedFqbn = '';
    if (yamlInfo && yamlInfo.profiles.length > 0) {
      const profile = await $.resolveProfileName(yamlInfo);
      if (!profile) return; // user cancelled
      channel.appendLine(`[clean-compile] Using profile from sketch.yaml: ${profile}`);
      args.push('--profile', profile);
      await $.rememberSelectedProfile(sketchDir, profile);
      const opts = { emptyIncludePath: true, profileName: profile };
      args.push(sketchDir);
      try {
        const result = await $.compileWithIntelliSense(sketchDir, args, opts);
        if (result && typeof result.durationMs === 'number') {
          channel.appendLine($.t('compileDurationGeneric', {
            label: 'clean-compile',
            seconds: $.formatDurationSeconds(result.durationMs)
          }));
        }
      } catch (e) {
        if (e && typeof e.durationMs === 'number') {
          channel.appendLine($.t('compileDurationGeneric', {
            label: 'clean-compile',
            seconds: $.formatDurationSeconds(e.durationMs)
          }));
        }
        $.showError(e);
      }
      return;
    }

    resolvedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
    if (!resolvedFqbn) {
      const set = await $.commandSetFqbn(true);
      if (!set) return;
      resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || '';
    }
    args.push('--fqbn', resolvedFqbn);
    args.push(sketchDir);
    try {
      const result = await $.compileWithIntelliSense(sketchDir, args, { emptyIncludePath: true, fqbn: resolvedFqbn });
      if (result && typeof result.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'clean-compile',
          seconds: $.formatDurationSeconds(result.durationMs)
        }));
      }
    } catch (e) {
      if (e && typeof e.durationMs === 'number') {
        channel.appendLine($.t('compileDurationGeneric', {
          label: 'clean-compile',
          seconds: $.formatDurationSeconds(e.durationMs)
        }));
      }
      $.showError(e);
    }
  }

  return {
    commandCompile,
    commandUpload,
    runUploadFor,
    performUploadWithPortStrategy,
    runCompileFor,
    runCleanCompileFor,
    runExportBinariesFor,
    commandExportAllBinaries,
    commandCleanCompile,
    runUploadArgsViaGrpc,
    hasUploadPasswordField,
    hasInputDirFlag,
    deleteSketchBuildFolder,
    extractBaseFqbn,
    deriveExportFolderName,
    normalizeHostFsPath,
    ensureExportArtifactsAvailability,
    buildExportManifestPayload,
    handleExportBinariesArtifacts,
    commandCompileExportBinaries
  };
};
