'use strict';
// Serial monitor: baudrate/monitor settings and the gRPC or CLI monitor terminal.
const path = require('path');
const { buildMonitorConfigArg, formatMonitorConfigSummary, isValidMonitorConfigToken, normalizeMonitorConfig, parseMonitorDescribeJson } = require('./monitor-config');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: commandSetPort, convertArgsForWindowsCli, ensureCliReady, getArduinoService, getConfig, getOutput, getSelectedProfileState, getStoredPortInfo, isNoPortSelected, needsPwshCallOperator, portContainsIpAddress, quoteArg, readTextFile, rememberSelectedProfile, resolveMonitorFqbn, resolveWindowsCliExecutable, runCliForJson, runWithNotificationProgress, shouldUseWindowsSerial, t, updateStatusBar, withDefaultInstance, withWindowsInstance
 * values: ANSI, OUTPUT_NAME, PROGRESS_BUSY, STATE_BAUD, STATE_MONITOR_CONFIG, _isJa, extContext, grpcConvert, grpcMonitor, grpcUpload, monitorTerminal, vscode
 */
module.exports = function createMonitor($) {
  /** gRPC monitor session behind monitorTerminal (null when the CLI monitor is used). */
  let activeMonitorSession = null;

  /**
   * Ask user to select or enter a baudrate.
   * @returns {Promise<string|undefined>} Selected baudrate or undefined if cancelled.
   */
  async function pickBaudrate() {
    const current = $.extContext?.workspaceState.get($.STATE_BAUD, '115200') || '115200';
    const buildItems = (options) => {
      const items = options.map(v => ({ label: v, description: v === current ? $.t('monitorConfigCurrent') : undefined }));
      items.push({ label: $.t('setBaudCustom'), value: '__manual__' });
      return items;
    };
    // Show the fallback list immediately and swap in the values reported by
    // `arduino-cli monitor --describe` once they are available.
    const cached = peekMonitorDescribeCache();
    const cachedBaud = cached ? cached.find(s => s.id === 'baudrate') : undefined;
    const initialOptions = cachedBaud && cachedBaud.values.length ? cachedBaud.values : BAUD_FALLBACK_OPTIONS;
    const pick = await new Promise((resolve) => {
      const qp = $.vscode.window.createQuickPick();
      qp.placeholder = $.t('setBaudTitle', { current });
      qp.items = buildItems(initialOptions);
      const initialActive = qp.items.find(item => item.label === current);
      if (initialActive) qp.activeItems = [initialActive];
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        resolve(value);
        qp.dispose();
      };
      qp.onDidAccept(() => finish(qp.selectedItems[0] || qp.activeItems[0]));
      qp.onDidHide(() => finish(undefined));
      if (!cachedBaud) {
        qp.busy = true;
        describeMonitorSettings().then((settings) => {
          if (done) return;
          const baudSetting = Array.isArray(settings) ? settings.find(s => s.id === 'baudrate') : undefined;
          if (baudSetting && baudSetting.values.length) {
            qp.items = buildItems(baudSetting.values);
            const active = qp.items.find(item => item.label === current);
            if (active) qp.activeItems = [active];
          }
        }).catch(() => { /* keep fallback list */ }).finally(() => { if (!done) qp.busy = false; });
      }
      qp.show();
    });
    if (!pick) return undefined;
    let baud = pick.value || pick.label;
    if (baud === '__manual__') {
      const input = await $.vscode.window.showInputBox({ prompt: $.t('setBaudPrompt'), value: current, validateInput: (v) => /^\d+$/.test(v) ? undefined : ($._isJa ? '数値を入力してください' : 'Enter a number') });
      if (!input) return undefined;
      baud = input.trim();
    }
    await $.extContext.workspaceState.update($.STATE_BAUD, baud);
    return baud;
  }

  /**
   * Update the saved baudrate and refresh status bar.
   * @param {boolean} required If true, shows warning when cancelled.
   */
  async function commandSetBaud(required) {
    const baud = await pickBaudrate();
    if (!baud) {
      if (required) $.vscode.window.showWarningMessage($._isJa ? 'ボーレートが未選択です' : 'Baudrate is not selected');
      return false;
    }
    $.updateStatusBar();
    applySettingsToActiveMonitor();
    $.vscode.window.setStatusBarMessage($.t('statusSetBaud', { baud }), 2000);
    return true;
  }

  /** Baudrate candidates used when `monitor --describe` is unavailable. */
  const BAUD_FALLBACK_OPTIONS = Object.freeze([
    '300', '1200', '2400', '4800', '9600', '19200', '38400', '57600', '74880', '115200', '230400', '460800', '921600'
  ]);

  /** Cache of `monitor --describe` results keyed by exe/port/fqbn. */
  const monitorDescribeCache = new Map();

  let monitorDescribeLastKey = '';

  function getStoredMonitorConfig() {
    return normalizeMonitorConfig($.extContext?.workspaceState.get($.STATE_MONITOR_CONFIG, {}));
  }

  async function setStoredMonitorConfig(config) {
    if (!$.extContext) return;
    await $.extContext.workspaceState.update($.STATE_MONITOR_CONFIG, normalizeMonitorConfig(config));
  }

  /** Return cached describe results for the last queried port, if any. */
  function peekMonitorDescribeCache() {
    const portInfo = $.getStoredPortInfo();
    if (!portInfo.cliPort || !monitorDescribeLastKey) return undefined;
    if (!monitorDescribeLastKey.includes(`|${portInfo.cliPort}|`)) return undefined;
    const entry = monitorDescribeCache.get(monitorDescribeLastKey);
    return entry && Array.isArray(entry.value) ? entry.value : undefined;
  }

  /**
   * Query the pluggable monitor for its settings via
   * `arduino-cli monitor -p <port> [-l serial] [-b <fqbn>] --describe --json`.
   * Results are cached per exe/port/fqbn. Returns undefined when unavailable.
   * @param {{force?: boolean}} [options]
   */
  async function describeMonitorSettings(options = {}) {
    const portInfo = $.getStoredPortInfo();
    const port = portInfo.cliPort;
    if (!port || $.isNoPortSelected(portInfo)) return undefined;
    const fqbn = await $.resolveMonitorFqbn();
    const cfg = $.getConfig();
    const useWindowsCli = $.shouldUseWindowsSerial(portInfo);
    const exe = useWindowsCli ? await $.resolveWindowsCliExecutable($.getOutput()) : (cfg.exe || 'arduino-cli');
    const key = `${exe}|${port}|${fqbn}`;
    monitorDescribeLastKey = key;
    const cachedEntry = monitorDescribeCache.get(key);
    if (cachedEntry && !options.force) {
      return cachedEntry.value !== undefined ? cachedEntry.value : cachedEntry.promise;
    }
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    let args = [...baseArgs, 'monitor', '-p', port];
    // Network ports and protocol-prefixed addresses (e.g. "wchlink://...") are left
    // to discovery; plain serial ports skip it so the query works offline.
    if (!$.portContainsIpAddress(port) && !port.includes('://')) args.push('-l', 'serial');
    if (fqbn) args.push('-b', fqbn);
    args.push('--describe', '--json');
    if (useWindowsCli) args = await $.convertArgsForWindowsCli(args);
    const entry = {};
    // The daemon needs an explicit protocol; serial ports on this host use gRPC,
    // other cases (Windows COM ports from WSL, discovered protocols) run the CLI.
    // Windows COM ports from WSL use the Windows-side daemon through the relay.
    const grpcProtocol = (!$.portContainsIpAddress(port) && !port.includes('://')) ? 'serial' : '';
    const withInstance = useWindowsCli ? $.withWindowsInstance : withMonitorInstance;
    entry.promise = (async () => {
      if (grpcProtocol) {
        try {
          const enumerate = (boardFqbn) => withInstance((client, instance) => client.unary('enumerateMonitorPortSettings', { instance, portProtocol: grpcProtocol, fqbn: boardFqbn }));
          let response;
          try {
            response = await enumerate(fqbn);
          } catch (err) {
            if (!fqbn || !isUnknownFqbnError(err)) throw err;
            response = await enumerate('');
          }
          const settings = $.grpcConvert.monitorSettingsFromGrpc(response);
          if (settings.length) {
            entry.value = settings;
            return settings;
          }
        } catch (err) {
          const msg = err && err.message ? err.message : String(err || 'unknown');
          $.getOutput().appendLine($.t('monitorConfigDescribeFail', { msg: `${msg} (gRPC; retrying with the CLI)` }));
        }
      }
      try {
        const out = await $.runCliForJson(exe, args, $.getOutput());
        const settings = parseMonitorDescribeJson(out);
        if (settings.length) {
          entry.value = settings;
          return settings;
        }
      } catch (err) {
        const msg = err && err.message ? err.message : String(err || 'unknown');
        $.getOutput().appendLine($.t('monitorConfigDescribeFail', { msg }));
      }
      monitorDescribeCache.delete(key);
      return undefined;
    })();
    monitorDescribeCache.set(key, entry);
    return entry.promise;
  }

  /**
   * Let the user change any monitor setting reported by `monitor --describe`
   * (data bits, parity, stop bits, DTR, RTS, ...). Loops until dismissed.
   */
  async function commandSetMonitorConfig() {
    if (!(await $.ensureCliReady())) return false;
    let portInfo = $.getStoredPortInfo();
    if (!portInfo.cliPort) {
      if ($.isNoPortSelected(portInfo)) {
        $.vscode.window.showWarningMessage($.t('portNoSerialMonitorWarn'));
        return false;
      }
      const set = await $.commandSetPort(true);
      if (!set) return false;
      portInfo = $.getStoredPortInfo();
    }
    const settings = await $.runWithNotificationProgress({
      location: $.vscode.ProgressLocation.Notification,
      title: $.t('monitorConfigLoading')
    }, async () => describeMonitorSettings());
    if (settings === $.PROGRESS_BUSY) return false;
    const available = Array.isArray(settings) ? settings : [];
    if (!available.length) {
      $.vscode.window.showWarningMessage($.t('monitorConfigDescribeUnavailable', { port: portInfo.display || portInfo.cliPort }));
    }
    let changed = false;
    for (;;) {
      const overrides = getStoredMonitorConfig();
      const baud = $.extContext?.workspaceState.get($.STATE_BAUD, '115200') || '115200';
      const items = available.map((s) => {
        const isBaud = s.id === 'baudrate';
        const current = isBaud ? baud : (overrides[s.id] != null ? overrides[s.id] : s.defaultValue);
        const isDefault = isBaud ? false : overrides[s.id] == null;
        return {
          label: s.label,
          description: isDefault ? `${current}  (${$.t('monitorConfigDefault')})` : `$(edit) ${current}`,
          detail: s.id,
          setting: s
        };
      });
      // Keep stored overrides that the current monitor does not describe visible so they can be removed.
      for (const id of Object.keys(overrides)) {
        if (available.some(s => s.id === id)) continue;
        items.push({ label: id, description: `$(warning) ${overrides[id]}`, detail: $.t('monitorConfigUnknownSetting'), unknownId: id });
      }
      items.push({ label: '', kind: $.vscode.QuickPickItemKind ? $.vscode.QuickPickItemKind.Separator : undefined });
      items.push({ label: `$(edit) ${$.t('monitorConfigManual')}`, action: 'manual' });
      if (Object.keys(overrides).length) items.push({ label: `$(discard) ${$.t('monitorConfigResetAll')}`, action: 'reset' });
      const summary = formatMonitorConfigSummary(overrides);
      const pick = await $.vscode.window.showQuickPick(items.filter(item => item.kind !== undefined || item.label), {
        placeHolder: $.t('monitorConfigPickSetting', { summary: summary || $.t('monitorConfigDefault') }),
        matchOnDetail: true
      });
      if (!pick) break;
      if (pick.action === 'reset') {
        await setStoredMonitorConfig({});
        changed = true;
        continue;
      }
      if (pick.action === 'manual') {
        const input = await $.vscode.window.showInputBox({
          prompt: $.t('monitorConfigManualPrompt'),
          placeHolder: 'dtr=off',
          validateInput: (v) => {
            const m = String(v || '').trim().match(/^([^\s,=]+)=([^\s,=]*)$/);
            return m ? undefined : $.t('monitorConfigManualInvalid');
          }
        });
        if (!input) continue;
        const [, id, value] = input.trim().match(/^([^\s,=]+)=([^\s,=]*)$/);
        if (id === 'baudrate') {
          if (value) await $.extContext.workspaceState.update($.STATE_BAUD, value);
        } else {
          const next = { ...overrides };
          if (value) next[id] = value; else delete next[id];
          await setStoredMonitorConfig(next);
        }
        changed = true;
        continue;
      }
      if (pick.unknownId) {
        const next = { ...overrides };
        delete next[pick.unknownId];
        await setStoredMonitorConfig(next);
        changed = true;
        continue;
      }
      const setting = pick.setting;
      if (!setting) continue;
      if (setting.id === 'baudrate') {
        if (await pickBaudrate()) changed = true;
        continue;
      }
      const current = overrides[setting.id] != null ? overrides[setting.id] : setting.defaultValue;
      let value;
      if (setting.values.length) {
        const valueItems = setting.values.map((v) => {
          const tags = [];
          if (v === current) tags.push($.t('monitorConfigCurrent'));
          if (v === setting.defaultValue) tags.push($.t('monitorConfigDefault'));
          return { label: v, description: tags.join(' / ') || undefined };
        });
        const valuePick = await $.vscode.window.showQuickPick(valueItems, {
          placeHolder: $.t('monitorConfigPickValue', { label: setting.label, current })
        });
        if (!valuePick) continue;
        value = valuePick.label;
      } else {
        const input = await $.vscode.window.showInputBox({
          prompt: $.t('monitorConfigPickValue', { label: setting.label, current }),
          value: current,
          validateInput: (v) => isValidMonitorConfigToken(String(v || '').trim()) ? undefined : $.t('monitorConfigManualInvalid')
        });
        if (input === undefined) continue;
        value = input.trim();
      }
      const next = { ...overrides };
      // Only keep values that differ from the board default so that board-specific
      // defaults (e.g. DTR/RTS off on ESP32) are not overridden accidentally.
      if (value === setting.defaultValue) delete next[setting.id];
      else next[setting.id] = value;
      await setStoredMonitorConfig(next);
      changed = true;
    }
    if (changed) {
      $.updateStatusBar();
      applySettingsToActiveMonitor();
      const summary = formatMonitorConfigSummary(getStoredMonitorConfig());
      $.vscode.window.setStatusBarMessage($.t('monitorConfigApplied', { summary: summary || $.t('monitorConfigDefault') }), 2000);
    }
    return changed;
  }

  /**
   * Launch the serial monitor in the integrated terminal with saved port/baud.
   * When invoked with a profile context, apply that profile's serial settings first.
   * @param {{sketchDir?: string, profile?: string}} [options]
   */
  async function commandMonitor(options = {}) {
    const sketchDir = options && typeof options === 'object' ? (options.sketchDir || '') : '';
    const profile = options && typeof options === 'object' ? (options.profile || '') : '';
    const selected = $.getSelectedProfileState();
    const monitorCwd = sketchDir || selected.sketchDir || '';
    if (sketchDir && profile) {
      try { await $.rememberSelectedProfile(sketchDir, profile); } catch (_) { /* ignore profile sync errors */ }
    }
    if (!(await $.ensureCliReady())) return;
    // Close existing monitor if running
    if ($.monitorTerminal) {
      try { $.monitorTerminal.dispose(); } catch (_) { }
      $.monitorTerminal = undefined;
    }
    // Ensure a serial port is selected
    let portInfo = $.getStoredPortInfo();
    let port = portInfo.cliPort;
    if (!port) {
      if ($.isNoPortSelected(portInfo)) {
        $.vscode.window.showWarningMessage($.t('portNoSerialMonitorWarn'));
        return;
      }
      const set = await $.commandSetPort(true);
      if (!set) return;
      portInfo = $.getStoredPortInfo();
      port = portInfo.cliPort;
    }
    // Use saved baudrate (default 115200) without prompting
    let baud = $.extContext?.workspaceState.get($.STATE_BAUD, '115200') || '115200';

    const cfg = $.getConfig();
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const configArg = buildMonitorConfigArg(baud, getStoredMonitorConfig());
    let args = [...baseArgs, 'monitor', '-p', port, '--config', configArg];

    const useWindowsCli = $.shouldUseWindowsSerial(portInfo);
    if (await openGrpcMonitorTerminal({ port, baud, overrides: getStoredMonitorConfig(), windows: useWindowsCli })) return;
    let exe = cfg.exe || 'arduino-cli';
    if (useWindowsCli) {
      exe = await $.resolveWindowsCliExecutable($.getOutput());
      args = await $.convertArgsForWindowsCli(args);
    }

    // Run in integrated terminal for interactive monitoring
    const terminalOptions = { name: `${$.OUTPUT_NAME} Monitor` };
    if (monitorCwd) terminalOptions.cwd = monitorCwd;
    $.monitorTerminal = $.vscode.window.createTerminal(terminalOptions);
    $.monitorTerminal.show(true);
    const exeForTerminal = $.needsPwshCallOperator() ? `& ${$.quoteArg(exe)}` : `${$.quoteArg(exe)}`;
    const cmd = `${exeForTerminal} ${args.map($.quoteArg).join(' ')}`;
    $.monitorTerminal.sendText(cmd);
  }

  /**
   * Run `fn(client, instance)` on the instance matching the selected profile, so a
   * platform installed only for the profile resolves the FQBN (like `monitor --profile`).
   * Falls back to the default instance without a profile or when profile init fails.
   */
  async function withMonitorInstance(fn) {
    const service = $.getArduinoService();
    const client = await service.getClient();
    let entry = null;
    const { sketchDir, profile } = $.getSelectedProfileState() || {};
    if (sketchDir && profile) {
      try { entry = await service.getInstance({ profile, sketchPath: sketchDir }); } catch (_) { entry = null; }
    }
    if (!entry) entry = await service.getInstance();
    return fn(client, entry.instance);
  }

  /** Errors meaning the FQBN's platform is unknown to the instance used for the monitor. */
  function isUnknownFqbnError(err) {
    const msg = String((err && (err.details || err.message)) || err || '');
    return /Unknown FQBN|platform .* is not installed/i.test(msg);
  }

  /**
   * Open the serial monitor as a pseudoterminal backed by the gRPC Monitor stream.
   * Returns false (so the CLI monitor is used) when the daemon or the port
   * protocol cannot be determined; port errors are shown in the terminal itself.
   */
  async function openGrpcMonitorTerminal({ port, baud, overrides, windows = false }) {
    let client;
    let entry;
    let fqbn = '';
    let monitorPort;
    try {
      if (windows) {
        // Windows COM port from WSL: Windows-side daemon through the relay.
        await $.withWindowsInstance((c, instance) => { client = c; entry = { instance }; });
      } else {
        await withMonitorInstance((c, instance) => { client = c; entry = { instance }; });
      }
      try { fqbn = await $.resolveMonitorFqbn(); } catch (_) { fqbn = ''; }
      let detected = null;
      try {
        detected = $.grpcUpload.findPortInBoardList(await client.unary('boardList', { instance: entry.instance, timeout: '1000' }), port, '');
      } catch (_) { detected = null; }
      if (detected) monitorPort = detected;
      else if (!port.includes('://') && !$.portContainsIpAddress(port)) monitorPort = { address: port, protocol: 'serial' };
      else return false; // unknown protocol: let the CLI discover it
    } catch (err) {
      $.getOutput().appendLine($.t('daemonFallback', { op: 'monitor', msg: err && err.message ? err.message : String(err) }));
      return false;
    }

    const settings = { baudrate: String(baud), ...(overrides || {}) };
    const writeEmitter = new $.vscode.EventEmitter();
    const closeEmitter = new $.vscode.EventEmitter();
    const write = (text) => writeEmitter.fire(text);
    const decoder = new TextDecoder('utf-8');
    let session = null;
    const createSession = (sessionFqbn) => {
      const created = new $.grpcMonitor.MonitorSession({ client, instance: entry.instance, port: monitorPort, fqbn: sessionFqbn, settings });
      let opened = false;
      created.on('open', () => { opened = true; });
      created.on('data', (buf) => write($.grpcMonitor.toTerminalText(decoder.decode(buf, { stream: true }))));
      created.on('error', (message) => write(`\r\n${$.ANSI.red}${message}${$.ANSI.reset}\r\n`));
      created.on('close', () => {
        if (activeMonitorSession === created) activeMonitorSession = null;
        // A failed open reports its own error (and may be retried), so only announce real closes.
        if (opened) write(`\r\n${$.ANSI.dim}${$.t('monitorClosed')}${$.ANSI.reset}\r\n`);
      });
      return created;
    };
    const openSession = (sessionFqbn) => {
      session = createSession(sessionFqbn);
      const current = session;
      current.open().then(
        () => { if (session === current) activeMonitorSession = current; },
        (err) => {
          if (session !== current) return;
          if (sessionFqbn && isUnknownFqbnError(err)) {
            // The board's platform is unknown to this instance: open without board defaults.
            write(`${$.ANSI.dim}${$.t('monitorRetryWithoutFqbn', { fqbn: sessionFqbn })}${$.ANSI.reset}\r\n`);
            openSession('');
            return;
          }
          write(`${$.ANSI.red}${$.t('monitorOpenFailed', { msg: err && err.message ? err.message : String(err) })}${$.ANSI.reset}\r\n`);
        }
      );
    };
    const editor = $.grpcMonitor.createLineEditor({
      echo: write,
      send: (line) => { if (session) session.send(line); },
      interrupt: () => { if (session) session.close(); closeEmitter.fire(); }
    });
    const pty = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        const config = Object.entries(settings).map(([k, v]) => `${k}=${v}`).join(', ');
        write(`${$.ANSI.dim}${$.t('monitorConnecting', { port: monitorPort.address, config })}${$.ANSI.reset}\r\n`);
        openSession(fqbn);
      },
      close: () => {
        if (!session) return;
        session.close();
        if (activeMonitorSession === session) activeMonitorSession = null;
      },
      handleInput: (data) => editor.handle(data)
    };
    $.monitorTerminal = $.vscode.window.createTerminal({ name: `${$.OUTPUT_NAME} Monitor`, pty });
    $.monitorTerminal.show(true);
    return true;
  }

  /** Apply the current baudrate and monitor settings to an open gRPC monitor without reconnecting. */
  function applySettingsToActiveMonitor() {
    if (!activeMonitorSession) return;
    const baud = $.extContext?.workspaceState.get($.STATE_BAUD, '115200') || '115200';
    activeMonitorSession.configure({ baudrate: String(baud), ...getStoredMonitorConfig() });
  }

  /**
   * Quote a YAML scalar if needed (keeps simple unquoted when safe).
   */
  function encodeYamlString(value) {
    if (value == null) return "";
    const s = String(value);
    if (/^[A-Za-z0-9_:\\/.+-]+$/.test(s)) return s;
    return '"' + s.replace(/"/g, '\\"') + '"';
  }

  /** Get `port_config.baudrate` from sketch.yaml under a specific profile (string or empty). */
  async function getPortConfigBaudFromSketchYaml(sketchDir, profileName) {
    try {
      const yamlUri = $.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml'));
      const text = await $.readTextFile(yamlUri);
      const lines = text.split(/\r?\n/);
      let inProfiles = false;
      let inTarget = false;
      let inPortCfg = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!inProfiles) { if (/^\s*profiles\s*:\s*$/.test(line)) inProfiles = true; continue; }
        const mKey = line.match(/^\s{2}([^\s:#][^:]*)\s*:\s*$/);
        if (mKey) { inTarget = (mKey[1].trim() === profileName); inPortCfg = false; continue; }
        if (!inTarget) { if (/^\S/.test(line)) break; else continue; }
        if (/^\s{4}port_config\s*:\s*$/.test(line)) { inPortCfg = true; continue; }
        if (inPortCfg) {
          const mBaud = line.match(/^\s{6}baudrate\s*:\s*(.+)\s*$/);
          if (mBaud) return mBaud[1].trim().replace(/^"|"$/g, '');
          // leave when next sibling key or out of profile
          if (/^\s{4}[^\s:#][^:]*\s*:\s*$/.test(line) || /^\s{2}[^\s:#][^:]*\s*:\s*$/.test(line) || /^\S/.test(line)) {
            inPortCfg = false; continue;
          }
        }
      }
    } catch { }
    return '';
  }

  return {
    pickBaudrate,
    commandSetBaud,
    getStoredMonitorConfig,
    setStoredMonitorConfig,
    peekMonitorDescribeCache,
    describeMonitorSettings,
    commandSetMonitorConfig,
    commandMonitor,
    openGrpcMonitorTerminal,
    applySettingsToActiveMonitor,
    encodeYamlString,
    getPortConfigBaudFromSketchYaml
  };
};
