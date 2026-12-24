import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMessageAttachments, messageImageHandler } from '../lib/message-attachments.js';
import { remoteMessageId, remoteTurnProjectionDefinition, RemoteTurnRecorder } from '../lib/remote-turn-recorder.js';
import { normalizeAttachments } from '../lib/workspace-backend.js';
import { nativeContentConverter } from '../lib/native-content.js';
import { AcpSession } from '../lib/acp.js';
import { IMAGE_ATTACHMENT_LIMIT } from '../lib/file-attachments.js';

const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const ref = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: bytes.length, width: 1, height: 1, name: '截图.png' };
const args = { id: 'acp', dshSessionId: 'native', turnId: 'turn' };
function fixture({ name = true, prefix = args, busy = false, liveTurn = args.turnId, queued = [], proof = null, inheritedEventCount = 0, hasMessage = true } = {}) {
  const id = remoteMessageId(prefix.dshSessionId, prefix.id, args.turnId);
  const image = { ...ref }; if (!name) delete image.name;
  const events = hasMessage ? [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'user/message', data: { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }, { type: 'file', attachment: { attachmentId: 'sha256:file', name: 'notes.txt', bytes: 2 } }, { type: 'image', attachment: image }] } },
    { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ] : [];
  const native = { id: 'native', inheritedEventCount };
  let state = remoteTurnProjectionDefinition.init({ id: 'native', isSeeded: inheritedEventCount > 0 });
  for (const event of events) state = remoteTurnProjectionDefinition.apply(state, event);
  const calls = { reads: 0, waits: 0, inspect: 0, disposed: 0, records: 0 };
  const options = {
    record: async input => { calls.records++; if (input.id !== args.id || input.dshSessionId !== args.dshSessionId) throw Object.assign(Error('denied binding'), { code: 'binding_mismatch' }); return { state: { dshSessionId: 'native', pendingTurns: busy ? 1 : 0 }, session: { busy, activeTurn: busy ? { id: liveTurn } : null, turnQueue: queued.map(value => typeof value === 'string' ? { id: value } : value) } }; },
    recorder: { stateOf: () => state, waitForSession: async () => { calls.waits++; } },
    // The app's session query as DSH 0.3.0 has it: an observation leases the Session's data and is disposed by its reader.
    query: { observeSession: async sid => { calls.inspect++; assert.equal(sid, 'native'); return { data: native, [Symbol.dispose]: () => { calls.disposed++; } }; }, readEvent: async request => { assert.equal(request.sessionId, 'native'); assert.equal(request.before, 0); assert.equal(request.after, 0); return { session: { id: 'native' }, target: structuredClone(events.find(event => event.seq === request.seq)) }; } },
    approvedFork: () => proof,
    attachments: { readImage: async supplied => { calls.reads++; assert.deepEqual(supplied, image); return { ref: image, data: bytes }; } },
  };
  return { options, calls, events, service: createMessageAttachments(options) };
}

test('normalizer preserves safe original names and native admission forwards names', async () => {
  const [image] = normalizeAttachments([{ type: 'image', name: 'C:\\private\\截图.png', mimeType: 'image/png', data: bytes.toString('base64') }]);
  assert.equal(image.name, '截图.png');
  const convert = nativeContentConverter({ admitPromptContent: async parts => { assert.equal(parts[0].name, '截图.png'); return [{ type: 'image', attachment: ref }]; } });
  assert.deepEqual(await convert([image]), [{ type: 'image', attachment: ref }]);
  assert.equal(normalizeAttachments([{ ...image, name: '/private/x\u0000.png' }])[0].name, 'x.png');
});

test('refs map by native attachment order without binary, digest or Host paths in RPC', async () => {
  const f = fixture(); const result = await f.service.list(args);
  assert.equal(result.status, 'available'); assert.equal(result.attachments.length, 1);
  const image = result.attachments[0]; assert.equal(image.index, 1); assert.equal(image.name, '截图.png');
  assert.equal(image.url, '/remote-ssh/v3/message-image?id=acp&dshSessionId=native&turnId=turn&index=1');
  assert.equal(image.thumbnailUrl, image.url);
  assert.doesNotMatch(JSON.stringify(result), /base64|sha256|attachmentId|iVBORw0KGgo|file-objects/);
  assert.equal(f.calls.reads, 0); assert.equal(f.calls.waits, 1);
  assert.equal(f.calls.disposed, 1, 'the observation is released once the message was located in it');
  assert.deepEqual((await f.service.read({ ...args, index: 1 })).data, bytes);
});

