// Queue snapshots are authoritative. Preserve their order, occurrence identity,
// literal text and truncation flag; never infer consumption from a click or stream end.
export function queueRows(items = []) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).filter(item => {
    if (!item || typeof item.requestId !== 'string' || !item.requestId || seen.has(item.requestId)) return false;
    seen.add(item.requestId); return true;
  });
}
export function queuePresentation(count, collapsed = true, busy = false) {
  const expanded = !collapsed || !!busy;
  return {visible: count > 0, header: count > 1, expanded, listVisible: count === 1 || expanded};
}
export function queueAttachment(file = {}) {
  if (!file || typeof file !== 'object') file = {};
  const name = typeof file.name === 'string' && file.name ? file.name :
    typeof file.remotePath === 'string' ? file.remotePath.split('/').pop() : '';
  const bytes = file.size ?? file.bytes;
  const size = Number.isFinite(bytes) && bytes >= 0 ?
    bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB` : '';
  // Queue records carry only metadata, never a URL. remotePath, URL, previewUrl
  // and mimeType are not image sources; the view asks sentImageURL for its
  // scoped authorized route instead.
  return {name, size, image: file.type === 'image'};
}


/** Map a failed promote attempt to a concrete, non-destructive explanation. */
export function queueSendNowFailureKey(value) {
  const code = typeof value?.code === 'string' ? value.code : '';
  if (['queue_awaiting_turn', 'promptRequired', 'steering_not_injected', 'queue_not_injected', 'no_active_turn'].includes(code)) return 'acp.queueSendNowNoTurn';
  if (code === 'queue_already_started') return 'acp.queueSendNowAlreadyStarted';
  if (code === 'steering_unknown') return 'acp.queueSendNowUnknown';
  if (code === 'steering_failed') return 'acp.queueSendNowFailed';
  if (code === 'queue_promotion_in_progress') return 'acp.queueSendNowBusy';
  if (code === 'steer_content_unsupported') return 'acp.queueSendNowContentUnsupported';
  // A message that refers to conversations is never injected into the running turn; it stays queued and is sent after the turn.
  if (code === 'reference_not_steered') return 'acp.queueSendNowReference';
  if (code === 'steering_unsupported') return 'acp.queueSendNowUnsupported';
  return 'acp.queueSendNowFailed';
}

// The keys of the sentences that explain why a 「立即发送」 could not be done, and the key of the one sentence that says what became of the
// message for each: the app's own hint for a 「插话发送」 it will not do is one sentence (DSH 0.3.0-rc.1, dsh-client-ui-conversation/src/client/
// queue/QueueDock.tsx:329, 「仅运行中可插话发送」). The one sentence is what is seen — the hover text of the disabled button and the words of
// the failure row — and the full sentence is the failure row's hover text. Any other key (a removal's or an edit's failure) has no shorter form.
const SEND_NOW_SENTENCES = new Set(['acp.queueSendNowUnsupported', 'acp.queueSendNowNoTurn', 'acp.queueSendNowAlreadyStarted', 'acp.queueSendNowUnknown',
  'acp.queueSendNowBusy', 'acp.queueSendNowContentUnsupported', 'acp.queueSendNowReference', 'acp.queueSendNowFailed']);
export function queueSendNowShortKey(key) {
  return SEND_NOW_SENTENCES.has(key) ? key + 'Short' : key;
}
