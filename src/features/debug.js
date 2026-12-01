'use strict';
// Debug: compile with debug flags and generate cortex-debug / cppdbg launch configurations.
const path = require('path');
const fs = require('fs');
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: commandSetFqbn, commandSetPort, compileWithIntelliSense, convertPathForWindowsCli, ensureCliReady, formatDurationSeconds, getConfig, getFqbnFromSketchYaml, getOutput, getStoredPortInfo, isNoPortSelected, pathExists, pathExistsSafe, pickInoFromWorkspace, quoteArg, readSketchYamlInfo, readTextFile, rememberSelectedProfile, resolveProfileName, resolveWindowsCliExecutable, sanitizeProfileFolderName, shouldUseWindowsSerial, showError, t, withWindowsInstance, writeTextFile
 * values: BUILD_DIR_NAME, CORTEX_DEBUG_ARRAY_FIELDS, STATE_FQBN, _isWslEnv, extContext, grpcProgress, monitorTerminal, vscode
 */
const debugConfig = require('../cli/debug-config');
const gdbWslBridge = require('../debug/gdb-wsl-bridge');

/** GDB remote timeout for the first packets after connecting to OpenOCD. */
const GDB_REMOTE_TIMEOUT_SECONDS = 30;

/** Prepend `set remotetimeout` to cppdbg setupCommands unless one is already given. */
function withRemoteTimeout(commands) {
  const list = Array.isArray(commands) ? commands.slice() : [];
  if (!list.some((entry) => /^set\s+remotetimeout\b/i.test(String((entry && entry.text) || '').trim()))) {
    list.unshift({ text: `set remotetimeout ${GDB_REMOTE_TIMEOUT_SECONDS}` });
  }
  return list;
}

/**
 * Split the platform's GDB commands for cppdbg.
 * The board is reset and halted by OpenOCD before GDB connects (see
 * CPPDBG_OPENOCD_RESET_ARGS), so execution starts from the beginning like the Arduino
 * IDE and a breakpoint in loop() is hit on the first iteration.
 * - setupCommands run before connecting: only GDB settings (`set ...`), plus a longer
 *   `remotetimeout` (OpenOCD answers slowly while halting, e.g. ESP32).
 * - postRemoteConnectCommands run after connecting: monitor commands.
 * Breakpoint commands (such as "thb setup") are dropped: cpptools does not know a
 * breakpoint set behind its back and reports the stop as an exception ("Hit breakpoint
 * N at 0x..."). Execution starts from a reset, so breakpoints set in VS Code (also in
 * setup()) are hit.
 * Resets after connecting are dropped (with ESP's matching `gdb_sync`): with FreeRTOS
 * awareness the threads GDB knows vanish, and cpptools fails ("Failed to find thread 1
 * for break event"). Connection
 * commands and "continue" are dropped too (cppdbg connects, and launchCompleteCommand
 * "exec-continue" starts execution).
 */
function buildCppdbgCommands(commands) {
  const normalize = (cmd) => String(cmd || '').replace(/\s+/g, ' ').trim();
  const setup = [];
  const post = [];
  for (const raw of Array.isArray(commands) ? commands : []) {
    const text = normalize(raw);
    if (!text) continue;
    const lower = text.toLowerCase();
    if (/^target\s+(?:extended-)?remote\b/.test(lower)) continue;
    if (/^(?:c|cont|continue)$/.test(lower)) continue;
    if (/^(?:monitor|mon)\s+reset\b/.test(lower)) continue;
    // ESP's "gdb_sync" pairs with a reset after connecting: it makes the next resume
    // report a halt at once, which showed up as a SIGINT on the first continue.
    if (/^(?:monitor|mon)\s+gdb[_ ]sync$/.test(lower)) continue;
    if (/^(?:maintenance flush register-cache|flushregs)$/.test(lower)) continue;
    if (/^(?:t?hb|tb|tbreak|break|b|hbreak|thbreak)\b/.test(lower)) continue;
    if (/^set\s/.test(lower)) setup.push(text);
    else post.push(text);
  }
  return {
    setupCommands: withRemoteTimeout(setup.map((text) => ({ text }))),
    // Ignore failures so a GDB server without these monitor commands still starts the session.
    postRemoteConnectCommands: post.map((text) => ({ text, ignoreFailures: true }))
  };
}

/** OpenOCD arguments that reset and halt the board before GDB connects (cppdbg). */
const CPPDBG_OPENOCD_RESET_ARGS = ['-c', 'init', '-c', 'reset halt'];

/**
 * Port for GetDebugConfig, so `{debug.port}` in the platform's debug settings is filled
 * (for example `ch32rv:probe={debug.port}` picks the probe). Undefined without a port.
 */
