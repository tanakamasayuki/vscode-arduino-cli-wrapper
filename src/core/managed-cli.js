'use strict';
// Extension-managed arduino-cli: install, daily update check and the WSL Windows copy.
const path = require('path');
const fs = require('fs');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: getOutput, t
 * values: MANAGED_CLI_CHECK_INTERVAL_MS, MANAGED_CLI_FLAVORS, STATE_MANAGED_CLI, _isWslEnv, cliInstaller, cliReadyCache, extContext, managedCliPromises, vscode
 */
module.exports = function createManagedCli($) {
  /** The managed CLI is used when `arduino-cli-wrapper.path` is left empty. */
  function isManagedCliEnabled() {
    const configured = $.vscode.workspace.getConfiguration().get('arduino-cli-wrapper.path', '');
    return !String(configured || '').trim();
  }

  function getManagedCliInstallRoot() {
    if (!$.extContext || !$.extContext.globalStorageUri) return '';
    return path.join($.extContext.globalStorageUri.fsPath, 'arduino-cli');
  }

  /**
   * Make sure the managed arduino-cli is installed and, when due, up to date.
   * - First run: downloads the latest release with a notification progress.
   * - Later runs: checks for a newer release at most once a day (setting
   *   `arduino-cli-wrapper.cliAutoUpdate`) and updates in the background.
   * Failures are logged; callers fall back to `arduino-cli` on PATH.
   * @param {{force?: boolean}} [options] force = check now and report the result.
   */
  function ensureManagedCli(options = {}) {
    return ensureManagedCliFlavor('native', options);
  }

  /** WSL only: ensure the managed Windows arduino-cli.exe (see MANAGED_CLI_FLAVORS.windows). */
  function ensureManagedWindowsCli(options = {}) {
    if (!$._isWslEnv) return Promise.resolve(false);
    return ensureManagedCliFlavor('windows', options);
  }

  function ensureManagedCliFlavor(flavorName, options = {}) {
    if ($.managedCliPromises.has(flavorName)) return $.managedCliPromises.get(flavorName);
    const promise = runEnsureManagedCli($.MANAGED_CLI_FLAVORS[flavorName], options)
      .finally(() => { $.managedCliPromises.delete(flavorName); });
    $.managedCliPromises.set(flavorName, promise);
    return promise;
  }

  async function runEnsureManagedCli(flavor, options = {}) {
    const force = !!(options && options.force);
    if (!$.extContext || !isManagedCliEnabled()) return false;
    const channel = $.getOutput();
    const target = flavor.getTarget();
    const installRoot = await flavor.getInstallRoot();
    if (!target || !installRoot) {
      channel.appendLine($.t('cliManagedUnsupported', { platform: `${process.platform}/${process.arch}${flavor.label}` }));
      return false;
    }
    const state = $.extContext.globalState.get(flavor.stateKey, {}) || {};
    const installed = state.path && fs.existsSync(state.path) ? state : null;
    flavor.setExe(installed ? installed.path : '');
    const autoUpdate = $.vscode.workspace.getConfiguration().get('arduino-cli-wrapper.cliAutoUpdate', true) !== false;
    const due = !state.checkedAt || (Date.now() - Number(state.checkedAt)) > $.MANAGED_CLI_CHECK_INTERVAL_MS;
    if (installed && !force && !(autoUpdate && due)) return true;

    let latest = '';
    try {
      latest = await $.cliInstaller.resolveLatestVersion(target);
    } catch (err) {
      const msg = $.t('cliManagedCheckFail', { msg: err && err.message ? err.message : String(err) });
      channel.appendLine(msg);
      if (force) $.vscode.window.showWarningMessage(msg);
      return !!installed;
    }
    await $.extContext.globalState.update(flavor.stateKey, { ...state, checkedAt: Date.now() });
    if (installed && $.cliInstaller.compareVersions(latest, installed.version) <= 0) {
      if (force) $.vscode.window.showInformationMessage($.t('cliManagedUpToDate', { version: `${installed.version}${flavor.label}` }));
      return true;
    }

    const versionLabel = `${latest}${flavor.label}`;
    const title = $.t('cliManagedDownloading', { version: versionLabel });
    const location = installed ? $.vscode.ProgressLocation.Window : $.vscode.ProgressLocation.Notification;
    try {
      const exePath = await $.vscode.window.withProgress({ location, title }, async (progress) => {
        let lastPct = 0;
        return $.cliInstaller.installVersion({
          version: latest,
          target,
          installRoot,
          onProgress: (received, total) => {
            if (!total) return;
            const pct = Math.floor((received / total) * 100);
            if (pct > lastPct) { progress.report({ increment: pct - lastPct, message: `${pct}%` }); lastPct = pct; }
          }
        });
      });
      if (flavor.fetchProto) {
        // Version-matched gRPC definitions; the bundled copy is used when this fails.
        try { await $.cliInstaller.installProto({ version: latest, installRoot }); } catch (err) {
          channel.appendLine($.t('cliManagedProtoFail', { version: latest, msg: err && err.message ? err.message : String(err) }));
        }
      }
      await $.extContext.globalState.update(flavor.stateKey, { version: latest, path: exePath, checkedAt: Date.now() });
      flavor.setExe(exePath);
      $.cliReadyCache.clear();
      await $.cliInstaller.removeOtherVersions(installRoot, latest);
      const msg = installed
        ? $.t('cliManagedUpdated', { from: `${installed.version}${flavor.label}`, to: versionLabel })
        : $.t('cliManagedInstalled', { version: versionLabel });
      channel.appendLine(msg);
      $.vscode.window.setStatusBarMessage(msg, 5000);
      if (force) $.vscode.window.showInformationMessage(msg);
      return true;
    } catch (err) {
      const msg = $.t('cliManagedInstallFail', { version: versionLabel, msg: err && err.message ? err.message : String(err) });
      channel.appendLine(msg);
      if (force || !installed) $.vscode.window.showWarningMessage(msg);
      return !!installed;
    }
  }

  /** Proto root matching the managed CLI version, if it was downloaded ('' otherwise). */
  function getManagedProtoRoot() {
    const state = $.extContext ? ($.extContext.globalState.get($.STATE_MANAGED_CLI, {}) || {}) : {};
    const root = getManagedCliInstallRoot();
    if (!state.version || !root || !isManagedCliEnabled()) return '';
    return path.join(root, state.version, 'proto');
  }

  /** Command: check for a newer arduino-cli now and install it. */
  async function commandUpdateCli() {
    if (!isManagedCliEnabled()) {
      const open = $.t('openSettings');
      const sel = await $.vscode.window.showInformationMessage($.t('cliManagedDisabled'), open);
      if (sel === open) $.vscode.commands.executeCommand('workbench.action.openSettings', 'arduino-cli-wrapper.path');
      return;
    }
    await ensureManagedCli({ force: true });
    if ($._isWslEnv) await ensureManagedWindowsCli({ force: true });
  }

  return {
    isManagedCliEnabled,
    getManagedCliInstallRoot,
    ensureManagedCli,
    ensureManagedWindowsCli,
    ensureManagedCliFlavor,
    runEnsureManagedCli,
    getManagedProtoRoot,
    commandUpdateCli
  };
};
