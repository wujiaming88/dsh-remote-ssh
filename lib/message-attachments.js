import { error } from './ssh.js';
import { HTTP_BASE } from './protocol.js';
import { remoteMessageId, parseRemoteMessageId } from './remote-turn-recorder.js';
import { isCanonicalBase64, IMAGE_ATTACHMENT_LIMIT } from './file-attachments.js';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const unavailable = (reason, status = 'unavailable') => ({ ok: true, status, reason, attachments: [] });

/** Read native message references, or the live prompt of a still-queued turn. Never infer ownership from an attachment digest. */
export function createMessageAttachments({ record, query, recorder, approvedFork = () => null, attachments }) {
  async function locate(args) {
    if (typeof args.id !== 'string' || !args.id || typeof args.dshSessionId !== 'string' || !args.dshSessionId
        || typeof args.turnId !== 'string' || !args.turnId || args.turnId.length > 1024) throw error('invalid_message_identity', 'ACP, DSH Session and turn identities are required');
    if (args.steerRequestId !== undefined && (typeof args.steerRequestId !== 'string' || !args.steerRequestId || args.steerRequestId.length > 200)) throw error('invalid_message_identity', 'A steered message request identity is invalid');
    const found = await record(args);
    if (found.state.dshSessionId !== args.dshSessionId) throw error('binding_mismatch', 'Message belongs to another DSH Session');
    // A queued image is not a native message yet. Its bytes are the Host-owned
    // prompt admission still in the live turn queue; expose them only through
    // the same authorized image route, never through a queue snapshot.
    if (!args.steerRequestId) {
      const queued = queuedBlocks(found.session, args.turnId);
      if (queued?.length) return { queued: true, blocks: queued };
    }
    if (!query?.observeSession || !query?.readEvent) return { missing: unavailable('native_query_unavailable') };
    await recorder.waitForSession(args.dshSessionId);
    const suffix = args.steerRequestId ? `steer:${args.steerRequestId}` : '';
    const ownId = remoteMessageId(args.dshSessionId, args.id, args.turnId, suffix);
    const proof = approvedFork(args.dshSessionId);
    // The Session is observed (dsh-session-query observeSession), an open one through its view and a closed one through the data a
    // read opened; the recorder's state of it is read off that data, as it is off an open Session.
    const observation = await query.observeSession(args.dshSessionId);
    let entry;
    try { entry = recordedEntry(observation.data, { args, ownId, proof }); } finally { observation[Symbol.dispose](); }
    if (!entry) {
      const pending = found.session?.activeTurn?.id === args.turnId || found.session?.turnQueue?.some(turn => turn.id === args.turnId);
      return { missing: unavailable('native_message_unavailable', pending ? 'pending' : 'unavailable') };
    }
    const result = await query.readEvent({ sessionId: args.dshSessionId, seq: entry.seq, before: 0, after: 0 });
    const event = result.target;
    if (String(result.session?.id) !== args.dshSessionId || event?.seq !== entry.seq || event.type !== 'user/message'
        || event.data?.id !== entry.id || event.data.source?.kind !== 'user' || !Array.isArray(event.data.content)) throw error('message_attachment_mismatch', 'Native attachment message membership could not be verified');
    return { blocks: event.data.content.filter(block => block?.type === 'image' || block?.type === 'file') };
  }
  function queuedBlocks(session, turnId) {
    const turn = Array.isArray(session?.turnQueue) ? session.turnQueue.find(value => value?.id === turnId) : null;
    if (!turn || !Array.isArray(turn.prompt)) return null;
    return turn.prompt.filter(block => block?.type === 'image' || block?.type === 'file');
  }
  function queuedImage(block) {
    if (block?.type !== 'image' || !IMAGE_TYPES.has(block.mimeType) || typeof block.data !== 'string' || !block.data
        || !isCanonicalBase64(block.data)) return null;
    const data = Buffer.from(block.data, 'base64');
    if (!data.length || data.length > IMAGE_ATTACHMENT_LIMIT) return null;
    return { data, mimeType: block.mimeType, name: typeof block.name === 'string' && block.name ? block.name : 'image' };
  }
  function imageURL(args, index) {
    const query = { id: args.id, dshSessionId: args.dshSessionId, turnId: args.turnId, index: String(index) };
    if (args.steerRequestId) query.steerRequestId = args.steerRequestId;
    return HTTP_BASE + '/message-image?' + new URLSearchParams(query);
  }
  /** The native message of a remote turn, in the recorder's state of the Session's data (its view while open, else the data a read opened). */
  function recordedEntry(data, { args, ownId, proof }) {
    const state = recorder.stateOf(data);
    if (state.messages[ownId]) return { id: ownId, seq: state.messages[ownId].seq };
    // A copied message can only be read from the child's native log, under its
    // already committed fork proof and exact inherited prefix. Never read the parent.
    if (!proof || proof.childDshSessionId !== args.dshSessionId || proof.childId !== args.id) return null;
    const lineage = [proof, ...(proof.ancestors || [])];
    for (const [id, value] of Object.entries(state.messages)) {
      const identity = parseRemoteMessageId(id);
      if (identity?.[2] === args.turnId && identity[3] === '' && value.seq < data.inheritedEventCount
          && lineage.some(parent => parent.sourceDshSessionId === identity[0] && parent.sourceId === identity[1] && value.seq <= parent.nativeBoundary)) return { id, seq: value.seq };
    }
    return null;
  }
  function imageRef(block) {
    const ref = block?.type === 'image' && block.attachment;
    return ref && typeof ref.attachmentId === 'string' && IMAGE_TYPES.has(ref.mediaType)
      && ['bytes', 'width', 'height'].every(key => Number.isSafeInteger(ref[key]) && ref[key] > 0) ? ref : null;
  }
  return {
    async list(args) {
      const located = await locate(args);
      if (located.missing) return located.missing;
      const images = [];
      for (const [index, block] of located.blocks.entries()) {
        if (block.type !== 'image') continue;
        if (located.queued) {
          const image = queuedImage(block);
          if (!image) { images.push({ type: 'image', index, name: 'image', status: 'unavailable', reason: 'invalid_image_reference' }); continue; }
          const url = imageURL(args, index);
          images.push({ type: 'image', index, name: image.name, mimeType: image.mimeType, bytes: image.data.length, status: 'available', url, thumbnailUrl: url });
          continue;
        }
        const ref = imageRef(block);
        if (!ref) { images.push({ type: 'image', index, name: 'image', status: 'unavailable', reason: 'invalid_image_reference' }); continue; }
        const url = imageURL(args, index);
        images.push({ type: 'image', index, name: ref.name || 'image', mimeType: ref.mediaType, width: ref.width, height: ref.height, bytes: ref.bytes, status: 'available', url, thumbnailUrl: url });
      }
      const available = images.some(image => image.status === 'available');
      return { ok: true, status: available ? 'available' : 'unavailable', attachments: images, ...(available ? {} : { reason: 'native_images_unavailable' }) };
    },
    async read(args, signal) {
      if (!Number.isSafeInteger(args.index) || args.index < 0 || args.index >= 16) throw error('invalid_attachment_index', 'A message attachment index is required');
      const located = await locate(args);
      if (located.queued) {
        const image = queuedImage(located.blocks?.[args.index]);
        if (!image) throw error('image_not_found', 'This message image is unavailable');
        return image;
      }
      const ref = imageRef(located.blocks?.[args.index]);
      if (!ref) throw error(located.missing?.reason || 'image_not_found', 'This message image is unavailable');
      if (!attachments?.readImage) throw error('native_attachment_unavailable', 'The DSH attachment reader is unavailable');
      const result = await attachments.readImage(ref, signal);
      return { data: result.data, mimeType: ref.mediaType, name: ref.name || 'image' };
    },
  };
}

