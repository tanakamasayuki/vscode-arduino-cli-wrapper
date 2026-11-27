'use strict';
// sketch.yaml Helper and Version Check webviews (catalog lookup, profile edits, version updates).
const path = require('path');
const cp = require('child_process');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: ensureCliReady, fetchVersionCheckMetadata, findSketchYamlEntries, getCliConfigDirs, getOutput, openVersionCheckReport, pickInoFromWorkspace, readTextFile, rememberSelectedProfile, runArduinoCliUpdate, showError, t
 * values: THREE_HOURS_MS, _isJa, _isWslEnv, _locale, cachedLibraryDetailsFetchedAt, cachedLibraryDetailsJson, extContext, sketchDocuments, sketchTool, vscode
 */
module.exports = function createSketchYaml($) {
  /**
   * Collect platform/library versions from sketch.yaml files and compare against
   * online metadata without invoking the compiler.
   */
  async function commandVersionCheck() {
    if (!(await $.ensureCliReady())) return;
    // Refresh CLI indexes as a precaution for subsequent profile builds.
    try {
      await $.runArduinoCliUpdate({ auto: false, skipEnsure: true });
    } catch (err) {
      $.showError(err);
    }
    const channel = $.getOutput();
    channel.show();

    const folders = $.vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      const msg = $.t('versionCheckNoWorkspace');
      channel.appendLine(msg);
      $.vscode.window.showWarningMessage(msg);
      return;
    }

    channel.appendLine($.t('versionCheckStart'));

    let sketches = await $.findSketchYamlEntries();
    if (!Array.isArray(sketches) || sketches.length === 0) {
      channel.appendLine($.t('versionCheckNoSketchYaml'));
      return;
    }

    let metadata;
    try {
      metadata = await $.fetchVersionCheckMetadata(channel, { forceRefresh: true });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      channel.appendLine(`[warn] ${msg}`);
      metadata = { platforms: new Map(), libraries: new Map(), warnings: [`metadata: ${msg}`], boardsUrl: '', librariesUrl: '' };
    }

    let report;
    try {
      report = await buildVersionCheckReport(sketches, metadata);
    } catch (err) {
      $.showError(err);
      return;
    }

    channel.appendLine($.t('versionCheckOpenReport'));
    $.openVersionCheckReport({
      initialReport: report,
      initialMetadata: metadata,
      channel,
      initialSketches: sketches,
    });
  }

  async function commandOpenSketchYamlHelper(ctx) {
    let sketchDir = ctx?.sketchDir || '';
    if (!sketchDir) {
      const file = $.vscode.window.activeTextEditor?.document?.uri?.fsPath || '';
      if (file.endsWith('.ino') || path.basename(file) === 'sketch.yaml') sketchDir = path.dirname(file);
    }
    if (!sketchDir) {
      const ino = await $.pickInoFromWorkspace();
      if (!ino) return;
      sketchDir = path.dirname(ino);
    }
    const uri = $.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml'));
    try {
      const original = await $.sketchDocuments.read(uri, true);
      const tool = await $.sketchTool.getTool();
      const parsed = original.trim() ? tool.listSketchProfiles(original) : { profiles: [], defaultProfile: '' };
      const profile = parsed.profiles.find(p => p.name === ctx?.profile) || parsed.profiles.find(p => p.name === parsed.defaultProfile) || parsed.profiles[0];
      const platform = profile?.platforms.find(p => p.name === profile.fqbn.split(':').slice(0, 2).join(':'));
      const template = profile ? $.sketchTool.profileTemplate(original, profile.name) : '';
      const panel = $.vscode.window.createWebviewPanel('sketchYamlHelper', 'sketch.yaml Helper', $.vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
      let metadataPromise;
      const metadata = () => metadataPromise || (metadataPromise = $.fetchVersionCheckMetadata($.getOutput()));
      let applying = false;
      panel.webview.onDidReceiveMessage(async msg => {
        if (msg?.type === 'sketchToolRequest') {
          try {
            let result;
            const options = msg.payload || {};
            if (msg.action === 'initialize') result = { type: 'init', extFqbn: profile?.fqbn || '',
              libraries: profile?.libraries.filter(l => l.kind === 'library').map(l => ({ name: l.name, version: l.version })) || [],
              platformId: platform?.name || '', platformVersion: platform?.version || '', platformIndexUrl: platform?.indexUrl || '',
              profileName: profile?.name || '', profileBlock: template ? template.slice('profiles:\n'.length, template.lastIndexOf('default_profile:')) : '',
              locale: $._isJa ? 'ja' : 'en', metadataWarning: $.t('sketchBoardMetadataWarning'), localCoreLabel: $.t('sketchLocalCoreLabel') };
            else if (msg.action === 'catalogs') {
              const meta = await metadata();
              const boards = Object.fromEntries(tool.searchBoards(meta.catalog, { details: true }).results.map(board => [board.fqbn, {
                name: board.name, version: board.version, boardVersion: board.boardVersion, package_url: board.indexUrl,
                config_options: board.configOptions.map(option => ({ ...option, values: (option.values || []).map(value => ({ ...value, is_default: !!(value.selected || value.is_default) })) }))
              }]));
              result = { boards, libraries: tool.searchLibraries(meta.catalog, { details: true }).results.map(library => ({ ...meta.catalog.libraryDetails?.get(library.name.toLowerCase()), ...library })), warnings: meta.warnings };
            } else if (msg.action === 'platformVersions') {
              const meta = await metadata();
              const indexUrl = platform?.name === options.platformId && platform.indexUrl ? platform.indexUrl : options.indexUrl;
              result = await tool.loadPlatformVersions(options.platformId, { indexUrl: indexUrl || undefined, catalog: meta.catalog });
            } else if (msg.action === 'checkPreview') {
              const meta = await metadata();
              result = await $.sketchTool.report(String(options.text || ''), meta.catalog);
            } else if (msg.action === 'updatePreview') {
              const meta = await metadata();
              const text = String(options.text || '');
              const checked = await $.sketchTool.report(text, meta.catalog);
              const platforms = await $.sketchTool.updateSelected(text, checked.entries.filter(e => e.kind === 'platform'), 'platform', meta.catalog);
              const libraries = await $.sketchTool.updateSelected(platforms.content, checked.entries.filter(e => e.kind === 'library'), 'library', meta.catalog);
              const selected = tool.listSketchProfiles(libraries.content).profiles[0];
              result = { content: libraries.content, platformVersion: selected.platforms.find(p => p.name === selected.fqbn.split(':').slice(0, 2).join(':'))?.version || '', libraries: selected.libraries.filter(l => l.kind === 'library') };
            } else if (msg.action === 'preview') {
              const meta = await metadata();
              result = await $.sketchTool.preview(String(options.text || ''), options, meta.catalog);
            } else throw new Error('Unknown helper request');
            await panel.webview.postMessage({ type: 'sketchToolResponse', id: msg.id, result });
          } catch (error) {
            await panel.webview.postMessage({ type: 'sketchToolResponse', id: msg.id, error: sketchErrorMessage(error) });
          }
          return;
        }
        if (msg?.type !== 'applyYaml' || applying) return;
        applying = true;
        try {
          const current = await $.sketchDocuments.read(uri, true);
          if (current !== original) throw Object.assign(new Error(), { code: 'CONFLICT' });
          const merged = await $.sketchTool.merge(current, String(msg.yaml || ''), msg.pinUnversioned === true);
          await $.sketchDocuments.write(uri, current, merged.content);
          await $.rememberSelectedProfile(sketchDir, merged.name);
          $.vscode.window.setStatusBarMessage($.t('yamlApplied', { name: merged.name }), 2000);
          await $.vscode.window.showTextDocument(uri);
          await $.vscode.commands.executeCommand('arduino-cli.refreshView');
          panel.dispose();
        } catch (error) { $.vscode.window.showErrorMessage($.t('yamlApplyError', { msg: sketchErrorMessage(error) })); }
        finally { applying = false; }
      });
      const html = await $.readTextFile($.vscode.Uri.joinPath($.extContext.extensionUri, 'html', 'sketch.yaml.html'));
      panel.webview.html = html.replace('<html lang="en">', `<html lang="${$._isJa ? 'ja' : 'en'}" data-vscode-language="${$._locale}">`);
    } catch (error) { $.vscode.window.showErrorMessage($.t('yamlApplyError', { msg: sketchErrorMessage(error) })); }
  }

  function buildVersionCheckStrings() {
    const keys = [
      'versionCheckTitle',
      'versionCheckSummaryHeading',
      'versionCheckSummarySketches',
      'versionCheckSummaryProfiles',
      'versionCheckSummaryPlatforms',
      'versionCheckSummaryLibraries',
      'versionCheckSummaryOutdated',
      'versionCheckSummaryMissing',
      'versionCheckSummaryUnknown',
      'versionCheckPlatformsHeading',
      'versionCheckLibrariesHeading',
      'versionCheckColSketch',
      'versionCheckColProfile',
      'versionCheckColPlatform',
      'versionCheckColLibrary',
      'versionCheckColCurrent',
      'versionCheckColLatest',
      'versionCheckColIndexUrl',
      'versionCheckColStatus',
      'versionCheckColAction',
      'versionCheckStatusOk',
      'versionCheckStatusOutdated',
      'versionCheckStatusMissing',
      'versionCheckStatusUnknown',
      'versionCheckStatusAhead',
      'versionCheckBtnUpdate',
      'versionCheckBtnUpdateAllPlatforms',
      'versionCheckBtnUpdateAllLibraries',
      'versionCheckPlatformGroupHeading',
      'versionCheckLibraryGroupHeading',
      'versionCheckBtnUpdatePlatformGroup',
      'versionCheckBtnUpdateLibraryGroup',
      'versionCheckBtnRefresh',
      'versionCheckNoData',
      'versionCheckGeneratedAt',
      'versionCheckErrorsHeading',
      'versionCheckWarningsHeading',
      'versionCheckPending',
      'versionCheckReportReady',
      'versionCheckUpdateNoChanges'
    ];
    const result = {};
    for (const key of keys) {
      result[key] = $.t(key);
    }
    return result;
  }

  async function loadSketchLibraryCatalog(tool, options = {}) {
    let localError;
    try {
      const dirs = await $.getCliConfigDirs();
      if (!dirs.dataDir) throw new Error($.t('sketchLibraryDataDirMissing'));
      let dataDir = dirs.dataDir;
      if ($._isWslEnv && /^[A-Za-z]:[\\/]/.test(dataDir)) {
        dataDir = await new Promise((resolve, reject) => {
          cp.execFile('wslpath', ['-u', dataDir], { timeout: 10000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
        });
      }
      const uri = $.vscode.Uri.file(path.join(dataDir, 'library_index.json'));
      const stat = await $.vscode.workspace.fs.stat(uri);
      const stamp = `${uri.toString()}|${stat.mtime}|${stat.size}`;
      if (!options.forceRefresh && $.cachedLibraryDetailsJson?.localIndexStamp === stamp) return $.cachedLibraryDetailsJson;
      const catalog = await $.sketchTool.libraryCatalogFromFile(uri.fsPath);
      catalog.localIndexStamp = stamp;
      return catalog;
    } catch (error) { localError = error?.message || String(error); }
    const fallback = !options.forceRefresh && $.cachedLibraryDetailsJson?.librarySource === $.sketchTool.DEFAULT_LIBRARIES_SOURCE && Date.now() - $.cachedLibraryDetailsFetchedAt < $.THREE_HOURS_MS
      ? $.cachedLibraryDetailsJson : await $.sketchTool.libraryCatalogFromSource($.sketchTool.DEFAULT_LIBRARIES_SOURCE);
    // Keep the local-source failure visible even when a cached fallback can be used.
    return { ...fallback, localIndexWarning: $.t('sketchLibraryIndexFallback', { msg: localError }) };
  }

  async function buildVersionCheckReport(sketches, metadata) {
    const platformRows = [];
    const libraryRows = [];
    const warnings = Array.isArray(metadata?.warnings) ? [...metadata.warnings] : [];

    const platformMap = metadata?.platforms instanceof Map ? metadata.platforms : new Map();
    const libraryMap = metadata?.libraries instanceof Map ? metadata.libraries : new Map();

    let sketchCount = 0;
    let profileCount = 0;

    for (const entry of Array.isArray(sketches) ? sketches : []) {
      if (!entry || typeof entry.sketchDir !== 'string') continue;
      const sketchDir = entry.sketchDir;
      const uri = entry.uri;
      const folder = entry.folder;
      let sketchLabel = sketchDir;
      try {
        const wsFolder = uri ? ($.vscode.workspace.getWorkspaceFolder(uri) || folder) : folder;
        if (wsFolder && wsFolder.uri && wsFolder.uri.fsPath) {
          let relPath = path.relative(wsFolder.uri.fsPath, sketchDir);
          if (!relPath) relPath = '.';
          relPath = relPath.split(path.sep).join('/');
          sketchLabel = `${wsFolder.name}/${relPath}`;
        }
      } catch (_) { }

      let yamlText = '';
      try {
        yamlText = await $.sketchDocuments.read($.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml')));
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        warnings.push(`${sketchLabel}: ${msg}`);
        continue;
      }

      sketchCount += 1;

      try {
        const checked = await $.sketchTool.report(yamlText, metadata.catalog || { platforms: platformMap, libraries: libraryMap });
        profileCount += checked.parsed.profiles.length;
        for (const row of checked.entries) {
          (row.kind === 'platform' ? platformRows : libraryRows).push({ ...row, sketchDir, sketchLabel });
          if (row.kind === 'platform' && !row.currentVersion) warnings.push(`${sketchLabel} (${row.profile}/${row.platformId}): ${$.t('sketchLocalCoreProtected')}`);
        }
        for (const profile of checked.parsed.profiles) {
          if (!profile.platforms.length) warnings.push(`${sketchLabel} (${profile.name}): ${$.t('sketchNoPlatform')}`);
        }
      } catch (error) {
        warnings.push(`${sketchLabel}: ${sketchErrorMessage(error)}`);
      }
    }

    const cmp = (a, b) => {
      const sa = (a || '').toString();
      const sb = (b || '').toString();
      return sa.localeCompare(sb, undefined, { sensitivity: 'base' });
    };

    platformRows.sort((a, b) => {
      let d = cmp(a.sketchLabel || a.sketchDir || '', b.sketchLabel || b.sketchDir || '');
      if (d !== 0) return d;
      d = cmp(a.profile || '', b.profile || '');
      if (d !== 0) return d;
      d = cmp(a.platformId || '', b.platformId || '');
      if (d !== 0) return d;
      return cmp(a.currentVersion || '', b.currentVersion || '');
    });

    libraryRows.sort((a, b) => {
      let d = cmp(a.sketchLabel || a.sketchDir || '', b.sketchLabel || b.sketchDir || '');
      if (d !== 0) return d;
      d = cmp(a.profile || '', b.profile || '');
      if (d !== 0) return d;
      d = cmp(a.libraryName || '', b.libraryName || '');
      if (d !== 0) return d;
      return cmp(a.currentVersion || '', b.currentVersion || '');
    });

    const totalPlatforms = platformRows.length;
    const totalLibraries = libraryRows.length;
    const totals = {
      sketches: sketchCount,
      profiles: profileCount,
      platformTotal: totalPlatforms,
      platformOutdated: platformRows.filter(r => r.status === 'outdated').length,
      platformIndexUrlOutdated: platformRows.filter(r => r.indexUrlStatus === 'outdated').length,
      platformMissing: platformRows.filter(r => r.status === 'missing').length,
      platformUnknown: platformRows.filter(r => r.status === 'unknown').length,
      platformAhead: platformRows.filter(r => r.status === 'ahead').length,
      libraryTotal: totalLibraries,
      libraryOutdated: libraryRows.filter(r => r.status === 'outdated').length,
      libraryMissing: libraryRows.filter(r => r.status === 'missing').length,
      libraryUnknown: libraryRows.filter(r => r.status === 'unknown').length,
      libraryAhead: libraryRows.filter(r => r.status === 'ahead').length
    };

    return {
      generatedAt: new Date().toISOString(),
      totals,
      platforms: platformRows,
      libraries: libraryRows,
      warnings,
      metadataSources: {
        boards: metadata?.boardsUrl || '',
        libraries: metadata?.librariesUrl || ''
      }
    };
  }

  function sketchErrorMessage(error) {
    if (error?.code === 'CONFLICT') return $.t('sketchEditConflict');
    if (error?.code === 'PROTECTED_CORE') return $.t('sketchLocalCoreProtected');
    return error?.message || String(error);
  }

  async function applySelectedVersionUpdates(entries, kind, metadata) {
    const result = { applied: 0, errors: [] };
    const grouped = new Map();
    for (const row of Array.isArray(entries) ? entries : []) {
      if (!row?.sketchDir || !row.profile || !(row.platformId || row.libraryName)) continue;
      const key = path.normalize(row.sketchDir);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    }
    for (const [sketchDir, rows] of grouped) {
      try {
        const uri = $.vscode.Uri.file(path.join(sketchDir, 'sketch.yaml'));
        const text = await $.sketchDocuments.read(uri);
        const updated = await $.sketchTool.updateSelected(text, rows, kind, metadata.catalog);
        await $.sketchDocuments.write(uri, text, updated.content);
        result.applied += updated.applied;
      } catch (error) { result.errors.push(`${sketchDir}: ${sketchErrorMessage(error)}`); }
    }
    return result;
  }

  async function applyPlatformVersionUpdates(entries, metadata) {
    return applySelectedVersionUpdates(entries, 'platform', metadata);
  }

  async function applyLibraryVersionUpdates(entries, metadata) {
    return applySelectedVersionUpdates(entries, 'library', metadata);
  }

  return {
    commandVersionCheck,
    commandOpenSketchYamlHelper,
    buildVersionCheckStrings,
    loadSketchLibraryCatalog,
    buildVersionCheckReport,
    sketchErrorMessage,
    applySelectedVersionUpdates,
    applyPlatformVersionUpdates,
    applyLibraryVersionUpdates
  };
};
