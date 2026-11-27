'use strict';
// sketch.yaml diagnostics: warn when a profile pins a library that its (unpinned)
// platform already provides, so the library would stop following platform updates.
const path = require('path');
const platformLibraries = require('./platform-libraries');

const CACHE_MS = 60000;
const CHANGE_DELAY_MS = 500;

/**
 * Dependencies injected as `$`:
 * functions: t, withDefaultInstance
 * values: vscode
 */
module.exports = function createSketchYamlLint($) {
  let collection = null;
  let cache = { at: 0, map: null };
  const timers = new Map();

  /** Installed platforms and the libraries their release provides (empty when unavailable). */
  async function loadProvidedLibraries() {
    if (cache.map && Date.now() - cache.at < CACHE_MS) return cache.map;
    let map = new Map();
    try {
      const response = await $.withDefaultInstance((client, instance) => client.unary('platformSearch', { instance, searchArgs: '' }));
      map = platformLibraries.providedLibrariesFromPlatformSearch(response);
    } catch (_) {
      // Daemon disabled or unavailable: no diagnostics rather than errors.
    }
    cache = { at: Date.now(), map };
    return map;
  }

  function isSketchYaml(document) {
    return !!document && !!document.uri && path.basename(document.uri.fsPath || '') === 'sketch.yaml';
  }

  async function lintSketchYamlDocument(document) {
    if (!collection || !isSketchYaml(document)) return [];
    const provided = await loadProvidedLibraries();
    const findings = platformLibraries.findShadowedPlatformLibraries(document.getText(), provided);
    const diagnostics = findings.map((f) => {
      const range = new $.vscode.Range(document.positionAt(f.start), document.positionAt(f.end));
      const diagnostic = new $.vscode.Diagnostic(range, $.t('platformLibraryShadowed', {
        library: f.library, platform: f.platform, version: f.platformVersion, profile: f.profile
      }), $.vscode.DiagnosticSeverity.Warning);
      diagnostic.source = 'arduino-cli-wrapper';
      return diagnostic;
    });
    collection.set(document.uri, diagnostics);
    return diagnostics;
  }

  function scheduleLint(document) {
    if (!isSketchYaml(document)) return;
    const key = document.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); lintSketchYamlDocument(document).catch(() => { }); }, CHANGE_DELAY_MS));
  }

  /** Register the diagnostic collection and document listeners. */
  function setupSketchYamlLint(context) {
    const { vscode } = $;
    collection = vscode.languages.createDiagnosticCollection('arduinoCliSketchYaml');
    context.subscriptions.push(collection);
    const lint = (doc) => { lintSketchYamlDocument(doc).catch(() => { }); };
    context.subscriptions.push(
      vscode.workspace.onDidOpenTextDocument(lint),
      vscode.workspace.onDidSaveTextDocument(lint),
      vscode.workspace.onDidChangeTextDocument((event) => scheduleLint(event && event.document)),
      vscode.workspace.onDidCloseTextDocument((doc) => { if (collection && doc && doc.uri) collection.delete(doc.uri); })
    );
    for (const doc of vscode.workspace.textDocuments || []) lint(doc);
  }

  /** Forget cached platform data (e.g. after installing or removing a platform). */
  function invalidatePlatformLibraries() {
    cache = { at: 0, map: null };
  }

  return { setupSketchYamlLint, lintSketchYamlDocument, invalidatePlatformLibraries, loadProvidedLibraries };
};
