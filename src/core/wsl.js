'use strict';
// WSL bridging: Windows arduino-cli.exe detection, path conversion and stored port values.
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: createCancellationError, ensureManagedWindowsCli, getOutput, isManagedCliEnabled, t, trackChildCancellation
 * values: PORT_NONE_SENTINEL, STATE_PORT, _isWslEnv, cliAutoDetectState, extContext, managedWindowsCliExe, sessionCliExeOverride
 */
module.exports = function createWsl($) {
  function formatStoredPortValue(port, host) {
    const trimmed = typeof port === 'string' ? port.trim() : '';
    if (!trimmed) return '';
    if (host === 'windows') return $.t('windowsSerialPortLabel', { port: trimmed });
    return trimmed;
  }

  function parseStoredPortValue(value) {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (raw === $.PORT_NONE_SENTINEL) {
      return { raw, display: $.t('portNoSerialStatus'), host: 'none', cliPort: '' };
    }
    if (!raw) return { raw: '', display: '', host: '', cliPort: '' };
    const lower = raw.toLowerCase();
    if (lower.includes('windows')) {
      // Split at the first colon after the "Windows host" label; the address
      // itself may contain colons (e.g. "wchlink://<serial>").
      const idx = raw.indexOf(':', lower.indexOf('windows'));
      const cliPort = idx >= 0 ? raw.slice(idx + 1).trim() : raw;
      return { raw, display: raw, host: 'windows', cliPort };
    }
    return { raw, display: raw, host: 'local', cliPort: raw };
  }

  function getStoredPortInfo() {
    if (!$.extContext) return { raw: '', display: '', host: '', cliPort: '' };
    const raw = $.extContext.workspaceState.get($.STATE_PORT, '') || '';
    return parseStoredPortValue(raw);
  }

  function isNoPortSelected(portInfo) {
    return !!(portInfo && portInfo.raw === $.PORT_NONE_SENTINEL);
  }

  async function convertPathForWindowsCli(p) {
    if (!$._isWslEnv) return p;
    if (!p) return '';
    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const child = cp.spawn('wslpath', ['-w', p], { shell: false });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('error', (err) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        const msg = err && err.message ? err.message : String(err || 'unknown');
        $.getOutput().appendLine($.t('cliWindowsPathConvertFail', { msg }));
        resolve('');
      });
      child.on('close', (code) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        if (code === 0) {
          const rawOut = stdout.trim();
          const normalized = rawOut ? rawOut.replace(/\\/g, '/') : '';
          resolve(normalized);
        } else {
          const msg = stderr.trim() || `exit ${code}`;
          $.getOutput().appendLine($.t('cliWindowsPathConvertFail', { msg }));
          resolve('');
        }
      });
    });
  }

  function shouldUseWindowsSerial(portInfo) {
    if (!$._isWslEnv) return false;
    if (!portInfo) return false;
    if (portInfo.host === 'windows') return true;
    return /^com\d+/i.test(portInfo.cliPort || '');
  }

  function portContainsIpAddress(port) {
    if (!port) return false;
    const value = String(port).trim();
    if (!value) return false;
    const ipPattern = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
    return ipPattern.test(value);
  }

  async function convertArgsForWindowsCli(args) {
    if (!$._isWslEnv) return args;
    const result = [];
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--config-file' || arg === '--log-file') {
        const next = args[i + 1];
        if (typeof next === 'string') {
          const converted = await convertPathForWindowsCli(next);
          result.push(arg);
          result.push(converted || next);
          i += 1;
          continue;
        }
      } else if (typeof arg === 'string' && (/^--config-file=/.test(arg) || /^--log-file=/.test(arg))) {
        const idx = arg.indexOf('=');
        const key = arg.slice(0, idx + 1);
        const value = arg.slice(idx + 1);
        const converted = await convertPathForWindowsCli(value);
        result.push(`${key}${converted || value}`);
        continue;
      }
      result.push(arg);
    }
    return result;
  }

  function shouldAutoDetectCliFromError(err) {
    if (process.platform !== 'win32') return false;
    if (!err) return false;
    if (err.code === 'ENOENT') return true;
    const msg = String(err.message || '').toLowerCase();
    return msg.includes('enoent') || msg.includes('not recognized') || msg.includes('cannot find');
  }

  function getWslDriveRoot() {
    if (!$._isWslEnv) return '';
    const roots = ['/mnt/c', '/c'];
    for (const root of roots) {
      try {
        const stat = fs.statSync(root);
        if (stat && stat.isDirectory()) return root;
      } catch (_) { /* ignore */ }
    }
    return '';
  }

  function listWslWindowsUsers(usersRoot) {
    try {
      const entries = fs.readdirSync(usersRoot, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch (_) {
      return [];
    }
  }

  function buildWindowsCliCandidates() {
    const candidates = [];
    if (process.platform === 'win32') {
      const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
      const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      candidates.push(path.join(programFiles, 'Arduino CLI', 'arduino-cli.exe'));
      candidates.push(path.join(localAppData, 'Programs', 'Arduino IDE', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'));
      candidates.push(path.join(programFiles, 'arduino-ide', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'));
      const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
      candidates.push(path.join(programFilesX86, 'arduino-ide', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'));
    } else if ($._isWslEnv) {
      const driveRoot = getWslDriveRoot();
      if (driveRoot) {
        const programFiles = path.join(driveRoot, 'Program Files');
        const programFilesX86 = path.join(driveRoot, 'Program Files (x86)');
        candidates.push(path.join(programFiles, 'Arduino CLI', 'arduino-cli.exe'));
        candidates.push(path.join(programFiles, 'arduino-ide', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'));
        candidates.push(path.join(programFilesX86, 'arduino-ide', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'));
        const usersRoot = path.join(driveRoot, 'Users');
        const users = listWslWindowsUsers(usersRoot);
        for (const user of users) {
          const localAppData = path.join(usersRoot, user, 'AppData', 'Local');
          candidates.push(path.join(localAppData, 'Programs', 'Arduino IDE', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe'));
        }
      }
    }
    const seen = new Set();
    return candidates.filter((p) => {
      const key = String(p || '').toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async function autoDetectWindowsCliExecutable(channel) {
    if (process.platform !== 'win32' && !$._isWslEnv) return '';
    if ($.sessionCliExeOverride) return $.sessionCliExeOverride;
    if ($.cliAutoDetectState.attempted && $.cliAutoDetectState.found) return $.cliAutoDetectState.found;
    if (channel) channel.appendLine($.t('cliAutoDetectStart'));
    const verified = [];
    const candidates = buildWindowsCliCandidates();
    for (const candidate of candidates) {
      try {
        const stat = await fs.promises.stat(candidate);
        if (stat && stat.isFile()) {
          verified.push({ path: candidate, mtimeMs: Number(stat.mtimeMs || 0) });
        }
      } catch (_) { /* ignore missing paths */ }
    }
    if (verified.length === 0) {
      if (channel) channel.appendLine($.t('cliAutoDetectNotFound'));
      $.cliAutoDetectState.attempted = false;
      $.cliAutoDetectState.found = '';
      return '';
    }
    verified.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const chosen = verified[0].path;
    $.sessionCliExeOverride = chosen;
    $.cliAutoDetectState.attempted = true;
    $.cliAutoDetectState.found = chosen;
    if (channel) {
      if (verified.length > 1) channel.appendLine($.t('cliAutoDetectMultiple', { path: chosen }));
      else channel.appendLine($.t('cliAutoDetectFound', { path: chosen }));
    }
    return chosen;
  }

  async function resolveWindowsCliExecutable(channel) {
    // WSL + managed mode: use the extension-managed Windows arduino-cli.exe.
    if ($._isWslEnv && $.isManagedCliEnabled()) {
      try { await $.ensureManagedWindowsCli(); } catch (_) { /* fall back to detection */ }
      if ($.managedWindowsCliExe) return $.managedWindowsCliExe;
    }
    if ($.sessionCliExeOverride) return $.sessionCliExeOverride;
    if (process.platform === 'win32' || $._isWslEnv) {
      const detected = await autoDetectWindowsCliExecutable(channel);
      if (detected) return detected;
    }
    return 'arduino-cli.exe';
  }

  function windowsDrivePathToWsl(p) {
    if (!$._isWslEnv) return p;
    if (typeof p !== 'string' || !/^[A-Za-z]:[\\/]/.test(p)) return p;
    const drive = p[0].toLowerCase();
    const rest = p.slice(2).replace(/\\/g, '/').replace(/^\/+/, '');
    return `/mnt/${drive}/${rest}`;
  }

  return {
    formatStoredPortValue,
    parseStoredPortValue,
    getStoredPortInfo,
    isNoPortSelected,
    convertPathForWindowsCli,
    shouldUseWindowsSerial,
    portContainsIpAddress,
    convertArgsForWindowsCli,
    shouldAutoDetectCliFromError,
    getWslDriveRoot,
    listWslWindowsUsers,
    buildWindowsCliCandidates,
    autoDetectWindowsCliExecutable,
    resolveWindowsCliExecutable,
    windowsDrivePathToWsl
  };
};
