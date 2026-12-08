// Pure image source model for Markdown image messages. No React or DOM.
// A remote filesystem path (e.g. /tmp/lark-auth-qr.png) is never a browser URL:
// it becomes a scoped output-image request. Plain http(s) stays a remote image;
// every other scheme (file:, javascript:, data:, blob:, mailto:, …) is refused.
import { HTTP_BASE } from '../../lib/protocol.js';
import { isPageAddress } from './attachments-model.js';
import { text, safeHref } from './ui-pure.js';

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Recursively flatten an inline token's children into plain alt text. */
export function markdownImageAlt(token) {
  if (!token || typeof token !== 'object' || !Array.isArray(token.children)) return '';
  let out = '';
  const visit = nodes => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'text' || node.type === 'code') out += text(node.text);
      else if (Array.isArray(node.children)) visit(node.children);
    }
  };
  visit(token.children);
  return out;
}

function safeImageFilename(value) {
  const name=text(value).trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').slice(0,160).replace(/[. ]+$/,'');
  return name&&!/^\.+$/.test(name)?name:'';
}

/** Preserve the original basename without carrying signed URL query data. */
export function outputImageFilename(href,fallback='') {
  const value=text(href).trim(),remote=/^https?:/i.test(value);let path=value;
  // URL query/fragment/percent-encoding rules do not apply to POSIX paths:
  // '?', '#' and '%20' can be literal filename characters.
  try { path=remote?new URL(value).pathname:value; }
  catch { path=''; }
  const basename=path.split('/').pop()||'';let decoded=basename;
  if(remote)try { decoded=decodeURIComponent(basename); } catch { /* Keep the encoded basename. */ }
  return safeImageFilename(decoded)||safeImageFilename(fallback)||'image';
}

/**
 * Classify an image href into {kind:'local'|'remote'|null, src}.
 * - remote: only plain https?: accepted verbatim by safeHref.
 * - local: a non-scheme path (root-relative or relative) resolved through the
 *   scoped output-image route; id + dshSessionId are required, the remaining
 *   request fields are carried verbatim and href is never rewritten.
 * - null: any other scheme, protocol-relative URLs, empty href, or a path with
 *   no usable session request.
 */
export function outputImageSource(request, href) {
  const value = text(href).trim();
  if (!value) return null;
  if (/^https?:/i.test(value)) {
    return safeHref(value) === value ? { kind: 'remote', src: value } : null;
  }
  if (SCHEME.test(value) || value.indexOf('//') === 0) return null;
  if (!request || typeof request !== 'object') return null;
  if (typeof request.id !== 'string' || !request.id || typeof request.dshSessionId !== 'string' || !request.dshSessionId) return null;
  const params = new URLSearchParams({
    id: request.id,
    dshSessionId: request.dshSessionId,
    turnId: request.turnId ?? '',
    generation: request.generation ?? '',
    fromSeq: request.fromSeq ?? '',
    throughSeq: request.throughSeq ?? '',
    sourceSessionId: request.sourceSessionId ?? '',
    href: value,
  });
  return { kind: 'local', src: HTTP_BASE + '/output-image?' + params.toString() };
}

// An image an agent READ, opened from a tool row. Sibling of outputImageSource
// with a different proof: the server locates the recorded tool_call by seq and
// toolCallId and checks the path against that call's own `locations` (see
// proveToolRead in lib/output-images.js). Same refusals as above — no scheme, no
// protocol-relative URL — plus the two this channel narrows: only an image
// extension is a target, and the event identity must be whole.
const TOOL_IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/** Is this path something the tool-image channel will even consider? */
export function toolImageCandidate(href) {
  const value = text(href).trim();
  return !!value && TOOL_IMAGE.test(value) && !SCHEME.test(value) && value.indexOf('//') !== 0 && value.indexOf('..') === -1;
}

/**
 * Classify a read-tool path into {kind:'local', src} or null. `request` carries
 * the proof the row already holds: the ACP Session id, the DSH Session, the
 * event's generation and seq, the toolCallId and the source agent Session.
 */
export function toolImageSource(request, href) {
  if (!toolImageCandidate(href)) return null;
  if (!request || typeof request !== 'object') return null;
  const need = [request.id, request.dshSessionId, request.generation, request.toolCallId, request.sourceSessionId];
  if (need.some(value => typeof value !== 'string' || !value)) return null;
  if (!Number.isSafeInteger(request.seq) || request.seq < 1) return null;
  const params = new URLSearchParams({
    id: request.id,
    dshSessionId: request.dshSessionId,
    generation: request.generation,
    seq: String(request.seq),
    toolCallId: request.toolCallId,
    sourceSessionId: request.sourceSessionId,
    href: text(href).trim(),
  });
  return { kind: 'local', src: HTTP_BASE + '/tool-image?' + params.toString() };
}

const TOOL_IMAGE_FIELDS = ['id', 'dshSessionId', 'generation', 'seq', 'toolCallId', 'sourceSessionId', 'href'];
const TOOL_IMAGE_PATH = HTTP_BASE + '/tool-image';

/**
 * Is this a URL the tool-image channel built? The exact inverse of
 * toolImageSource: one route, its seven fields once each and non-empty, a
 * positive event sequence, an image path. Anything else — another route, an
 * extra field, an external origin — is refused before it reaches an <img>.
 * The proof itself is checked on the server; this only stops other URLs.
 */
export function isToolImageSource(source, origin = globalThis.location?.href) {
  if (typeof source !== 'string' || !source || source.length > 8192) return false;
  try {
    const url = new URL(source, origin);
    // The page's own address, over http(s) or the app's own scheme (an address of the page is one whose scheme and host are the page's).
    if (!isPageAddress(url, origin) || url.username || url.password || url.hash) return false;
    if (url.pathname !== TOOL_IMAGE_PATH) return false;
    const entries = [...url.searchParams.keys()];
    if (entries.length !== TOOL_IMAGE_FIELDS.length) return false;
    if (TOOL_IMAGE_FIELDS.some(key => url.searchParams.getAll(key).length !== 1 || !url.searchParams.get(key))) return false;
    if (!/^[1-9]\d*$/.test(url.searchParams.get('seq'))) return false;
    return toolImageCandidate(url.searchParams.get('href'));
  } catch { return false; }
}
