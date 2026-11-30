'use strict';
// Running arduino-cli processes, cancellable notification progress and the log terminal.
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: autoDetectWindowsCliExecutable, getConfig, getOutput, resolveWindowsCliExecutable, shouldAutoDetectCliFromError, showError, t, trackChildCancellation
 * values: ANSI, CANCELLED_ERROR_CODE, PROGRESS_BUSY, PROGRESS_CANCELLED, logTermWriteEmitter, logTerminal, notificationProgressActive, notificationProgressToken, vscode
 */
module.exports = function createProcess($) {
  function formatDurationSeconds(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '0.0';
    const seconds = ms / 1000;
    if (seconds >= 100) return seconds.toFixed(0);
    if (seconds >= 10) return seconds.toFixed(1);
    return seconds.toFixed(2);
  }

  function isCancellationError(err) {
    return !!(err && (err === $.PROGRESS_CANCELLED || err.code === $.CANCELLED_ERROR_CODE));
  }

  function createCancellationError() {
    const err = new Error($.t('progressCancelledMessage'));
    err.code = $.CANCELLED_ERROR_CODE;
    return err;
  }

  /**
   * Quote a CLI argument when necessary so it is safe to pass
   * to child_process without going through a shell.
   */
  function quoteArg(a) {
    if (a === undefined || a === null) return '';
    const s = String(a);
    if (/^[A-Za-z0-9._:\\/-]+$/.test(s)) return s; // simple case
    // quote and escape double quotes
    return '"' + s.replace(/"/g, '\\"') + '"';
  }

  // Detect if the integrated terminal is PowerShell on Windows.
  // If so, invoking a quoted full path requires the call operator '&'.
  function needsPwshCallOperator() {
    if (process.platform !== 'win32') return false;
    try {
      const termCfg = $.vscode.workspace.getConfiguration('terminal');
      const rawDef = termCfg.get('integrated.defaultProfile.windows');
      const defProfile = (rawDef ? String(rawDef) : '').toLowerCase();
      const shellPath = String(termCfg.get('integrated.shell.windows') || '').toLowerCase(); // legacy setting
      if (defProfile.includes('powershell')) return true;
      if (shellPath.includes('powershell')) return true;
      if (defProfile.includes('cmd') || defProfile.includes('command prompt')) return false;
      if (defProfile.includes('git bash') || defProfile.includes('bash') || defProfile.includes('wsl')) return false;
      // If no explicit defaultProfile/shell configured, VS Code defaults to PowerShell on Windows.
      if (!defProfile && !shellPath) return true;
    } catch (_) { /* ignore */ }
    return false;
  }

  // Ensure a pseudo terminal for colored logs (no command execution)
  function getAnsiLogTerminal() {
    if (!$.logTerminal || $.logTerminal.exitStatus) {
      $.logTermWriteEmitter = new $.vscode.EventEmitter();
      const onDidWrite = $.logTermWriteEmitter.event;
      const pty = {
        onDidWrite,
        open: () => { /* no-op */ },
        close: () => { /* no-op */ }
      };
      $.logTerminal = $.vscode.window.createTerminal({ name: 'Arduino Logs', pty });
    }
    return {
      terminal: $.logTerminal,
      write(data) {
        try {
          const s = String(data).replace(/\r?\n/g, '\r\n');
          $.logTermWriteEmitter.fire(s);
        } catch { /* ignore */ }
      }
    };
  }

  // Ask user to locate CLI or open settings when arduino-cli is missing.
  async function promptConfigureCli(exe, args, opts) {
    const choice = await $.vscode.window.showErrorMessage(
      $.t('missingCli', { exe }),
      $.t('chooseExe'),
      $.t('openSettings'),
      $.t('installHelp')
    );
    if (!choice) return false;
    if (choice === $.t('installHelp')) {
      $.vscode.env.openExternal($.vscode.Uri.parse('https://arduino.github.io/arduino-cli/latest/installation/'));
      return false;
    }
    if (choice === $.t('openSettings')) {
      $.vscode.commands.executeCommand('workbench.action.openSettings', 'arduino-cli-wrapper.path');
      return false;
    }
    if (choice === $.t('chooseExe')) {
      const picked = await $.vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        openLabel: $.t('chooseExe')
      });
      if (!picked || picked.length === 0) return false;
      const newExe = picked[0].fsPath;
      const target = ($.vscode.workspace.workspaceFolders && $.vscode.workspace.workspaceFolders.length > 0)
        ? $.vscode.ConfigurationTarget.Workspace
        : $.vscode.ConfigurationTarget.Global;
      await $.vscode.workspace.getConfiguration().update('arduino-cli-wrapper.path', newExe, target);
      // Offer to rerun
      const yes = $.t('cliRetryYes');
      const retry = await $.vscode.window.showInformationMessage($.t('cliPathUpdatedRetry'), yes, $.t('cliRetryNo'));
      if (retry === yes) {
        try {
          await runCli(args, { ...opts, _retried: true });
        } catch (_) { }
      }
      return true;
    }
    return false;
  }

  /**
   * Spawn arduino-cli with provided args.
   * - Writes the composed command to the output channel.
   * - Returns a promise that resolves/rejects with the process result.
   * - If configuration enables terminal usage, runs in the integrated terminal.
   */
  function runCli(args, opts = {}) {
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const finalArgs = [...baseArgs, ...args];
    const channel = $.getOutput();
    const displayExe = needsPwshCallOperator() ? `& ${quoteArg(exe)}` : `${quoteArg(exe)}`;
    channel.show();
    const displayArgs = Array.isArray(opts.logArgs)
      ? [...baseArgs, ...opts.logArgs]
      : finalArgs;
    channel.appendLine(`${$.ANSI.cyan}$ ${displayExe} ${displayArgs.map(quoteArg).join(' ')}${$.ANSI.reset}`);
    if (opts.cwd) channel.appendLine(`${$.ANSI.dim}(cwd: ${opts.cwd})${$.ANSI.reset}`);

    return new Promise((resolve, reject) => {
      const child = cp.spawn(exe, finalArgs, {
        cwd: opts.cwd || undefined,
        shell: false,
      });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', (d) => channel.append(d.toString()))
      child.stderr.on('data', (d) => channel.append(d.toString()))
      child.on('error', async (e) => {
        if (isCancellationError(e) || wasCancelled()) {
          reject(createCancellationError());
          return;
        }
        if ($.shouldAutoDetectCliFromError(e)) {
          // arduino-cli is missing — guide the user to configure it
          if (!opts._retried) {
            const detected = await $.autoDetectWindowsCliExecutable(channel);
            if (detected) {
              try {
                const result = await runCli(args, { ...opts, _retried: true });
                resolve(result);
                return;
              } catch (err) {
                reject(err);
                return;
              }
            }
            await promptConfigureCli(exe, args, opts);
          }
        } else {
          $.showError(e);
        }
        reject(e);
      });
      child.on('close', (code) => {
        if (wasCancelled()) {
          reject(createCancellationError());
          return;
        }
        channel.appendLine(`${$.ANSI.bold}${$.ANSI.green}[exit ${code}]${$.ANSI.reset}`);
        if (code === 0) resolve({ code });
        else reject(new Error(`arduino-cli exited with code ${code}`));
      });
    });
  }

  async function runWindowsCli(args, opts = {}) {
    const cfg = $.getConfig();
    const exe = await $.resolveWindowsCliExecutable($.getOutput());
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const finalArgs = [...baseArgs, ...args];
    const channel = $.getOutput();
    const displayExe = needsPwshCallOperator() ? `& ${quoteArg(exe)}` : `${quoteArg(exe)}`;
    channel.show();
    const displayArgs = Array.isArray(opts.logArgs)
      ? [...baseArgs, ...opts.logArgs]
      : finalArgs;
    channel.appendLine(`${$.ANSI.cyan}$ ${displayExe} ${displayArgs.map(quoteArg).join(' ')}${$.ANSI.reset}`);
    if (opts.cwd) channel.appendLine(`${$.ANSI.dim}(cwd: ${opts.cwd})${$.ANSI.reset}`);

    return new Promise((resolve, reject) => {
      const child = cp.spawn(exe, finalArgs, {
        cwd: opts.cwd || undefined,
        shell: false,
      });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', (d) => channel.append(d.toString()));
      child.stderr.on('data', (d) => channel.append(d.toString()));
      child.on('error', (err) => {
        if (wasCancelled()) {
          reject(createCancellationError());
          return;
        }
        const msg = err && err.message ? err.message : String(err || 'unknown');
        channel.appendLine(`[error] ${msg}`);
        reject(err);
      });
      child.on('close', (code) => {
        if (wasCancelled()) {
          reject(createCancellationError());
          return;
        }
        channel.appendLine(`${$.ANSI.bold}${$.ANSI.green}[exit ${code}]${$.ANSI.reset}`);
        if (code === 0) resolve({ code });
        else reject(new Error(`arduino-cli.exe exited with code ${code}`));
      });
    });
  }

  /** How long a cancelled task may keep running before the busy flag is released. */
  const CANCEL_GRACE_MS = 2000;

  async function runWithNotificationProgress(options, task) {
    if ($.notificationProgressActive) {
      $.vscode.window.showWarningMessage($.t('progressBusyWarn'));
      return $.PROGRESS_BUSY;
    }
    $.notificationProgressActive = true;
    try {
      const progressOptions = { ...(options || {}), cancellable: true };
      return await $.vscode.window.withProgress(progressOptions, async (progress, token) => {
        $.notificationProgressToken = token;
        let cancelled = token?.isCancellationRequested === true;
        let disposable;
        // Settles shortly after cancellation so a step that ignores the token
        // (daemon start, instance init, ...) cannot keep the busy flag forever.
        let releaseOnCancel;
        const cancelGrace = new Promise((resolve) => { releaseOnCancel = resolve; });
        let graceTimer;
        const onCancel = () => {
          cancelled = true;
          if (!graceTimer) {
            graceTimer = setTimeout(() => releaseOnCancel($.PROGRESS_CANCELLED), CANCEL_GRACE_MS);
          }
        };
        if (token && typeof token.onCancellationRequested === 'function') {
          disposable = token.onCancellationRequested(onCancel);
        }
        if (cancelled) onCancel();
        try {
          const running = Promise.resolve().then(() => task(progress, token));
          // A task left running after cancellation must not surface as an unhandled rejection.
          running.catch(() => { });
          const result = await Promise.race([running, cancelGrace]);
          return cancelled ? $.PROGRESS_CANCELLED : result;
        } catch (err) {
          if (cancelled || isCancellationError(err)) return $.PROGRESS_CANCELLED;
          throw err;
        } finally {
          if (graceTimer) clearTimeout(graceTimer);
          if (disposable && typeof disposable.dispose === 'function') {
            try { disposable.dispose(); } catch (_) { /* ignore */ }
          }
          $.notificationProgressToken = null;
        }
      });
    } finally {
      $.notificationProgressActive = false;
    }
  }

  function progressWasAborted(result) {
    return result === $.PROGRESS_BUSY || result === $.PROGRESS_CANCELLED;
  }

  return {
    formatDurationSeconds,
    isCancellationError,
    createCancellationError,
    quoteArg,
    needsPwshCallOperator,
    getAnsiLogTerminal,
    promptConfigureCli,
    runCli,
    runWindowsCli,
    runWithNotificationProgress,
    progressWasAborted
  };
};
