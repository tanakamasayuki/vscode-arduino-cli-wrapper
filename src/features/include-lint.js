'use strict';
// Include Order Lint: warn when M5GFX headers come before filesystem headers in .ino files.

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: t
 * values: DEFAULT_FS_HEADERS, DEFAULT_M5GFX_HEADERS, vscode
 */
module.exports = function createIncludeLint($) {
  let includeOrderDiagnostics;

  let includeOrderConfig = { m5: new Set(), fs: new Set() };

  function setupIncludeOrderLint(context) {
    includeOrderConfig = loadIncludeOrderConfig();
    includeOrderDiagnostics = $.vscode.languages.createDiagnosticCollection('arduinoCliIncludeOrder');
    context.subscriptions.push(includeOrderDiagnostics);

    const revalidate = (doc) => lintIncludeOrderDocument(doc);

    context.subscriptions.push(
      $.vscode.workspace.onDidOpenTextDocument(revalidate),
      $.vscode.workspace.onDidChangeTextDocument((event) => revalidate(event.document)),
      $.vscode.workspace.onDidCloseTextDocument((doc) => {
        try { if (includeOrderDiagnostics) includeOrderDiagnostics.delete(doc.uri); } catch { }
      }),
      $.vscode.workspace.onDidChangeConfiguration((event) => {
        try {
          if (event.affectsConfiguration('arduino-cli-wrapper.lint.m5gfxIncludes') ||
            event.affectsConfiguration('arduino-cli-wrapper.lint.fsIncludes')) {
            includeOrderConfig = loadIncludeOrderConfig();
            lintAllOpenIncludeOrderTargets();
          }
        } catch { }
      })
    );

    lintAllOpenIncludeOrderTargets();
  }

  function lintAllOpenIncludeOrderTargets() {
    try {
      for (const doc of $.vscode.workspace.textDocuments) {
        lintIncludeOrderDocument(doc);
      }
    } catch { }
  }

  function lintIncludeOrderDocument(document) {
    if (!includeOrderDiagnostics || !document) return;
    const uri = document.uri;
    if (!uri) return;
    const fileName = document.fileName || uri.fsPath || '';
    if (typeof fileName !== 'string' || !fileName.toLowerCase().endsWith('.ino')) {
      includeOrderDiagnostics.delete(uri);
      return;
    }

    let text;
    try { text = document.getText(); } catch { text = ''; }
    if (!text) {
      includeOrderDiagnostics.delete(uri);
      return;
    }

    const lines = text.split(/\r?\n/);
    const diagnostics = [];
    let sawM5 = false;
    let lastM5Name = '';

    for (let i = 0; i < lines.length; i++) {
      const info = extractIncludeInfo(lines[i]);
      if (!info) continue;
      const normalized = normalizeHeaderName(info.baseName);
      if (includeOrderConfig.m5.has(normalized)) {
        sawM5 = true;
        lastM5Name = info.baseName;
        continue;
      }
      if (sawM5 && includeOrderConfig.fs.has(normalized)) {
        const message = $.t('lintFsIncludeAfterM5', { fsHeader: info.baseName, m5Header: lastM5Name });
        const range = new $.vscode.Range(
          new $.vscode.Position(i, info.startColumn),
          new $.vscode.Position(i, lines[i].length)
        );
        const diagnostic = new $.vscode.Diagnostic(range, message, $.vscode.DiagnosticSeverity.Error);
        diagnostic.code = 'M5GfxFsIncludeOrder';
        diagnostics.push(diagnostic);
      }
    }

    if (diagnostics.length > 0) includeOrderDiagnostics.set(uri, diagnostics);
    else includeOrderDiagnostics.delete(uri);
  }

  function loadIncludeOrderConfig() {
    const cfg = $.vscode.workspace.getConfiguration('arduino-cli-wrapper');
    const m5List = parseHeaderList(cfg.get('lint.m5gfxIncludes'), $.DEFAULT_M5GFX_HEADERS);
    const fsList = parseHeaderList(cfg.get('lint.fsIncludes'), $.DEFAULT_FS_HEADERS);
    return {
      m5: new Set(m5List.map((name) => normalizeHeaderName(name))),
      fs: new Set(fsList.map((name) => normalizeHeaderName(name)))
    };
  }

  function parseHeaderList(value, fallback) {
    if (!Array.isArray(value)) return fallback.slice();
    const filtered = [];
    for (const entry of value) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed) filtered.push(trimmed);
      }
    }
    return filtered.length ? filtered : fallback.slice();
  }

  function extractIncludeInfo(line) {
    if (typeof line !== 'string') return undefined;
    const match = line.match(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/);
    if (!match) return undefined;
    const target = match[1].trim();
    if (!target) return undefined;
    const baseName = headerBasename(target);
    const hashIndex = line.indexOf('#');
    const whitespaceIndex = line.search(/\S/);
    const startColumn = hashIndex >= 0 ? hashIndex : (whitespaceIndex >= 0 ? whitespaceIndex : 0);
    return { target, baseName, startColumn };
  }

  function normalizeHeaderName(header) {
    return headerBasename(header).toLowerCase();
  }

  function headerBasename(header) {
    return String(header || '').split(/[\/]/).pop();
  }

  return {
    setupIncludeOrderLint,
    lintAllOpenIncludeOrderTargets,
    lintIncludeOrderDocument,
    loadIncludeOrderConfig,
    parseHeaderList,
    extractIncludeInfo,
    normalizeHeaderName,
    headerBasename
  };
};
