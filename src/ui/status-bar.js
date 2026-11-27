'use strict';
// Status bar and the selected sketch/profile state (serial settings applied per profile).
const path = require('path');
const { formatMonitorConfigSummary, getPortConfigFromSketchYamlText } = require('../features/monitor-config');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: filterUrisOutsideBuild, findSketchYamlEntries, formatStoredPortValue, formatWarningsBadge, getConfig, getPortConfigBaudFromSketchYaml, getPortFromSketchYaml, getStoredMonitorConfig, getStoredPortInfo, getVerboseLabel, getWarningsLevelLabel, isNoPortSelected, matchLocalPortRule, readTextFile, setStoredMonitorConfig, t
 * values: PORT_NONE_SENTINEL, STATE_BAUD, STATE_FQBN, STATE_LAST_PROFILE, STATE_PORT, STATE_SELECTED_PROFILE, STATE_SELECTED_SKETCH, _isJa, _isWslEnv, extContext, statusBaud, statusBuild, statusFqbn, statusMonitor, statusMonitorConfig, statusPort, statusUpload, statusWarnings, vscode
 */
module.exports = function createStatusBar($) {
  /**
   * Heuristic to find a sketch directory for status bar when no editor is active.
   * Returns the directory of the first .ino in the first workspace folder.
   */
  async function detectSketchDirForStatus() {
    const active = $.vscode.window.activeTextEditor?.document?.uri;
    if (active && active.fsPath.toLowerCase().endsWith('.ino')) {
      return path.dirname(active.fsPath);
    }
    const folders = $.vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) return undefined;
    const wf = folders[0];
    try {
      const files = $.filterUrisOutsideBuild(
        await $.vscode.workspace.findFiles(
          new $.vscode.RelativePattern(wf, '**/*.ino'),
          new $.vscode.RelativePattern(wf, '**/{node_modules,.git,build,out,dist,.vscode,.build}/**')
        )
      );
      if (files && files.length > 0) return path.dirname(files[0].fsPath);
    } catch { }
    return undefined;
  }

  /**
   * Return true if the workspace contains at least one .ino file.
   * Avoids side effects (e.g., auto-copying sketch.yaml).
   */
  async function hasInoInWorkspace() {
    const folders = $.vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) return false;
    try {
      const files = $.filterUrisOutsideBuild(
        await $.vscode.workspace.findFiles(
          '**/*.ino',
          '**/{node_modules,.git,build,out,dist,.vscode,.build}/**',
          1
        )
      );
      return Array.isArray(files) && files.length > 0;
    } catch {
      return false;
    }
  }

  function getSelectedProfileState() {
    const sketchDir = $.extContext?.workspaceState.get($.STATE_SELECTED_SKETCH, '') || '';
    const profile = $.extContext?.workspaceState.get($.STATE_SELECTED_PROFILE, '') || '';
    return { sketchDir, profile };
  }

  async function resolveSerialSettingsForProfile(sketchDir, profile) {
    const rule = await $.matchLocalPortRule(sketchDir, profile);
    if (rule) {
      return { port: rule.port || '', baud: rule.baud || '' };
    }
    const portRaw = await $.getPortFromSketchYaml(sketchDir, profile);
    const baudRaw = await $.getPortConfigBaudFromSketchYaml(sketchDir, profile);
    return { port: portRaw || '', baud: baudRaw || '' };
  }

  async function applyProfileSerialSettings(sketchDir, profile) {
    if (!$.extContext || !sketchDir || !profile) return;
    try {
      await $.extContext.workspaceState.update($.STATE_LAST_PROFILE, profile);
      const serial = await resolveSerialSettingsForProfile(sketchDir, profile);
      const portRaw = serial.port;
      if (typeof portRaw === 'string') {
        const trimmed = portRaw.trim();
        if (trimmed) {
          if (/^(none|no[-_ ]?serial)$/i.test(trimmed)) {
            await $.extContext.workspaceState.update($.STATE_PORT, $.PORT_NONE_SENTINEL);
          } else {
            const hostHint = ($._isWslEnv && /^com\d+/i.test(trimmed)) ? 'windows' : ($._isWslEnv ? 'wsl' : 'local');
            await $.extContext.workspaceState.update($.STATE_PORT, $.formatStoredPortValue(trimmed, hostHint));
          }
        }
      }
      const baudRaw = serial.baud || await $.getPortConfigBaudFromSketchYaml(sketchDir, profile);
      if (baudRaw) {
        await $.extContext.workspaceState.update($.STATE_BAUD, String(baudRaw));
      }
      // Apply the remaining port_config entries (dtr, parity, ...) when the profile defines them.
      try {
        const yamlText = await $.readTextFile($.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml')));
        const portConfig = getPortConfigFromSketchYamlText(yamlText, profile);
        if (portConfig) await $.setStoredMonitorConfig(portConfig);
      } catch { /* sketch.yaml missing or unreadable */ }
    } catch { }
  }

  async function clearSelectedProfile() {
    if (!$.extContext) return;
    await $.extContext.workspaceState.update($.STATE_SELECTED_SKETCH, '');
    await $.extContext.workspaceState.update($.STATE_SELECTED_PROFILE, '');
    await updateStatusBar();
  }

  /**
   * Refresh status bar items (FQBN/profile, port, baud, action buttons)
   * based on current workspace and state.
   */
  async function updateStatusBar() {
    const wf = $.vscode.workspace.workspaceFolders;
    const hasWs = wf && wf.length > 0;
    if (!hasWs) {
      $.statusBuild.hide();
      $.statusUpload.hide();
      $.statusMonitor.hide();
      $.statusFqbn.hide();
      $.statusPort.hide();
      $.statusBaud.hide();
      $.statusMonitorConfig.hide();
      $.statusWarnings.hide();
      return;
    }
    const hasIno = await hasInoInWorkspace();
    if (!hasIno) {
      $.statusBuild.hide();
      $.statusUpload.hide();
      $.statusMonitor.hide();
      $.statusFqbn.hide();
      $.statusPort.hide();
      $.statusBaud.hide();
      $.statusMonitorConfig.hide();
      $.statusWarnings.hide();
      return;
    }
    const cfg = $.getConfig();
    const warningsLevel = cfg && typeof cfg.warnings === 'string' ? cfg.warnings : 'none';
    const verboseEnabled = !!(cfg && cfg.verbose);
    let { sketchDir: selectedSketchDir, profile: selectedProfile } = getSelectedProfileState();
    if (selectedSketchDir) {
      try {
        await $.vscode.workspace.fs.stat($.vscode.Uri.file(selectedSketchDir));
      } catch {
        if ($.extContext) {
          await $.extContext.workspaceState.update($.STATE_SELECTED_SKETCH, '');
          await $.extContext.workspaceState.update($.STATE_SELECTED_PROFILE, '');
        }
        selectedSketchDir = '';
        selectedProfile = '';
      }
    }
    let hasSketchYamlProfiles = false;
    if (!selectedSketchDir) {
      try {
        const entries = await $.findSketchYamlEntries();
        hasSketchYamlProfiles = Array.isArray(entries) && entries.length > 0;
      } catch {
        hasSketchYamlProfiles = false;
      }
    }
    const fqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
    const portInfo = $.getStoredPortInfo();
    const portDisplay = portInfo.display;
    const baud = $.extContext?.workspaceState.get($.STATE_BAUD, '115200') || '115200';

    if (selectedSketchDir) {
      const sketchName = path.basename(selectedSketchDir) || 'sketch';
      const profileLabel = selectedProfile
        ? `${sketchName}/${selectedProfile}`
        : `${sketchName}/${$._isJa ? '未選択' : 'Not set'}`;
      $.statusFqbn.text = `$(circuit-board) ${profileLabel}`;
      $.statusFqbn.tooltip = selectedProfile
        ? ($._isJa ? '現在のスケッチ/プロファイル（クリックで変更）' : 'Current sketch/profile (click to change)')
        : ($._isJa ? '現在のスケッチ（プロファイル未選択）' : 'Current sketch (profile not set)');
      $.statusFqbn.command = 'arduino-cli.setProfile';
    } else if (hasSketchYamlProfiles) {
      $.statusFqbn.text = $._isJa ? '$(circuit-board) プロファイル: 未選択' : '$(circuit-board) Profile: Not set';
      $.statusFqbn.tooltip = $._isJa ? 'sketch.yaml のプロファイルを選択' : 'Pick a sketch.yaml profile';
      $.statusFqbn.command = 'arduino-cli.setProfile';
    } else {
      $.statusFqbn.text = fqbn ? `$(circuit-board) ${fqbn}` : ($._isJa ? '$(circuit-board) FQBN: 未選択' : '$(circuit-board) FQBN: Not set');
      $.statusFqbn.tooltip = $._isJa ? '現在の FQBN（クリックで変更）' : 'Current FQBN (click to change)';
      $.statusFqbn.command = 'arduino-cli.setFqbn';
    }

    const portSkipped = $.isNoPortSelected(portInfo);
    $.statusPort.text = portDisplay ? `$(plug) ${portDisplay}` : ($._isJa ? '$(plug) Port: 未選択' : '$(plug) Port: Not set');
    $.statusPort.tooltip = portSkipped
      ? $.t('portNoSerialTooltip')
      : ($._isJa ? '現在のポート（クリックで変更）' : 'Current serial port (click to change)');
    $.statusBaud.text = `$(watch) ${baud}`;
    $.statusBaud.tooltip = $._isJa ? '現在のボーレート（クリックで変更）' : 'Current baudrate (click to change)';
    const monitorOverrides = $.getStoredMonitorConfig();
    const monitorSummary = formatMonitorConfigSummary(monitorOverrides);
    $.statusMonitorConfig.text = monitorSummary ? `$(settings-gear) ${monitorSummary}` : '$(settings-gear)';
    $.statusMonitorConfig.tooltip = monitorSummary
      ? $.t('monitorConfigTooltipCustom', { config: Object.keys(monitorOverrides).map(id => `${id}=${monitorOverrides[id]}`).join(', ') })
      : $.t('monitorConfigTooltipDefault');
    $.statusWarnings.text = `$(megaphone) ${$.formatWarningsBadge(warningsLevel, verboseEnabled)}`;
    $.statusWarnings.tooltip = $.t('warningsStatusTooltip', { level: $.getWarningsLevelLabel(warningsLevel), verbose: $.getVerboseLabel(verboseEnabled) });
    $.statusWarnings.command = 'arduino-cli.configureWarnings';
    $.statusBuild.show();
    $.statusUpload.show();
    $.statusMonitor.show();
    $.statusFqbn.show();
    $.statusPort.show();
    $.statusBaud.show();
    $.statusMonitorConfig.show();
    $.statusWarnings.show();
  }

  return {
    detectSketchDirForStatus,
    hasInoInWorkspace,
    getSelectedProfileState,
    resolveSerialSettingsForProfile,
    applyProfileSerialSettings,
    clearSelectedProfile,
    updateStatusBar
  };
};
