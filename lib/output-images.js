/** Read-only remote output images for the DSH remote Session plugin.
 *
 * A rendered assistant message may reference a remote file (for example an
 * authorization QR code) with inline Markdown such as `![授权二维码](/tmp/lark-auth-qr.png)`.
 * The browser fetches it through `GET /remote-ssh/v3/output-image?...`; this backend
 * proves that the referenced path appears verbatim in the recorded assistant text,
 * then reads the file read-only over SSH. It never widens the existing files
 * sandbox, never reads Host-local paths, and never starts/resumes/cancels ACP work.
 *
 * The file arrives as its raw bytes, framed like a workspace download (lib/file-stream.js):
 * one line of JSON stating the size, the bytes, one line stating the digest of what was
 * read. Nothing is base64-encoded or wrapped in JSON, and the image is held once, as one
 * Buffer of its own size. Reads of the same image in progress are shared and what was read
 * is remembered for a short while (lib/image-cache.js); which request may see it is still
 * decided per request, before the read and again after it.
 */
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { error, quote } from './ssh.js';
import { parseFrame, streamReader } from './file-stream.js';

export const OUTPUT_IMAGE_LIMIT = 50 * 1024 * 1024;
/** How long an image read may move no byte before it is given up. A read has no total time limit, as a file transfer has none. */
const READ_IDLE_MS = 30000;
/** The most an answer's first or last line may be long before it is not taken for one. */
const FRAME_LIMIT = 64 * 1024;
const MAX_SEQ_SPAN = 8192;

/** Minimal, conservative Markdown image parser (no src/client import). */
const IMAGE_REFERENCE_RE = /!\[([^\]]*)\]\(([^)]*)\)/g;

/**
 * action='read', no workspace-root restriction, but the remote side must still
 * realpath + lstat the file: no symlink (final or intermediate), no directory,
 * a regular file only, and a bounded read. The path is server-side; /tmp here is
 * the remote /tmp, not the Host /tmp.
 *
 * `known` is the version of this file the Host read before, "<size>:<mtime_ns>".
 * When the file still has it, the program says so and sends no byte. Otherwise it
 * sends a line naming the size and the version, then exactly that many raw bytes,
 * then a line naming the digest of what it read; the file is read once, through a
 * handle that follows no link, and must be the same file, unchanged, after the
 * last byte. A refusal before the first line is the answer itself; one after it
 * goes to standard error, where no image byte can be mistaken for it.
 */
const READ_SCRIPT = `import os,sys,json,stat,hashlib
act,path,limit,known=sys.argv[1:]; limit=int(limit); path=os.path.abspath(os.path.expanduser(path))
out=sys.stdout.buffer; started=False
try:
 canonical=os.path.realpath(path)
 s=os.lstat(path)
 kind='symlink' if stat.S_ISLNK(s.st_mode) else 'directory' if stat.S_ISDIR(s.st_mode) else 'file' if stat.S_ISREG(s.st_mode) else 'other'
 if act!='read': raise ValueError('unsupported_operation')
 if kind!='file': raise ValueError('not_regular_file')
 if canonical!=path: raise ValueError('path_through_symlink')
 if s.st_size>limit: raise ValueError('file_too_large')
 if known!='-' and str(s.st_size)+':'+str(s.st_mtime_ns)==known:
  out.write(json.dumps({'ok':True,'unchanged':True}).encode()+b'\\n'); out.flush()
 else:
  with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as f:
   before=os.fstat(f.fileno())
   if not stat.S_ISREG(before.st_mode): raise ValueError('not_regular_file')
   if before.st_size>limit: raise ValueError('file_too_large')
   version=str(before.st_size)+':'+str(before.st_mtime_ns)
   out.write(json.dumps({'ok':True,'size':before.st_size,'version':version}).encode()+b'\\n'); out.flush(); started=True
   h=hashlib.sha256(); sent=0
   while sent<before.st_size:
    chunk=f.read(min(1048576,before.st_size-sent))
    if not chunk: raise ValueError('file_changed')
    h.update(chunk); out.write(chunk); sent+=len(chunk)
   after=os.fstat(f.fileno())
  if (before.st_ino,before.st_size,before.st_mtime_ns)!=(after.st_ino,after.st_size,after.st_mtime_ns): raise ValueError('file_changed')
  out.write(json.dumps({'ok':True,'version':version,'digest':'sha256:'+h.hexdigest()}).encode()+b'\\n'); out.flush()
except Exception as e:
 (sys.stderr if started else sys.stdout).write(json.dumps({'ok':False,'code':str(e) if isinstance(e,ValueError) else 'image_io_error','error':str(e)})+'\\n'); sys.exit(1)
`;

