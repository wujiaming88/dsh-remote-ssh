// The turn boundaries of a whole journal, as the Host reads and keeps them.
// The figures under the composer were figures for the loaded page (6 of 42
// turns on the journal this was found on); these are what replace them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, ACP_EVENT_VERSION } from '../lib/acp-store.js';
import { createTurnLedger, mergeBoundaryEvents, projectBoundary, validateTurnBoundaryArgs } from '../lib/turn-ledger.js';
import { TURN_BOUNDARY_TYPES } from '../lib/protocol.js';

const GEN = '478ae8bb-a66e-443f-9c1a-8fa5d73a7817';
const ID = 'acp_0123456789abcdef0123456789abcdef';
const event = (seq, type, extra = {}) => ({ eventVersion: ACP_EVENT_VERSION, seq, ts: 1_700_000_000_000 + seq, generation: GEN,
  sessionId: 'agent-session', ...extra, type });

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-turn-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// Small blocks, so a short test journal still rolls into sealed, indexed ones.
function openStore(t) {
  const dir = temporary(t);
  const store = new AcpStore({ storePath: join(dir, 'sessions.json'), journalBlockBytes: 4096 });
  return { store, dir, hot: store.historyPath(ID) };
}
const usage = total => ({ stopReason: 'end_turn', usage: { totalTokens: total, inputTokens: total, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 1 } });
// A journal rolls only when an append finds the active file already holding
// data and about to exceed a block, so one large append never seals anything.
// A few events at a time does.
async function appendInBatches(store, events, size = 4) {
  for (let at = 0; at < events.length; at += size) await store.appendEvents(ID, events.slice(at, at + size));
}

test('scanEvents returns only the wanted types, in sequence order, across sealed blocks and the hot tail', async t => {
  const { store } = openStore(t);
  const batch = [event(1, 'turn_start', { turnId: 't1' })];
  for (let seq = 2; seq <= 120; seq++) batch.push(event(seq, 'thought', { text: 'x'.repeat(900), append: true }));
  batch.push(event(121, 'usage', { turnId: 't1', usage: { used: 10 } }),
    event(122, 'stop', { turnId: 't1', stopReason: 'end_turn', response: usage(5000) }),
    event(123, 'compaction', { status: 'completed', compactionId: 'c1', summary: 'a summary the dock never needs' }),
    event(124, 'turn_start', { turnId: 't2' }),
    event(125, 'stop', { turnId: 't2', stopReason: 'cancelled', submitted: false }));
  await appendInBatches(store, batch);
  const segments = store._journal(ID).segments();
  assert.ok(segments.some(segment => segment.compressed && Number.isSafeInteger(segment.lastSeq)),
    'the journal rolled into sealed, indexed blocks');
  assert.ok(segments.at(-1).compressed === false, 'and still has a raw tail');

  const events = await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES });
  assert.deepEqual(events.map(e => [e.seq, e.type]), [[1, 'turn_start'], [122, 'stop'], [123, 'compaction'], [124, 'turn_start'], [125, 'stop']]);
  assert.equal(events.length, 5, '115 other events were never parsed');
});

test('the scan lets what is already queued run between segments, so the Host keeps serving', async t => {
  const { store } = openStore(t);
  const batch = [];
  for (let seq = 1; seq <= 400; seq++) batch.push(event(seq, seq === 200 ? 'turn_start' : 'thought', { text: 'y'.repeat(300) }));
  await appendInBatches(store, batch, 8);
  assert.ok(store._journal(ID).segments().length > 3, 'several segments, so there is something to interleave');
  let ran = 0;
  for (let i = 0; i < 20; i++) setImmediate(() => { ran++; });
  await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES });
  assert.equal(ran, 20, 'every callback queued before the scan ran before the scan returned');
});

test('blank lines and a torn last line are ignored; an unsupported schema is refused, as by every read', async t => {
  const { store, hot } = openStore(t);
  await store.appendEvents(ID, [event(1, 'turn_start', { turnId: 't1' }), event(2, 'stop', { turnId: 't1', stopReason: 'end_turn', response: usage(9) })]);
  // a stop half-written when the process died: it mentions the type, so the byte test hits it
  appendFileSync(hot, '\n\n{"eventVersion":1,"seq":99,"generation":"' + GEN + '","type":"stop","turnId":"torn"');
  assert.deepEqual((await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES })).map(e => e.seq), [1, 2]);

  appendFileSync(hot, '\n' + JSON.stringify({ ...event(100, 'stop', { turnId: 'future' }), eventVersion: ACP_EVENT_VERSION + 1 }) + '\n');
  await assert.rejects(store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES }), { code: 'history_schema_unsupported' });
});

