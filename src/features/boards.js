'use strict';
// Board, port and profile selection plus board list/details commands.
const path = require('path');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: buildBoardDetail, clearSelectedProfile, ensureCliReady, formatStoredPortValue, getConfig, getFqbnFromSketchYaml, getOutput, getStoredPortInfo, pickInoFromWorkspace, quoteArg, readSketchYamlInfo, rememberSelectedProfile, resolveProfileName, resolveWindowsCliExecutable, runCli, runCliForJson, runWithNotificationProgress, showError, t, updateStatusBar, withDefaultInstance, withWindowsInstance
 * values: PICK_NO_PORT, PORT_NONE_SENTINEL, PROGRESS_BUSY, PROGRESS_CANCELLED, STATE_FQBN, STATE_PORT, _isJa, _isWslEnv, extContext, grpcConvert, sketchDocuments, sketchTool, vscode
 */
module.exports = function createBoards($) {
  /**
   * List connected boards using `arduino-cli board list --format json`.
   * Supports multiple JSON formats emitted by different CLI versions.
   */
  /**
   * Instances whose board discovery is already running (it keeps running once started).
   * Keyed on the instance object: reloading an instance restarts its discoveries and
   * hands out a new object, so the next list waits for discovery again.
   */
  const discoveringInstances = new WeakSet();

  /** 1 s discovery (CLI default) on the first call per instance, then none. */
  function discoveryTimeout(instance) {
    if (instance && typeof instance === 'object' && discoveringInstances.has(instance)) return '0';
    if (instance && typeof instance === 'object') discoveringInstances.add(instance);
    return '1000';
  }

  /**
   * Start board discovery in the daemon(s) ahead of the first port list, so that list
   * already sees every port (discovery keeps running once started). Errors are ignored:
   * the first real list falls back as usual.
   */
  async function warmUpDiscovery() {
    const list = (client, instance) => client.unary('boardList', { instance, timeout: discoveryTimeout(instance) });
    await $.withDefaultInstance(list).catch(() => { });
    if ($._isWslEnv) await $.withWindowsInstance(list).catch(() => { });
  }

  async function listConnectedBoards() {
    const channel = $.getOutput();
    let boards;
    let parsed = null;
    try {
      // gRPC BoardList (1 s discovery, same as the CLI default).
      const response = await $.withDefaultInstance((client, instance) => client.unary('boardList', { instance, timeout: discoveryTimeout(instance) }));
      parsed = $.grpcConvert.boardListToCliJson(response);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err || 'unknown');
      channel.appendLine($.t('daemonFallback', { op: 'board list', msg }));
    }
    if (!parsed) {
      let jsonText;
      try {
        const cfg = $.getConfig();
        const exe = cfg.exe || 'arduino-cli';
        const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
        const args = [...baseArgs, 'board', 'list', '--format', 'json'];
        jsonText = await $.runCliForJson(exe, args, channel);
      } catch (e) {
        $.showError(e);
        return [];
      }
      try {
        parsed = JSON.parse(jsonText);
      } catch (err) {
        $.showError(new Error('Failed to parse board list JSON'));
        return [];
      }
    }
    boards = extractBoardsFromParsedList(parsed);

    if ($._isWslEnv) {
      try {
        let winParsed = null;
        try {
          // Resident Windows daemon (through the WSL relay); avoids the CLI start-up per call.
          const response = await $.withWindowsInstance((client, instance) => client.unary('boardList', { instance, timeout: discoveryTimeout(instance) }));
          winParsed = $.grpcConvert.boardListToCliJson(response);
        } catch (err) {
          const msg = err && err.message ? err.message : String(err || 'unknown');
          channel.appendLine($.t('daemonFallback', { op: 'board list (Windows)', msg }));
        }
        if (!winParsed) {
          const winExe = await $.resolveWindowsCliExecutable(channel);
          const winJson = await $.runCliForJson(winExe, ['board', 'list', '--format', 'json'], channel);
          winParsed = JSON.parse(winJson);
        }
        const winBoards = extractBoardsFromParsedList(winParsed, (item) => {
          const rawPort = item.port || 'unknown';
          return {
            ...item,
            displayPort: $.t('windowsSerialPortLabel', { port: rawPort }),
            sourceLabel: $.t('windowsSerialPortDetail'),
            host: 'windows'
          };
        });
        boards.push(...winBoards);
      } catch (err) {
        const msg = ((err && err.message) ? err.message : String(err || 'unknown')).trim();
        channel.appendLine($.t('cliWindowsBoardListFail', { msg }));
      }
    }

    return boards;
  }

  function extractBoardsFromParsedList(parsed, transform) {
    const boards = [];
    const applyTransform = typeof transform === 'function' ? transform : undefined;
    const defaultHost = $._isWslEnv ? 'wsl' : 'local';
    const addBoard = (obj) => {
      let item = {
        port: obj.port || 'unknown',
        boardName: obj.boardName || obj.name || '',
        fqbn: obj.fqbn || '',
        protocol: obj.protocol || '',
        host: obj.host || defaultHost,
        displayPort: obj.displayPort || '',
        storageValue: obj.storageValue,
      };
      if (applyTransform) {
        const transformed = applyTransform(item, obj);
        if (transformed) item = transformed;
      }
      if (!item.displayPort) {
        item.displayPort = item.host === 'windows'
          ? $.formatStoredPortValue(item.port, 'windows')
          : (item.port || 'unknown');
      }
      if (!item.storageValue) {
        item.storageValue = item.host === 'windows'
          ? $.formatStoredPortValue(item.port, 'windows')
          : (item.port || '');
      }
      boards.push(item);
    };

    if (Array.isArray(parsed.detected_ports)) {
      for (const dp of parsed.detected_ports) {
        const portAddr = dp?.port?.address || dp?.port?.label || dp?.port || 'unknown';
        const protocol = dp?.port?.protocol_label || dp?.port?.protocol || '';
        const matches = Array.isArray(dp?.matching_boards) ? dp.matching_boards : [];
        if (matches.length > 0) {
          for (const m of matches) {
            addBoard({ port: portAddr, boardName: m.name, fqbn: m.fqbn, protocol });
          }
        } else {
          addBoard({ port: portAddr, boardName: '', fqbn: '', protocol });
        }
      }
    }

    if (boards.length === 0 && Array.isArray(parsed.serialBoards)) {
      for (const b of parsed.serialBoards) {
        addBoard({
          port: b.port?.address || b.port || 'unknown',
          boardName: b.boardName || b.name || '',
          fqbn: b.fqbn || '',
          protocol: b.protocol || '',
        });
      }
    }

    return boards;
  }

  async function commandListBoards() {
    if (!(await $.ensureCliReady())) return;
    try {
      await $.runCli(['board', 'list']);
    } catch (e) {
      $.showError(e);
    }
  }

  /**
   * Show the complete board list (optionally filtered) using `board listall`.
   */
  async function commandListAllBoards() {
    if (!(await $.ensureCliReady())) return;
    const channel = $.getOutput();
    const filter = await $.vscode.window.showInputBox({
      prompt: 'listall の結果をフィルター（空で全件表示）',
      placeHolder: '例: uno, esp32, rp2040 など',
      value: ''
    });
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const args = [...baseArgs, 'board', 'listall'];
    if (filter && filter.trim()) {
      const parts = filter.match(/(?:"[^"]*"|[^\s"]+)/g) || [];
      for (const p of parts) {
        args.push(p.replace(/^"|"$/g, ''));
      }
    }

    channel.show();
    channel.appendLine(`$ ${$.quoteArg(exe)} ${args.map($.quoteArg).join(' ')}`);
    if (filter && filter.trim()) channel.appendLine(`[filter passed to CLI]`);

    try {
      await $.runCli(args, { cwd: undefined, forceSpawn: true });
    } catch (e) {
      $.showError(e);
    }
  }

  /**
   * Show detailed board info using `board details`.
   * If a sketch.yaml profile is selected, pass its FQBN via `-b`.
   */
  async function commandBoardDetails() {
    if (!(await $.ensureCliReady())) return;
    let sketchDir = '';
    try {
      const ino = await $.pickInoFromWorkspace();
      if (ino) sketchDir = path.dirname(ino);
    } catch { }
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const args = [...baseArgs, 'board', 'details'];
    let fqbn = '';
    try {
      if (sketchDir) {
        const yamlInfo = await $.readSketchYamlInfo(sketchDir);
        if (yamlInfo && yamlInfo.profiles.length > 0) {
          const profile = await $.resolveProfileName(yamlInfo);
          if (profile) fqbn = await $.getFqbnFromSketchYaml(sketchDir, profile);
        }
      }
    } catch { }
    if (!fqbn) fqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
    if (fqbn) args.push('-b', fqbn);

    try {
      await $.runCli(args, { cwd: sketchDir || undefined, forceSpawn: true });
    } catch (e) {
      $.showError(e);
    }
  }

  /**
   * Set default_profile in sketch.yaml by picking from available profiles.
   * @param {boolean} required If true, shows warning when cancelled.
   */
  async function commandSetProfile(required) {
    const ino = await $.pickInoFromWorkspace();
    if (!ino) return false;
    const sketchDir = path.dirname(ino);
    const yamlInfo = await $.readSketchYamlInfo(sketchDir);
    if (!yamlInfo || yamlInfo.profiles.length === 0) {
      const message = $._isJa
        ? 'sketch.yaml に profiles が見つかりません。先に Create sketch.yaml を実行してください。'
        : 'No profiles found in sketch.yaml. Run Create sketch.yaml first.';
      const helperLabel = $._isJa ? 'Sketch.yaml Helper を開く' : 'Open Sketch.yaml Helper';
      const picked = await $.vscode.window.showWarningMessage(message, helperLabel);
      if (picked === helperLabel) {
        try { await $.vscode.commands.executeCommand('arduino-cli.sketchYamlHelper', { sketchDir }); } catch { }
      }
      await $.clearSelectedProfile();
      return await commandSetFqbn(required);
    }
    const pick = await $.vscode.window.showQuickPick(
      yamlInfo.profiles.map(p => ({ label: p, description: p === yamlInfo.defaultProfile ? 'default' : undefined, value: p })),
      { placeHolder: $._isJa ? 'sketch.yaml のプロファイルを選択してください' : 'Select a profile from sketch.yaml' }
    );
    if (!pick) return false;
    const yamlUri = $.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml'));
    const text = await $.sketchDocuments.read(yamlUri);
    await $.sketchDocuments.write(yamlUri, text, await $.sketchTool.setDefaultProfile(text, pick.value));
    await $.rememberSelectedProfile(sketchDir, pick.value);
    $.vscode.window.setStatusBarMessage($._isJa ? `Profile を設定: ${pick.value}` : `Set profile: ${pick.value}`, 2000);
    return true;
  }

  /**
   * Set current FQBN in workspace state (from connected boards or manual input).
   * @param {boolean} required If true, shows warning when cancelled.
   */
  async function commandSetFqbn(required) {
    const boards = await listConnectedBoards();
    const items = boards
      .filter(b => b.fqbn)
      .map(b => ({ label: b.fqbn, description: b.boardName || '', detail: b.port ? `Port: ${b.port}` : undefined, value: b.fqbn }));
    items.push({ label: $.t('setFqbnManual'), value: '__manual__' });
    const pick = await $.vscode.window.showQuickPick(items, { placeHolder: $.t('setFqbnPickTitle') });
    if (!pick) {
      if (required) $.vscode.window.showWarningMessage($.t('setFqbnUnsetWarn'));
      return false;
    }
    let fqbn = pick.value;
    if (fqbn === '__manual__') {
      const input = await $.vscode.window.showInputBox({ prompt: $.t('enterFqbn') });
      if (!input) {
        if (required) $.vscode.window.showWarningMessage($.t('setFqbnUnsetWarn'));
        return false;
      }
      fqbn = input.trim();
    }
    await $.extContext.workspaceState.update($.STATE_FQBN, fqbn);
    await $.clearSelectedProfile();
    $.vscode.window.setStatusBarMessage($.t('statusSetFqbn', { fqbn }), 2000);
    return true;
  }

  /**
   * Set current serial port (and optionally FQBN) from connected boards list
   * or manual entry.
   * @param {boolean} required If true, shows warning when cancelled.
   */
  async function commandSetPort(required) {
    let boards;
    try {
      boards = await $.runWithNotificationProgress({
        location: $.vscode.ProgressLocation.Notification,
        title: $.t('portScanProgressTitle')
      }, async (progress) => {
        progress.report({ message: $.t('portScanProgressMessage') });
        return await listConnectedBoards();
      });
      if (boards === $.PROGRESS_BUSY) return false;
      if (boards === $.PROGRESS_CANCELLED) return false;
    } catch (err) {
      $.showError(err);
      if (required) $.vscode.window.showWarningMessage($.t('portUnsetWarn'));
      return false;
    }
    const items = boards.map(b => ({
      label: b.displayPort || b.port || '(unknown)',
      description: b.boardName || 'Unknown board',
      detail: $.buildBoardDetail(b),
      value: b.port || '',
      storedValue: b.storageValue || $.formatStoredPortValue(b.port || '', b.host),
      fqbn: b.fqbn || ''
    }));
    items.push({
      label: $.t('setPortNoSerial'),
      description: $.t('setPortNoSerialDescription'),
      detail: $.t('setPortNoSerialDetail'),
      value: $.PICK_NO_PORT,
      storedValue: $.PORT_NONE_SENTINEL
    });
    items.push({ label: $.t('setPortManual'), value: '__manual__' });
    const pick = await $.vscode.window.showQuickPick(items, { placeHolder: $.t('monitorPickPortTitle') });
    if (!pick) {
      if (required) $.vscode.window.showWarningMessage($.t('portUnsetWarn'));
      return false;
    }
    let port = pick.value;
    let storedValue = pick.storedValue ?? (typeof port === 'string' ? port : '');
    if (port === $.PICK_NO_PORT) {
      storedValue = $.PORT_NONE_SENTINEL;
      port = '';
    } else if (port === '__manual__') {
      const input = await $.vscode.window.showInputBox({ prompt: $.t('enterPort') });
      if (!input) {
        if (required) $.vscode.window.showWarningMessage($.t('portUnsetWarn'));
        return false;
      }
      port = input.trim();
      const hostHint = ($._isWslEnv && /^com\d+/i.test(port)) ? 'windows' : ($._isWslEnv ? 'wsl' : 'local');
      storedValue = $.formatStoredPortValue(port, hostHint);
    }
    await $.extContext.workspaceState.update($.STATE_PORT, storedValue);
    if (pick.fqbn) {
      await $.extContext.workspaceState.update($.STATE_FQBN, pick.fqbn);
    }
    $.updateStatusBar();
    const withFqbn = pick.fqbn ? ($._isJa ? `（FQBN: ${pick.fqbn} も設定）` : ` (FQBN: ${pick.fqbn})`) : '';
    const info = $.getStoredPortInfo();
    const displayPort = info.display || info.cliPort || port;
    $.vscode.window.setStatusBarMessage($.t('statusSetPort', { port: displayPort, withFqbn }), 2000);
    return true;
  }

  return {
    listConnectedBoards,
    warmUpDiscovery,
    extractBoardsFromParsedList,
    commandListBoards,
    commandListAllBoards,
    commandBoardDetails,
    commandSetProfile,
    commandSetFqbn,
    commandSetPort
  };
};
