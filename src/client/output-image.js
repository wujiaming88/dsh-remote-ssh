// Inline Markdown image: a thumbnail button that opens a zoomable ui.Modal.
// Images are never navigation targets; only the explicit toolbar action downloads.
// Escape/backdrop/focus are owned by ui.Modal's dialog; this component adds
// only zoom state, loading, original-image download, and image error/retry.
import React from 'react';
import { h, ui, NativeIcon } from './shared.js';
import { outputImageSource, outputImageFilename } from './output-image-model.js';
import { downloadOriginalImage } from './output-image-download.js';

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.5;

export function OutputImage({ href, alt = '', title, request, t }) {
  // Freeze the proof window at the first complete image token. Later text chunks
  // advance the item's lastSeq, but the original event range still contains this
  // exact reference and must not make the browser fetch the image again.
  const source = React.useMemo(() => outputImageSource(request, href), [href, request?.id, request?.generation]);
  const [open, setOpen] = React.useState(false);
  const [thumbState, setThumbState] = React.useState('loading');
  const [thumbAttempt, setThumbAttempt] = React.useState(0);
  const [previewState, setPreviewState] = React.useState('loading');
  const [previewAttempt, setPreviewAttempt] = React.useState(0);
  const [zoom, setZoom] = React.useState(1);
  const [downloadState, setDownloadState] = React.useState('idle');
  const downloadBusy = React.useRef(false);
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const closeLabel = t('acp.close');
  const unavailable = t('acp.imagePreviewUnavailable');
  const retryLabel = t('acp.retryImagePreview');
  const loadingLabel = t('acp.imagePreviewLoading');

  if (!source) {
    return h('span', { className: 'rssh-output-image-unavailable', title: title || alt }, unavailable);
  }

  const openPreview = () => {
    setZoom(1);
    setPreviewState('loading');
    setPreviewAttempt(value => value + 1);
    setOpen(true);
  };
  const retryThumb = () => {
    setThumbState('loading');
    setThumbAttempt(value => value + 1);
  };
  const retryPreview = () => {
    setPreviewState('loading');
    setPreviewAttempt(value => value + 1);
  };

  const thumb = thumbState === 'error'
    ? h('button', { type: 'button', className: 'rssh-output-image-thumb rssh-output-image-thumb-error',
        title: `${unavailable} · ${retryLabel}`, 'aria-label': `${alt || unavailable} · ${retryLabel}`, onClick: retryThumb },
        h('span', { className: 'rssh-output-image-error-label' }, unavailable),
        h('span', { className: 'rssh-output-image-retry-label' }, retryLabel))
    : h('button', { type: 'button', className: 'rssh-output-image-thumb',
        title: title || alt, 'aria-label': title || alt || unavailable, onClick: openPreview },
        thumbState !== 'ready' ? h('span', { className: 'rssh-output-image-loading', role: 'status' }, loadingLabel) : null,
        h('img', { key: thumbAttempt, className: 'rssh-output-image-thumb-img', src: source.src, alt: alt,
          decoding: 'async', loading: 'lazy', draggable: false,
          onLoad: () => setThumbState('ready'), onError: () => setThumbState('error') }));

  const zoomPercent = `${Math.round(zoom * 100)}%`;
  const filename = outputImageFilename(href, alt || title);
  const downloadLabel = t('acp.downloadImage');
  const downloadFeedback = downloadState === 'loading' ? t('acp.downloadingImage')
    : downloadState === 'error' ? t('acp.downloadImageFailed') : downloadLabel;
  const download = async () => {
    if (downloadBusy.current) return;
    downloadBusy.current = true;
    setDownloadState('loading');
    try {
      await downloadOriginalImage(source, filename);
      if (mounted.current) setDownloadState('idle');
    } catch {
      if (mounted.current) setDownloadState('error');
    } finally {
      downloadBusy.current = false;
    }
  };
  const toolbar = h('div', { className: 'rssh-output-image-toolbar' },
    h('button', { type: 'button', className: 'rssh-output-image-zoom', 'aria-label': t('acp.zoomOut'), title: t('acp.zoomOut'),
      disabled: zoom <= ZOOM_MIN, onClick: () => setZoom(value => Math.max(ZOOM_MIN, value - ZOOM_STEP)) }, '−'),
    h('span', { className: 'rssh-output-image-zoom-value', role: 'status' }, zoomPercent),
    h('button', { type: 'button', className: 'rssh-output-image-zoom', 'aria-label': t('acp.zoomIn'), title: t('acp.zoomIn'),
      disabled: zoom >= ZOOM_MAX, onClick: () => setZoom(value => Math.min(ZOOM_MAX, value + ZOOM_STEP)) }, '+'),
    h('button', { type: 'button', className: 'rssh-output-image-reset', 'aria-label': t('acp.resetZoom'), title: t('acp.resetZoom'),
      disabled: zoom === 1, onClick: () => setZoom(1) }, t('acp.resetZoom')),
    h('button', { type: 'button', className: 'rssh-output-image-download', 'data-state': downloadState,
      disabled: downloadState === 'loading', 'aria-busy': downloadState === 'loading' || undefined,
      onClick: download, 'aria-label': `${downloadFeedback}: ${filename}`, title: `${downloadFeedback}: ${filename}` },
      h(NativeIcon, { name: 'download', size: 14 }),
      h('span', { role: downloadState === 'error' ? 'alert' : downloadState === 'loading' ? 'status' : undefined }, downloadFeedback)));

  const stage = previewState === 'error'
    ? h('button', { type: 'button', className: 'rssh-output-image-stage-error', onClick: retryPreview },
        h('span', { className: 'rssh-output-image-error-label' }, unavailable),
        h('span', { className: 'rssh-output-image-retry-label' }, retryLabel))
    : h('div', { className: 'rssh-output-image-stage', 'data-zoomed': zoom > 1 ? 'true' : undefined },
        h('img', { key: previewAttempt, className: 'rssh-output-image-stage-img', src: source.src, alt: alt,
          style: { transform: `scale(${zoom})`, transformOrigin: zoom > 1 ? '0 0' : '50% 50%' }, decoding: 'async', draggable: false,
          'data-loaded': previewState === 'ready' ? '' : undefined,
          onLoad: () => setPreviewState('ready'), onError: () => setPreviewState('error') }),
        previewState !== 'ready'
          ? h('span', { className: 'rssh-output-image-loading', role: 'status' }, loadingLabel)
          : null);

  const modal = open
    ? h(ui.Modal, { open: true, className: 'rssh-output-image-modal', title: alt || title || filename,
        closeLabel, actions: toolbar, onClose: () => setOpen(false) },
        stage)
    : null;

  return h(React.Fragment, null, thumb, modal);
}
