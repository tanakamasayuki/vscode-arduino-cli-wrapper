'use strict';
// CodeLens for #include "arduino_secrets.h" (open or create the header).

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: findSecretsIncludeLineFromLines, getDocumentLines, getSecretsHeaderUriFromIno, pathExists, t
 * values: vscode
 */
module.exports = function createSecretsCodeLens($) {
  class ArduinoSecretsCodeLensProvider {
    constructor() {
      this._em = new $.vscode.EventEmitter();
      this.onDidChangeCodeLenses = this._em.event;
    }
    refresh() {
      try { this._em.fire(); } catch { }
    }
    async provideCodeLenses(document) {
      try {
        if (!document || document.isClosed) return [];
        const fileName = document.fileName || (document.uri && document.uri.fsPath) || '';
        if (typeof fileName !== 'string' || !fileName.toLowerCase().endsWith('.ino')) return [];
        const lines = $.getDocumentLines(document);
        if (!lines.length) return [];
        const includeLine = $.findSecretsIncludeLineFromLines(lines);
        if (includeLine < 0) return [];
        const secretsUri = $.getSecretsHeaderUriFromIno(document.uri);
        if (!secretsUri) return [];
        const exists = await $.pathExists(secretsUri);
        const range = new $.vscode.Range(includeLine, 0, includeLine, 0);
        const title = exists ? $.t('secretsLensOpen') : $.t('secretsLensCreate');
        const command = exists ? 'arduino-cli.openSecretsHeader' : 'arduino-cli.createSecretsHeader';
        return [new $.vscode.CodeLens(range, { title, command, arguments: [document.uri] })];
      } catch {
        return [];
      }
    }
  }

  return {
    ArduinoSecretsCodeLensProvider
  };
};