test('sinceSeq reads only what is newer: an appended boundary is found, an older one is not read again', async t => {
  const { store } = openStore(t);
  const batch = [event(1, 'turn_start', { turnId: 't1' })];
  for (let seq = 2; seq <= 60; seq++) batch.push(event(seq, 'thought', { text: 'z'.repeat(500) }));
  batch.push(event(61, 'stop', { turnId: 't1', stopReason: 'end_turn', response: usage(100) }));
  await appendInBatches(store, batch);
  const first = await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES });
  const tail = store.readEvents(ID, { tail: true, limit: 1 }).lastSeq;
  assert.equal(tail, 61);
  assert.equal(first.length, 2);

  await store.appendEvents(ID, [event(62, 'turn_start', { turnId: 't2', generation: 'bbbbbbbb-1111-4222-8333-444444444444' }),
    event(63, 'text', { text: 'a reply' }),
    event(64, 'stop', { turnId: 't2', stopReason: 'end_turn', generation: 'bbbbbbbb-1111-4222-8333-444444444444', response: usage(7) })]);
  // The skip, observed. A whole-journal scan must decompress every sealed block
  // — or the spy is not in the path and "none" below would mean nothing.
  const journal = store._journal(ID), decompressed = [], readSegment = journal.readSegment.bind(journal);
  journal.readSegment = segment => { decompressed.push(segment.lastSeq); return readSegment(segment); };
  await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES });
  const sealed = journal.segments().filter(segment => segment.compressed).length;
  assert.ok(sealed >= 2 && sealed === decompressed.length, 'the spy sees every sealed block on a whole-journal scan');
  assert.ok(journal.segments().filter(segment => segment.compressed).every(segment => Number.isSafeInteger(segment.lastSeq) && segment.lastSeq <= tail),
    'and every sealed block is indexed, ending at or before the cut');
  decompressed.length = 0;
  const later = await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES, sinceSeq: tail });
  assert.deepEqual(later.map(e => [e.seq, e.type]), [[62, 'turn_start'], [64, 'stop']], 'only what came after the cut');
  assert.deepEqual(decompressed, [], 'a tail read decompressed no sealed block: each was skipped by its index');
  assert.deepEqual((await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES, sinceSeq: 64 })).map(e => e.seq), [], 'nothing after the end');
  assert.equal(first.length, 2);
});

test('projectBoundary keeps what settles a turn and its tokens — no content, no generation', () => {
  const projected = projectBoundary({ type: 'stop', seq: 9116, ts: 1, generation: GEN, eventVersion: 1, agent: 'codex', model: 'm',
    sessionId: 's', turnId: 't', requestId: 'r', submitted: true, stopReason: 'end_turn', busy: false, pendingTurns: 0,
    response: { stopReason: 'end_turn', text: 'the reply', usage: { totalTokens: 6510734 } }, _meta: { quota: { token_count: { totalTokens: 6510734 } } },
    text: 'a thought', summary: 'a compaction summary', native: { anything: true } });
  assert.deepEqual(Object.keys(projected).sort(), ['busy', 'pendingTurns', 'requestId', 'response', 'seq', 'sessionId', 'stopReason', 'submitted', 'ts', 'turnId', 'type']);
  assert.deepEqual(projected.response, { stopReason: 'end_turn', text: 'the reply', usage: { totalTokens: 6510734 } }, 'the response is passed as the agent reported it');
  assert.deepEqual(projectBoundary({ type: 'compaction', seq: 1, status: 'completed', compactionId: 'c', sessionId: 's', ts: 5, summary: 'long' }),
    { type: 'compaction', seq: 1, ts: 5, sessionId: 's', status: 'completed', compactionId: 'c' });
  assert.deepEqual(projectBoundary({}), {});
});

test('mergeBoundaryEvents keeps one event per sequence and takes the later reading', () => {
  const older = { seq: 5, type: 'stop', stopReason: 'cancelled' }, again = { seq: 5, type: 'stop', stopReason: 'end_turn' };
  assert.deepEqual(mergeBoundaryEvents([{ seq: 9, type: 'stop' }, older], [{ seq: 7, type: 'turn_start' }, again, null, { type: 'stop' }]),
    [{ seq: 5, type: 'stop', stopReason: 'end_turn' }, { seq: 7, type: 'turn_start' }, { seq: 9, type: 'stop' }]);
  assert.deepEqual(mergeBoundaryEvents(null, undefined), []);
});