test('rc10 nameless history restores references from native replay without live or draft caches', async () => {
  const f = fixture({ name: false }); const first = await f.service.list(args);
  const restarted = createMessageAttachments(f.options);
  assert.deepEqual(await restarted.list(args), first);
  assert.equal(first.attachments[0].name, 'image');
  assert.deepEqual((await restarted.read({ ...args, index: 1 })).data, bytes);
});

test('unknown and not-yet-recorded messages distinguish unavailable and pending', async () => {
  assert.deepEqual(await fixture({ hasMessage: false }).service.list(args), { ok: true, status: 'unavailable', reason: 'native_message_unavailable', attachments: [] });
  assert.equal((await fixture({ hasMessage: false, busy: true }).service.list(args)).status, 'pending');
  assert.equal((await fixture({ hasMessage: false, busy: true, liveTurn: 'another-turn' }).service.list(args)).status, 'unavailable');
  assert.equal((await fixture({ hasMessage: false, queued: [args.turnId] }).service.list(args)).status, 'pending');
  const f = fixture(); f.options.query = undefined;
  assert.equal((await createMessageAttachments(f.options).list(args)).reason, 'native_query_unavailable');
});

test('a live queued turn serves its Host-owned image bytes before the native message exists', async () => {
  const data = bytes.toString('base64');
  const f = fixture({ hasMessage: false, queued: [{ id: args.turnId, prompt: [
    { type: 'file', name: 'notes.txt', mimeType: 'text/plain' },
    { type: 'image', name: '排队截图.png', mimeType: 'image/png', data },
  ] }] });
  const url = '/remote-ssh/v3/message-image?id=acp&dshSessionId=native&turnId=turn&index=1';
  const listed = await f.service.list(args);
  assert.equal(listed.status, 'available');
  assert.deepEqual(listed.attachments, [{ type: 'image', index: 1, name: '排队截图.png', mimeType: 'image/png', bytes: bytes.length, status: 'available', url, thumbnailUrl: url }]);
  assert.doesNotMatch(JSON.stringify(listed), /iVBORw0KGgo|base64/);
  assert.equal(f.calls.waits, 0); assert.equal(f.calls.inspect, 0); assert.equal(f.calls.reads, 0);
  const got = await f.service.read({ ...args, index: 1 });
  assert.deepEqual(got.data, bytes); assert.equal(got.mimeType, 'image/png'); assert.equal(got.name, '排队截图.png');
});
test('queued attachment bytes and kinds are checked, never fabricated', async () => {
  for (const block of [
    { type: 'image', name: 'x.svg', mimeType: 'image/svg+xml', data: bytes.toString('base64') },
    { type: 'image', name: 'bad.png', mimeType: 'image/png', data: 'not-base64' },
  ]) {
    const f = fixture({ hasMessage: false, queued: [{ id: args.turnId, prompt: [block] }] });
    assert.deepEqual(await f.service.list(args), { ok: true, status: 'unavailable', attachments: [{ type: 'image', index: 0, name: 'image', status: 'unavailable', reason: 'invalid_image_reference' }], reason: 'native_images_unavailable' });
    await assert.rejects(f.service.read({ ...args, index: 0 }), { code: 'image_not_found' });
    await assert.rejects(f.service.read({ ...args, index: 1 }), { code: 'image_not_found' });
  }
});
test('a queued image at the shared 50 MiB limit is served', async () => {
  const data = Buffer.alloc(IMAGE_ATTACHMENT_LIMIT).toString('base64');
  const f = fixture({ hasMessage: false, queued: [{ id: args.turnId, prompt: [{ type: 'image', name: 'big.png', mimeType: 'image/png', data }] }] });
  const listed = await f.service.list(args);
  assert.equal(listed.status, 'available');
  assert.equal(listed.attachments[0].bytes, IMAGE_ATTACHMENT_LIMIT);
  const got = await f.service.read({ ...args, index: 0 });
  assert.equal(got.data.length, IMAGE_ATTACHMENT_LIMIT);
});
test('a steered follow-up is read from its request-scoped native message, never the active prompt', async () => {
  const f = fixture({ busy: true });
  const requestId = 'f31274d1-b672-4a49-b91d-dd2f673f9e64';
  const steeredId = remoteMessageId('native', 'acp', 'turn', `steer:${requestId}`);
  const steeredRef = { ...ref, name: '追加截图.png' };
  f.events.push({ seq: 3, type: 'user/message', data: { id: steeredId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'follow-up' }, { type: 'image', attachment: steeredRef }] } });
  const baseState = f.options.recorder.stateOf();
  const state = { ...baseState, messages: { ...baseState.messages, [steeredId]: { turn: 1, ended: true, seq: 3 } } };
  f.options.recorder.stateOf = () => state;
  let reads = 0; f.options.attachments.readImage = async supplied => { reads++; assert.equal(supplied.name, '追加截图.png'); return { ref: supplied, data: bytes }; };
  assert.equal((await f.service.list(args)).attachments[0].name, '截图.png', 'without a steer identity the original prompt is still what it was');
  const url = '/remote-ssh/v3/message-image?id=acp&dshSessionId=native&turnId=turn&index=0&steerRequestId=' + requestId;
  const listed = await f.service.list({ ...args, steerRequestId: requestId });
  assert.equal(listed.status, 'available');
  assert.deepEqual(listed.attachments, [{ type: 'image', index: 0, name: '追加截图.png', mimeType: 'image/png', width: 1, height: 1, bytes: bytes.length, status: 'available', url, thumbnailUrl: url }]);
  assert.deepEqual((await f.service.read({ ...args, index: 0, steerRequestId: requestId })).data, bytes);
  assert.equal(reads, 1);
  f.options.recorder.stateOf = () => baseState;
  const pending = await f.service.list({ ...args, steerRequestId: requestId });
  assert.equal(pending.status, 'pending'); assert.deepEqual(pending.attachments, [], 'the active base prompt is never borrowed for the steered item');
});
test('an invalid steered request identity is refused before any lookup, and the image route forwards it', async () => {
  const f = fixture();
  for (const steerRequestId of ['', 'x'.repeat(201), 1, null]) await assert.rejects(f.service.list({ ...args, steerRequestId }), { code: 'invalid_message_identity' });
  assert.equal(f.calls.records, 0); assert.equal(f.calls.waits, 0); assert.equal(f.calls.inspect, 0);
  let seen; const handler = messageImageHandler({ authorize: (_req, method, identity) => { assert.equal(method, 'messageAttachments'); assert.equal(identity.steerRequestId, 'req-1'); seen = identity; return () => true; }, images: { read: async input => { assert.equal(input.steerRequestId, 'req-1'); return { data: bytes, mimeType: 'image/png', name: '追' }; } } });
  const res = response(); await handler(request('/remote-ssh/v3/message-image?id=acp&dshSessionId=native&turnId=turn&index=1&steerRequestId=req-1'), res);
  assert.equal(res.status, 200); assert.equal(seen.steerRequestId, 'req-1'); assert.deepEqual(res.body, bytes);
});

