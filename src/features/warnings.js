'use strict';
// Compile warnings level and verbose toggle (status bar badge and picker).

/**
 * Dependencies from extension.js are injected as `$`:
 * functions: getConfig, t, updateStatusBar
 * values: vscode
 */
module.exports = function createWarnings($) {
  function getWarningsShortCode(level) {
    switch ((level || '').toLowerCase()) {
      case 'workspace':
        return 'all';
      case 'none': return 'none';
      case 'default': return 'default';
      case 'more': return 'more';
      case 'all': return 'all';
      default: return 'none';
    }
  }

  function getWarningsLevelLabel(level) {
    const key = (level || '').toLowerCase();
    if (key === 'workspace') return $.t('warningsLevelWorkspace');
    if (key === 'none') return $.t('warningsLevelNone');
    if (key === 'more') return $.t('warningsLevelMore');
    if (key === 'all') return $.t('warningsLevelAll');
    return $.t('warningsLevelDefault');
  }

  function getVerboseLabel(verbose) {
    return verbose ? $.t('warningsVerboseOn') : $.t('warningsVerboseOff');
  }

  function formatWarningsBadge(level, verbose) {
    const key = (level || '').toLowerCase();
    const base = key === 'workspace' ? 'all*' : getWarningsShortCode(level);
    return verbose ? `${base}+V` : base;
  }

  async function commandConfigureWarnings() {
    const cfg = $.getConfig();
    const currentWarnings = typeof cfg.warnings === 'string' ? cfg.warnings : 'none';
    const currentVerbose = !!cfg.verbose;
    const levels = ['workspace', 'none', 'default', 'more', 'all'];
    /** @type {vscode.QuickPickItem[]} */
    const items = [];
    for (const level of levels) {
      for (const verbose of [false, true]) {
        const levelLabel = getWarningsLevelLabel(level);
        const verboseLabel = getVerboseLabel(verbose);
        const label = verbose
          ? $.t('warningsQuickPickWithVerbose', { level: levelLabel })
          : $.t('warningsQuickPickWithoutVerbose', { level: levelLabel });
        items.push({
          label,
          description: formatWarningsBadge(level, verbose),
          detail: $.t('warningsStatusTooltip', { level: levelLabel, verbose: verboseLabel }),
          picked: level === currentWarnings && verbose === currentVerbose,
          value: { warnings: level, verbose }
        });
      }
    }

    const quickPickItems = items.map(item => ({
      label: item.label,
      description: item.description,
      detail: item.detail,
      picked: item.picked,
      value: item.value
    }));

    const selection = await $.vscode.window.showQuickPick(quickPickItems, {
      placeHolder: $.t('warningsQuickPickPlaceHolder'),
      title: $.t('warningsQuickPickTitle')
    });
    if (!selection || !selection.value) return;

    const { warnings, verbose } = selection.value;
    const config = $.vscode.workspace.getConfiguration();
    const hasWorkspace = !!($.vscode.workspace.workspaceFolders && $.vscode.workspace.workspaceFolders.length > 0);
    try {
      if (hasWorkspace) {
        await config.update('arduino-cli-wrapper.compileWarnings', warnings, $.vscode.ConfigurationTarget.Workspace);
        await config.update('arduino-cli-wrapper.verbose', verbose, $.vscode.ConfigurationTarget.Workspace);
        await config.update('arduino-cli-wrapper.compileWarnings', undefined, $.vscode.ConfigurationTarget.Global);
        await config.update('arduino-cli-wrapper.verbose', undefined, $.vscode.ConfigurationTarget.Global);
      } else {
        await config.update('arduino-cli-wrapper.compileWarnings', warnings, $.vscode.ConfigurationTarget.Global);
        await config.update('arduino-cli-wrapper.verbose', verbose, $.vscode.ConfigurationTarget.Global);
        await config.update('arduino-cli-wrapper.compileWarnings', undefined, $.vscode.ConfigurationTarget.Workspace);
        await config.update('arduino-cli-wrapper.verbose', undefined, $.vscode.ConfigurationTarget.Workspace);
      }
      $.vscode.window.setStatusBarMessage(
        $.t('warningsUpdateApplied', { level: getWarningsLevelLabel(warnings), verbose: getVerboseLabel(verbose) }),
        2000
      );
    } catch (err) {
      $.vscode.window.showErrorMessage($.t('warningsUpdateFailed', { msg: err && err.message ? err.message : String(err) }));
    }
    $.updateStatusBar();
  }

  return {
    getWarningsShortCode,
    getWarningsLevelLabel,
    getVerboseLabel,
    formatWarningsBadge,
    commandConfigureWarnings
  };
};
