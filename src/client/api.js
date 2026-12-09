import {HTTP_BASE} from '../../lib/protocol.js';
// Modern JSON and NDJSON protocol. No React or UI dependencies.
export function formatError(result, fallback = 'Request failed') {
  // An empty text is no text: what a caller offers in its place is shown then.
  return typeof result?.error === 'string' && result.error ? result.error : result?.error?.message || result?.message || fallback;
}

export function responseError(result) {
  return Object.assign(new Error(formatError(result)), { code: result?.code || result?.error?.code || 'request_failed', result });
}

// The one condition an answer must meet to be taken as success; the Host puts `ok: true` on every answer it stands behind.
export const isAccepted = value => value?.ok === true;

export async function api(method, args = {}, signal) {
  try {
    const response = await fetch(`${HTTP_BASE}/api/${method}`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify(args),
    });
    const value = await response.json().catch(()=>null);
    if (!response.ok || !isAccepted(value)) {
      return { ...value?.error, ok: false,
        code: value?.error?.code || `http_${response.status}`,
        // The Host's words. A status alone is named only when the answer was not an accepted one: "HTTP 200" is no reason for a failure.
        error: value?.error?.message || (response.ok ? '' : `HTTP ${response.status}`) };
    }
    return value;
  } catch (error) {
    return { ok: false, code: error.name === 'AbortError' ? 'cancelled' : 'network_error', error: error.message };
  }
}

// Binary uploads never pass through JSON, base64, or the Agent prompt transport.
export async function uploadFileAttachment(sessionId, attachment, signal, request = globalThis.fetch) {
  const query = new URLSearchParams({sessionId, uploadId: attachment.uploadId, name: attachment.name});
  const response = await request(`${HTTP_BASE}/session-attachment-upload?${query}`, {
    method: 'POST', signal, body: attachment.file,
    headers: {'content-type': 'application/octet-stream', 'x-requested-with': 'XMLHttpRequest'},
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.ok !== true) throw responseError({...result,
    code: result?.code || result?.error?.code || `http_${response.status}`});
  const value = result.attachment;
  if (value?.type !== 'remote_file' || value.uploadId !== attachment.uploadId ||
      typeof value.name !== 'string' || !value.name || !/^sha256:[0-9a-f]{64}$/.test(value.version) ||
      value.size !== attachment.size || typeof value.remotePath !== 'string' || !value.remotePath.startsWith('/')) {
    throw Object.assign(new Error('The remote upload was not confirmed. Retry to verify it.'), {code: 'upload_unconfirmed'});
  }
  return {type: 'remote_file', uploadId: value.uploadId, name: value.name, version: value.version,
    size: value.size, remotePath: value.remotePath};
}

// A file moves as itself, in either direction. The browser carries the bytes and counts how far they have got, which is
// all that `onProgress` is told: `{ loaded, total }`, with `total` 0 while the size is not known. Nothing of the file is
// read into this code. A transfer is stopped by aborting `signal`. Resolves with `{ ok, status, response }`; rejects
// with `code: 'cancelled'` when it was stopped, and with `code: 'network_error'` when the connection failed or the
// answer was cut short.
export function transferFile(url, { method = 'GET', body, responseType = 'json', headers = {}, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const failed = (code, message) => reject(Object.assign(new Error(message), { code }));
    signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.open(method, url);
    request.responseType = responseType;
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    const progress = event => onProgress?.({ loaded: event.loaded, total: event.total });
    request.upload.onprogress = progress;
    request.onprogress = progress;
    request.onerror = () => failed('network_error', 'The connection to the Host failed');
    request.onabort = () => failed('cancelled', 'Stopped');
    request.onload = () => resolve({ ok: request.status >= 200 && request.status < 300, status: request.status, response: request.response });
    request.send(body);
  });
}

export async function stream(method, args, signal, onEvent) {
  const response = await fetch(`${HTTP_BASE}/api/${method}`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
    body: JSON.stringify(args),
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('ndjson') || !response.body) {
    let failure;
    try { failure = await response.json(); } catch { failure = { error: `HTTP ${response.status}` }; }
    throw responseError({...failure,code:failure?.code||failure?.error?.code||`http_${response.status}`});
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const dispatch=event=>{
    if(event?.type==='error'&&(!Number.isSafeInteger(event.seq)||event.seq<1))throw responseError(event);
    onEvent(event);
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) dispatch(JSON.parse(line));
      }
      if (buffer.length > 4 * 1024 * 1024) throw new Error('ACP event exceeds the client frame limit');
      if (done) { if (buffer.trim()) dispatch(JSON.parse(buffer)); break; }
    }
  } finally {
    try { await reader.cancel(); } catch {}
    reader.releaseLock();
  }
}