test('the request is validated before anything is read', () => {
  for (const bad of [null, 'x', {}, { id: '' }, { id: 'acp_1' }, { dshSessionId: 's' }, { id: 'a', dshSessionId: '' }, { id: 'x'.repeat(129), dshSessionId: 's' }])
    assert.throws(() => validateTurnBoundaryArgs(bad), { code: 'invalid_turn_boundary_request' });
  assert.equal(validateTurnBoundaryArgs({ id: 'acp_1', dshSessionId: 'session-1' }).id, 'acp_1');
});

// A store that answers from a table, so every read is visible.
function fakeStore() {
  const journals = new Map(), reads = [];
  const all = id => journals.get(id) || [];
  return { reads, journals,
    append(id, ...events) { journals.set(id, [...all(id), ...events]); },
    store: {
      readEvents: (id, { tail } = {}) => { reads.push(['tail', id]); assert.ok(tail); const events = all(id); return { events: events.slice(-1), lastSeq: events.at(-1)?.seq || 0 }; },
      scanEvents: async (id, { types, sinceSeq }) => { reads.push(['scan', id, sinceSeq, types]); return all(id).filter(e => e.seq > sinceSeq && types.includes(e.type)); },
    } };
}

test('the ledger reads a journal once, serves it from memory, and afterwards reads only the tail', async () => {
  const f = fakeStore(), ledger = createTurnLedger({ store: f.store });
  f.append(ID, { type: 'turn_start', seq: 1, generation: GEN, text: 'dropped' }, { type: 'stop', seq: 2, generation: GEN });
  const first = await ledger.boundaries(ID);
  assert.deepEqual(first.events.map(e => e.seq), [1, 2]);
  assert.equal(first.tailSeq, 2);
  assert.equal('generation' in first.events[0], false, 'not sent: a reconnect must not reset a whole-Session count');
  assert.equal('text' in first.events[0], false);

  f.reads.length = 0;
  assert.equal(await ledger.boundaries(ID), first, 'unchanged journal: the same entry, no scan');
  assert.deepEqual(f.reads, [['tail', ID]], 'only the end was looked at');

  f.append(ID, { type: 'thought', seq: 3, generation: GEN }, { type: 'stop', seq: 4, generation: 'bbbbbbbb-1111-4222-8333-444444444444' });
  f.reads.length = 0;
  const third = await ledger.boundaries(ID);
  assert.deepEqual(f.reads, [['tail', ID], ['scan', ID, 2, TURN_BOUNDARY_TYPES]], 'resumed from where it stopped');
  assert.deepEqual(third.events.map(e => e.seq), [1, 2, 4], 'and merged, not replaced');
  assert.equal(third.tailSeq, 4);
});

test('concurrent callers share one read; a Session never opened again is let go', async () => {
  const f = fakeStore(), ledger = createTurnLedger({ store: f.store });
  f.append(ID, { type: 'turn_start', seq: 1, generation: GEN });
  const [a, b] = await Promise.all([ledger.boundaries(ID), ledger.boundaries(ID)]);
  assert.equal(a, b);
  assert.equal(f.reads.filter(r => r[0] === 'scan').length, 1);

  for (let n = 0; n < 33; n++) f.append('acp_' + n, { type: 'stop', seq: 1 + n });
  await ledger.boundaries(ID);
  for (let n = 0; n < 32; n++) await ledger.boundaries('acp_' + n);
  f.reads.length = 0;
  await ledger.boundaries(ID);
  assert.equal(f.reads.filter(r => r[0] === 'scan').length, 1, 'the oldest entry was evicted and read again');
});

test('a failing read leaves nothing behind that a later call could mistake for a ledger', async () => {
  const f = fakeStore(); let fail = true;
  const store = { ...f.store, scanEvents: async (id, o) => { if (fail) throw Object.assign(new Error('disk'), { code: 'EIO' }); return f.store.scanEvents(id, o); } };
  const ledger = createTurnLedger({ store });
  f.append(ID, { type: 'stop', seq: 1 });
  await assert.rejects(ledger.boundaries(ID), { code: 'EIO' });
  fail = false;
  assert.deepEqual((await ledger.boundaries(ID)).events.map(e => e.seq), [1], 'the next call reads from the start and succeeds');
});
