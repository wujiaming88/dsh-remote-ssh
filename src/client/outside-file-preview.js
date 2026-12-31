// A remote file a conversation names outside its workspace: shown read-only over the conversation.
// It never enters the sidebar's workspace tree, search or Git views (those stay behind sessionFiles).
import React from 'react';
import {h, ui, api, formatError} from './shared.js';
import {SyntaxPreview} from './syntax-preview.js';
import {HIGHLIGHT_LIMIT, languageForFile} from './syntax-highlight.js';
import {filePreviewKind} from './file-type-model.js';

function TextBody({path, text, onSvgError}) {
  const kind = filePreviewKind(path), language = languageForFile(path);
  let json = null;
  if (kind === 'json' && text.length <= HIGHLIGHT_LIMIT) {
    try { json = JSON.stringify(JSON.parse(text), null, 2); } catch { json = null; }
  }
  if (kind === 'svg') return h('div', {className: 'rssh-files-image-view'},
    h('img', {className: 'rssh-files-image', src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text), alt: path, onError: onSvgError}));
  if (kind === 'markdown') return h('div', {className: 'rssh-files-markdown'}, h(ui.MarkdownText, {text, labels: {}}));
  if (json !== null) return h(SyntaxPreview, {text: json, language: 'json', label: path});
  if (language !== 'plain' && text.length <= HIGHLIGHT_LIMIT) return h(SyntaxPreview, {text, language, label: path});
  return h('pre', {className: 'rssh-sent-text-preview', 'aria-label': path}, text);
}

/** The bounded read of an absolute path, in a modal over the conversation that names it. */
export function OutsideFilePreview({sessionId, path, line, t, onClose}) {
  const name = path.slice(path.lastIndexOf('/') + 1) || path;
  const [attempt, setAttempt] = React.useState(0);
  const [view, setView] = React.useState({status: 'loading', text: ''});
  const body = React.useRef(null);
  React.useEffect(() => {
    const controller = new AbortController();
    setView({status: 'loading', text: ''});
    const media = filePreviewKind(path) === 'image';
    api(media ? 'sessionFileMedia' : 'sessionFileText', {sessionId, path}, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result?.ok && result.media === true && typeof result.data === 'string' && typeof result.mimeType === 'string' && result.mimeType.startsWith('image/')) setView({status: 'media', text: '', data: result.data, mimeType: result.mimeType});
      else if (result?.ok && typeof result.content === 'string' && result.binary !== true) setView({status: 'ready', text: result.content});
      else if (result?.ok && result.binary === true) setView({status: 'binary', text: ''});
      else if (result?.code === 'file_too_large') setView({status: 'tooLarge', text: ''});
      else if (result?.code === 'not_regular_file') setView({status: 'notRegular', text: ''});
      else setView({status: 'error', text: '', error: formatError(result, t('acp.filePreviewFailed'))});
    });
    return () => controller.abort();
  }, [sessionId, path, attempt, t]);
  React.useEffect(() => {
    if (view.status !== 'ready' || !Number.isSafeInteger(line) || line <= 0) return;
    const target = body.current?.querySelector('[data-line="' + line + '"]');
    if (!target) return;
    target.scrollIntoView?.({block: 'center'});
    target.classList.add('rssh-files-line-target');
    const timer = setTimeout(() => target.classList.remove('rssh-files-line-target'), 1800);
    return () => { clearTimeout(timer); target.classList.remove('rssh-files-line-target'); };
  }, [view.status, line, view.text]);
  return h(ui.Modal, {open: true, className: 'rssh-sent-text-modal rssh-external-file-preview', title: name, closeLabel: t('acp.close'), onClose},
    h('p', {className: 'rssh-external-file-preview-path', title: path}, path),
    h('div', {className: 'rssh-external-file-preview-body', ref: body},
      view.status === 'loading' ? h('p', {className: 'rssh-external-file-preview-status', role: 'status'}, t('acp.filePreviewLoading'))
      : view.status === 'media' ? h('div', {className: 'rssh-files-image-view'},
          h('img', {className: 'rssh-files-image', src: 'data:' + view.mimeType + ';base64,' + view.data, alt: path,
            onError: () => setView({status: 'error', text: '', error: t('acp.filePreviewFailed')})}))
      : view.status === 'binary' ? h('p', {className: 'rssh-external-file-preview-status', role: 'status'}, t('acp.filePreviewBinary'))
      : view.status === 'tooLarge' ? h('p', {className: 'rssh-external-file-preview-status', role: 'status'}, t('acp.filePreviewTooLarge'))
      : view.status === 'notRegular' ? h('p', {className: 'rssh-external-file-preview-status', role: 'status'}, t('acp.filePreviewNotRegular'))
      : view.status === 'error' ? h(React.Fragment, null,
          h('p', {className: 'ra-acp-error rssh-external-file-preview-status', role: 'alert'}, view.error),
          h(ui.Button, {variant: 'outline', onClick: () => setAttempt(value => value + 1)}, t('acp.retryFilePreview')))
      : h(TextBody, {path, text: view.text, onSvgError: () => setView({status: 'error', text: '', error: t('acp.filePreviewFailed')})})));
}
