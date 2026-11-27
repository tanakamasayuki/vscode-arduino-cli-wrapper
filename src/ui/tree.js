'use strict';
// Explorer tree view: sketches, profiles and per-sketch actions.
const path = require('path');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: detectSketchDirForStatus, filterUrisOutsideBuild, getConfig, getOutput, getPrimaryInoUri, pathExists, readSketchYamlInfo, readTextFile, resolveProfilePortLabel, showError, t
 * values: arduinoTreeProvider, arduinoTreeView, vscode
 */
module.exports = function createTree($) {
  class ArduinoCliTreeProvider {
    constructor() {
      /** @type {vscode.EventEmitter<void>} */
      this._em = new $.vscode.EventEmitter();
      this.onDidChangeTreeData = this._em.event;
      this._stale = true;
      this._roots = [];
    }
    refresh() { this._stale = true; this._em.fire(); }
    /** @param {any} element */
    async getChildren(element) {
      if (!element) {
        // Root: global commands + projects (sketch folders)
        if (this._stale) {
          const sketches = await findSketches();
          this._roots = [
            ...globalCommandItems(),
            ...sketches.map(s => new ProjectItem(s.dir, s.name))
          ];
          this._stale = false;
        }
        return this._roots;
      }
      if (element instanceof ProjectItem) {
        const info = await $.readSketchYamlInfo(element.dir);
        if (info && info.profiles && info.profiles.length) {
          let yamlText = '';
          try {
            const yamlUri = $.vscode.Uri.file(path.join(element.dir, 'sketch.yaml'));
            yamlText = await $.readTextFile(yamlUri);
          } catch {
            yamlText = '';
          }
          const profiles = [];
          for (const p of info.profiles) {
            const portLabel = await $.resolveProfilePortLabel(element.dir, p, yamlText);
            profiles.push(new ProfileItem(element.dir, p, element, portLabel));
          }
          return profiles;
        }
        // No profiles: return commands directly under project
        return defaultCommandItems(element.dir, null, element);
      }
      if (element instanceof ProfileItem) {
        return defaultCommandItems(element.dir, element.profile, element);
      }
      return [];
    }
    /** @param {any} element */
    getTreeItem(element) { return element; }
    /** @param {any} element */
    getParent(element) { return element && element.parent ? element.parent : undefined; }
  }

  class ProjectItem extends $.vscode.TreeItem {
    constructor(dir, name) {
      super(name || dir, $.vscode.TreeItemCollapsibleState.Expanded);
      this.contextValue = 'project';
      this.tooltip = dir;
      this.dir = dir;
      this.id = `project:${dir}`;
      this.parent = undefined;
    }
  }

  class ProfileItem extends $.vscode.TreeItem {
    constructor(dir, profile, parent, portLabel = '') {
      super(`Profile: ${profile}`, $.vscode.TreeItemCollapsibleState.Expanded);
      this.contextValue = 'profile';
      const tooltipParts = [`${dir} | ${$.t('treeProfile', { profile })}`];
      if (portLabel) tooltipParts.push(`Port: ${portLabel}`);
      this.tooltip = tooltipParts.join(' | ');
      if (portLabel) this.description = portLabel;
      this.dir = dir;
      this.profile = profile;
      this.id = `profile:${dir}|${profile}`;
      this.parent = parent;
      this.portLabel = portLabel;
    }
  }

  class CommandItem extends $.vscode.TreeItem {
    constructor(label, action, sketchDir, profile, parent, tooltip) {
      super(label, $.vscode.TreeItemCollapsibleState.None);
      this.contextValue = 'command';
      this.tooltip = tooltip || label;
      this.command = {
        command: 'arduino-cli.runTreeAction',
        title: label,
        arguments: [{ action, sketchDir, profile }]
      };
      this.id = `cmd:${action}|${sketchDir}|${profile || ''}|${label}`;
      this.parent = parent;
    }
  }

  function defaultCommandItems(dir, profile, parent) {
    const items = [
      new CommandItem('Compile', 'compile', dir, profile, parent, $.t('treeCompile')),
      new CommandItem('Export Binaries', 'exportBinaries', dir, profile, parent, $.t('treeExportBinaries')),
      new CommandItem('Clean Compile', 'cleanCompile', dir, profile, parent, $.t('treeCleanCompile')),
      new CommandItem('Upload', 'upload', dir, profile, parent, $.t('treeUpload')),
      new CommandItem('Monitor', 'monitor', dir, profile, parent, $.t('treeMonitor')),
    ];
    if (profile !== null && profile !== undefined && profile !== '') {
      items.push(new CommandItem('Debug', 'debug', dir, profile, parent, $.t('treeDebug')));
    }
    items.push(
      new CommandItem('Embed Assets', 'embedAssets', dir, profile, parent, $.t('treeEmbedAssets')),
      new CommandItem('Source Backup', 'sourceBackup', dir, profile, parent, $.t('treeSourceBackup')),
      new CommandItem('Upload Data', 'uploadData', dir, profile, parent, $.t('treeUploadData'))
    );
    items.push(
      new CommandItem('Sketch.yaml Helper', 'helper', dir, profile, parent, $.t('treeHelper')),
      new CommandItem('Open Examples', 'examples', dir, profile, parent, $.t('treeExamples')),
      new CommandItem('Inspect', 'inspect', dir, profile, parent, $.t('treeInspect')),
    );
    return items;
  }

  // Commands at the root level (not tied to a specific sketch/profile)
  function globalCommandItems() {
    return [
      new CommandItem('Command Center', 'commandCenter', '', '', undefined, $.t('treeCommandCenter')),
      new CommandItem('CLI Version', 'version', '', '', undefined, $.t('treeCliVersion')),
      new CommandItem('Sketch.yaml Helper', 'helper', '', '', undefined, $.t('treeHelper')),
      new CommandItem('Local Port Rules', 'localPortHelper', '', '', undefined, $.t('treeLocalPortRules')),
      new CommandItem('Open Inspector', 'inspect', '', '', undefined, $.t('treeInspectorOpen')),
      new CommandItem('Sketch.yaml Versions', 'versionCheck', '', '', undefined, $.t('treeVersionCheck')),
      new CommandItem('Export All Binaries', 'exportAllBinaries', '', '', undefined, $.t('treeExportAllBinaries')),
      new CommandItem('Build Check', 'buildCheck', '', '', undefined, $.t('treeBuildCheck')),
      new CommandItem('New Sketch', 'sketchNew', '', '', undefined, $.t('treeNewSketch')),
      new CommandItem('Refresh View', 'refreshView', '', '', undefined, $.t('treeRefresh')),
    ];
  }

  async function findSketches() {
    /** @type {{dir:string,name:string,sortLabel?:string}[]} */
    const results = [];
    try {
      const cfg = $.getConfig();
      const autoCopySketchYaml = cfg.autoCopySketchYaml !== false;
      const uris = $.filterUrisOutsideBuild(await $.vscode.workspace.findFiles('**/*.ino', '**/{node_modules,.git}/**'));
      const seen = new Set();
      for (const u of uris) {
        const dir = path.dirname(u.fsPath);
        if (seen.has(dir)) continue;
        seen.add(dir);
        const base = path.basename(dir);
        let rel = '';
        let workspaceRoot = '';
        try {
          const wf = $.vscode.workspace.getWorkspaceFolder(u);
          if (wf && wf.uri && wf.uri.fsPath) {
            workspaceRoot = wf.uri.fsPath;
            rel = path.relative(workspaceRoot, dir);
          }
        } catch (_) { }
        if (autoCopySketchYaml) {
          await ensureSketchYamlFromParents(dir, workspaceRoot);
        }
        let display = base;
        if (rel && rel !== '.') {
          display = rel;
        }
        const sortLabel = display;
        results.push({ dir, name: display, sortLabel });
      }
      // Sort by the label shown in the tree (folder + project path), case-insensitive
      results.sort((a, b) => {
        const labelA = String(a.sortLabel || a.name || '');
        const labelB = String(b.sortLabel || b.name || '');
        const cmp = labelA.localeCompare(labelB, undefined, { sensitivity: 'base' });
        if (cmp !== 0) return cmp;
        return String(a.dir || '').localeCompare(String(b.dir || ''), undefined, { sensitivity: 'base' });
      });
    } catch (_) { }
    return results;
  }

  async function ensureSketchYamlFromParents(sketchDir, workspaceRoot) {
    if (!sketchDir) return false;
    try {
      const destUri = $.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml'));
      if (await $.pathExists(destUri)) return false;
      const sourceUri = await findParentSketchYamlUri(sketchDir, workspaceRoot);
      if (!sourceUri) return false;
      const data = await $.vscode.workspace.fs.readFile(sourceUri);
      await $.vscode.workspace.fs.writeFile(destUri, data);
      $.getOutput().appendLine($.t('sketchYamlAutoCopied', { source: sourceUri.fsPath, dest: sketchDir }));
      return true;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      $.getOutput().appendLine($.t('sketchYamlAutoCopyFailed', { dest: sketchDir, msg }));
      return false;
    }
  }

  async function findParentSketchYamlUri(sketchDir, workspaceRoot) {
    let current = path.dirname(sketchDir);
    while (current && current !== '') {
      const candidate = $.vscode.Uri.file(path.join(current, 'sketch.yaml'));
      if (await $.pathExists(candidate)) return candidate;
      if (workspaceRoot && pathsEqualCaseAware(current, workspaceRoot)) break;
      const parent = path.dirname(current);
      if (!parent || pathsEqualCaseAware(parent, current)) break;
      current = parent;
    }
    return null;
  }

  function pathsEqualCaseAware(a, b) {
    if (!a || !b) return false;
    const normA = normalizePathForCompare(a);
    const normB = normalizePathForCompare(b);
    return normA === normB;
  }

  function normalizePathForCompare(p) {
    const normalized = path.normalize(String(p || ''));
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  }

  // Expand all nodes in the Arduino CLI tree view
  async function commandExpandAllTree() {
    try {
      const view = $.arduinoTreeView;
      if (!view) return;
      const roots = await $.arduinoTreeProvider.getChildren();
      const expandNode = async (node) => {
        try { await view.reveal(node, { expand: true }); } catch { /* ignore */ }
        const children = await $.arduinoTreeProvider.getChildren(node);
        if (children && children.length) {
          for (const c of children) await expandNode(c);
        }
      };
      for (const r of roots) await expandNode(r);
    } catch (e) { $.showError(e); }
  }

  async function commandOpenSketchFromTree(item) {
    try {
      const dir = item && item.dir ? item.dir : '';
      let targetDir = dir;
      if (!targetDir) {
        targetDir = await $.detectSketchDirForStatus();
      }
      if (!targetDir) return;
      const inoUri = await $.getPrimaryInoUri(targetDir);
      if (inoUri) {
        const doc = await $.vscode.workspace.openTextDocument(inoUri);
        await $.vscode.window.showTextDocument(doc, { preview: false });
        return;
      }
      // Fallback: reveal folder in explorer
      const folderUri = $.vscode.Uri.file(targetDir);
      await $.vscode.commands.executeCommand('revealInExplorer', folderUri);
    } catch (err) {
      $.showError(err);
    }
  }

  return {
    defaultCommandItems,
    globalCommandItems,
    findSketches,
    ensureSketchYamlFromParents,
    findParentSketchYamlUri,
    pathsEqualCaseAware,
    normalizePathForCompare,
    commandExpandAllTree,
    commandOpenSketchFromTree,
    ArduinoCliTreeProvider,
    ProjectItem,
    ProfileItem,
    CommandItem
  };
};