test('binding and full native message membership reject cross-session and arbitrary references', async () => {
  const f = fixture();
  for (const input of [{ ...args, dshSessionId: 'other' }, { ...args, id: 'other' }]) await assert.rejects(f.service.read({ ...input, index: 1 }), { code: 'binding_mismatch' });
  assert.equal(f.calls.inspect, 0); assert.equal(f.calls.reads, 0);
  for (const index of [0, 2, -1, 16, NaN]) await assert.rejects(f.service.read({ ...args, index }));
  f.events[1].data.id = remoteMessageId('other', 'acp', 'turn');
  await assert.rejects(f.service.read({ ...args, index: 1, attachmentId: ref.attachmentId }), { code: 'message_attachment_mismatch' });
  assert.equal(f.calls.reads, 0);
});

test('inherited images require committed fork proof and are read only from child history', async () => {
  const options = { prefix: { id: 'parent-acp', dshSessionId: 'parent' }, inheritedEventCount: 3 };
  assert.equal((await fixture(options).service.list(args)).status, 'unavailable');
  const proof = { childId: 'acp', childDshSessionId: 'native', sourceId: 'parent-acp', sourceDshSessionId: 'parent', nativeBoundary: 2 };
  assert.equal((await fixture({ ...options, proof }).service.list(args)).status, 'available');
  assert.equal((await fixture({ ...options, proof: { ...proof, nativeBoundary: 0 } }).service.list(args)).status, 'unavailable');
});

