'use strict';
// Read sketch.yaml (profiles, FQBN, port, port_config) and build default sketch.yaml content.
const cp = require('child_process');
const path = require('path');
const YAML = require('yaml');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: createCancellationError, getConfig, getOutput, matchLocalPortRule, readTextFile, trackChildCancellation
 * values: vscode
 */
module.exports = function createSketchYamlRead($) {
  /**
   * Create a minimal sketch.yaml header. Profiles are appended elsewhere.
   */
  function buildSketchYamlContent() {
    const lines = [];
    return lines;
  }

  function sanitizeProfileFolderName(profileName) {
    if (!profileName) return 'default';
    const sanitized = profileName.replace(/[\\/:*?"<>|]/g, '_').trim();
    return sanitized || 'default';
  }

  /**
   * Resolve which profile name to use from `yamlInfo`.
   * If default exists, use it; if single profile, use it; otherwise prompt.
   */
  async function resolveProfileName(yamlInfo) {
    if (!yamlInfo || yamlInfo.profiles.length === 0) return '';
    if (yamlInfo.defaultProfile && yamlInfo.profiles.includes(yamlInfo.defaultProfile)) {
      yamlInfo.lastResolved = yamlInfo.defaultProfile;
      return yamlInfo.defaultProfile;
    }
    if (yamlInfo.profiles.length === 1) {
      yamlInfo.lastResolved = yamlInfo.profiles[0];
      return yamlInfo.profiles[0];
    }
    const pick = await $.vscode.window.showQuickPick(
      yamlInfo.profiles.map(p => ({ label: p, value: p })),
      { placeHolder: 'sketch.yaml のプロファイルを選択してください' }
    );
    if (!pick) return '';
    yamlInfo.lastResolved = pick.value;
    return pick.value;
  }

  /**
   * Run `arduino-cli compile --fqbn <fqbn> --dump-profile` and return its YAML.
   * @returns {Promise<string>} YAML text or empty string on failure.
   */
  async function getDumpProfileYaml(fqbn, sketchDir) {
    if (!fqbn) return '';
    const channel = $.getOutput();
    const cfg = $.getConfig();
    const exe = cfg.exe || 'arduino-cli';
    const baseArgs = Array.isArray(cfg.extra) ? cfg.extra : [];
    const args = [...baseArgs, 'compile', '--fqbn', fqbn, '--dump-profile'];
    if (sketchDir) args.push(sketchDir);
    let stdout = '';
    let stderr = '';
    try {
      await new Promise((resolve, reject) => {
        const child = cp.spawn(exe, args, { shell: false, cwd: sketchDir || undefined });
        const wasCancelled = $.trackChildCancellation(child);
        child.stdout.on('data', d => { stdout += d.toString(); });
        child.stderr.on('data', d => { stderr += d.toString(); });
        child.on('error', e => {
          if (wasCancelled()) {
            reject($.createCancellationError());
            return;
          }
          reject(e);
        });
        child.on('close', code => {
          if (wasCancelled()) {
            reject($.createCancellationError());
            return;
          }
          code === 0 ? resolve() : reject(new Error(`dump-profile exit ${code}: ${stderr}`));
        });
      });
      const cleaned = (stdout || '').trim();
      // Output already contains a YAML 'profiles:' root; return as is.
      return cleaned ? cleaned + '\n' : '';
    } catch (e) {
      channel.appendLine(`[warn] Failed to get dump profile: ${e.message}`);
      return '';
    }
  }

  /** Read the selected profile FQBN independently of dependency validation. */
  async function getFqbnFromSketchYaml(sketchDir, profileName) {
    try {
      const text = await $.readTextFile($.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml')));
      const doc = YAML.parseDocument(text);
      if (doc.errors.length) throw doc.errors[0];
      const profiles = doc.get('profiles', true);
      const name = profileName || doc.get('default_profile') || profiles?.items[0]?.key.value;
      const fqbn = doc.getIn(['profiles', name, 'fqbn']);
      return typeof fqbn === 'string' ? fqbn.trim() : '';
    } catch { return ''; }
  }

  /** Get `port` value from sketch.yaml under a specific profile (string or empty). */
  async function getPortFromSketchYaml(sketchDir, profileName) {
    try {
      const yamlUri = $.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml'));
      const text = await $.readTextFile(yamlUri);
      const lines = text.split(/\r?\n/);
      let inProfiles = false;
      let inTarget = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!inProfiles) { if (/^\s*profiles\s*:\s*$/.test(line)) inProfiles = true; continue; }
        const mKey = line.match(/^\s{2}([^\s:#][^:]*)\s*:\s*$/);
        if (mKey) { inTarget = (mKey[1].trim() === profileName); continue; }
        if (!inTarget) { if (/^\S/.test(line)) break; else continue; }
        const mPort = line.match(/^\s{4}port\s*:\s*(.+)\s*$/);
        if (mPort) return mPort[1].trim().replace(/^"|"$/g, '');
      }
    } catch { }
    return '';
  }

  async function resolveProfilePortLabel(sketchDir, profileName, yamlText = '') {
    try {
      const rule = await $.matchLocalPortRule(sketchDir, profileName);
      if (rule && rule.port) return formatProfilePortDisplay(rule.port);
    } catch { /* ignore config errors */ }
    const rawPort = yamlText
      ? getPortFromSketchYamlText(yamlText, profileName)
      : await getPortFromSketchYaml(sketchDir, profileName);
    return formatProfilePortDisplay(rawPort);
  }

  /**
   * Format a port value for profile tree display (basename for POSIX-style paths).
   */
  function formatProfilePortDisplay(rawPort) {
    const trimmed = typeof rawPort === 'string' ? rawPort.trim() : '';
    if (!trimmed) return '';
    if (/^(none|no[-_ ]?serial)$/i.test(trimmed)) return '';
    const unquoted = trimmed.replace(/^"|"$/g, '');
    const slashIdx = unquoted.lastIndexOf('/');
    if (slashIdx >= 0 && slashIdx < unquoted.length - 1) {
      return unquoted.slice(slashIdx + 1);
    }
    return unquoted;
  }

  /**
   * Extract the raw YAML block for the given profile from sketch.yaml.
   * Returns an empty string when not found.
   */
  /** Parse `port` from provided sketch.yaml text under a specific profile. */
  function getPortFromSketchYamlText(text, profileName) {
    try {
      const lines = String(text || '').split(/\r?\n/);
      let inProfiles = false;
      let inTarget = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!inProfiles) { if (/^\s*profiles\s*:\s*$/.test(line)) inProfiles = true; continue; }
        const mKey = line.match(/^\s{2}([^\s:#][^:]*)\s*:\s*$/);
        if (mKey) { inTarget = (mKey[1].trim() === profileName); continue; }
        if (!inTarget) { if (/^\S/.test(line)) break; else continue; }
        const mPort = line.match(/^\s{4}port\s*:\s*(.+)\s*$/);
        if (mPort) return mPort[1].trim().replace(/^"|"$/g, '');
      }
    } catch { }
    return '';
  }

  return {
    buildSketchYamlContent,
    sanitizeProfileFolderName,
    resolveProfileName,
    getDumpProfileYaml,
    getFqbnFromSketchYaml,
    getPortFromSketchYaml,
    resolveProfilePortLabel,
    formatProfilePortDisplay,
    getPortFromSketchYamlText
  };
};
