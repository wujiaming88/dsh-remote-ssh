import React from 'react';
import {h, ui, useT} from './shared.js';
import {acpBlockLabels} from './presentation.js';
import {MarkdownBody} from './native-body.js';
import {FlowIcon} from './disclosure.js';
import {getPlanPreview, subscribePlanPreviews} from './plan-preview.js';

const NO_REPORTED = new Set();
const NO_FILE = async () => 'unavailable';

function entryDot(entry, running) {
  if (entry.status === 'completed') return 'done';
  if (entry.status === 'in_progress') return running ? 'ongoing' : 'idle';
  return 'idle';
}

function PlanEntries({entries, t, running}) {
  return h('div', {className: 'rssh-plan-preview-items'},
    entries.map((entry, index) => h('div', {key: index, className: 'rssh-plan-preview-entry', 'data-status': entry.status},
      h(ui.StateDot, {state: entryDot(entry, running)}),
      h('span', {className: 'rssh-plan-preview-entry-content'}, entry.content),
      entry.priority === 'high' ? h('span', {className: 'rssh-plan-priority'}, t('plan.highPriority')) : null)));
}

/** Right-sidebar preview of the current plan snapshot, live while the Agent updates it. */
export function PlanPreviewSidebar(props) {
  const t = useT();
  const labels = React.useMemo(() => acpBlockLabels(t), [t]);
  const tabInfo = props.useTabInfo ? props.useTabInfo() : null;
  const key = tabInfo?.tab?.navigation?.params?.previewKey || '';
  const read = React.useCallback(() => getPlanPreview(key), [key]);
  const preview = React.useSyncExternalStore(subscribePlanPreviews, read, read);
  const [fileError, setFileError] = React.useState('');

  if (!preview) return h('div', {className: 'rssh-plan-preview rssh-plan-preview-empty', role: 'status'}, t('plan.previewUnavailable'));
  const title = preview.title || t('plan.title');
  const markdown = preview.planType === 'markdown' || !!preview.content;
  const entries = Array.isArray(preview.entries) ? preview.entries : [];
  const openFile = async () => {
    if (!props.openPlanFile || !preview.path) return;
    setFileError('');
    try {
      if (!await props.openPlanFile(preview.sessionId, preview.path)) setFileError(t('plan.openFileFailed'));
    } catch (error) {
      setFileError(t('plan.openFileFailed'));
    }
  };
  return h('div', {className: 'rssh-plan-preview'},
    h('header', {className: 'rssh-plan-preview-head'},
      h('span', {className: 'rssh-plan-preview-icon', 'aria-hidden': true}, h(FlowIcon, {kind: markdown ? 'file' : 'plan'})),
      h('div', {className: 'rssh-plan-preview-heading'},
        h('h2', {className: 'rssh-plan-preview-title'}, title),
        preview.path ? h('span', {className: 'rssh-plan-preview-path', title: preview.path}, preview.path) : null)),
    preview.removed ? h('p', {className: 'rssh-plan-preview-removed', role: 'status'}, t('plan.previewRemoved')) : null,
    preview.removed ? null : h('div', {className: 'rssh-plan-preview-body'},
      markdown && preview.content
        ? h(MarkdownBody, {text: preview.content, labels: labels.markdown, reported: NO_REPORTED, openFile: NO_FILE, t})
        : entries.length
          ? h(PlanEntries, {entries, t, running: false})
          : h('p', {className: 'rssh-plan-preview-emptyText'}, t('plan.previewUnavailable'))),
    preview.path && !preview.removed && props.openPlanFile ? h('div', {className: 'rssh-plan-preview-actions'},
      h('button', {type: 'button', className: 'rssh-plan-preview-openFile', onClick: openFile}, t('plan.openFile')),
      fileError ? h('span', {className: 'rssh-plan-preview-error', role: 'alert'}, fileError) : null) : null);
}
