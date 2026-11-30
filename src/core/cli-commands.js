'use strict';
// arduino-cli maintenance commands: version check, index update, upgrade, cache clean, new sketch and Run Command.
const cp = require('child_process');
const https = require('https');
const path = require('path');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: commandOpenSketchYamlHelper, createCancellationError, ensureCliReady, ensureManagedCli, getAnsiLogTerminal, getConfig, getOutput, getRelevantWorkspaceFolder, isManagedCliEnabled, needsPwshCallOperator, quoteArg, resolveWindowsCliExecutable, runArduinoCliUpdate, runCli, showError, t, trackChildCancellation
 * values: ANSI, AUTO_UPDATE_INTERVAL_MS, STATE_LAST_AUTO_UPDATE, THREE_HOURS_MS, _isWslEnv, autoUpdateInFlight, cachedLatestArduinoCliTag, cachedLatestArduinoCliTagFetchedAt, extContext, lastAutoUpdateAt, vscode
 */
module.exports = function createCliCommands($) {
  async function commandUpdate() {
    try {
      await $.runArduinoCliUpdate({ auto: false });
    } catch (err) {
      $.showError(err);
    }
  }

  async function commandCacheClean() {
    if (!(await $.ensureCliReady())) return;
    const channel = $.getOutput();
    channel.appendLine($.t('cacheCleanStart'));
    try {
      const cfg = $.getConfig();
      const exe = cfg.exe || 'arduino-cli';
      const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
      const finalArgs = [...baseArgs, 'cache', 'clean'];
      const term = $.getAnsiLogTerminal();
      const displayExe = $.needsPwshCallOperator() ? `& ${$.quoteArg(exe)}` : `${$.quoteArg(exe)}`;
      term.terminal.show(true);
      term.write(`${$.ANSI.cyan}$ ${displayExe} ${finalArgs.map($.quoteArg).join(' ')}${$.ANSI.reset}
`);
      const result = await $.runCli(['cache', 'clean']);
      term.write(`${$.ANSI.bold}${$.ANSI.green}[exit ${result.code}]${$.ANSI.reset}
`);
      channel.appendLine($.t('cacheCleanDone'));
      $.vscode.window.showInformationMessage($.t('cacheCleanDone'));
    } catch (err) {
      $.showError(err);
    }
  }

  async function storeAutoUpdateTimestamp(timestamp) {
    $.lastAutoUpdateAt = timestamp;
    if (!$.extContext) return;
    try {
      await $.extContext.globalState.update($.STATE_LAST_AUTO_UPDATE, timestamp);
    } catch (_) { /* ignore persistence failures */ }
  }

  async function maybeRunAutoUpdate() {
    if (!$.extContext) return;
    const now = Date.now();
    if ($.lastAutoUpdateAt && (now - $.lastAutoUpdateAt) < $.AUTO_UPDATE_INTERVAL_MS) {
      return;
    }
    if ($.autoUpdateInFlight) return;
    $.autoUpdateInFlight = true;
    try {
      const ok = await $.runArduinoCliUpdate({ auto: true, skipEnsure: true });
      if (!ok) {
        await storeAutoUpdateTimestamp(Date.now());
      }
    } catch (err) {
      const channel = $.getOutput();
      const msg = (err && err.message) ? err.message : String(err || 'unknown');
      channel.appendLine(`[warn] arduino-cli update failed: ${msg}`);
      try { await storeAutoUpdateTimestamp(Date.now()); } catch (_) { }
    } finally {
      $.autoUpdateInFlight = false;
    }
  }

  async function commandUpgrade() {
    if (!(await $.ensureCliReady())) return;
    try {
      await $.runCli(['upgrade']);
    } catch (err) {
      $.showError(err);
    }
  }

  async function commandVersion() {
    const channel = $.getOutput();
    let current = '';
    let ensured = false;
    try { ensured = await $.ensureCliReady({ force: true }); } catch { ensured = false; }
    if (ensured) {
      try { await $.runCli(['version']); } catch (_) { /* ignore */ }
      try { current = await getArduinoCliVersionString(); } catch { current = ''; }
      await maybeRunAutoUpdate();
    } else {
      channel.appendLine('[info] arduino-cli not detected. Showing latest release info…');
    }
    if ($._isWslEnv) {
      channel.appendLine($.t('cliCheckWindowsStart'));
      try {
        const winVersion = await getWindowsArduinoCliVersionString();
        if (winVersion) {
          channel.appendLine($.t('cliCheckWindowsOk', { version: winVersion }));
        } else {
          channel.appendLine($.t('cliCheckWindowsNoVersion'));
        }
      } catch (err) {
        const msg = ((err && err.message) ? err.message : String(err || 'unknown')).trim();
        channel.appendLine($.t('cliCheckWindowsFail', { msg }));
      }
    }
    try {
      const latest = await fetchLatestArduinoCliTag();
      const latestNorm = normalizeVersion(latest);
      const currentNorm = normalizeVersion(current);
      const isWin = (process.platform === 'win32');
      const msiUrl = 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.msi';
      if (latest) channel.appendLine(`Latest release on GitHub: ${latest}`);
      const openMsi = $.t('cliOpenMsi');
      const openReleasePage = $.t('cliOpenReleasePage');
      if (currentNorm && latestNorm) {
        if (currentNorm === latestNorm) {
          $.vscode.window.showInformationMessage($.t('cliUpToDate', { current }));
        } else {
          if ($.isManagedCliEnabled()) {
            const updateNow = $.t('cliManagedUpdateNow');
            const sel = await $.vscode.window.showInformationMessage($.t('cliManagedNewer', { latest, current }), updateNow);
            if (sel === updateNow) await $.ensureManagedCli({ force: true });
            return;
          }
          const btns = isWin ? [openMsi, openReleasePage] : [openReleasePage];
          const sel = await $.vscode.window.showInformationMessage($.t('cliNewerAvailable', { latest, current }), ...btns);
          if (sel === openMsi) $.vscode.env.openExternal($.vscode.Uri.parse(msiUrl));
          if (sel === openReleasePage) $.vscode.env.openExternal($.vscode.Uri.parse('https://github.com/arduino/arduino-cli/releases/latest'));
        }
      } else {
        const msg = $.t('cliLatestVersion', { latest: latest || '?' });
        channel.appendLine(msg);
        if (isWin) {
          const sel = await $.vscode.window.showInformationMessage(msg, openMsi, openReleasePage);
          if (sel === openMsi) $.vscode.env.openExternal($.vscode.Uri.parse(msiUrl));
          if (sel === openReleasePage) $.vscode.env.openExternal($.vscode.Uri.parse('https://github.com/arduino/arduino-cli/releases/latest'));
        } else {
          const sel = await $.vscode.window.showInformationMessage(msg, openReleasePage);
          if (sel === openReleasePage) $.vscode.env.openExternal($.vscode.Uri.parse('https://github.com/arduino/arduino-cli/releases/latest'));
        }
      }
    } catch (e) {
      channel.appendLine(`[warn] ${e.message || e}`);
    }
  }

  // Return current arduino-cli version string via `version --format json` (e.g., "1.3.0")
  async function getArduinoCliVersionString() {
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    return getCliVersionStringForExecutable(exe, { baseArgs });
  }

  async function getWindowsArduinoCliVersionString() {
    const exe = await $.resolveWindowsCliExecutable($.getOutput());
    return getCliVersionStringForExecutable(exe, { useJsonFlag: true });
  }

  async function getCliVersionStringForExecutable(exe, options = {}) {
    const baseArgs = Array.isArray(options.baseArgs) ? [...options.baseArgs] : [];
    const versionArgs = options.useJsonFlag ? ['version', '--json'] : ['version', '--format', 'json'];
    const args = [...baseArgs, ...versionArgs];
    let stdout = '';
    let stderr = '';
    await new Promise((resolve, reject) => {
      const child = cp.spawn(exe, args, { shell: false, windowsHide: true });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', d => { stdout += d.toString(); });
      child.stderr.on('data', d => { stderr += d.toString(); });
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
        if (code === 0) {
          resolve();
        } else {
          const msg = stderr.trim() || `version exit ${code}`;
          const err = new Error(msg);
          err.code = code;
          err.stderr = stderr;
          reject(err);
        }
      });
    });
    try {
      const json = JSON.parse(stdout || '{}');
      const v = String(json.VersionString || json.version || json.Version || '').trim();
      return v || '';
    } catch { return (stdout || '').trim(); }
  }

  // Fetch latest tag name from GitHub Releases API for arduino/arduino-cli
  async function fetchLatestArduinoCliTag() {
    const now = Date.now();
    if ($.cachedLatestArduinoCliTag && (now - $.cachedLatestArduinoCliTagFetchedAt) < $.THREE_HOURS_MS) {
      return $.cachedLatestArduinoCliTag;
    }
    const url = 'https://api.github.com/repos/arduino/arduino-cli/releases/latest';
    const body = await new Promise((resolve, reject) => {
      const req = https.get(url, { headers: { 'User-Agent': 'vscode-arduino-cli-wrapper' } }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          // Handle simple redirect once
          https.get(res.headers.location, { headers: { 'User-Agent': 'vscode-arduino-cli-wrapper' } }, (res2) => {
            const chunks = [];
            res2.on('data', c => chunks.push(Buffer.from(c)));
            res2.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            res2.on('error', reject);
          }).on('error', reject);
          return;
        }
        const chunks = [];
        res.on('data', c => chunks.push(Buffer.from(c)));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(8000, () => { try { req.destroy(new Error('timeout')); } catch (_) { } });
    });
    try {
      const json = JSON.parse(body || '{}');
      const tag = String(json.tag_name || json.tag || '').trim();
      if (tag) {
        $.cachedLatestArduinoCliTag = tag;
        $.cachedLatestArduinoCliTagFetchedAt = now;
      }
      return tag || '';
    } catch {
      return $.cachedLatestArduinoCliTag || '';
    }
  }

  function normalizeVersion(v) {
    if (!v) return '';
    return String(v).trim().replace(/^v/i, '');
  }

  async function commandRunArbitrary() {
    if (!(await $.ensureCliReady())) return;
    const input = await $.vscode.window.showInputBox({
      prompt: 'Enter Arduino CLI arguments (without the executable)',
      placeHolder: 'e.g., board list, core list, sketch new MySketch',
    });
    if (!input) return;
    const args = input.trim().length ? input.match(/(?:"[^"]*"|[^\s"]+)/g) || [] : [];
    try {
      await $.runCli(args);
    } catch (e) {
      $.showError(e);
    }
  }

  /**
   * Create a new Arduino sketch in the workspace root.
   * Prompts for sketch name and runs `arduino-cli sketch new <path>`.
   */
  async function commandSketchNew() {
    if (!(await $.ensureCliReady())) return;
    const wf = await $.getRelevantWorkspaceFolder();
    if (!wf) return;
    const name = await $.vscode.window.showInputBox({ prompt: $.t('enterSketchName') });
    if (!name) return;
    const sketchPath = path.join(wf.uri.fsPath, name.trim());
    const channel = $.getOutput();
    channel.appendLine($.t('sketchCreateStart', { path: sketchPath }));
    try {
      await $.runCli(['sketch', 'new', sketchPath], { cwd: wf.uri.fsPath, forceSpawn: true });
      $.vscode.window.showInformationMessage($.t('sketchCreateDone', { path: sketchPath }));
      const inoPath = path.join(sketchPath, `${path.basename(sketchPath)}.ino`);
      try {
        const doc = await $.vscode.workspace.openTextDocument(inoPath);
        await $.vscode.window.showTextDocument(doc, { preview: false });
      } catch (_) { /* ignore inability to open ino */ }
      try {
        await $.commandOpenSketchYamlHelper({ sketchDir: sketchPath });
      } catch (_) { /* ignore helper launch failure */ }
    } catch (e) {
      $.showError(e);
    }
  }

  return {
    commandUpdate,
    commandCacheClean,
    storeAutoUpdateTimestamp,
    maybeRunAutoUpdate,
    commandUpgrade,
    commandVersion,
    getArduinoCliVersionString,
    getWindowsArduinoCliVersionString,
    getCliVersionStringForExecutable,
    fetchLatestArduinoCliTag,
    normalizeVersion,
    commandRunArbitrary,
    commandSketchNew
  };
};