function eventOrigin(event) {
  return [event.sessionId, event.turnId, event.messageId, event.parentToolCallId].map(value => value || '').join('|');
}

function imageMimeType(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6) {
    const head = bytes.subarray(0, 6).toString('latin1');
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

function validateArgs(args) {
  if (!args || typeof args !== 'object') throw error('invalid_image_request', 'Output image request arguments are required');
  if (typeof args.id !== 'string' || !args.id) throw error('invalid_image_request', 'An ACP Session id is required');
  if (typeof args.dshSessionId !== 'string' || !args.dshSessionId) throw error('invalid_image_request', 'A DSH Session identity is required');
  if (typeof args.turnId !== 'string' || !args.turnId || args.turnId.length > 1024) throw error('invalid_image_request', 'A bounded turn identity is required');
  if (typeof args.generation !== 'string' || !args.generation) throw error('invalid_image_request', 'An ACP event generation is required');
  if (!Number.isSafeInteger(args.fromSeq) || !Number.isSafeInteger(args.throughSeq)
      || args.fromSeq < 1 || args.fromSeq > args.throughSeq || args.throughSeq - args.fromSeq >= MAX_SEQ_SPAN) throw error('invalid_image_request', 'fromSeq and throughSeq must satisfy 1 <= fromSeq <= throughSeq and span fewer than 8192 events');
  if (typeof args.sourceSessionId !== 'string' || !args.sourceSessionId) throw error('invalid_image_request', 'The source ACP Session identity is required');
  if (typeof args.href !== 'string' || !args.href || args.href.length > 4096 || /[\0\r\n]/.test(args.href)) throw error('invalid_image_request', 'A bounded image reference path is required');
}

function parseImageDestination(raw) {
  const value = String(raw).trim();
  if (!value) return null;
  if (value.startsWith('<')) {
    const end = value.indexOf('>');
    return end === -1 ? null : value.slice(1, end);
  }
  const found = /^([^\s"'()]+)/.exec(value);
  return found ? found[1] : null;
}

/** Return every `![alt](href)` reference in the text, with href angle brackets stripped. */
function parseImageReferences(text) {
  const refs = [];
  IMAGE_REFERENCE_RE.lastIndex = 0;
  let match;
  while ((match = IMAGE_REFERENCE_RE.exec(text)) !== null) {
    if (match.index > 0 && text[match.index - 1] === '\\') continue; // escaped \![...]
    const href = parseImageDestination(match[2]);
    if (href != null) refs.push({ alt: match[1], href });
  }
  return refs;
}

function resolveRemotePath(resolved, href) {
  if (href.split('/').includes('..') || href.includes('://') || href.startsWith('-')) throw error('invalid_image_href', 'The image path must not traverse, reference a URL, or begin with a dash');
  if (href.startsWith('/')) return href;                       // absolute remote path (/tmp/... is server-side)
  if (href === '~' || href.startsWith('~/')) return href;      // ~ / ~/... home expansion on the remote
  if (href.startsWith('~')) throw error('invalid_image_href', 'Only ~ and ~/ home paths are supported');
  const root = resolved?.canonicalRemotePath || resolved?.workspace?.remotePath;
  if (typeof root !== 'string' || !root || /[\0\r\n]/.test(root)) throw error('invalid_image_href', 'The remote workspace root is unavailable');
  return posix.join(root, href);                               // relative to the captured remote root
}

async function readEventsInRange(runtime, args) {
  const { id, generation, fromSeq, throughSeq } = args;
  const total = throughSeq - fromSeq + 1;
  const bySeq = new Map();
  // Read the range BACKWARDS from its end. `beforeSeq` makes each call a bounded tail page: the
  // runtime only reads the journal blocks that hold [fromSeq, beforeSeq). A forward page (sinceSeq,
  // no beforeSeq) parses the WHOLE journal on every call and reports `hasMore` while ANY later
  // event exists, so the old forward loop walked every event after the reply one page at a time
  // (12 full scans, ~25 s of synchronous CPU on a 3000-block journal per image; a reply's two
  // images therefore left the page blank for ~50 s).
  let beforeSeq = throughSeq + 1;
  for (let guard = 0; guard < 64 && bySeq.size < total; guard++) {
    const page = await runtime.events(id, { generation, seq: fromSeq - 1 }, { limit: total, beforeSeq });
    if (page.reset) throw error('generation_mismatch', 'The ACP event generation changed while reading the output image reference');
    const list = Array.isArray(page.events) ? page.events : [];
    let earliest = null;
    for (const event of list) {
      if (!event || !Number.isSafeInteger(event.seq)) continue;
      if (event.seq < fromSeq || event.seq > throughSeq) continue;
      if (!bySeq.has(event.seq)) bySeq.set(event.seq, event);
      if (earliest === null || event.seq < earliest) earliest = event.seq;
    }
    // A runtime that honors `beforeSeq` returns the whole window at once (limit === its size). A
    // shorter page ends the next read at its earliest event; a runtime that ignores `beforeSeq`
    // repeats itself, where the loop stops instead of walking out of the window.
    if (earliest === null || earliest <= fromSeq || earliest >= beforeSeq) break;
    beforeSeq = earliest;
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Concatenate contiguous text chunks honoring append:false (full replacement) resets. */
function reconstructText(events) {
  let text = '';
  let lastOrigin = null;
  for (const event of events) {
    const origin = eventOrigin(event);
    const chunk = String(event.text || '');
    text = (lastOrigin === origin && event.append !== false) ? text + chunk : chunk;
    lastOrigin = origin;
  }
  return text;
}

function bindingSignature(resolved) {
  return [resolved?.workspace?.profileId, resolved?.binding?.id ?? null, resolved?.canonicalRemotePath ?? null, resolved?.workspace?.remotePath ?? null].join('\u0000');
}

/** The remote program's own words when it said any after its first line, on standard error; the connection's reason otherwise. */
function refused(result, code, message) {
  try { const said = JSON.parse(String(result.stderr || '').trim().split('\n').at(-1)); if (said?.ok === false) return error(said.code, said.error); } catch {}
  return error(result.code || code, result.error || message);
}

/** The file's raw bytes, as one Buffer of the size the remote program stated, with the version and digest it stated; or that the file is still `known`. */
async function runRemoteRead(ssh, profile, remotePath, { signal, acquire, known }) {
  const command = "command -v python3 >/dev/null 2>&1 || { printf '%s\\n' " + quote(JSON.stringify({ ok: false, code: 'remote_python_missing', error: 'Remote Python 3 is required to read output images' })) + "; exit 127; }; python3 -c " + quote(READ_SCRIPT) + ' ' + ['read', remotePath, String(OUTPUT_IMAGE_LIMIT), known || '-'].map(quote).join(' ');
  // A request that is already over asks for no turn; an image is bulk traffic and waits for its turn when a scheduler is wired in (index.js), starting at once without one.
  if (signal?.aborted) throw error('ssh_cancelled', 'Image read cancelled');
  const permit = await acquire?.(profile, { signal });
  const release = () => { if (typeof permit === 'function') permit(); else permit?.release(); };
  let stream = null;
  try {
    stream = await ssh.open(profile, command, { signal, idleMs: READ_IDLE_MS });
    const input = streamReader(stream.stdout);
    let header;
    try { header = parseFrame(await input.line(FRAME_LIMIT)); }
    catch (parseError) {
      // A program that printed nothing readable may have said why by its exit: the connection's code names it, the parse says what was wrong with the answer.
      const ended = await stream.done.catch(() => ({ ok: false }));
      if (!ended.ok) throw error(ended.code || parseError.code, parseError.message);
      throw parseError;
    }
    if (!header.ok) throw error(header.code, header.error);
    const unchanged = header.unchanged === true;
    if (!unchanged && (!(Number.isSafeInteger(header.size) && header.size >= 0 && header.size <= OUTPUT_IMAGE_LIMIT) || typeof header.version !== 'string' || !header.version)) throw error('remote_protocol_error', 'Remote command did not return a valid bounded image header');
    const data = unchanged ? null : await input.buffer(header.size);
    const trailerLine = unchanged ? null : await input.line(FRAME_LIMIT);
    const result = await stream.done;
    // A connection that broke before the end leaves the image short; what the remote program refused after its first line is on standard error.
    if (!result.ok) throw refused(result, 'image_interrupted', 'The image ended before the whole file had arrived');
    if (unchanged) return { unchanged: true };
    if (!trailerLine) throw error('image_interrupted', 'The image ended before the whole file had arrived');
    const trailer = parseFrame(trailerLine);
    if (data.length !== header.size) throw error('image_interrupted', 'The image ended before the whole file had arrived');
    if (trailer.version !== header.version || trailer.digest !== 'sha256:' + createHash('sha256').update(data).digest('hex')) throw error('transfer_mismatch', 'The image did not arrive intact: what the Host read is not what the remote host said it sent; it was not passed on');
    return { data, size: header.size, version: header.version };
  } finally { stream?.cancel(); release(); }
}

const sessionOf = args => [args.dshSessionId, args.id, args.sourceSessionId].join('|');
/** Every part of what an image was proven by; the cache shares bytes only under exactly these. */
function cacheKey({ args, profile, resolved, remotePath, turn, proof }) {
  return { profile: [profile.id, profile.user, profile.host, profile.port ?? 22].join('|'), binding: bindingSignature(resolved),
    session: sessionOf(args), generation: args.generation, turn, proof, path: remotePath };
}

/** The image at `key.path`, read through `acquire` when one is given and shared through `cache` when one is given; `signal` is this request's own. */
async function readImage({ ssh, cache, acquire, profile }, key, signal) {
  const loader = async ({ known, signal: shared }) => {
    const read = await runRemoteRead(ssh, profile, key.path, { signal: shared, acquire, known });
    if (read.unchanged) return { unchanged: true };
    const mimeType = imageMimeType(read.data);
    if (!mimeType) throw error('unsupported_image_type', 'Only PNG, JPEG, GIF and WebP images are supported');
    return { value: { data: read.data, mimeType, name: posix.basename(key.path) }, version: read.version, bytes: read.data.length };
  };
  if (cache) return cache.load(key, { loader, signal });
  // Without a cache nothing was read before, so a program that calls the file unchanged is not making sense.
  const read = await loader({ signal });
  if (read.unchanged) throw error('remote_protocol_error', 'The remote file was asked about no version and said it was unchanged');
  return read.value;
}

/** What every image of a kind is read through, and what may be forgotten when what it was read under no longer holds. */
function imageStore({ ssh, cache, acquire }) {
  /** Nothing read under a Session whose binding or source Session changed while an image was read is kept for that Session or binding. */
  function forget(field, value) { return cache?.invalidate(key => key[field] === value) ?? 0; }
  return { ssh, cache, acquire, forget, forgetSession: args => forget('session', sessionOf(args)) };
}

export function createOutputImages({ record, runtime, configuration, ssh, cache, acquire }) {
  const store = imageStore({ ssh, cache, acquire });
  async function read(args, signal) {
    validateArgs(args);
    const found = await record(args);
    if (!found?.state || found.state.sessionId !== args.sourceSessionId) throw error('source_session_mismatch', 'The image reference does not belong to this ACP Session');

    const events = await readEventsInRange(runtime, args);
    const textEvents = events.filter(event => event.type === 'text' && event.sessionId === args.sourceSessionId && event.turnId === args.turnId);
    const total = args.throughSeq - args.fromSeq + 1;
    if (textEvents.length !== total) throw error('event_gap', 'Assistant text events are not contiguous across the requested sequence range');
    for (let i = 0; i < textEvents.length; i++) {
      if (textEvents[i].seq !== args.fromSeq + i) throw error('event_gap', 'Assistant text events are not contiguous across the requested sequence range');
    }
    const text = reconstructText(textEvents);
    const matches = parseImageReferences(text).filter(ref => ref.href === args.href);
    if (matches.length !== 1) throw error('image_reference_mismatch', 'The requested remote path is not proven by a unique assistant image reference');

    const remotePath = resolveRemotePath(found.resolved, args.href);
    const profile = configuration.profile(found.resolved.workspace.profileId);
    const key = cacheKey({ args, profile, resolved: found.resolved, remotePath, turn: args.turnId, proof: args.fromSeq + '-' + args.throughSeq + ':' + args.href });
    const image = await readImage({ ...store, profile }, key, signal);

    const after = await record(args);
    if (after?.state?.sessionId !== args.sourceSessionId) { store.forget('session', key.session); throw error('source_session_mismatch', 'The source ACP Session changed while reading the output image'); }
    if (bindingSignature(found.resolved) !== bindingSignature(after.resolved)) { store.forget('binding', key.binding); throw error('binding_mismatch', 'The remote Session binding changed while reading the output image'); }
    return image;
  }
  return { read, forgetSession: store.forgetSession };
}

/** GET handler fully aligned with lib/message-attachments.js messageImageHandler. */
export function outputImageHandler({ authorize, images }) {
  return async (req, res) => {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    req.on('aborted', cancel);
    try {
      if (req.method !== 'GET') throw Object.assign(error('method_not_allowed', 'GET required'), { status: 405 });
      const url = new URL(req.url, 'http://dsh.invalid');
      const rawFrom = url.searchParams.get('fromSeq');
      const rawThrough = url.searchParams.get('throughSeq');
      const args = {
        id: url.searchParams.get('id'),
        dshSessionId: url.searchParams.get('dshSessionId'),
        turnId: url.searchParams.get('turnId'),
        generation: url.searchParams.get('generation'),
        fromSeq: /^(0|[1-9]\d*)$/.test(rawFrom || '') ? Number(rawFrom) : NaN,
        throughSeq: /^(0|[1-9]\d*)$/.test(rawThrough || '') ? Number(rawThrough) : NaN,
        sourceSessionId: url.searchParams.get('sourceSessionId'),
        href: url.searchParams.get('href'),
      };
      const permitted = authorize(req, 'outputImage', args);
      const result = await images.read(args, abort.signal);
      // Access revoked while the image was read: nothing of this Session's stays remembered.
      if (!permitted()) { images.forgetSession?.(args); throw Object.assign(error('remote_access_denied', 'Session access was revoked'), { status: 403 }); }
      // The image is the one Buffer it was read into; it is handed to the response as it is.
      res.writeHead(200, { 'content-type': result.mimeType, 'content-length': result.data.byteLength, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': "inline; filename*=UTF-8''" + encodeURIComponent(result.name) });
      res.end(result.data);
    } catch (e) {
      if (!res.headersSent) res.writeHead(e.status || 404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify({ ok: false, error: { code: e.code || 'output_image_unavailable', message: 'Output image is unavailable' } }));
    } finally { req.removeListener('aborted', cancel); }
  };
}

/* ------------------------------------------------------------------ *
 * Images an agent READ, reached from a tool row
 *
 * The channel above proves a path from assistant TEXT: the agent wrote it
 * as an image. A tool row is a different claim — the agent opened the file
 * with a read tool — so it needs a different proof, of the same strictness.
 *
 * The proof is the recorded tool_call event that opened the call, plus later
 * tool_call_update events of that same call (same session, generation and
 * toolCallId): Claude Code reports a Read with `locations: []` on the
 * tool_call and puts the path in a following update. The request names the
 * opening event by seq and toolCallId; those ids only LOCATE the event and
 * prove nothing on their own (a caller can send any string). What is trusted
 * is the journal: the opening event must exist at that seq in this ACP
 * Session, carry the claimed generation, declare kind "read", and the path
 * must be listed verbatim in its `locations` or in those of a later update of
 * this call before the call ends. `rawInput` is never consulted: it is a
 * bounded summary and this codebase already rules that raw-input paths "do
 * not establish link targets".
 *
 * Everything else is inherited unchanged from the output-image channel: the
 * same remote READ_SCRIPT (realpath, lstat, no symlink, regular file, bounded),
 * the same 50 MiB limit, the same four image types, authorize-then-recheck.
 * ------------------------------------------------------------------ */

const IMAGE_SUFFIX = /\.(png|jpe?g|gif|webp)$/i;
const TOOL_UPDATE_PAGE_LIMIT = 256;
const TOOL_UPDATE_MAX_PAGES = 16;

/** Validate the request shape. Throws before any journal or SSH access. */
function validateToolImageArgs(args) {
  if (!args || typeof args !== 'object') throw error('invalid_image_request', 'Tool image request arguments are required');
  if (typeof args.id !== 'string' || !args.id) throw error('invalid_image_request', 'An ACP Session id is required');
  if (typeof args.dshSessionId !== 'string' || !args.dshSessionId) throw error('invalid_image_request', 'A DSH Session identity is required');
  if (typeof args.generation !== 'string' || !args.generation) throw error('invalid_image_request', 'An ACP event generation is required');
  if (!Number.isSafeInteger(args.seq) || args.seq < 1) throw error('invalid_image_request', 'A positive event sequence is required');
  if (typeof args.toolCallId !== 'string' || !args.toolCallId || args.toolCallId.length > 1024) throw error('invalid_image_request', 'A bounded tool call identity is required');
  if (typeof args.sourceSessionId !== 'string' || !args.sourceSessionId) throw error('invalid_image_request', 'The source ACP Session identity is required');
  if (typeof args.href !== 'string' || !args.href || args.href.length > 4096 || /[\0\r\n]/.test(args.href)) throw error('invalid_image_request', 'A bounded image path is required');
  if (!IMAGE_SUFFIX.test(args.href)) throw error('unsupported_image_type', 'Only PNG, JPEG, GIF and WebP images can be opened from a tool row');
}

/** The single opening tool_call recorded at args.seq, verified. */
function recordedToolRead(events, args) {
  const at = events.filter(event => event && event.seq === args.seq);
  if (!at.length) throw error('event_gap', 'No event is recorded at the requested sequence');
  const calls = at.filter(event => event.type === 'tool_call');
  if (calls.length !== 1) throw error('event_gap', 'The requested sequence is not a single tool call');
  const call = calls[0];
  if (call.generation !== args.generation) throw error('generation_mismatch', 'The tool call belongs to another event generation');
  if (call.sessionId !== args.sourceSessionId) throw error('source_session_mismatch', 'The tool call does not belong to the source ACP Session');
  if (call.toolCallId !== args.toolCallId) throw error('tool_call_mismatch', 'The tool call at this sequence has another identity');
  if (call.kind !== 'read') throw error('not_a_read', 'Only files an agent read can be opened from a tool row');
  return call;
}

/** A later update of THIS call: same toolCallId, session and generation, after the opening. */
function toolReadUpdate(event, call) {
  return !!event && event.type === 'tool_call_update' && Number.isSafeInteger(event.seq) && event.seq > call.seq
    && event.toolCallId === call.toolCallId && event.sessionId === call.sessionId && event.generation === call.generation;
}

function listsRequestedPath(event, href) {
  return Array.isArray(event.locations) && event.locations.some(location => location && location.path === href);
}

function toolReadEnds(event) {
  return event.status === 'completed' || event.status === 'failed';
}

/**
 * Whether this call lists `href`: on the opening event, or on a later update
 * of it before this call's own terminal update. Another call's locations, a
 * path outside the requested one, or anything after the end do not count.
 */
function toolReadLists(call, updates, href) {
  if (listsRequestedPath(call, href)) return true;
  if (toolReadEnds(call)) return false;
  for (const event of updates) {
    if (listsRequestedPath(event, href)) return true;
    if (toolReadEnds(event)) return false;
  }
  return false;
}

/**
 * Pure proof. Given the opening call's events and the updates read after it,
 * return the remote path to read, or throw a coded error. No I/O: everything
 * here is testable.
 */
export function proveToolRead(events, args) {
  const call = recordedToolRead(events, args);
  const updates = events.filter(event => toolReadUpdate(event, call)).sort((a, b) => a.seq - b.seq);
  if (!toolReadLists(call, updates, args.href)) {
    throw error('location_mismatch', 'The requested path is not among the files this tool call read');
  }
  if (hrefTraverses(args.href)) throw error('invalid_image_href', 'The image path must not traverse, reference a URL, or begin with a dash');
  return args.href;
}

function hrefTraverses(href) {
  return href.split('/').includes('..') || href.includes('://') || href.startsWith('-');
}

export function createToolImages({ record, runtime, configuration, ssh, cache, acquire }) {
  const store = imageStore({ ssh, cache, acquire });
  async function read(args, signal) {
    validateToolImageArgs(args);
    const found = await record(args);
    if (!found?.state || found.state.sessionId !== args.sourceSessionId) throw error('source_session_mismatch', 'The tool call does not belong to this ACP Session');

    // Both reads are bounded tail pages (`beforeSeq`): a forward page parses the WHOLE journal per
    // call, so the opening's one event and each 256-event update window would cost ~2 s apiece.
    const page = await runtime.events(args.id, { generation: args.generation, seq: args.seq - 1 }, { limit: 1, beforeSeq: args.seq + 1 });
    if (page.reset) throw error('generation_mismatch', 'The ACP event generation changed while reading the tool image');
    const opening = Array.isArray(page.events) ? page.events : [];
    const call = recordedToolRead(opening, args);
    // The opening frame may already list the path (the adapters that report it
    // there), else read the call's later updates forward, bounded: parallel
    // calls interleave, so only THIS call's terminal update ends the scan.
    const updates = [];
    if (!listsRequestedPath(call, args.href) && !toolReadEnds(call)) {
      let cursor = { generation: args.generation, seq: args.seq };
      for (let pages = 0; pages < TOOL_UPDATE_MAX_PAGES; pages++) {
        // The same 256 events after the cursor the old forward page held, as a tail window ending
        // just past them; an exhausted window returns no event and the no-progress test ends the scan.
        const next = await runtime.events(args.id, cursor, { limit: TOOL_UPDATE_PAGE_LIMIT, beforeSeq: cursor.seq + TOOL_UPDATE_PAGE_LIMIT + 1 });
        if (next.reset) throw error('generation_mismatch', 'The ACP event generation changed while reading the tool image');
        const list = Array.isArray(next.events) ? next.events : [];
        for (const event of list) if (toolReadUpdate(event, call)) updates.push(event);
        if (toolReadLists(call, updates, args.href) || updates.some(toolReadEnds)) break;
        const lastSeq = list.length ? list[list.length - 1]?.seq : null;
        const nextSeq = Number.isSafeInteger(lastSeq) ? lastSeq : next.cursor?.seq;
        if (!Number.isSafeInteger(nextSeq) || nextSeq <= cursor.seq) break;
        cursor = { generation: next.cursor?.generation || args.generation, seq: nextSeq };
      }
    }
    const remotePath = proveToolRead([...opening, ...updates], args);

    const profile = configuration.profile(found.resolved.workspace.profileId);
    // A tool call is placed by its opening event and its own identity, within its Session and generation: that is its turn here.
    const key = cacheKey({ args, profile, resolved: found.resolved, remotePath, turn: 'toolCall:' + args.toolCallId + '@' + args.seq, proof: args.seq + ':' + args.toolCallId + ':' + args.href });
    const image = await readImage({ ...store, profile }, key, signal);

    const after = await record(args);
    if (after?.state?.sessionId !== args.sourceSessionId) { store.forget('session', key.session); throw error('source_session_mismatch', 'The source ACP Session changed while reading the image'); }
    if (bindingSignature(found.resolved) !== bindingSignature(after.resolved)) { store.forget('binding', key.binding); throw error('binding_mismatch', 'The remote Session binding changed while reading the image'); }
    return image;
  }
  return { read, forgetSession: store.forgetSession };
}

/** GET handler; same response contract and headers as outputImageHandler. */
export function toolImageHandler({ authorize, images }) {
  return async (req, res) => {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    req.on('aborted', cancel);
    try {
      if (req.method !== 'GET') throw Object.assign(error('method_not_allowed', 'GET required'), { status: 405 });
      const url = new URL(req.url, 'http://dsh.invalid');
      const rawSeq = url.searchParams.get('seq');
      const args = {
        id: url.searchParams.get('id'),
        dshSessionId: url.searchParams.get('dshSessionId'),
        generation: url.searchParams.get('generation'),
        seq: /^(0|[1-9]\d*)$/.test(rawSeq || '') ? Number(rawSeq) : NaN,
        toolCallId: url.searchParams.get('toolCallId'),
        sourceSessionId: url.searchParams.get('sourceSessionId'),
        href: url.searchParams.get('href'),
      };
      const permitted = authorize(req, 'toolImage', args);
      const result = await images.read(args, abort.signal);
      // Access revoked while the image was read: nothing of this Session's stays remembered.
      if (!permitted()) { images.forgetSession?.(args); throw Object.assign(error('remote_access_denied', 'Session access was revoked'), { status: 403 }); }
      // The image is the one Buffer it was read into; it is handed to the response as it is.
      res.writeHead(200, { 'content-type': result.mimeType, 'content-length': result.data.byteLength, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': "inline; filename*=UTF-8''" + encodeURIComponent(result.name) });
      res.end(result.data);
    } catch (e) {
      if (!res.headersSent) res.writeHead(e.status || 404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify({ ok: false, error: { code: e.code || 'tool_image_unavailable', message: 'Tool image is unavailable' } }));
    } finally { req.removeListener('aborted', cancel); }
  };
}
