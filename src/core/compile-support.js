'use strict';
// Compile preparation: build paths, --show-properties lookups and timezone macro injection.
const path = require('path');
const cp = require('child_process');
const { buildTimezoneDefinePayload } = require('../features/timezone');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: buildShowPropertiesArgs, createCancellationError, decideFlagTarget, getOutput, injectBuildFlags, parseShowPropertiesOutput, runCompileArgsViaGrpc, sanitizeProfileFolderName, t, trackChildCancellation
 * values: BUILD_DIR_NAME, showPropertiesCache, timezoneDefineCache, vscode
 */
module.exports = function createCompileSupport($) {
  async function ensureLocalBuildPath(sketchDir, profileName, fqbn) {
    if (!sketchDir) return '';
    const labelSource = profileName || fqbn || path.basename(sketchDir) || 'default';
    const folderName = $.sanitizeProfileFolderName(labelSource);
    const target = path.join(sketchDir, $.BUILD_DIR_NAME, folderName);
    try {
      await $.vscode.workspace.fs.createDirectory($.vscode.Uri.file(target));
    } catch (_) { /* ignore directory creation errors */ }
    return target;
  }

  function hasBuildPathFlag(args) {
    for (let i = 0; i < args.length; i += 1) {
      const value = args[i];
      if (value === '--build-path') return true;
      if (typeof value === 'string' && value.startsWith('--build-path=')) return true;
    }
    return false;
  }

  function shouldInjectTimezoneMacros(cfg) {
    if (cfg && typeof cfg.injectTimezoneMacros === 'boolean') {
      return cfg.injectTimezoneMacros;
    }
    try {
      const direct = $.vscode.workspace.getConfiguration().get('arduino-cli-wrapper.injectTimezoneMacros');
      if (typeof direct === 'boolean') {
        return direct;
      }
    } catch (_) { }
    return false;
  }

  // Run `arduino-cli compile --show-properties` (without our injected build
  // properties) and return the parsed property map, or null on failure. Cached for
  // the session keyed by the resolved board command.
  async function resolveCompileProperties(exe, baseArgs, originalArgs, sketchDir, channel) {
    if (!exe || !sketchDir) return null;
    const propArgs = $.buildShowPropertiesArgs(originalArgs, sketchDir);
    const base = Array.isArray(baseArgs) ? baseArgs : [];
    const cacheKey = JSON.stringify([exe, base, propArgs]);
    if ($.showPropertiesCache.has(cacheKey)) return $.showPropertiesCache.get(cacheKey);
    const promise = (async () => {
      const finalArgs = [...base, ...propArgs];
      let text = '';
      try {
        const viaGrpc = await $.runCompileArgsViaGrpc(finalArgs);
        if (viaGrpc && viaGrpc.code !== 0) throw new Error(`show-properties exit ${viaGrpc.code}`);
        text = viaGrpc ? viaGrpc.stdout : await new Promise((resolve, reject) => {
          let out = '';
          const child = cp.spawn(exe, finalArgs, { shell: false, cwd: sketchDir });
          const wasCancelled = $.trackChildCancellation(child);
          child.stdout.on('data', (d) => { out += d.toString(); });
          child.stderr.on('data', () => { });
          child.on('error', (err) => {
            wasCancelled() ? reject($.createCancellationError()) : reject(err);
          });
          child.on('close', (code) => {
            if (wasCancelled()) { reject($.createCancellationError()); return; }
            code === 0 ? resolve(out) : reject(new Error(`show-properties exit ${code}`));
          });
        });
      } catch (err) {
        if (channel) {
          channel.appendLine($.t('compileExtraFlagsPropsFail', {
            msg: err && err.message ? err.message : String(err || 'unknown')
          }));
        }
        return null;
      }
      return $.parseShowPropertiesOutput(text);
    })();
    $.showPropertiesCache.set(cacheKey, promise);
    const result = await promise;
    if (!result) $.showPropertiesCache.delete(cacheKey);
    return result;
  }

  async function ensureTimezoneDefines(originalArgs, baseArgs, sketchDir, cfg, exe) {
    if (!shouldInjectTimezoneMacros(cfg)) return;
    const payload = getTimezoneBuildDefines();
    const addition = payload && payload.flags ? payload.flags : '';
    if (!addition) return;
    if (!Array.isArray(originalArgs)) return;
    const channel = $.getOutput();
    const props = await resolveCompileProperties(exe, baseArgs, originalArgs, sketchDir, channel);
    if (!props) return;
    const target = $.decideFlagTarget(props);
    $.injectBuildFlags(originalArgs, sketchDir, target.key, addition, target.base, 'CLI_BUILD_TZ_IANA');
  }

  function getTimezoneBuildDefines() {
    if (!$.timezoneDefineCache) {
      $.timezoneDefineCache = buildTimezoneDefinePayload();
    }
    return $.timezoneDefineCache;
  }

  async function detectBuildPathForCompile(exe, baseArgs, args, sketchDir) {
    const derivedArgs = Array.isArray(args) ? args.slice() : [];
    if (derivedArgs.length === 0 || derivedArgs[0] !== 'compile') {
      derivedArgs.unshift('compile');
    }
    if (!derivedArgs.includes(sketchDir)) {
      derivedArgs.push(sketchDir);
    }
    for (let i = 0; i < derivedArgs.length; i += 1) {
      const value = derivedArgs[i];
      if (value === '--build-path') {
        const next = derivedArgs[i + 1];
        if (typeof next === 'string' && next.trim()) {
          const resolved = path.isAbsolute(next) ? next : path.resolve(sketchDir, next);
          return path.normalize(resolved);
        }
        break;
      }
      if (typeof value === 'string' && value.startsWith('--build-path=')) {
        const raw = value.slice('--build-path='.length).trim();
        if (raw) {
          const resolved = path.isAbsolute(raw) ? raw : path.resolve(sketchDir, raw);
          return path.normalize(resolved);
        }
        break;
      }
    }
    if (!derivedArgs.includes('--show-properties')) {
      const idx = derivedArgs.lastIndexOf(sketchDir);
      const insertIdx = idx >= 0 ? idx : derivedArgs.length;
      derivedArgs.splice(insertIdx, 0, '--show-properties');
    }
    const skipFlags = new Set(['--export-compile-commands', '--clean', '--export-binaries', '--json']);
    const cleanedArgs = derivedArgs.filter((arg) => !skipFlags.has(arg));
    const finalArgs = [...baseArgs, ...cleanedArgs];
    let stdout = '';
    let stderr = '';
    await new Promise((resolve, reject) => {
      const child = cp.spawn(exe, finalArgs, { cwd: sketchDir, shell: false });
      const wasCancelled = $.trackChildCancellation(child);
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('error', (err) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        reject(err);
      });
      child.on('close', (code) => {
        if (wasCancelled()) {
          reject($.createCancellationError());
          return;
        }
        if (code === 0) resolve();
        else reject(new Error(`show-properties exit ${code}${stderr ? `: ${stderr.trim()}` : ''}`));
      });
    });
    for (const line of stdout.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        if (key === 'build.path') {
          return line.slice(idx + 1).trim();
        }
      }
    }
    return '';
  }

  function stripArgumentQuotes(token) {
    if (typeof token !== 'string') return '';
    const len = token.length;
    if (len >= 2) {
      const first = token[0];
      const last = token[len - 1];
      if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
        let inner = token.slice(1, -1);
        if (first === '"') inner = inner.replace(/\\"/g, '"');
        if (first === '\'') inner = inner.replace(/\\'/g, '\'');
        return inner;
      }
    }
    return token;
  }

  return {
    ensureLocalBuildPath,
    hasBuildPathFlag,
    shouldInjectTimezoneMacros,
    resolveCompileProperties,
    ensureTimezoneDefines,
    getTimezoneBuildDefines,
    detectBuildPathForCompile,
    stripArgumentQuotes
  };
};