function debugPortForRequest(address) {
  const value = String(address || '').trim();
  if (!value) return undefined;
  const scheme = value.match(/^([A-Za-z][\w+.-]*):\/\//);
  const protocol = scheme ? scheme[1].toLowerCase() : (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(value) ? 'network' : 'serial');
  return { address: value, protocol };
}

module.exports = function createDebug($) {
  async function ensureDebugBuildPath(sketchDir, profileName, fqbn) {
    if (!sketchDir) return '';
    const sketchBase = $.sanitizeProfileFolderName(path.basename(sketchDir) || 'sketch');
    const profileLabel = $.sanitizeProfileFolderName(profileName || fqbn || 'default');
    const folderName = `${sketchBase}-${profileLabel}-debug`;
    const target = path.join(sketchDir, $.BUILD_DIR_NAME, folderName);
    try {
      await $.vscode.workspace.fs.createDirectory($.vscode.Uri.file(target));
    } catch (_) { /* ignore directory creation errors */ }
    return target;
  }

  function parseCliProperties(text) {
    const output = Object.create(null);
    if (!text) return output;
    const lines = String(text).split(/\r?\n/);
    for (const raw of lines) {
      if (!raw) continue;
      const idx = raw.indexOf('=');
      if (idx <= 0) continue;
      const key = raw.slice(0, idx).trim();
      if (!key) continue;
      const value = raw.slice(idx + 1).trim();
      output[key] = value;
    }
    return output;
  }

  /**
   * Overlay GetDebugConfig (arduino-cli's own resolution, as in `debug --info`) onto
   * the --show-properties values. Falls back to the properties unchanged when the
   * daemon is unavailable or the sketch has not been built yet.
   */
  async function resolveDebugPropsViaGrpc(props, { profile, fqbn, sketchDir, port }) {
    try {
      const service = $.getArduinoService();
      const client = await service.getClient();
      const entry = await service.getInstance(profile ? { profile, sketchPath: sketchDir } : {});
      const response = await client.unary('getDebugConfig', {
        instance: entry.instance,
        fqbn: fqbn || (entry.profile && entry.profile.fqbn) || props['build.fqbn'] || '',
        sketchPath: sketchDir,
        importDir: props['build.path'] || '',
        programmer: (entry.profile && entry.profile.programmer) || '',
        port: debugPortForRequest(port)
      });
      return debugConfig.applyDebugConfigToProps(props, response);
    } catch (err) {
      $.getOutput().appendLine($.t('debugConfigFallback', { msg: err && err.message ? err.message : String(err) }));
      return props;
    }
  }

  /**
   * WSL + board on Windows: take the debug tools from the Windows-side daemon
   * (GetDebugConfig with the sketch and build folder as Windows paths). Tool paths
   * and OpenOCD scripts stay Windows paths; the ELF and SVD are mapped back to WSL.
   * Returns null (after telling the user) when the Windows side cannot be used.
   */
  async function resolveWindowsDebugProps(props, { profile, fqbn, sketchDir, buildPath, port }) {
    const channel = $.getOutput();
    try {
      const winSketch = await $.convertPathForWindowsCli(sketchDir);
      const winBuild = buildPath ? await $.convertPathForWindowsCli(buildPath) : '';
      if (!winSketch) throw new Error(`cannot convert ${sketchDir} to a Windows path`);
      const progressState = {};
      const onProgress = (p) => {
        const line = $.grpcProgress.formatDownloadProgress(p && p.downloadProgress, progressState) || $.grpcProgress.formatTaskProgress(p && p.taskProgress);
        if (line) channel.appendLine(line);
      };
      const response = await $.withWindowsInstance((client, instance, entry) => client.unary('getDebugConfig', {
        instance,
        fqbn: fqbn || (entry.profile && entry.profile.fqbn) || props['build.fqbn'] || '',
        sketchPath: winSketch,
        importDir: winBuild,
        programmer: (entry.profile && entry.profile.programmer) || '',
        port: debugPortForRequest(port)
      }), profile ? { profile, sketchPath: winSketch } : {}, { onProgress });
      const out = debugConfig.applyDebugConfigToProps(props, response);
      if (out['debug.executable']) out['debug.executable'] = gdbWslBridge.toWslPath(out['debug.executable']);
      if (out['debug.svd_file']) out['debug.svd_file'] = gdbWslBridge.toWslPath(out['debug.svd_file']);
      return out;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      channel.appendLine($.t('debugWindowsConfigFailed', { msg }));
      $.vscode.window.showErrorMessage($.t('debugWindowsConfigFailed', { msg }));
      return null;
    }
  }

  /** Find a command on the Windows PATH (from WSL) and return it as a WSL path, or ''. */
  function findOnWindowsPath(name) {
    return new Promise((resolve) => {
      let stdout = '';
      let child;
      try {
        child = cp.spawn('cmd.exe', ['/d', '/c', 'where', name], { shell: false, cwd: '/mnt/c' });
      } catch (_) {
        resolve('');
        return;
      }
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.on('error', () => resolve(''));
      child.on('close', (code) => {
        const first = code === 0 ? stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) : '';
        resolve(first ? gdbWslBridge.toWslPath(first) : '');
      });
    });
  }

  /**
   * Resolve a Windows tool reported by arduino-cli (path without ".exe", or a bare
   * command name on the Windows PATH) to a WSL path of the .exe, or ''.
   */
  async function resolveWindowsExecutable(winPathOrName) {
    const value = String(winPathOrName || '').trim();
    if (!value) return '';
    const winOptions = { platform: 'win32', env: { PATHEXT: '.EXE;.CMD;.BAT' } };
    if (/^[a-zA-Z]:|[\\/]/.test(value)) return resolveExecutablePath(gdbWslBridge.toWslPath(value), winOptions);
    const found = await findOnWindowsPath(value);
    return found ? resolveExecutablePath(found, winOptions) : '';
  }

  /**
   * Write a small launcher that runs the Windows gdb.exe through gdb-wsl-bridge.js
   * (cpptools needs a single executable for miDebuggerPath). Rewritten on every run
   * because the VS Code server's node path changes with updates.
   */
  async function ensureGdbBridgeScript(gdbWslPath) {
    const base = ($.extContext && $.extContext.globalStorageUri && $.extContext.globalStorageUri.fsPath) || require('os').tmpdir();
    const dir = path.join(base, 'debug');
    await fs.promises.mkdir(dir, { recursive: true });
    const hash = require('crypto').createHash('sha1').update(gdbWslPath).digest('hex').slice(0, 10);
    const file = path.join(dir, `gdb-wsl-bridge-${hash}.sh`);
    const bridge = path.join(__dirname, '..', 'debug', 'gdb-wsl-bridge.js');
    const q = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
    await fs.promises.writeFile(file, `#!/bin/sh\nexec ${q(process.execPath)} ${q(bridge)} ${q(gdbWslPath)} "$@"\n`, { mode: 0o755 });
    await fs.promises.chmod(file, 0o755);
    return file;
  }

  function extractIndexedValues(props, prefix) {
    if (!props || typeof props !== 'object') return [];
    const values = [];
    const prefixWithDot = `${prefix}.`;
    for (const key of Object.keys(props)) {
      if (key === prefix) {
        values.push(props[key]);
        continue;
      }
      if (!key.startsWith(prefixWithDot)) continue;
      const suffix = key.slice(prefixWithDot.length);
      const index = Number.parseInt(suffix, 10);
      if (Number.isFinite(index)) {
        values[index] = props[key];
      } else {
        values.push(props[key]);
      }
    }
    return values.filter((v) => typeof v === 'string' && v.trim());
  }

  /**
   * Resolve `exe` to an existing file: a path is checked as is, a bare command name
   * is looked up on PATH. On Windows the PATHEXT extensions are tried too, since
   * arduino-cli reports tool paths without ".exe". Returns '' when not found.
   */
  async function resolveExecutablePath(exe, { platform = process.platform, env = process.env } = {}) {
    const value = String(exe || '').trim();
    if (!value) return '';
    const isFile = async (p) => { try { return (await fs.promises.stat(p)).isFile(); } catch (_) { return false; } };
    const exts = platform === 'win32'
      ? ['', ...String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean).map(e => e.toLowerCase())]
      : [''];
    const tryWithExts = async (base) => {
      for (const ext of exts) {
        if (await isFile(base + ext)) return base + ext;
      }
      return '';
    };
    if (path.isAbsolute(value) || /[\\/]/.test(value)) return tryWithExts(value);
    for (const dir of String(env.PATH || '').split(path.delimiter).filter(Boolean)) {
      const found = await tryWithExts(path.join(dir, value));
      if (found) return found;
    }
    return '';
  }

  /** True when `exe` exists (a path) or is found on PATH (a bare command name). */
  async function isExecutableAvailable(exe, options) {
    return !!(await resolveExecutablePath(exe, options));
  }

  function resolveOpenOcdExecutable(props) {
    if (!props || typeof props !== 'object') return '';
    const explicit = String(props['debug.server.openocd.path'] || '').trim();
    if (explicit) return explicit;
    const bases = [];
    for (const key of Object.keys(props)) {
      if (!key.startsWith('runtime.tools.')) continue;
      if (!key.endsWith('.path')) continue;
      if (!key.toLowerCase().includes('openocd')) continue;
      const value = String(props[key] || '').trim();
      if (value) bases.push(value);
    }
    for (const base of bases) {
      const normalized = base.replace(/[\\/]+$/, '');
      const candidate = path.join(normalized, 'bin', process.platform === 'win32' ? 'openocd.exe' : 'openocd');
      if (candidate) return candidate;
    }
    return '';
  }

  function resolveGdbExecutable(props) {
    if (!props || typeof props !== 'object') return '';
    const direct = String(props['debug.toolchain.gdb'] || '').trim();
    if (direct) return direct;
    const base = String(props['debug.toolchain.path'] || '').trim();
    if (!base) return '';
    let exeName = String(props['debug.toolchain.gdbExecutable'] || '').trim();
    if (!exeName) {
      const prefix = String(props['debug.toolchain.prefix'] || '').trim();
      exeName = prefix ? `${prefix}-gdb` : 'gdb';
    }
    const normalizedBase = base.replace(/[\\/]+$/, '');
    let full = path.join(normalizedBase, exeName);
    if (process.platform === 'win32' && !full.toLowerCase().endsWith('.exe')) {
      full += '.exe';
    }
    return full;
  }

  function normalizeCortexDebugValue(value) {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return undefined;
      if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === 'true';
      return trimmed;
    }
    if (Array.isArray(value)) {
      return value
        .map((entry) => normalizeCortexDebugValue(entry))
        .filter((entry) => entry !== undefined && entry !== '');
    }
    return value;
  }

  function setNestedCortexValue(target, parts, value) {
    if (!target || typeof target !== 'object' || !Array.isArray(parts) || parts.length === 0) return;
    let cursor = target;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const key = parts[i];
      if (!key) continue;
      if (!cursor[key] || typeof cursor[key] !== 'object' || Array.isArray(cursor[key])) {
        cursor[key] = {};
      }
      cursor = cursor[key];
    }
    const lastKey = parts[parts.length - 1];
    if (lastKey) cursor[lastKey] = value;
  }

  function extractCortexDebugEntries(props, prefix) {
    const result = {};
    if (!props || typeof props !== 'object') return result;
    for (const propKey of Object.keys(props)) {
      if (!propKey.startsWith(prefix)) continue;
      const remainder = propKey.slice(prefix.length);
      if (!remainder) continue;
      const parts = remainder.split('.').filter((part) => part !== '');
      if (parts.length === 0) continue;
      const field = parts.shift();
      if (!field) continue;
      const rawValue = props[propKey];
      const normalized = normalizeCortexDebugValue(rawValue);
      if (normalized === undefined || normalized === '') continue;
      if ($.CORTEX_DEBUG_ARRAY_FIELDS.has(field)) {
        const arr = Array.isArray(result[field]) ? result[field] : [];
        if (parts.length && /^\d+$/.test(parts[0])) {
          const index = Number.parseInt(parts.shift(), 10);
          if (Number.isFinite(index)) arr[index] = normalized;
        } else if (Array.isArray(normalized)) {
          arr.push(...normalized);
        } else {
          arr.push(normalized);
        }
        result[field] = arr.filter((entry) => entry !== undefined && entry !== '');
        continue;
      }
      if (parts.length > 0) {
        if (!result[field] || typeof result[field] !== 'object' || Array.isArray(result[field])) {
          result[field] = {};
        }
        setNestedCortexValue(result[field], parts, normalized);
        continue;
      }
      result[field] = normalized;
    }
    return result;
  }

  function extractCortexDebugGlobal(props) {
    return extractCortexDebugEntries(props, 'debug.cortex-debug.custom.');
  }

  function extractCortexDebugCustom(props, candidates) {
    if (!props || typeof props !== 'object') return null;
    for (const rawKey of candidates) {
      if (!rawKey) continue;
      const key = rawKey.trim();
      if (!key) continue;
      const prefix = `debug_config.${key}.cortex-debug.custom.`;
      const result = extractCortexDebugEntries(props, prefix);
      if (Object.keys(result).length > 0) return result;
    }
    return null;
  }

  function toPosixPath(p) {
    if (!p) return '';
    return String(p).replace(/\\/g, '/');
  }

  function toLaunchPath(workspaceFolder, absolutePath) {
    if (!absolutePath) return '';
    const normalized = path.normalize(absolutePath);
    if (workspaceFolder && workspaceFolder.uri && workspaceFolder.uri.fsPath) {
      try {
        const rel = path.relative(workspaceFolder.uri.fsPath, normalized);
        if (!rel) {
          return '${workspaceFolder}';
        }
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
          const posixRel = rel.split(path.sep).join('/');
          return `${'${workspaceFolder}'}/${posixRel}`;
        }
      } catch (_) { }
    }
    return toPosixPath(normalized);
  }

  function quoteForTaskCommand(exe) {
    if (!exe) return exe;
    const s = String(exe);
    if (s.startsWith('"') && s.endsWith('"')) return s;
    if (/\s/.test(s)) return `"${s}"`;
    return s;
  }

  async function updateTasksJson(workspaceFolder, tasksToAdd) {
    if (!Array.isArray(tasksToAdd) || tasksToAdd.length === 0) return '';
    let basePath = '';
    if (workspaceFolder && workspaceFolder.uri && workspaceFolder.uri.fsPath) {
      basePath = workspaceFolder.uri.fsPath;
    } else if ($.vscode.workspace.workspaceFolders && $.vscode.workspace.workspaceFolders.length > 0) {
      basePath = $.vscode.workspace.workspaceFolders[0].uri.fsPath;
    }
    if (!basePath) throw new Error('Workspace folder not available for tasks.json');
    const vscodeDir = path.join(basePath, '.vscode');
    try { await $.vscode.workspace.fs.createDirectory($.vscode.Uri.file(vscodeDir)); } catch (_) { }
    const tasksUri = $.vscode.Uri.file(path.join(vscodeDir, 'tasks.json'));
    let data = { version: '2.0.0', tasks: [] };
    if (await $.pathExists(tasksUri)) {
      try {
        const text = await $.readTextFile(tasksUri);
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') data = parsed;
      } catch (err) {
        $.getOutput().appendLine(`[warn] Failed to parse tasks.json: ${err.message}`);
      }
    }
    if (!data || typeof data !== 'object') data = { version: '2.0.0', tasks: [] };
    if (!Array.isArray(data.tasks)) data.tasks = [];
    const existingLabels = new Set(tasksToAdd.map((task) => task && task.label));
    data.tasks = data.tasks.filter((task) => !existingLabels.has(task && task.label));
    data.tasks.push(...tasksToAdd.map((task) => JSON.parse(JSON.stringify(task))));
    if (!data.version) data.version = '2.0.0';
    await $.writeTextFile(tasksUri, JSON.stringify(data, null, 2) + '\n');
    return tasksUri.fsPath;
  }

  async function updateLaunchJson(workspaceFolder, configsToAdd, options = {}) {
    if (!Array.isArray(configsToAdd) || configsToAdd.length === 0) return '';
    const removeTypes = new Set(
      Array.isArray(options.removeTypes)
        ? options.removeTypes.map((value) => String(value || '').toLowerCase()).filter((value) => value)
        : []
    );
    const removeNames = new Set(
      Array.isArray(options.removeNames)
        ? options.removeNames.map((value) => String(value || '')).filter((value) => value)
        : []
    );
    let basePath = '';
    if (workspaceFolder && workspaceFolder.uri && workspaceFolder.uri.fsPath) {
      basePath = workspaceFolder.uri.fsPath;
    } else if ($.vscode.workspace.workspaceFolders && $.vscode.workspace.workspaceFolders.length > 0) {
      basePath = $.vscode.workspace.workspaceFolders[0].uri.fsPath;
    }
    if (!basePath) throw new Error('Workspace folder not available for launch.json');
    const vscodeDir = path.join(basePath, '.vscode');
    try { await $.vscode.workspace.fs.createDirectory($.vscode.Uri.file(vscodeDir)); } catch (_) { }
    const launchUri = $.vscode.Uri.file(path.join(vscodeDir, 'launch.json'));
    let data = { version: '0.2.0', configurations: [] };
    if (await $.pathExists(launchUri)) {
      try {
        const text = await $.readTextFile(launchUri);
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') data = parsed;
      } catch (err) {
        $.getOutput().appendLine(`[warn] Failed to parse launch.json: ${err.message}`);
      }
    }
    if (!data || typeof data !== 'object') data = { version: '0.2.0', configurations: [] };
    if (!Array.isArray(data.configurations)) data.configurations = [];
    if (removeTypes.size || removeNames.size) {
      data.configurations = data.configurations.filter((cfg) => {
        if (!cfg || typeof cfg !== 'object') return true;
        if (removeNames.size && removeNames.has(cfg.name)) return false;
        if (removeTypes.size) {
          const cfgType = typeof cfg.type === 'string' ? cfg.type.toLowerCase() : '';
          if (cfgType && removeTypes.has(cfgType)) return false;
        }
        return true;
      });
    }
    const names = new Set(configsToAdd.map((cfg) => cfg && cfg.name));
    data.configurations = data.configurations.filter((cfg) => !names.has(cfg && cfg.name));
    data.configurations.push(...configsToAdd.map((cfg) => JSON.parse(JSON.stringify(cfg))));
    if (!data.version) data.version = '0.2.0';
    await $.writeTextFile(launchUri, JSON.stringify(data, null, 2) + '\n');
    return launchUri.fsPath;
  }

  async function commandDebug(sketchDir, profileFromTree) {
    try {
      if (!(await $.ensureCliReady())) return;
      let targetDir = sketchDir;
      if (!targetDir) {
        const ino = await $.pickInoFromWorkspace();
        if (!ino) return;
        targetDir = path.dirname(ino);
      }
      const channel = $.getOutput();
      const targetUri = $.vscode.Uri.file(targetDir);
      const workspaceFolder = $.vscode.workspace.getWorkspaceFolder(targetUri)
        || ($.vscode.workspace.workspaceFolders && $.vscode.workspace.workspaceFolders.length > 0
          ? $.vscode.workspace.workspaceFolders[0]
          : undefined);

      const yamlInfo = await $.readSketchYamlInfo(targetDir);
      let selectedProfile = '';
      if (yamlInfo && Array.isArray(yamlInfo.profiles) && yamlInfo.profiles.length > 0) {
        if (profileFromTree && yamlInfo.profiles.includes(profileFromTree)) {
          selectedProfile = profileFromTree;
        } else {
          const resolved = await $.resolveProfileName(yamlInfo);
          if (!resolved) return;
          selectedProfile = resolved;
        }
      }

      if (selectedProfile) {
        await $.rememberSelectedProfile(targetDir, selectedProfile);
      }

      let usedFqbn = '';
      if (selectedProfile) {
        usedFqbn = await $.getFqbnFromSketchYaml(targetDir, selectedProfile);
      }
      if (!usedFqbn) {
        usedFqbn = $.extContext?.workspaceState.get($.STATE_FQBN, '') || '';
        if (!usedFqbn) {
          const set = await $.commandSetFqbn(true);
          if (!set) return;
          usedFqbn = $.extContext.workspaceState.get($.STATE_FQBN, '') || '';
        }
      }

      let portInfo = $.getStoredPortInfo();
      let port = portInfo.cliPort;
      let debugNoPortSelected = $.isNoPortSelected(portInfo);
      if (!port && !debugNoPortSelected) {
        const set = await $.commandSetPort(true);
        if (!set) return;
        portInfo = $.getStoredPortInfo();
        port = portInfo.cliPort;
        debugNoPortSelected = $.isNoPortSelected(portInfo);
      }
      if (!port && debugNoPortSelected) {
        // Allow the debug workflow to continue without a serial port (programmer mode).
        port = '';
      } else if (!port) {
        $.vscode.window.showErrorMessage($.t('portUnsetWarn'));
        return;
      }
      // WSL with a board or probe attached to Windows: build in WSL, but upload, run
      // OpenOCD and GDB on Windows (see resolveWindowsDebugProps / gdb-wsl-bridge.js).
      const windowsDebug = !!(port && $._isWslEnv && $.shouldUseWindowsSerial(portInfo));

      const sketchName = path.basename(targetDir) || 'sketch';
      const displayProfile = selectedProfile || usedFqbn || 'default';
      channel.show();
      if (selectedProfile) {
        channel.appendLine($.t('debugStart', { sketch: sketchName, profile: displayProfile }));
      } else {
        channel.appendLine($.t('debugStartNoProfile', { sketch: sketchName }));
      }

      const cfg = $.getConfig();
      const useLocalBuildPath = !!cfg.localBuildPath;
      let debugBuildPath = '';
      if (useLocalBuildPath) {
        debugBuildPath = await ensureDebugBuildPath(targetDir, selectedProfile, usedFqbn);
      }
      const compileArgs = ['compile'];
      if (cfg.verbose) compileArgs.push('--verbose');
      if (selectedProfile) compileArgs.push('--profile', selectedProfile);
      else compileArgs.push('--fqbn', usedFqbn);
      if (useLocalBuildPath && debugBuildPath) {
        const relativeBuild = path.relative(targetDir, debugBuildPath);
        const buildPathArg = relativeBuild && !relativeBuild.startsWith('..') ? relativeBuild : debugBuildPath;
        compileArgs.push('--build-path', buildPathArg);
      }
      compileArgs.push('--build-property', 'compiler.cpp.extra_flags=-Og -g3');
      compileArgs.push('--build-property', 'compiler.c.extra_flags=-Og -g3');
      compileArgs.push('--build-property', 'compiler.S.extra_flags=-g3');
      compileArgs.push('--build-property', 'compiler.optimization_flags=-Og -g3');
      compileArgs.push('--show-properties');
      compileArgs.push(targetDir);

      let compileResult;
      try {
        compileResult = await $.compileWithIntelliSense(targetDir, compileArgs, {
          profileName: selectedProfile,
          fqbn: usedFqbn,
          skipLocalBuildPath: true,
        });
        if (compileResult && typeof compileResult.durationMs === 'number') {
          channel.appendLine($.t('compileDurationGeneric', {
            label: 'debug',
            seconds: $.formatDurationSeconds(compileResult.durationMs)
          }));
        }
      } catch (err) {
        if (err && typeof err.durationMs === 'number') {
          channel.appendLine($.t('compileDurationGeneric', {
            label: 'debug',
            seconds: $.formatDurationSeconds(err.durationMs)
          }));
        }
        channel.appendLine($.t('debugCompileFailed', { msg: err.message }));
        $.showError(err);
        return;
      }

      let props = parseCliProperties(compileResult.stdout || '');
      props = await resolveDebugPropsViaGrpc(props, { profile: selectedProfile, fqbn: usedFqbn, sketchDir: targetDir, port });
      if (windowsDebug) {
        channel.appendLine($.t('debugWindowsMode', { port }));
        props = await resolveWindowsDebugProps(props, { profile: selectedProfile, fqbn: usedFqbn, sketchDir: targetDir, buildPath: props['build.path'] || debugBuildPath, port });
        if (!props) return;
      }
      const resolvedBuildPathRaw = props['build.path'] || debugBuildPath || '';
      const resolvedBuildPath = resolvedBuildPathRaw ? path.normalize(resolvedBuildPathRaw) : '';
      const projectName = props['build.project_name'] || path.basename(targetDir);
      const defaultElf = projectName.endsWith('.elf') ? projectName : `${projectName}.elf`;
      const elfPath = path.normalize(props['debug.executable'] || path.join(resolvedBuildPath, defaultElf));
      let gdbPath = resolveGdbExecutable(props);
      // On Windows the GDB is reported without ".exe" and must be started through WSL interop.
      if (gdbPath && windowsDebug) gdbPath = await resolveWindowsExecutable(gdbPath);
      if (!gdbPath) {
        $.vscode.window.showErrorMessage($.t('debugMissingGdb', { prefix: props['debug.toolchain.prefix'] || '?' }));
        return;
      }
      const openOcdConfigured = resolveOpenOcdExecutable(props);
      if (!openOcdConfigured) {
        $.vscode.window.showErrorMessage($.t('debugMissingOpenOcd'));
        return;
      }
      const openOcdResolved = windowsDebug
        ? await resolveWindowsExecutable(openOcdConfigured)
        : await resolveExecutablePath(openOcdConfigured);
      if (!openOcdResolved) {
        // e.g. cores that expect OpenOCD on PATH (debug.server.openocd.path=openocd).
        $.vscode.window.showErrorMessage($.t('debugOpenOcdNotFound', { path: openOcdConfigured }));
        return;
      }
      // Keep a bare command name as written (resolved via PATH at launch); use the
      // real file for paths so Windows gets "openocd.exe".
      const openOcdPath = (windowsDebug || path.isAbsolute(openOcdConfigured) || /[\\/]/.test(openOcdConfigured)) ? openOcdResolved : openOcdConfigured;

      const openOcdScripts = extractIndexedValues(props, 'debug.server.openocd.scripts');
      if (openOcdScripts.length === 0) {
        // arduino-cli still accepts the singular "script" when no "scripts.N" are given.
        const legacyScript = String(props['debug.server.openocd.script'] || '').trim();
        if (legacyScript) openOcdScripts.push(legacyScript);
      }
      if (openOcdScripts.length === 0) {
        const fallbackScript = String(props['build.openocdscript'] || '').trim();
        if (fallbackScript) openOcdScripts.push(fallbackScript);
      }
      if (openOcdScripts.length === 0) {
        $.vscode.window.showErrorMessage($.t('debugMissingOpenOcd'));
        return;
      }
      // Windows OpenOCD takes Windows paths: keep the reported scripts_dir as is.
      const scriptsDir = String(props['debug.server.openocd.scripts_dir'] || '').trim()
        || (windowsDebug ? path.win32.dirname(openOcdConfigured) : path.dirname(openOcdPath));
      const svdFileConfigured = String(props['debug.svd_file'] || props['debug.svdFile'] || '').trim();
      // Cores may point at an SVD they do not ship (e.g. esp32p4 in esp32 4.0.0).
      const svdFileRaw = svdFileConfigured && await $.pathExistsSafe(svdFileConfigured) ? svdFileConfigured : '';
      if (svdFileConfigured && !svdFileRaw) channel.appendLine($.t('debugSvdMissing', { path: svdFileConfigured }));
      const cortexGlobal = extractCortexDebugGlobal(props);
      const candidateKeys = [];
      const seenKeys = new Set();
      const pushKey = (value) => {
        if (!value) return;
        const trimmed = String(value).trim();
        if (!trimmed) return;
        if (!seenKeys.has(trimmed)) {
          candidateKeys.push(trimmed);
          seenKeys.add(trimmed);
        }
        const lower = trimmed.toLowerCase();
        if (!seenKeys.has(lower)) {
          candidateKeys.push(lower);
          seenKeys.add(lower);
        }
      };
      pushKey(props['build.target']);
      pushKey(props['build.arch']);
      pushKey(props['build.mcu']);
      if (usedFqbn) {
        const segments = String(usedFqbn).split(':');
        for (const segment of segments) pushKey(segment);
      }
      pushKey('default');
      const additionalConfigs = extractIndexedValues(props, 'debug.additional_config');
      for (const cfgName of additionalConfigs) {
        pushKey(cfgName);
        const parts = String(cfgName || '').split('.');
        if (parts.length > 0) pushKey(parts[parts.length - 1]);
      }
      const cortexCustom = extractCortexDebugCustom(props, candidateKeys) || {};
      const cortexMerged = { ...cortexGlobal };
      for (const [key, value] of Object.entries(cortexCustom)) {
        cortexMerged[key] = value;
      }
      const toStringArray = (value) => {
        if (Array.isArray(value)) {
          return value
            .map((entry) => (entry === null || entry === undefined) ? '' : String(entry).trim())
            .filter((entry) => entry);
        }
        if (value === null || value === undefined) return [];
        const str = String(value).trim();
        return str ? [str] : [];
      };
      const toTrimmedString = (value) => {
        if (value === null || value === undefined) return '';
        if (typeof value === 'string') return value.trim();
        return String(value).trim();
      };
      const normalizeCommandText = (cmd) => String(cmd || '').replace(/\s+/g, ' ').trim();
      const isBreakpointCommand = (cmd) => {
        const normalized = normalizeCommandText(cmd).toLowerCase();
        if (!normalized) return false;
        return /^(?:thb|tb|tbreak|hbreak|break|b)\b/.test(normalized);
      };
      const stripTrailingContinue = (commands) => {
        if (!commands.length) return commands;
        const result = [...commands];
        while (result.length) {
          const raw = result[result.length - 1];
          const normalized = String(raw).replace(/\s+/g, ' ').trim().toLowerCase();
          if (normalized === 'c' || normalized === 'cont' || normalized === 'continue') {
            result.pop();
            continue;
          }
          break;
        }
        return result;
      };
      const fixDeprecatedMonitorCommand = (cmd) => {
        const normalized = normalizeCommandText(cmd);
        if (!normalized) return '';
        if (normalized.toLowerCase() === 'monitor gdb_sync') return 'monitor gdb sync';
        return normalized;
      };
      const mapCortexCommands = (value) =>
        stripTrailingContinue(toStringArray(value))
          .map((cmd) => fixDeprecatedMonitorCommand(cmd))
          .filter((cmd) => !!cmd);
      const ensureContinueAfterBreakpointStrings = (commands) => {
        if (!Array.isArray(commands) || commands.length === 0) return commands;
        const result = [];
        for (let i = 0; i < commands.length; i++) {
          const cmd = commands[i];
          result.push(cmd);
          if (isBreakpointCommand(cmd)) {
            const next = normalizeCommandText(commands[i + 1]).toLowerCase();
            if (next !== 'continue' && next !== 'cont' && next !== 'c') {
              result.push('continue');
            }
          }
        }
        return result;
      };
      const detectGdbServerPort = (args) => {
        for (const entry of args) {
          const cleaned = normalizeCommandText(entry).replace(/["']/g, '');
          const match = /\bgdb[_ ]port\s+(\d{2,5})\b/i.exec(cleaned);
          if (match) return match[1];
        }
        return '';
      };
      const buildServerStartedMessage = (port) => {
        const resolved = port || '3333';
        return `Info : Listening on port ${resolved} for gdb connections`;
      };
      const toolchainPath = String(props['debug.toolchain.path'] || '').trim();
      const toolchainPrefix = String(props['debug.toolchain.prefix'] || '').trim();
      const normalizedToolchainPath = toolchainPath ? path.normalize(toolchainPath) : '';
      const exeExt = process.platform === 'win32' ? '.exe' : '';
      const derivedObjdumpPath = await resolveDebugObjdumpPath(normalizedToolchainPath, toolchainPrefix, exeExt);
      const objdumpPathConfigured = toTrimmedString(cortexMerged.objdumpPath);
      delete cortexMerged.objdumpPath;
      delete cortexMerged.name;
      const requestValue = toTrimmedString(cortexMerged.request);
      delete cortexMerged.request;
      delete cortexMerged.runToMain;
      delete cortexMerged.nmPath;
      const serverArgs = toStringArray(cortexMerged.serverArgs);
      delete cortexMerged.serverArgs;
      const gdbPort = detectGdbServerPort(serverArgs);
      const gdbServerAddress = gdbPort ? `localhost:${gdbPort}` : 'localhost:3333';
      const gdbServerStartedMessage = buildServerStartedMessage(gdbPort);
      const overrideAttachRaw = mapCortexCommands(cortexMerged.overrideAttachCommands);
      delete cortexMerged.overrideAttachCommands;
      const overrideAttach = ensureContinueAfterBreakpointStrings(overrideAttachRaw);
      const overrideLaunchRaw = mapCortexCommands(cortexMerged.overrideLaunchCommands);
      delete cortexMerged.overrideLaunchCommands;
      const overrideLaunch = ensureContinueAfterBreakpointStrings(overrideLaunchRaw);
      const overrideRestart = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.overrideRestartCommands));
      delete cortexMerged.overrideRestartCommands;
      const overrideReset = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.overrideResetCommands));
      delete cortexMerged.overrideResetCommands;
      const overrideResume = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.overrideResumeCommands));
      delete cortexMerged.overrideResumeCommands;
      const overrideRun = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.overrideRunCommands));
      delete cortexMerged.overrideRunCommands;
      const overrideDetach = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.overrideDetachCommands));
      delete cortexMerged.overrideDetachCommands;
      const postAttachRaw = mapCortexCommands(cortexMerged.postAttachCommands);
      delete cortexMerged.postAttachCommands;
      const postAttach = ensureContinueAfterBreakpointStrings(postAttachRaw);
      const postLaunchRaw = mapCortexCommands(cortexMerged.postLaunchCommands);
      delete cortexMerged.postLaunchCommands;
      const postLaunch = ensureContinueAfterBreakpointStrings(postLaunchRaw);
      const postRestart = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.postRestartCommands));
      delete cortexMerged.postRestartCommands;
      const postReset = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.postResetCommands));
      delete cortexMerged.postResetCommands;
      const postResume = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.postResumeCommands));
      delete cortexMerged.postResumeCommands;
      const connectCommands = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.connectCommands));
      delete cortexMerged.connectCommands;
      const launchCommands = ensureContinueAfterBreakpointStrings(mapCortexCommands(cortexMerged.launchCommands));
      delete cortexMerged.launchCommands;

      const buildPathRelative = resolvedBuildPath ? path.relative(targetDir, resolvedBuildPath) : '';
      const buildPathForTasks = resolvedBuildPath
        ? (buildPathRelative && !buildPathRelative.startsWith('..') ? buildPathRelative : resolvedBuildPath)
        : '';

      const objdumpPathRaw = (objdumpPathConfigured || derivedObjdumpPath || '').trim();
      const requestKind = requestValue.toLowerCase();
      const cortexRequest = requestKind === 'attach' ? 'attach' : (requestKind === 'launch' ? 'launch' : 'launch');

      const displayName = `${sketchName} (${displayProfile})`;
      const baseDebugName = `Arduino Debug ${displayName}`;
      const baseArgs = Array.isArray(cfg.extra) ? cfg.extra.slice() : [];
      const exeCommand = quoteForTaskCommand(cfg.exe || 'arduino-cli');
      const taskCwd = toLaunchPath(workspaceFolder, targetDir) || path.normalize(targetDir);
      let preLaunchTaskLabel = '';
      const taskDefinitions = [];
      if (windowsDebug) {
        // Build in WSL, then upload with the Windows arduino-cli.exe (the port is on Windows).
        const compileTaskLabel = `Arduino: Debug Build ${displayName}`;
        const uploadTaskLabel = `Arduino: Debug Upload ${displayName}`;
        const compileTaskArgs = [...baseArgs, 'compile'];
        if (cfg.verbose) compileTaskArgs.push('--verbose');
        if (selectedProfile) compileTaskArgs.push('--profile', selectedProfile);
        else compileTaskArgs.push('--fqbn', usedFqbn);
        if (buildPathForTasks) compileTaskArgs.push('--build-path', buildPathForTasks);
        compileTaskArgs.push('--build-property', 'compiler.cpp.extra_flags=-Og -g3');
        compileTaskArgs.push('--build-property', 'compiler.c.extra_flags=-Og -g3');
        compileTaskArgs.push('--build-property', 'compiler.S.extra_flags=-g3');
        compileTaskArgs.push('--build-property', 'compiler.optimization_flags=-Og -g3');
        compileTaskArgs.push('.');
        const windowsExe = await $.resolveWindowsCliExecutable(channel);
        const winSketch = await $.convertPathForWindowsCli(targetDir);
        const winBuild = resolvedBuildPath ? await $.convertPathForWindowsCli(resolvedBuildPath) : '';
        const uploadTaskArgs = ['upload', '--verbose'];
        if (selectedProfile) uploadTaskArgs.push('--profile', selectedProfile);
        else uploadTaskArgs.push('--fqbn', usedFqbn);
        // Windows paths contain backslashes: quote them strongly for the shell.
        const strong = (value) => ({ value, quoting: 'strong' });
        uploadTaskArgs.push('-p', strong(port));
        if (winBuild) uploadTaskArgs.push('--input-dir', strong(winBuild));
        uploadTaskArgs.push(strong(winSketch || targetDir));
        taskDefinitions.push({
          label: compileTaskLabel,
          type: 'shell',
          command: exeCommand,
          args: compileTaskArgs,
          options: { cwd: taskCwd },
          problemMatcher: ['$gcc']
        });
        taskDefinitions.push({
          label: uploadTaskLabel,
          type: 'shell',
          command: quoteForTaskCommand(windowsExe),
          args: uploadTaskArgs,
          options: { cwd: taskCwd },
          dependsOn: compileTaskLabel,
          problemMatcher: []
        });
        preLaunchTaskLabel = uploadTaskLabel;
      } else if (useLocalBuildPath && buildPathForTasks) {
        const compileTaskLabel = `Arduino: Debug Build ${displayName}`;
        const uploadTaskLabel = `Arduino: Debug Upload ${displayName}`;
        const compileTaskArgs = [...baseArgs, 'compile'];
        if (cfg.verbose) compileTaskArgs.push('--verbose');
        if (selectedProfile) compileTaskArgs.push('--profile', selectedProfile);
        else compileTaskArgs.push('--fqbn', usedFqbn);
        compileTaskArgs.push('--build-path', buildPathForTasks);
        compileTaskArgs.push('--build-property', 'compiler.cpp.extra_flags=-Og -g3');
        compileTaskArgs.push('--build-property', 'compiler.c.extra_flags=-Og -g3');
        compileTaskArgs.push('--build-property', 'compiler.S.extra_flags=-g3');
        compileTaskArgs.push('--build-property', 'compiler.optimization_flags=-Og -g3');
        compileTaskArgs.push('.');

        const uploadTaskArgs = [...baseArgs, 'upload'];
        if (!uploadTaskArgs.includes('--verbose')) uploadTaskArgs.push('--verbose');
        if (selectedProfile) uploadTaskArgs.push('--profile', selectedProfile);
        else uploadTaskArgs.push('--fqbn', usedFqbn);
        if (port) uploadTaskArgs.push('-p', port);
        uploadTaskArgs.push('--input-dir', buildPathForTasks);
        uploadTaskArgs.push('.');

        taskDefinitions.push({
          label: compileTaskLabel,
          type: 'shell',
          command: exeCommand,
          args: compileTaskArgs,
          options: { cwd: taskCwd },
          problemMatcher: ['$gcc']
        });
        taskDefinitions.push({
          label: uploadTaskLabel,
          type: 'shell',
          command: exeCommand,
          args: uploadTaskArgs,
          options: { cwd: taskCwd },
          dependsOn: compileTaskLabel,
          problemMatcher: ['$gcc']
        });
        preLaunchTaskLabel = uploadTaskLabel;
      } else {
        const combinedTaskLabel = `Arduino: Debug Build & Upload ${displayName}`;
        const compileUploadArgs = [...baseArgs, 'compile'];
        if (cfg.verbose) compileUploadArgs.push('--verbose');
        if (selectedProfile) compileUploadArgs.push('--profile', selectedProfile);
        else compileUploadArgs.push('--fqbn', usedFqbn);
        if (port) compileUploadArgs.push('--port', port);
        compileUploadArgs.push('--upload');
        compileUploadArgs.push('--build-property', 'compiler.cpp.extra_flags=-Og -g3');
        compileUploadArgs.push('--build-property', 'compiler.c.extra_flags=-Og -g3');
        compileUploadArgs.push('--build-property', 'compiler.S.extra_flags=-g3');
        compileUploadArgs.push('--build-property', 'compiler.optimization_flags=-Og -g3');
        compileUploadArgs.push('.');

        taskDefinitions.push({
          label: combinedTaskLabel,
          type: 'shell',
          command: exeCommand,
          args: compileUploadArgs,
          options: { cwd: taskCwd },
          problemMatcher: ['$gcc']
        });
        preLaunchTaskLabel = combinedTaskLabel;
      }

      const tasksPath = await updateTasksJson(workspaceFolder, taskDefinitions);
      if (tasksPath) {
        channel.appendLine($.t('debugTasksUpdated', { path: tasksPath }));
      }

      const gdbLaunchPath = toPosixPath(path.normalize(gdbPath));
      const openOcdLaunchPath = toPosixPath(path.normalize(openOcdPath));
      const executableLaunchPath = toLaunchPath(workspaceFolder, elfPath) || toPosixPath(elfPath);
      const cwdLaunchPath = toLaunchPath(workspaceFolder, targetDir) || toPosixPath(path.normalize(targetDir));
      const svdLaunchPath = svdFileRaw
        ? (toLaunchPath(workspaceFolder, path.normalize(svdFileRaw)) || toPosixPath(path.normalize(svdFileRaw)))
        : '';
      const searchDirList = scriptsDir ? [toPosixPath(path.normalize(scriptsDir))] : [];
      const configFilesNormalized = openOcdScripts.map((script) => toPosixPath(script));

      const cortexConfig = {
        name: `${baseDebugName} (cortex-debug)`,
        type: 'cortex-debug',
        request: cortexRequest,
        servertype: 'openocd',
        serverpath: openOcdLaunchPath,
        gdbPath: gdbLaunchPath,
        executable: executableLaunchPath,
        cwd: cwdLaunchPath
      };
      if (preLaunchTaskLabel) cortexConfig.preLaunchTask = preLaunchTaskLabel;
      if (gdbServerAddress) cortexConfig.gdbTarget = gdbServerAddress;
      if (configFilesNormalized.length) cortexConfig.configFiles = configFilesNormalized;
      if (searchDirList.length) cortexConfig.searchDir = searchDirList;
      if (svdLaunchPath) cortexConfig.svdFile = svdLaunchPath;
      if (serverArgs.length) cortexConfig.serverArgs = serverArgs;
      if (overrideAttach.length) cortexConfig.overrideAttachCommands = overrideAttach;
      if (overrideLaunch.length) cortexConfig.overrideLaunchCommands = overrideLaunch;
      if (overrideRestart.length) cortexConfig.overrideRestartCommands = overrideRestart;
      if (overrideReset.length) cortexConfig.overrideResetCommands = overrideReset;
      if (overrideResume.length) cortexConfig.overrideResumeCommands = overrideResume;
      if (overrideRun.length) cortexConfig.overrideRunCommands = overrideRun;
      if (overrideDetach.length) cortexConfig.overrideDetachCommands = overrideDetach;
      if (postAttach.length) cortexConfig.postAttachCommands = postAttach;
      if (postLaunch.length) cortexConfig.postLaunchCommands = postLaunch;
      if (postRestart.length) cortexConfig.postRestartCommands = postRestart;
      if (postReset.length) cortexConfig.postResetCommands = postReset;
      if (postResume.length) cortexConfig.postResumeCommands = postResume;
      if (connectCommands.length) cortexConfig.connectCommands = connectCommands;
      if (launchCommands.length) cortexConfig.launchCommands = launchCommands;
      if (objdumpPathRaw) cortexConfig.objdumpPath = toPosixPath(path.normalize(objdumpPathRaw));

      const cortexBlockedKeys = new Set([
        'type', 'servertype', 'serverpath', 'gdbPath', 'executable', 'cwd',
        'preLaunchTask', 'configFiles', 'searchDir', 'svdFile', 'runToMain',
        'serverArgs', 'overrideAttachCommands', 'overrideLaunchCommands', 'overrideRestartCommands',
        'overrideResetCommands', 'overrideResumeCommands', 'overrideRunCommands', 'overrideDetachCommands',
        'postAttachCommands', 'postLaunchCommands', 'postRestartCommands', 'postResetCommands',
        'postResumeCommands', 'connectCommands', 'launchCommands', 'objdumpPath', 'nmPath', 'name', 'request'
      ]);
      for (const [key, value] of Object.entries(cortexMerged)) {
        if (value === undefined || value === null) continue;
        if (cortexBlockedKeys.has(key)) continue;
        if (typeof value === 'string' && !value.trim()) continue;
        if (Array.isArray(value) && value.length === 0) continue;
        cortexConfig[key] = value;
      }

      const debugServerArgsParts = [];
      if (scriptsDir) debugServerArgsParts.push('-s', scriptsDir);
      for (const script of openOcdScripts) debugServerArgsParts.push('--file', script);
      if (serverArgs.length) debugServerArgsParts.push(...serverArgs);
      debugServerArgsParts.push(...CPPDBG_OPENOCD_RESET_ARGS);
      const debugServerArgs = debugServerArgsParts.length
        ? debugServerArgsParts.map((part) => $.quoteArg(part)).join(' ')
        : '';

      const cppdbgConfig = {
        name: `${baseDebugName} (cppdbg)`,
        type: 'cppdbg',
        // cpptools requires request="launch" when driving a remote gdb-server via miDebuggerServerAddress.
        request: 'launch',
        program: executableLaunchPath,
        cwd: cwdLaunchPath,
        MIMode: 'gdb',
        miDebuggerPath: gdbLaunchPath,
        miDebuggerServerAddress: gdbServerAddress,
        debugServerPath: openOcdLaunchPath,
        debugServerArgs,
        serverStarted: gdbServerStartedMessage,
        serverLaunchTimeout: 40000,
        filterStdout: true,
        filterStderr: true,
        stopAtEntry: false,
        externalConsole: false,
        launchCompleteCommand: 'exec-continue',
        setupCommands: []
      };
      if (preLaunchTaskLabel) cppdbgConfig.preLaunchTask = preLaunchTaskLabel;
      if (windowsDebug) {
        // cpptools (WSL) talks to the Windows gdb.exe through a bridge that converts file paths.
        cppdbgConfig.miDebuggerPath = await ensureGdbBridgeScript(gdbPath);
      }
      // Peripheral Viewer (mcu-debug) reads `svdPath` for debuggers other than cortex-debug.
      if (svdLaunchPath) cppdbgConfig.svdPath = svdLaunchPath;
      const cppdbgCommands = buildCppdbgCommands([...overrideAttachRaw, ...overrideLaunchRaw, ...postAttachRaw, ...postLaunchRaw]);
      cppdbgConfig.setupCommands = cppdbgCommands.setupCommands;
      cppdbgConfig.postRemoteConnectCommands = cppdbgCommands.postRemoteConnectCommands;
      cppdbgConfig.launchCompleteCommand = 'exec-continue';
      // With plain "remote", GDB treats the threads vanishing at reset (FreeRTOS awareness
      // in OpenOCD) as the target exiting, and cpptools aborts ("Failed to find thread 1").
      cppdbgConfig.useExtendedRemote = true;

      // Cortex-Debug cannot drive the Windows GDB from WSL; use cppdbg there.
      const hasCortex = !windowsDebug && !!$.vscode.extensions.getExtension('marus25.cortex-debug');
      const configsForFile = hasCortex ? [cortexConfig, cppdbgConfig] : [cppdbgConfig];
      // launch.json may be shared (e.g. a /mnt/c folder used from Windows and WSL): without
      // Cortex-Debug here, drop only this profile's stale cortex-debug entry, not others.
      const launchOptions = hasCortex ? undefined : { removeNames: [cortexConfig.name] };
      const launchPath = await updateLaunchJson(workspaceFolder, configsForFile, launchOptions);
      if (launchPath) {
        channel.appendLine($.t('debugLaunchUpdated', { path: launchPath }));
      }

      const configToStart = hasCortex ? cortexConfig : cppdbgConfig;
      // The pre-launch task uploads through the serial port; an open monitor would hold it.
      if ($.monitorTerminal) {
        try { $.monitorTerminal.dispose(); } catch (_) { /* ignore */ }
        $.monitorTerminal = undefined;
      }
      channel.appendLine($.t('debugLaunchStart', { name: configToStart.name }));
      const started = await $.vscode.debug.startDebugging(workspaceFolder, configToStart);
      if (!started) {
        $.vscode.window.showErrorMessage($.t('debugLaunchFailed', { msg: 'startDebugging returned false' }));
      }
    } catch (err) {
      $.showError(err);
    }
  }

  /**
   * Pick the objdump used by cortex-debug. GNU toolchains ship `<prefix>-objdump`;
   * LLVM toolchains (clang + lld) only ship `llvm-objdump`, so fall back to it.
   * Returns the GNU-style path when neither exists to keep the previous behavior.
   */
  async function resolveDebugObjdumpPath(toolchainPath, toolchainPrefix, exeExt = '') {
    if (!toolchainPath) return '';
    const candidates = [];
    if (toolchainPrefix) candidates.push(path.join(toolchainPath, `${toolchainPrefix}-objdump${exeExt}`));
    candidates.push(path.join(toolchainPath, `llvm-objdump${exeExt}`));
    for (const candidate of candidates) {
      if (await $.pathExistsSafe(candidate)) return candidate;
    }
    return toolchainPrefix ? candidates[0] : '';
  }

  return {
    ensureDebugBuildPath,
    parseCliProperties,
    resolveDebugPropsViaGrpc,
    extractIndexedValues,
    resolveOpenOcdExecutable,
    isExecutableAvailable,
    resolveExecutablePath,
    withRemoteTimeout,
    resolveWindowsExecutable,
    findOnWindowsPath,
    ensureGdbBridgeScript,
    resolveWindowsDebugProps,
    buildCppdbgCommands,
    debugPortForRequest,
    resolveGdbExecutable,
    normalizeCortexDebugValue,
    setNestedCortexValue,
    extractCortexDebugEntries,
    extractCortexDebugGlobal,
    extractCortexDebugCustom,
    toPosixPath,
    toLaunchPath,
    quoteForTaskCommand,
    updateTasksJson,
    updateLaunchJson,
    commandDebug,
    resolveDebugObjdumpPath
  };
};