function response() { return { headersSent: false, writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; }, end(body) { this.body = body; } }; }
function request(url = '/remote-ssh/v3/message-image?id=acp&dshSessionId=native&turnId=turn&index=1') { return Object.assign(new EventEmitter(), { method: 'GET', url }); }
test('asset route authorizes every request and rechecks revocation after the verified read', async () => {
  const f = fixture(); let allowed = false;
  const handler = messageImageHandler({ images: f.service, authorize: (_req, method, identity) => {
    assert.equal(method, 'messageAttachments'); assert.equal(identity.dshSessionId, 'native');
    if (!allowed) throw Object.assign(Error('denied'), { status: 403, code: 'remote_access_denied' });
    return () => allowed;
  } });
  let res = response(); await handler(request(), res); assert.equal(res.status, 403); assert.equal(f.calls.reads, 0);
  allowed = true; res = response(); await handler(request(), res); assert.equal(res.status, 200); assert.deepEqual(res.body, bytes);
  assert.equal(res.headers['cache-control'], 'no-store'); assert.equal(res.headers['x-content-type-options'], 'nosniff');
  f.options.attachments.readImage = async () => { allowed = false; return { ref, data: bytes }; };
  res = response(); await handler(request(), res); assert.equal(res.status, 403); assert.doesNotMatch(String(res.body), /iVBOR/);
});

test('missing stored image is an explicit failure and never a fabricated preview', async () => {
  const f = fixture(); f.options.attachments.readImage = async () => { throw Object.assign(Error('missing secret path'), { code: 'ATTACHMENT_NOT_FOUND' }); };
  const res = response(); await messageImageHandler({ images: f.service, authorize: () => () => true })(request(), res);
  assert.equal(res.status, 404); assert.equal(JSON.parse(res.body).error.code, 'ATTACHMENT_NOT_FOUND');
  assert.doesNotMatch(res.body, /secret path|data:image/);
});

test('read barrier waits for scheduled records only, without flushing or invoking an Agent', async () => {
  let resolve; const chain = new Promise(r => { resolve = r; }); let finished = false;
  const recorder = new RemoteTurnRecorder({}, {}); recorder.bindings.set('native', { chain });
  const wait = recorder.waitForSession('native').then(() => { finished = true; });
  await Promise.resolve(); assert.equal(finished, false); resolve(); await wait; assert.equal(finished, true);
  await recorder.waitForSession('cold');
});

test('image display name reaches event metadata but ACP wire and event logs retain prior binary policy', async () => {
  let sent; const controller = {
    ready: Promise.resolve({ sessionId: 'remote', initialize: { agentCapabilities: { promptCapabilities: { image: true } } }, sessionResponse: { modes: { currentModeId: 'acceptEdits', availableModes: [{ id: 'acceptEdits' }] } } }),
    prompt: async content => { sent = content; return { stopReason: 'end_turn' }; }, setMode: async () => ({}), dispose: async () => {}, close: async () => {},
  };
  const session = new AcpSession({ id: 'acp', dshSessionId: 'native', agent: 'claude', remotePath: '/remote', profile: { id: 'fixture', host: 'unused.invalid', user: 'fixture', authMethod: 'key' }, connectImpl: () => controller });
  try {
    await session.start();
    const image = { type: 'image', name: '截图.png', mimeType: 'image/png', data: bytes.toString('base64') };
    await session.prompt('hello', { attachments: [image] });
    assert.deepEqual(sent[1], { type: 'image', mimeType: image.mimeType, data: image.data });
    const events = session.bufferedEvents();
    assert.equal(events.find(event => event.type === 'user_message').attachments[0].name, image.name);
    assert.doesNotMatch(JSON.stringify(events), new RegExp(image.data.slice(0, 40)));
    assert.doesNotMatch(JSON.stringify(events), /attachmentId|sha256:/);
  } finally { await session.dispose(); }
});
