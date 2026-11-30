'use strict';
// Upload Data: build a LittleFS/SPIFFS image from data/ and flash it with esptool (ESP32).
const path = require('path');
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: commandMonitor, commandSetFqbn, commandSetPort, convertPathForWindowsCli, createCancellationError, ensureCliReady, ensureLocalBuildPath, getConfig, getOutput, getStoredPortInfo, needsPwshCallOperator, parseShowPropertiesOutput, pathExists, pickInoFromWorkspace, progressWasAborted, quoteArg, readSketchYamlInfo, readTextFile, rememberSelectedProfile, resolveProfileName, resolveWindowsCliExecutable, runCommandCapture, runCompileArgsViaGrpc, runWithNotificationProgress, shouldUseWindowsSerial, showError, t, trackChildCancellation, windowsDrivePathToWsl
 * values: ANSI, STATE_FQBN, _isWslEnv, extContext, monitorTerminal, vscode
 */
module.exports = function createUploadData($) {
  async function runWindowsCliCaptureOutput(args, opts = {}) {
    const logStdout = opts.logStdout !== false;
    const cfg = $.getConfig();
    const exe = await $.resolveWindowsCliExecutable($.getOutput());
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const finalArgs = [...baseArgs, ...args];
    const channel = $.getOutput();
    const displayExe = $.needsPwshCallOperator() ? `& ${$.quoteArg(exe)}` : `${$.quoteArg(exe)}`;
    channel.show();
    channel.appendLine(`${$.ANSI.cyan}$ ${displayExe} ${finalArgs.map($.quoteArg).join(' ')}${$.ANSI.reset}`);
    if (opts.cwd) channel.appendLine(`${$.ANSI.dim}(cwd: ${opts.cwd})${$.ANSI.reset}`);
    const result = await $.runCommandCapture(exe, finalArgs, opts.cwd);
    const stdout = result.stdout || '';
    const stderr = result.stderr || '';
    if (stdout && logStdout) channel.append(stdout);
    if (stderr) channel.append(stderr);
    if (typeof result.code === 'number') {
      channel.appendLine(`${$.ANSI.bold}${$.ANSI.green}[exit ${result.code}]${$.ANSI.reset}`);
    }
    if (result.error) throw result.error;
    if (typeof result.code === 'number' && result.code !== 0) {
      const errMsg = stderr.trim() ? stderr.trim() : $.t('commandCenterCliExit', { code: result.code });
      throw new Error(errMsg);
    }
    return result;
  }

  /**
   * Build and upload the contents of `data/` as a filesystem image to ESP32.
   * - Uses `arduino-cli compile --show-properties` to locate tool paths, build.path, upload.speed
   * - Parses partitions.csv in build.path to get FS offset/size (spiffs line)
   * - Detects FS type from the selected .ino (SPIFFS.h or LittleFS.h)
   * - Runs mkspiffs/mklittlefs to build an image, then flashes via esptool.
   */
  async function commandUploadData() {
    if (!(await $.ensureCliReady())) return;
    const ino = await $.pickInoFromWorkspace();
    if (!ino) return;
    const sketchDir = path.dirname(ino);
    const channel = $.getOutput();

    // Ensure data folder exists
    const dataDirUri = $.vscode.Uri.file(path.join(sketchDir, 'data'));
    const dataExists = await $.pathExists(dataDirUri);
    if (!dataExists) {
      const create = $.t('uploadDataCreateFolder');
      const choice = await $.vscode.window.showWarningMessage($.t('uploadDataNoDataFolder', { path: dataDirUri.fsPath }), create);
      if (choice === create) {
        await $.vscode.workspace.fs.createDirectory(dataDirUri);
        try { await $.vscode.commands.executeCommand('workbench.files.action.refreshFilesExplorer'); } catch (_) { /* optional */ }
        $.vscode.window.showInformationMessage($.t('uploadDataFolderCreated', { path: dataDirUri.fsPath }));
      }
      return;
    }

    // Determine FS type from the main .ino
    let fsType = '';
    try {
      const inoText = await $.readTextFile($.vscode.Uri.file(ino));
      if (/\bLittleFS\s*\.h\b|#include\s*[<\"]LittleFS\.h[>\"]/i.test(inoText)) fsType = 'LittleFS';
      else if (/\bSPIFFS\s*\.h\b|#include\s*[<\"]SPIFFS\.h[>\"]/i.test(inoText)) fsType = 'SPIFFS';
    } catch { }
    if (!fsType) {
      // Fallback: scan for any .ino under sketchDir
      try {
        const moreIno = await $.vscode.workspace.findFiles(new $.vscode.RelativePattern(sketchDir, '*.ino'), undefined, 10);
        for (const u of moreIno) {
          const txt = await $.readTextFile(u);
          if (/\bLittleFS\s*\.h\b|#include\s*[<\"]LittleFS\.h[>\"]/i.test(txt)) { fsType = 'LittleFS'; break; }
          if (/\bSPIFFS\s*\.h\b|#include\s*[<\"]SPIFFS\.h[>\"]/i.test(txt)) { fsType = 'SPIFFS'; break; }
        }
      } catch { }
    }
    if (!fsType) {
      $.vscode.window.showErrorMessage($.t('uploadDataNoFsType'));
      return;
    }

    let uploadDataCompleted = false;
    const uploadDataProgressTitle = $.t('uploadDataProgressTitle');
    const progressOutcome = await $.runWithNotificationProgress({
      location: $.vscode.ProgressLocation.Notification,
      title: uploadDataProgressTitle
    }, async (progress) => {
      progress.report({ message: $.t('uploadDataProgressMessageResolve') });
      const cfg = $.getConfig();
      const exe = cfg.exe || 'arduino-cli';
      const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
      const propsArgs = [...baseArgs, 'compile'];
      if (cfg.verbose) propsArgs.push('--verbose');

      let usingProfile = false;
      let selectedProfile = '';
      let resolvedFqbn = '';
      let windowsProps = null;
      const yamlInfo = await $.readSketchYamlInfo(sketchDir);
      if (yamlInfo && yamlInfo.profiles.length > 0) {
        selectedProfile = await $.resolveProfileName(yamlInfo);
        if (!selectedProfile) return;
        usingProfile = true;
        propsArgs.push('--profile', selectedProfile);
        await $.rememberSelectedProfile(sketchDir, selectedProfile);
      } else {
        resolvedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
        if (!resolvedFqbn) {
          const set = await $.commandSetFqbn(true);
          if (!set) return;
          resolvedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || '';
        }
        propsArgs.push('--fqbn', resolvedFqbn);
      }
      propsArgs.push('--show-properties');
      if (cfg.localBuildPath) {
        const buildDir = await $.ensureLocalBuildPath(sketchDir, usingProfile ? selectedProfile : '', usingProfile ? '' : resolvedFqbn);
        if (buildDir) {
          propsArgs.push('--build-path', buildDir);
        }
      }
      propsArgs.push(sketchDir);

      channel.show();
      channel.appendLine(`${$.ANSI.cyan}[upload-data] Detecting tool paths via --show-properties${$.ANSI.reset}`);

      let propsText = '';
      try {
        const viaGrpc = await $.runCompileArgsViaGrpc(propsArgs, { onErr: (text) => channel.append(text) });
        if (viaGrpc && viaGrpc.code !== 0) throw new Error(`show-properties exit ${viaGrpc.code}`);
        if (viaGrpc) propsText = viaGrpc.stdout;
        else await new Promise((resolve, reject) => {
          const child = cp.spawn(exe, propsArgs, { shell: false, cwd: sketchDir });
          const wasCancelled = $.trackChildCancellation(child);
          child.stdout.on('data', d => { propsText += d.toString(); });
          child.stderr.on('data', d => channel.append(d.toString()));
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
            code === 0 ? resolve() : reject(new Error(`show-properties exit ${code}`));
          });
        });
      } catch (e) {
        $.showError(e);
        return;
      }

      const props = $.parseShowPropertiesOutput(propsText);

      const buildPath = props['build.path'] || '';
      if (!buildPath) {
        $.vscode.window.showErrorMessage($.t('uploadDataNoBuildPath'));
        return;
      }
      const partPath = path.join(buildPath, 'partitions.csv');
      let offset = '';
      let size = '';
      try {
        const csv = await $.readTextFile($.vscode.Uri.file(partPath));
        for (const raw of csv.split(/\r?\n/)) {
          const line = raw.trim();
          if (!line || line.startsWith('#')) continue;
          const cols = line.split(',').map(s => s.trim());
          if (cols.length >= 5 && /^spiffs$/i.test(cols[0])) {
            offset = cols[3];
            size = cols[4];
            break;
          }
        }
      } catch (e) {
        $.showError(new Error(`Failed to read partitions.csv: ${e.message}`));
        return;
      }
      if (!offset || !size) {
        $.vscode.window.showErrorMessage($.t('uploadDataNoPartition'));
        return;
      }

      let toolBase = '';
      let toolName = '';
      if (fsType === 'SPIFFS') {
        toolBase = props['runtime.tools.mkspiffs.path'] || '';
        toolName = 'mkspiffs';
      } else {
        toolBase = props['runtime.tools.mklittlefs.path'] || '';
        toolName = 'mklittlefs';
      }
      if (!toolBase) {
        $.vscode.window.showErrorMessage($.t('uploadDataNoToolPath', { fsType }));
        return;
      }
      const fsExe = await resolveExecutable(toolBase, toolName);
      if (!fsExe) {
        $.vscode.window.showErrorMessage($.t('uploadDataExeNotFound', { exe: toolName, dir: toolBase }));
        return;
      }

      const outBin = path.join(buildPath, fsType.toLowerCase() + '.bin');
      channel.appendLine(`${$.ANSI.cyan}[upload-data] Building ${fsType} image (${size}) -> ${outBin}${$.ANSI.reset}`);
      progress.report({ message: $.t('uploadDataProgressMessageBuild', { fsType }) });
      try {
        await runExternal(fsExe, ['-s', size, '-c', 'data', outBin], { cwd: sketchDir });
      } catch (e) {
        $.showError(new Error(`Failed to build ${fsType} image: ${e.message}`));
        return;
      }

      let portInfo = $.getStoredPortInfo();
      let port = portInfo.cliPort;
      if (!port) {
        const set = await $.commandSetPort(true);
        if (!set) return;
        portInfo = $.getStoredPortInfo();
        port = portInfo.cliPort;
        if (!port) {
          $.vscode.window.showWarningMessage($.t('portNoSerialMonitorWarn'));
          return;
        }
      }
      const useWindowsEsptool = $.shouldUseWindowsSerial(portInfo);
      if (useWindowsEsptool && !windowsProps) {
        const winSketchPath = await $.convertPathForWindowsCli(sketchDir);
        if (!winSketchPath) {
          const message = $.t('uploadDataWindowsPathMissing');
          $.vscode.window.showErrorMessage(message);
          channel.appendLine(message);
          return;
        }
        const windowsArgs = ['compile'];
        if (cfg.verbose) windowsArgs.push('--verbose');
        if (usingProfile) windowsArgs.push('--profile', selectedProfile);
        else windowsArgs.push('--fqbn', resolvedFqbn);
        windowsArgs.push('--show-properties');
        windowsArgs.push(winSketchPath);
        channel.appendLine(`${$.ANSI.cyan}[upload-data] ${$.t('uploadDataWindowsShowPropsStart')}${$.ANSI.reset}`);
        let windowsStdout = '';
        try {
          const winResult = await runWindowsCliCaptureOutput(windowsArgs, { logStdout: false });
          windowsStdout = winResult.stdout || '';
        } catch (err) {
          const msg = err && err.message ? err.message : String(err || 'unknown');
          const friendly = $.t('uploadDataWindowsShowPropsFail', { msg });
          $.vscode.window.showErrorMessage(friendly);
          channel.appendLine(friendly);
          return;
        }
        windowsProps = $.parseShowPropertiesOutput(windowsStdout);
        if (!windowsProps || !windowsProps['runtime.tools.esptool_py.path']) {
          const friendly = $.t('uploadDataWindowsEsptoolMissing');
          $.vscode.window.showErrorMessage(friendly);
          channel.appendLine(friendly);
          return;
        }
      }

      let esptoolBase = useWindowsEsptool
        ? (windowsProps && windowsProps['runtime.tools.esptool_py.path']) || ''
        : (props['runtime.tools.esptool_py.path'] || '');
      if (!esptoolBase) {
        $.vscode.window.showErrorMessage($.t('uploadDataNoEsptoolPath'));
        return;
      }
      let resolvedEsptoolBase = esptoolBase;
      if (useWindowsEsptool) {
        resolvedEsptoolBase = $.windowsDrivePathToWsl(esptoolBase) || esptoolBase;
      }
      const esptoolExe = await resolveExecutable(resolvedEsptoolBase, 'esptool');
      if (!esptoolExe) {
        $.vscode.window.showErrorMessage($.t('uploadDataExeNotFound', { exe: 'esptool', dir: esptoolBase }));
        return;
      }
      const speed = (useWindowsEsptool && windowsProps && windowsProps['upload.speed'])
        ? windowsProps['upload.speed']
        : (props['upload.speed'] || '115200');

      let reopenMonitorAfter = false;
      if ($.monitorTerminal) {
        try { $.monitorTerminal.dispose(); } catch (_) { }
        $.monitorTerminal = undefined;
        reopenMonitorAfter = true;
      }
      await new Promise((res) => setTimeout(res, 1200));

      const portDisplay = portInfo.display || port;
      channel.appendLine(`${$.ANSI.cyan}[upload-data] Flashing at ${offset} over ${portDisplay} (${speed} baud)${$.ANSI.reset}`);
      progress.report({ message: $.t('uploadDataProgressMessageFlash') });
      try {
        if (useWindowsEsptool) {
          const winImagePath = await $.convertPathForWindowsCli(outBin);
          if (!winImagePath) {
            const friendly = $.t('uploadDataWindowsImagePathFail');
            $.vscode.window.showErrorMessage(friendly);
            channel.appendLine(friendly);
            return;
          }
          await runExternal(esptoolExe, ['-p', port, '-b', String(speed), 'write-flash', offset, winImagePath], {});
        } else {
          await runExternal(esptoolExe, ['-p', port, '-b', String(speed), 'write-flash', offset, outBin], { cwd: sketchDir });
        }
        $.vscode.window.showInformationMessage($.t('uploadDataDone', { fsType, port: portDisplay, offset }));
        if (reopenMonitorAfter) {
          await new Promise((res) => setTimeout(res, 1500));
          await $.commandMonitor();
        }
        uploadDataCompleted = true;
      } catch (e) {
        $.showError(new Error(`esptool failed: ${e.message}`));
      }
    });
    if ($.progressWasAborted(progressOutcome)) return;
    if (!uploadDataCompleted) return;
  }

  /** Resolve an executable by trying plain name and platform-specific extensions under a base directory. */
  async function resolveExecutable(baseDir, name) {
    const candidates = [];
    const base = String(baseDir || '').replace(/[\\/]+$/, '');
    const join = (n) => path.join(base, n);
    const includeExe = process.platform === 'win32' || $._isWslEnv;
    if (includeExe) {
      candidates.push(join(name + '.exe'));
    }
    candidates.push(join(name));
    // Also try in a bin/ subdir
    if (includeExe) candidates.push(join(path.join('bin', name + '.exe')));
    candidates.push(join(path.join('bin', name)));
    for (const p of candidates) {
      try { if (await $.pathExists($.vscode.Uri.file(p))) return p; } catch { }
    }
    return '';
  }

  /** Spawn an external tool, streaming output to the log terminal. */
  async function runExternal(exe, args, opts = {}) {
    const channel = $.getOutput();
    const displayExe = $.needsPwshCallOperator() ? `& ${$.quoteArg(exe)}` : `${$.quoteArg(exe)}`;
    channel.appendLine(`${$.ANSI.cyan}$ ${displayExe} ${args.map($.quoteArg).join(' ')}${$.ANSI.reset}`);
    if (opts.cwd) channel.appendLine(`${$.ANSI.dim}(cwd: ${opts.cwd})${$.ANSI.reset}`);
    await new Promise((resolve, reject) => {
      const child = cp.spawn(exe, args, { shell: false, cwd: opts.cwd || undefined });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', d => channel.append(d.toString()));
      child.stderr.on('data', d => channel.append(d.toString()));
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
        code === 0 ? resolve() : reject(new Error(`exit ${code}`));
      });
    });
  }

  // Tree helper: upload data for an explicit sketch/profile
  async function commandUploadDataFor(sketchDir, profile) {
    if (sketchDir && profile) {
      await $.rememberSelectedProfile(sketchDir, profile);
    }
    // Temporarily set default profile resolution context by writing lastResolved
    let info = await $.readSketchYamlInfo(sketchDir);
    if (info && profile) info.lastResolved = profile;
    // Reuse the main implementation which re-reads sketch.yaml
    // and resolves profile/FQBN as needed from state.
    // Make the picked .ino implicit by creating a fake payload; the command
    // itself resolves the sketchDir by picking an .ino, so we instead run the
    // core steps inline here when a sketchDir is given.
    // For simplicity, change CWD and invoke commandUploadData logic with the
    // first .ino under sketchDir when available.
    try {
      // Temporarily open any .ino in sketchDir to bias pickInoFromWorkspace
      const inos = await $.vscode.workspace.findFiles(new $.vscode.RelativePattern(sketchDir, '*.ino'), undefined, 1);
      if (inos && inos.length > 0) {
        try { await $.vscode.window.showTextDocument(inos[0], { preview: true }); } catch { }
      }
    } catch { }
    await commandUploadData();
  }

  return {
    runWindowsCliCaptureOutput,
    commandUploadData,
    resolveExecutable,
    runExternal,
    commandUploadDataFor
  };
};