/** Re-admit every asset request, including reads after a previously authorized list. */
export function messageImageHandler({ authorize, images }) {
  return async (req, res) => {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    req.on('aborted', cancel);
    try {
      if (req.method !== 'GET') throw Object.assign(error('method_not_allowed', 'GET required'), { status: 405 });
      const url = new URL(req.url, 'http://dsh.invalid');
      const rawIndex = url.searchParams.get('index');
      const steerRequestId = url.searchParams.get('steerRequestId');
      const args = { id: url.searchParams.get('id'), dshSessionId: url.searchParams.get('dshSessionId'), turnId: url.searchParams.get('turnId'), index: /^(0|[1-9]\d*)$/.test(rawIndex || '') ? Number(rawIndex) : NaN, ...(steerRequestId === null ? {} : { steerRequestId }) };
      const permitted = authorize(req, 'messageAttachments', args);
      const result = await images.read(args, abort.signal);
      if (!permitted()) throw Object.assign(error('remote_access_denied', 'Session access was revoked'), { status: 403 });
      // The bytes are handed to the response as they were read; no copy is made of them first.
      res.writeHead(200, { 'content-type': result.mimeType, 'content-length': result.data.byteLength, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': "inline; filename*=UTF-8''" + encodeURIComponent(result.name) });
      res.end(result.data);
    } catch (e) {
      if (!res.headersSent) res.writeHead(e.status || 404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify({ ok: false, error: { code: e.code || 'image_unavailable', message: 'Message image is unavailable' } }));
    } finally { req.removeListener('aborted', cancel); }
  };
}
