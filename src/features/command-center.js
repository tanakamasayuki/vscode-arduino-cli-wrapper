'use strict';
// Command Center: command list, arduino-cli config and core/library management webview.
const path = require('path');
const { buildCommandCenterCoreList, buildCommandCenterLibraryList } = require('./package-lists');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: ensureCliReady, getArduinoService, getOutput, getSelectedProfileState, isDaemonUnavailableError, readTextFile, runCliCaptureOutput, showError, t, updateIndexesViaGrpc, withDefaultInstance
 * values: ANSI, _isJa, arduinoService, extContext, grpcConvert, grpcProgress, vscode
 */
module.exports = function createCommandCenter($) {
  const COMMAND_CENTER_ITEMS = Object.freeze([
    { command: 'arduino-cli.version', titleKey: 'commandCenterVersionTitle', descKey: 'commandCenterVersionDesc', requiresProfile: false, cliKey: 'commandCenterVersionCli' },
    { command: 'arduino-cli.updateCli', titleKey: 'commandCenterUpdateCliTitle', descKey: 'commandCenterUpdateCliDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.update', titleKey: 'commandCenterUpdateTitle', descKey: 'commandCenterUpdateDesc', requiresProfile: false, cliKey: 'commandCenterUpdateCli' },
    { command: 'arduino-cli.upgrade', titleKey: 'commandCenterUpgradeTitle', descKey: 'commandCenterUpgradeDesc', requiresProfile: false, cliKey: 'commandCenterUpgradeCli' },
    { command: 'arduino-cli.cacheClean', titleKey: 'commandCenterCacheCleanTitle', descKey: 'commandCenterCacheCleanDesc', requiresProfile: false, cliKey: 'commandCenterCacheCleanCli' },
    { command: 'arduino-cli.listBoards', titleKey: 'commandCenterListBoardsTitle', descKey: 'commandCenterListBoardsDesc', requiresProfile: false, cliKey: 'commandCenterListBoardsCli' },
    { command: 'arduino-cli.listAllBoards', titleKey: 'commandCenterListAllBoardsTitle', descKey: 'commandCenterListAllBoardsDesc', requiresProfile: false, cliKey: 'commandCenterListAllBoardsCli' },
    { command: 'arduino-cli.boardDetails', titleKey: 'commandCenterBoardDetailsTitle', descKey: 'commandCenterBoardDetailsDesc', requiresProfile: false, cliKey: 'commandCenterBoardDetailsCli' },
    { command: 'arduino-cli.sketchNew', titleKey: 'commandCenterSketchNewTitle', descKey: 'commandCenterSketchNewDesc', requiresProfile: false, cliKey: 'commandCenterSketchNewCli' },
    { command: 'arduino-cli.refreshView', titleKey: 'commandCenterRefreshViewTitle', descKey: 'commandCenterRefreshViewDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.buildCheck', titleKey: 'commandCenterBuildCheckTitle', descKey: 'commandCenterBuildCheckDesc', requiresProfile: false, cliKey: 'commandCenterBuildCheckCli' },
    { command: 'arduino-cli.versionCheck', titleKey: 'commandCenterVersionCheckTitle', descKey: 'commandCenterVersionCheckDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.sketchYamlHelper', titleKey: 'commandCenterSketchYamlHelperTitle', descKey: 'commandCenterSketchYamlHelperDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.examples', titleKey: 'commandCenterExamplesTitle', descKey: 'commandCenterExamplesDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.setProfile', titleKey: 'commandCenterSetProfileTitle', descKey: 'commandCenterSetProfileDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.setFqbn', titleKey: 'commandCenterSetFqbnTitle', descKey: 'commandCenterSetFqbnDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.setPort', titleKey: 'commandCenterSetPortTitle', descKey: 'commandCenterSetPortDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.setBaud', titleKey: 'commandCenterSetBaudTitle', descKey: 'commandCenterSetBaudDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.setMonitorConfig', titleKey: 'commandCenterSetMonitorConfigTitle', descKey: 'commandCenterSetMonitorConfigDesc', requiresProfile: false, cliKey: 'commandCenterSetMonitorConfigCli' },
    { command: 'arduino-cli.localPortHelper', titleKey: 'commandCenterLocalPortHelperTitle', descKey: 'commandCenterLocalPortHelperDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.compile', titleKey: 'commandCenterCompileTitle', descKey: 'commandCenterCompileDesc', requiresProfile: true, cliKey: 'commandCenterCompileCli' },
    { command: 'arduino-cli.exportAllBinaries', titleKey: 'commandCenterExportAllTitle', descKey: 'commandCenterExportAllDesc', requiresProfile: true, cliKey: 'commandCenterExportAllCli' },
    { command: 'arduino-cli.compileExportBinaries', titleKey: 'commandCenterCompileExportTitle', descKey: 'commandCenterCompileExportDesc', requiresProfile: true, cliKey: 'commandCenterCompileExportCli' },
    { command: 'arduino-cli.cleanCompile', titleKey: 'commandCenterCleanCompileTitle', descKey: 'commandCenterCleanCompileDesc', requiresProfile: true, cliKey: 'commandCenterCleanCompileCli' },
    { command: 'arduino-cli.upload', titleKey: 'commandCenterUploadTitle', descKey: 'commandCenterUploadDesc', requiresProfile: true, cliKey: 'commandCenterUploadCli' },
    { command: 'arduino-cli.uploadData', titleKey: 'commandCenterUploadDataTitle', descKey: 'commandCenterUploadDataDesc', requiresProfile: true, cliKey: 'commandCenterUploadDataCli' },
    { command: 'arduino-cli.monitor', titleKey: 'commandCenterMonitorTitle', descKey: 'commandCenterMonitorDesc', requiresProfile: false, cliKey: 'commandCenterMonitorCli' },
    { command: 'arduino-cli.debug', titleKey: 'commandCenterDebugTitle', descKey: 'commandCenterDebugDesc', requiresProfile: true, cliKey: 'commandCenterDebugCli' },
    { command: 'arduino-cli.configureWarnings', titleKey: 'commandCenterConfigureWarningsTitle', descKey: 'commandCenterConfigureWarningsDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.configureIntelliSense', titleKey: 'commandCenterConfigureIntelliSenseTitle', descKey: 'commandCenterConfigureIntelliSenseDesc', requiresProfile: true, cliKey: 'commandCenterCompileCli' },
    { command: 'arduino-cli.inspector', titleKey: 'commandCenterInspectorTitle', descKey: 'commandCenterInspectorDesc', requiresProfile: true, cliKey: 'commandCenterInspectorCli' },
    { command: 'arduino-cli.embedAssets', titleKey: 'commandCenterEmbedAssetsTitle', descKey: 'commandCenterEmbedAssetsDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.sourceBackup', titleKey: 'commandCenterSourceBackupTitle', descKey: 'commandCenterSourceBackupDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.runArbitrary', titleKey: 'commandCenterRunArbitraryTitle', descKey: 'commandCenterRunArbitraryDesc', requiresProfile: false, cliKey: 'commandCenterRunArbitraryCli' },
    { command: 'arduino-cli.expandAll', titleKey: 'commandCenterExpandAllTitle', descKey: 'commandCenterExpandAllDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.openSecretsHeader', titleKey: 'commandCenterOpenSecretsTitle', descKey: 'commandCenterOpenSecretsDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
    { command: 'arduino-cli.createSecretsHeader', titleKey: 'commandCenterCreateSecretsTitle', descKey: 'commandCenterCreateSecretsDesc', requiresProfile: false, cliKey: 'commandCenterCliNone' },
  ]);

  const COMMAND_CENTER_COMMAND_SET = new Set(COMMAND_CENTER_ITEMS.map((item) => item.command));

  /**
   * Run a package operation (core/library install or uninstall) over gRPC with
   * progress in the output channel; fall back to the CLI only when the daemon is
   * unavailable. Instances are reloaded afterwards so they see the change.
   */
  async function runPackageOperation({ grpcMethod, request, cliArgs }) {
    const channel = $.getOutput();
    try {
      channel.appendLine(`${$.ANSI.cyan}$ arduino-cli ${cliArgs.join(' ')} (gRPC)${$.ANSI.reset}`);
      const state = {};
      await $.withDefaultInstance((client, instance) => client.serverStream(grpcMethod, { instance, ...request }, {
        onData: (msg) => {
          const line = $.grpcProgress.formatDownloadProgress(msg && (msg.progress || msg.downloadProgress), state)
            || $.grpcProgress.formatTaskProgress(msg && msg.taskProgress);
          if (line) channel.appendLine(line);
        }
      }));
      await $.getArduinoService().reloadInstances();
      channel.appendLine(`${$.ANSI.bold}${$.ANSI.green}[done]${$.ANSI.reset}`);
    } catch (err) {
      if (!$.isDaemonUnavailableError(err)) throw err;
      channel.appendLine($.t('daemonFallback', { op: cliArgs.slice(0, 2).join(' '), msg: err && err.message ? err.message : String(err) }));
      await $.runCliCaptureOutput(cliArgs);
    }
  }

  /**
   * The daemon reads arduino-cli.yaml only at startup; stop it after the config
   * file was edited through the CLI so the next request starts with the new settings.
   */
  async function restartDaemonAfterConfigChange() {
    if (!$.arduinoService) return;
    try { await $.arduinoService.stop(); } catch (_) { /* restarted on next use anyway */ }
  }

  /** Split `package:arch` into PlatformInstall/Uninstall request fields. */
  function splitPlatformId(id) {
    const [platformPackage = '', architecture = ''] = String(id || '').split(':');
    return { platformPackage, architecture };
  }

  /**
   * Open a webview for the sketch.yaml helper and wire apply action.
   */
  function buildCommandCenterCommandList() {
    return COMMAND_CENTER_ITEMS.map((item) => ({
      command: item.command,
      title: $.t(item.titleKey),
      description: $.t(item.descKey),
      requiresProfile: !!item.requiresProfile,
      cli: item.cliKey ? $.t(item.cliKey) : '',
    }));
  }

  async function buildCommandCenterProfileState() {
    let sketchDir = '';
    let profile = '';
    try {
      const stored = $.getSelectedProfileState();
      sketchDir = stored?.sketchDir || '';
      profile = stored?.profile || '';
      if (sketchDir) {
        try {
          await $.vscode.workspace.fs.stat($.vscode.Uri.file(sketchDir));
        } catch (_) {
          sketchDir = '';
          profile = '';
        }
      }
    } catch (_) {
      sketchDir = '';
      profile = '';
    }
    let profileLabel = '';
    if (sketchDir && profile) {
      const sketchName = path.basename(sketchDir) || sketchDir;
      profileLabel = `${sketchName}/${profile}`;
    } else if (profile) {
      profileLabel = profile;
    }
    return { hasProfile: !!(sketchDir && profile), profileLabel };
  }

  function extractAdditionalUrlsFromConfigDump(text) {
    const urls = [];
    const lines = String(text || '').replace(/\t/g, '  ').split(/\r?\n/);
    let inBoardManager = false;
    let boardIndent = 0;
    let inUrls = false;
    let urlsIndent = 0;
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const indent = raw.length - trimmed.length;
      if (!inBoardManager) {
        if (trimmed.startsWith('board_manager:')) {
          inBoardManager = true;
          boardIndent = indent;
          inUrls = false;
        }
        continue;
      }
      if (indent <= boardIndent && !trimmed.startsWith('-')) {
        inBoardManager = false;
        inUrls = false;
      }
      if (!inBoardManager) continue;
      if (!inUrls) {
        if (trimmed.startsWith('additional_urls:')) {
          inUrls = true;
          urlsIndent = indent;
        }
        continue;
      }
      if (indent <= urlsIndent && !trimmed.startsWith('-')) {
        inUrls = false;
        continue;
      }
      if (trimmed.startsWith('-')) {
        let value = trimmed.slice(1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        if (value) urls.push(value);
      }
    }
    return urls;
  }

  async function fetchCommandCenterConfigDump() {
    const result = await $.runCliCaptureOutput(['config', 'dump']);
    const stdout = result.stdout || '';
    return {
      text: stdout.trim(),
      additionalUrls: extractAdditionalUrlsFromConfigDump(stdout),
    };
  }

  function commandCenterErrorMessage(err) {
    return (err && err.message) ? err.message : String(err || 'unknown');
  }

  async function sendCommandCenterInit(panel) {
    const commands = buildCommandCenterCommandList();
    const profileState = await buildCommandCenterProfileState();
    let configText = '';
    let additionalUrls = [];
    panel.webview.postMessage({ type: 'configBusy', value: true });
    try {
      const data = await fetchCommandCenterConfigDump();
      configText = data.text;
      additionalUrls = data.additionalUrls;
    } catch (err) {
      const msg = $.t('commandCenterConfigDumpFail', { msg: commandCenterErrorMessage(err) });
      panel.webview.postMessage({ type: 'status', error: msg });
    }
    panel.webview.postMessage({
      type: 'init',
      locale: $._isJa ? 'ja' : 'en',
      commands,
      hasProfile: profileState.hasProfile,
      profileLabel: profileState.profileLabel,
      configDump: configText,
      additionalUrls,
      cores: [],
      libraries: [],
    });
    panel.webview.postMessage({ type: 'configBusy', value: false });
  }

  async function handleCommandCenterRun(panel, commandId) {
    if (typeof commandId !== 'string' || !commandId) return;
    if (!COMMAND_CENTER_COMMAND_SET.has(commandId)) {
      panel.webview.postMessage({ type: 'status', error: $.t('commandCenterInvalidCommand', { id: commandId }) });
      return;
    }
    panel.webview.postMessage({ type: 'commandState', command: commandId, running: true });
    try {
      await $.vscode.commands.executeCommand(commandId);
      panel.webview.postMessage({ type: 'commandState', command: commandId, running: false, success: true });
    } catch (err) {
      panel.webview.postMessage({
        type: 'commandState',
        command: commandId,
        running: false,
        success: false,
        error: commandCenterErrorMessage(err),
      });
    }
    const profileState = await buildCommandCenterProfileState();
    panel.webview.postMessage({ type: 'profileState', ...profileState });
  }

  async function refreshCommandCenterConfig(panel, options = {}) {
    const silent = !!options.silent;
    panel.webview.postMessage({ type: 'configBusy', value: true });
    try {
      const data = await fetchCommandCenterConfigDump();
      panel.webview.postMessage({ type: 'configDump', text: data.text, additionalUrls: data.additionalUrls });
      if (!silent) panel.webview.postMessage({ type: 'status', key: 'refresh' });
    } catch (err) {
      const msg = $.t('commandCenterConfigDumpFail', { msg: commandCenterErrorMessage(err) });
      panel.webview.postMessage({ type: 'status', error: msg });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'configBusy', value: false });
    }
  }

  async function addCommandCenterUrl(panel, urlValue) {
    const value = typeof urlValue === 'string' ? urlValue.trim() : '';
    if (!value) return;
    panel.webview.postMessage({ type: 'configBusy', value: true });
    try {
      await $.runCliCaptureOutput(['config', 'add', 'board_manager.additional_urls', value]);
      await restartDaemonAfterConfigChange();
      const data = await fetchCommandCenterConfigDump();
      panel.webview.postMessage({ type: 'configDump', text: data.text, additionalUrls: data.additionalUrls });
      panel.webview.postMessage({ type: 'status', key: 'add' });
    } catch (err) {
      const msg = $.t('commandCenterConfigAddFail', { msg: commandCenterErrorMessage(err) });
      panel.webview.postMessage({ type: 'status', error: msg });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'configBusy', value: false });
    }
  }

  async function removeCommandCenterUrl(panel, urlValue, indexValue) {
    const value = typeof urlValue === 'string' ? urlValue.trim() : '';
    const index = typeof indexValue === 'number' && Number.isFinite(indexValue) ? indexValue : -1;
    if (!value && index < 0) return;
    panel.webview.postMessage({ type: 'configBusy', value: true });
    try {
      let removedByIndex = false;
      let removedByValue = false;
      let lastError = null;
      if (index >= 0) {
        try {
          await $.runCliCaptureOutput(['config', 'remove', 'board_manager.additional_urls', String(index)]);
          removedByIndex = true;
        } catch (err) {
          lastError = err;
        }
      }
      let data = await fetchCommandCenterConfigDump();
      const stillPresent = value ? data.additionalUrls.includes(value) : false;
      const shouldTryValue = value && (!removedByIndex || stillPresent);
      if (shouldTryValue) {
        try {
          await $.runCliCaptureOutput(['config', 'remove', 'board_manager.additional_urls', value]);
          removedByValue = true;
          data = await fetchCommandCenterConfigDump();
        } catch (err) {
          if (!lastError) lastError = err;
          data = await fetchCommandCenterConfigDump();
        }
      }
      const valueStillPresent = value ? data.additionalUrls.includes(value) : false;
      if (!removedByIndex && !removedByValue && lastError) {
        throw lastError;
      }
      await restartDaemonAfterConfigChange();
      panel.webview.postMessage({ type: 'configDump', text: data.text, additionalUrls: data.additionalUrls });
      if (value && valueStillPresent) {
        const msg = $.t('commandCenterConfigRemoveFail', { msg: 'URL still present after removal attempt.' });
        panel.webview.postMessage({ type: 'status', error: msg });
      } else {
        panel.webview.postMessage({ type: 'status', key: 'remove' });
      }
    } catch (err) {
      const msg = $.t('commandCenterConfigRemoveFail', { msg: commandCenterErrorMessage(err) });
      panel.webview.postMessage({ type: 'status', error: msg });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'configBusy', value: false });
    }
  }

  /**
   * Load Command Center data over gRPC: refresh indexes (errors are returned as
   * `updateError`), then PlatformSearch or LibrarySearch + LibraryList, converted
   * to the CLI JSON text the list builders parse. Returns null when the daemon
   * cannot be used so the caller runs the CLI instead.
   * @param {'cores'|'libraries'} kind
   */
  async function loadCommandCenterPackagesViaGrpc(kind) {
    let updateError = null;
    try {
      try { await $.updateIndexesViaGrpc({ quiet: true }); } catch (err) {
        // Download failures are reported as a warning; only an unusable daemon aborts.
        if (!(err && (err.indexFailed || !$.isDaemonUnavailableError(err)))) throw err;
        updateError = err;
      }
      return await $.withDefaultInstance(async (client, instance) => {
        if (kind === 'cores') {
          const json = $.grpcConvert.platformSearchToCliJson(await client.unary('platformSearch', { instance, searchArgs: '' }));
          return { search: JSON.stringify(json.search), list: JSON.stringify(json.list), updateError };
        }
        // omitReleasesDetails keeps the payload small (about 6 MB instead of 80 MB of CLI JSON).
        const search = $.grpcConvert.librarySearchToCliJson(await client.unary('librarySearch', { instance, searchArgs: '', omitReleasesDetails: true }, { timeoutMs: 120000 }));
        const list = $.grpcConvert.libraryListToCliJson(await client.unary('libraryList', { instance }));
        return { search: JSON.stringify(search), list: JSON.stringify(list), updateError };
      });
    } catch (err) {
      $.getOutput().appendLine($.t('daemonFallback', { op: kind === 'cores' ? 'core search' : 'lib search', msg: err && err.message ? err.message : String(err) }));
      return null;
    }
  }

  async function loadCommandCenterCores(panel) {
    panel.webview.postMessage({ type: 'coresBusy', value: true });
    try {
      const ready = await $.ensureCliReady();
      if (!ready) throw new Error($.t('cliCheckFail'));
      const grpcData = await loadCommandCenterPackagesViaGrpc('cores');
      if (grpcData) {
        panel.webview.postMessage({ type: 'coresData', cores: buildCommandCenterCoreList(grpcData.search, grpcData.list), raw: { search: grpcData.search, list: grpcData.list } });
        if (grpcData.updateError) panel.webview.postMessage({ type: 'status', message: $.t('commandCenterCoreUpdateWarn', { msg: commandCenterErrorMessage(grpcData.updateError) }) });
        return;
      }
      let updateError = null;
      try {
        await $.runCliCaptureOutput(['update']);
      } catch (err) {
        updateError = err;
      }
      const logPreview = () => { /* debug removed */ };
      let searchStdout = '[]';
      try {
        const searchResult = await $.runCliCaptureOutput(['core', 'search', '--format', 'json'], { logStdout: false });
        searchStdout = searchResult.stdout || '[]';
      } catch (err) {
        const msg = commandCenterErrorMessage(err).toLowerCase();
        try {
          if (msg.includes('unknown flag') || msg.includes('unknown shorthand') || msg.includes('flag provided') || msg.includes('unrecognized option')) {
            const fallback = await $.runCliCaptureOutput(['core', 'search', '--json'], { logStdout: false });
            searchStdout = fallback.stdout || '[]';
          } else {
            const fallback = await $.runCliCaptureOutput(['core', 'list', '--all', '--format', 'json'], { logStdout: false });
            searchStdout = fallback.stdout || '[]';
            panel.webview.postMessage({ type: 'status', message: $.t('commandCenterCoreUpdateWarn', { msg: commandCenterErrorMessage(err) }) });
          }
        } catch (fallbackErr) {
          throw fallbackErr;
        }
      }
      logPreview('core search json', searchStdout);
      let listStdout = '[]';
      try {
        let listResult;
        try {
          listResult = await $.runCliCaptureOutput(['core', 'list', '--format', 'json'], { logStdout: false });
        } catch (err) {
          const msg = commandCenterErrorMessage(err).toLowerCase();
          if (msg.includes('unknown flag') || msg.includes('unknown shorthand') || msg.includes('flag provided') || msg.includes('unrecognized option')) {
            listResult = await $.runCliCaptureOutput(['core', 'list', '--json'], { logStdout: false });
          } else {
            throw err;
          }
        }
        listStdout = listResult.stdout || '[]';
      } catch (_) {
        listStdout = '[]';
      }
      logPreview('core list json', listStdout);
      const cores = buildCommandCenterCoreList(searchStdout, listStdout);
      panel.webview.postMessage({
        type: 'coresData',
        cores,
        raw: {
          search: searchStdout,
          list: listStdout
        }
      });
      if (updateError) {
        const msg = $.t('commandCenterCoreUpdateWarn', { msg: commandCenterErrorMessage(updateError) });
        panel.webview.postMessage({ type: 'status', message: msg });
      }
    } catch (err) {
      const msg = $.t('commandCenterCoreFetchFail', { msg: commandCenterErrorMessage(err) });
      panel.webview.postMessage({ type: 'status', error: msg });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'coresBusy', value: false });
    }
  }

  async function installCommandCenterCore(panel, coreName, version) {
    if (!coreName) return;
    const selectedVersion = version || '';
    const ready = await $.ensureCliReady();
    if (!ready) {
      panel.webview.postMessage({ type: 'status', error: $.t('cliCheckFail') });
      return;
    }
    panel.webview.postMessage({ type: 'coreCommandState', name: coreName, action: 'install', running: true });
    let succeeded = false;
    try {
      const target = selectedVersion ? `${coreName}@${selectedVersion}` : coreName;
      await runPackageOperation({ grpcMethod: 'platformInstall', request: { ...splitPlatformId(coreName), version: selectedVersion }, cliArgs: ['core', 'install', target] });
      const versionLabel = selectedVersion || ($._isJa ? '最新' : 'latest');
      panel.webview.postMessage({ type: 'status', message: $.t('commandCenterCoreInstallDone', { name: coreName, version: versionLabel }) });
      succeeded = true;
    } catch (err) {
      const versionLabel = selectedVersion || ($._isJa ? '最新' : 'latest');
      panel.webview.postMessage({ type: 'status', error: $.t('commandCenterCoreInstallFail', { name: coreName, version: versionLabel, msg: commandCenterErrorMessage(err) }) });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'coreCommandState', name: coreName, action: 'install', running: false });
      if (succeeded) {
        await loadCommandCenterCores(panel);
      }
    }
  }

  async function uninstallCommandCenterCore(panel, coreName) {
    if (!coreName) return;
    const ready = await $.ensureCliReady();
    if (!ready) {
      panel.webview.postMessage({ type: 'status', error: $.t('cliCheckFail') });
      return;
    }
    panel.webview.postMessage({ type: 'coreCommandState', name: coreName, action: 'uninstall', running: true });
    let succeeded = false;
    try {
      await runPackageOperation({ grpcMethod: 'platformUninstall', request: splitPlatformId(coreName), cliArgs: ['core', 'uninstall', coreName] });
      panel.webview.postMessage({ type: 'status', message: $.t('commandCenterCoreUninstallDone', { name: coreName }) });
      succeeded = true;
    } catch (err) {
      panel.webview.postMessage({ type: 'status', error: $.t('commandCenterCoreUninstallFail', { name: coreName, msg: commandCenterErrorMessage(err) }) });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'coreCommandState', name: coreName, action: 'uninstall', running: false });
      if (succeeded) {
        await loadCommandCenterCores(panel);
      }
    }
  }

  async function loadCommandCenterLibraries(panel) {
    panel.webview.postMessage({ type: 'librariesBusy', value: true });
    try {
      const ready = await $.ensureCliReady();
      if (!ready) throw new Error($.t('cliCheckFail'));
      const grpcData = await loadCommandCenterPackagesViaGrpc('libraries');
      if (grpcData) {
        panel.webview.postMessage({ type: 'librariesData', libraries: buildCommandCenterLibraryList(grpcData.search, grpcData.list), raw: { search: grpcData.search, list: grpcData.list } });
        if (grpcData.updateError) panel.webview.postMessage({ type: 'status', message: $.t('commandCenterLibraryUpdateWarn', { msg: commandCenterErrorMessage(grpcData.updateError) }) });
        return;
      }
      let updateError = null;
      try {
        await $.runCliCaptureOutput(['update']);
      } catch (err) {
        updateError = err;
      }
      const logPreview = () => { /* debug removed */ };
      let searchStdout = '[]';
      try {
        const searchResult = await $.runCliCaptureOutput(['lib', 'search', '--format', 'json'], { logStdout: false });
        searchStdout = searchResult.stdout || '[]';
      } catch (err) {
        const msg = commandCenterErrorMessage(err).toLowerCase();
        try {
          if (msg.includes('unknown flag') || msg.includes('unknown shorthand') || msg.includes('flag provided') || msg.includes('unrecognized option')) {
            const fallback = await $.runCliCaptureOutput(['lib', 'search', '--json'], { logStdout: false });
            searchStdout = fallback.stdout || '[]';
          } else {
            throw err;
          }
        } catch (fallbackErr) {
          throw fallbackErr;
        }
      }
      logPreview('library search json', searchStdout);
      let listStdout = '[]';
      try {
        let listResult;
        try {
          listResult = await $.runCliCaptureOutput(['lib', 'list', '--format', 'json'], { logStdout: false });
        } catch (err) {
          const msg = commandCenterErrorMessage(err).toLowerCase();
          if (msg.includes('unknown flag') || msg.includes('unknown shorthand') || msg.includes('flag provided') || msg.includes('unrecognized option')) {
            listResult = await $.runCliCaptureOutput(['lib', 'list', '--json'], { logStdout: false });
          } else {
            throw err;
          }
        }
        listStdout = listResult.stdout || '[]';
      } catch (_) {
        listStdout = '[]';
      }
      logPreview('library list json', listStdout);
      const libraries = buildCommandCenterLibraryList(searchStdout, listStdout);
      panel.webview.postMessage({
        type: 'librariesData',
        libraries,
        raw: {
          search: searchStdout,
          list: listStdout
        }
      });
      if (updateError) {
        const msg = $.t('commandCenterLibraryUpdateWarn', { msg: commandCenterErrorMessage(updateError) });
        panel.webview.postMessage({ type: 'status', message: msg });
      }
    } catch (err) {
      const msg = $.t('commandCenterLibraryFetchFail', { msg: commandCenterErrorMessage(err) });
      panel.webview.postMessage({ type: 'status', error: msg });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'librariesBusy', value: false });
    }
  }

  async function installCommandCenterLibrary(panel, name, version) {
    if (!name) return;
    const selectedVersion = version || '';
    const ready = await $.ensureCliReady();
    if (!ready) {
      panel.webview.postMessage({ type: 'status', error: $.t('cliCheckFail') });
      return;
    }
    panel.webview.postMessage({ type: 'libraryCommandState', name, action: 'install', running: true });
    let succeeded = false;
    try {
      const target = selectedVersion ? `${name}@${selectedVersion}` : name;
      await runPackageOperation({ grpcMethod: 'libraryInstall', request: { name, version: selectedVersion }, cliArgs: ['lib', 'install', target] });
      const versionLabel = selectedVersion || ($._isJa ? '最新' : 'latest');
      panel.webview.postMessage({ type: 'status', message: $.t('commandCenterLibraryInstallDone', { name, version: versionLabel }) });
      succeeded = true;
    } catch (err) {
      const versionLabel = selectedVersion || ($._isJa ? '最新' : 'latest');
      panel.webview.postMessage({ type: 'status', error: $.t('commandCenterLibraryInstallFail', { name, version: versionLabel, msg: commandCenterErrorMessage(err) }) });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'libraryCommandState', name, action: 'install', running: false });
      if (succeeded) {
        await loadCommandCenterLibraries(panel);
      }
    }
  }

  async function uninstallCommandCenterLibrary(panel, name) {
    if (!name) return;
    const ready = await $.ensureCliReady();
    if (!ready) {
      panel.webview.postMessage({ type: 'status', error: $.t('cliCheckFail') });
      return;
    }
    panel.webview.postMessage({ type: 'libraryCommandState', name, action: 'uninstall', running: true });
    let succeeded = false;
    try {
      await runPackageOperation({ grpcMethod: 'libraryUninstall', request: { name }, cliArgs: ['lib', 'uninstall', name] });
      panel.webview.postMessage({ type: 'status', message: $.t('commandCenterLibraryUninstallDone', { name }) });
      succeeded = true;
    } catch (err) {
      panel.webview.postMessage({ type: 'status', error: $.t('commandCenterLibraryUninstallFail', { name, msg: commandCenterErrorMessage(err) }) });
      $.showError(err);
    } finally {
      panel.webview.postMessage({ type: 'libraryCommandState', name, action: 'uninstall', running: false });
      if (succeeded) {
        await loadCommandCenterLibraries(panel);
      }
    }
  }

  async function commandOpenCommandCenter() {
    const panel = $.vscode.window.createWebviewPanel(
      'arduinoCommandCenter',
      $.t('commandCenterPanelTitle'),
      $.vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    try {
      const htmlUri = $.vscode.Uri.joinPath($.extContext.extensionUri, 'html', 'command-center.html');
      const html = await $.readTextFile(htmlUri);
      panel.webview.html = html;
    } catch (err) {
      $.showError(err);
    }
    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'ready':
            await sendCommandCenterInit(panel);
            return;
          case 'runCommand':
            await handleCommandCenterRun(panel, msg.command);
            return;
          case 'refreshConfig':
            await refreshCommandCenterConfig(panel);
            return;
          case 'addUrl':
            await addCommandCenterUrl(panel, msg.url);
            return;
          case 'removeUrl':
            await removeCommandCenterUrl(panel, msg.url, msg.index);
            return;
          case 'loadCores':
            await loadCommandCenterCores(panel);
            return;
          case 'installCore':
            await installCommandCenterCore(panel, msg.name, msg.version);
            return;
          case 'uninstallCore':
            await uninstallCommandCenterCore(panel, msg.name);
            return;
          case 'loadLibraries':
            await loadCommandCenterLibraries(panel);
            return;
          case 'installLibrary':
            await installCommandCenterLibrary(panel, msg.name, msg.version);
            return;
          case 'uninstallLibrary':
            await uninstallCommandCenterLibrary(panel, msg.name);
            return;
          default:
            break;
        }
      } catch (err) {
        const errorText = commandCenterErrorMessage(err);
        panel.webview.postMessage({ type: 'status', error: errorText });
        $.showError(err);
      }
    });
  }

  return {
    runPackageOperation,
    restartDaemonAfterConfigChange,
    splitPlatformId,
    buildCommandCenterCommandList,
    buildCommandCenterProfileState,
    extractAdditionalUrlsFromConfigDump,
    fetchCommandCenterConfigDump,
    commandCenterErrorMessage,
    sendCommandCenterInit,
    handleCommandCenterRun,
    refreshCommandCenterConfig,
    addCommandCenterUrl,
    removeCommandCenterUrl,
    loadCommandCenterPackagesViaGrpc,
    loadCommandCenterCores,
    installCommandCenterCore,
    uninstallCommandCenterCore,
    loadCommandCenterLibraries,
    installCommandCenterLibrary,
    uninstallCommandCenterLibrary,
    commandOpenCommandCenter
  };
};
