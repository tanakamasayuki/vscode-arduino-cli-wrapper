'use strict';
// Turn gRPC progress messages into log lines similar to the CLI output.

/**
 * Format a DownloadProgress message.
 * Only start/end produce lines; byte updates are reported through onPercent.
 * @param {object} progress DownloadProgress
 * @param {(pct: number, label: string) => void} [onPercent]
 * @returns {string} '' when nothing should be printed
 */
function formatDownloadProgress(progress, state = {}, onPercent) {
  if (!progress) return '';
  if (progress.start) {
    // Labels already read like "Downloading index: package_index.tar.bz2".
    state.label = progress.start.label || (progress.start.url ? `Downloading ${progress.start.url}` : '');
    return state.label ? `${state.label}...` : '';
  }
  if (progress.update) {
    const total = Number(progress.update.totalSize || 0);
    const done = Number(progress.update.downloaded || 0);
    if (total > 0 && typeof onPercent === 'function') onPercent(Math.floor((done / total) * 100), state.label || '');
    return '';
  }
  if (progress.end) {
    const label = state.label || '';
    state.label = '';
    if (progress.end.success) return label ? `${label}: done` : '';
    return `Download failed${label ? ` (${label})` : ''}: ${progress.end.message || 'unknown error'}`;
  }
  return '';
}

/** Format a TaskProgress message ('' when there is nothing to show). */
function formatTaskProgress(task) {
  if (!task) return '';
  const text = [task.name, task.message].filter(Boolean).join(' ');
  if (!text) return '';
  return task.completed ? `${text} (done)` : text;
}

const INDEX_STATUS_LABELS = {
  STATUS_UPDATED: 'updated',
  STATUS_ALREADY_UP_TO_DATE: 'already up to date',
  STATUS_FAILED: 'FAILED',
  STATUS_SKIPPED: 'skipped'
};

/** Format IndexUpdateReport entries. */
function formatIndexReports(reports) {
  return (Array.isArray(reports) ? reports : [])
    .filter(Boolean)
    .map(r => `${r.indexUrl || '(index)'}: ${INDEX_STATUS_LABELS[r.status] || r.status || 'unknown'}`);
}

/** True when any IndexUpdateReport failed. */
function hasFailedIndex(reports) {
  return (Array.isArray(reports) ? reports : []).some(r => r && r.status === 'STATUS_FAILED');
}

module.exports = { formatDownloadProgress, formatTaskProgress, formatIndexReports, hasFailedIndex };
