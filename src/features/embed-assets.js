'use strict';
// Embed Assets: generate headers from assets/ with embed-asset-tool and report diagnostics.
const path = require('path');

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: pickInoFromWorkspace, reportAssetsEmbedDiagnostics, showError, t
 * values: embedAssetToolPromise, vscode
 */
module.exports = function createEmbedAssets($) {
  /** Load the ESM asset package once from this CommonJS extension. */
  function getEmbedAssetTool() {
    if (!$.embedAssetToolPromise) $.embedAssetToolPromise = import('embed-asset-tool');
    return $.embedAssetToolPromise;
  }

  async function commandEmbedAssets() {
    const ino = await $.pickInoFromWorkspace();
    if (!ino) return;
    await embedAssetsForSketch(path.dirname(ino), { silent: false, createDirIfMissing: true });
  }

  async function embedAssetsForSketch(sketchDir, options = {}) {
    const { silent = false, createDirIfMissing = false } = options || {};
    try {
      const { embedSketchAssets } = await getEmbedAssetTool();
      const results = await embedSketchAssets(sketchDir, { createDirIfMissing });
      if (!results.length) {
        await $.reportAssetsEmbedDiagnostics(sketchDir);
        return;
      }
      for (const result of results) {
        if (!silent) {
          if (result.status === 'noAssets') {
            $.vscode.window.showWarningMessage($.t('embedAssetsNoAssets', {
              assets: result.assetsPath,
              header: result.headerPath
            }));
          } else {
            $.vscode.window.showInformationMessage($.t('embedAssetsDone', {
              count: result.count,
              header: result.headerPath
            }));
          }
        }
      }
      await $.reportAssetsEmbedDiagnostics(sketchDir);
    } catch (error) {
      if (!silent) $.showError(error);
      else throw error;
    }
  }

  return {
    getEmbedAssetTool,
    commandEmbedAssets,
    embedAssetsForSketch
  };
};
