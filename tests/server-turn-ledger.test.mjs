// The turn boundaries of a whole journal, as the Host keeps them.
//
// The figures under the composer were figures for the loaded page (6 of 42
// turns on the journal this was found on). A boundary is now noted as it is
// written — one line in a file beside the journal — and read from that file,
// however long the Session. A journal kept before the file existed is read
// once: `scanEvents` is what reads it, and what reads whatever a build keeping
// no file appended afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, ACP_EVENT_VERSION, ACP_RECORD_VERSION } from '../lib/acp-store.js';
import { createTurnLedger, LEDGER_SUFFIX, mergeBoundaryEvents, parseLedger, projectBoundary, validateTurnBoundaryArgs } from '../lib/turn-ledger.js';
import { TURN_BOUNDARY_TYPES } from '../lib/protocol.js';

const GEN = '478ae8bb-a66e-443f-9c1a-8fa5d73a7817';
const ID = 'acp_0123456789abcdef0123456789abcdef';
const event = (seq, type, extra = {}) => ({ eventVersion: ACP_EVENT_VERSION, seq, ts: 1_700_000_000_000 + seq, generation: GEN,
  sessionId: 'agent-session', ...extra, type });
const detail = (total, read = 0, output = 1) => ({ stopReason: 'end_turn', usage: { totalTokens: total, inputTokens: total - read - output, cachedReadTokens: read, cachedWriteTokens: 0, outputTokens: output } });
// Three events as a turn is written: begun, a thought, stopped with token detail.
const turn = (seq, id, total = 100) => [event(seq, 'turn_start', { turnId: id }), event(seq + 1, 'thought', { text: 'thinking', turnId: id }),
  event(seq + 2, 'stop', { turnId: id, stopReason: 'end_turn', busy: false, pendingTurns: 0, response: detail(total) })];

function openStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-turn-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'sessions.json');
  // Small blocks, so a short test journal still rolls into sealed, indexed ones.
  const store = new AcpStore({ storePath: path, journalBlockBytes: 4096 });
  // Every scan is recorded, to tell "read from the file" from "read from the journal".
  const scans = [];
  const scanEvents = store.scanEvents.bind(store);
  store.scanEvents = (id, options = {}) => { scans.push([id.slice(-4), options.sinceSeq]); return scanEvents(id, options); };
  return { store, path, scans, file: store.derivedPath(ID, LEDGER_SUFFIX), hot: store.historyPath(ID) };
}
// The live path: one synchronous append per event, as the runtime writes them.
const live = (store, id, events) => { for (const e of events) store.appendEvent(id, e); };
const lines = file => readFileSync(file, 'latin1').split('\n').filter(Boolean).map(line => JSON.parse(Buffer.from(line, 'latin1').toString('utf8')));
const record = () => ({ recordVersion: ACP_RECORD_VERSION, id: ID, profileId: 'p', workspaceId: 'w', agent: 'codex', cwd: '/remote', remotePath: '/remote',
  configuredRemotePath: '/remote', remoteRuntimeDir: '/remote/.dsh', agentPath: 'codex', sessionId: 'agent-session', dshSessionId: 'session-1',
  permission: '', requestedPermission: '', generation: GEN, eventSeq: 3, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [] });
// A journal rolls only when an append finds the active file already holding
// data and about to exceed a block, so one large append never seals anything.
// A few events at a time does.
async function appendInBatches(store, events, size = 4) {
  for (let at = 0; at < events.length; at += size) await store.appendEvents(ID, events.slice(at, at + size));
}

/* ---------- reading a journal for a few types ---------- */

test('scanEvents returns only the wanted types, in sequence order, across sealed blocks and the hot tail', async t => {
  const { store } = openStore(t);
  const batch = [event(1, 'turn_start', { turnId: 't1' })];
  for (let seq = 2; seq <= 120; seq++) batch.push(event(seq, 'thought', { text: 'x'.repeat(900), append: true }));
  batch.push(event(121, 'usage', { turnId: 't1', usage: { used: 10 } }),
    event(122, 'stop', { turnId: 't1', stopReason: 'end_turn', response: detail(5000) }),
    event(123, 'compaction', { status: 'completed', compactionId: 'c1', summary: 'a summary the dock never needs' }),
    event(124, 'turn_start', { turnId: 't2' }),
    // not a boundary: a tool call whose input carries a `type` of its own
    event(125, 'tool_call', { turnId: 't2', name: 'bash', input: { type: 'stop', command: 'true' } }),
    event(126, 'stop', { turnId: 't2', stopReason: 'cancelled', submitted: false }));
  assert.match(JSON.stringify(batch[124]), /"type":"stop"/, 'and the search does hit it');
  await appendInBatches(store, batch);
  const segments = store._journal(ID).segments();
  assert.ok(segments.some(segment => segment.compressed && Number.isSafeInteger(segment.lastSeq)), 'the journal rolled into sealed, indexed blocks');
  const events = await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES });
  assert.deepEqual(events.map(e => [e.seq, e.type]), [[1, 'turn_start'], [122, 'stop'], [123, 'compaction'], [124, 'turn_start'], [126, 'stop']]);
  assert.equal(events.length, 5, '121 other events were never parsed');
});

test('a boundary straddling two 64 KB reads of a raw tail is found whole', async t => {
  const { store } = openStore(t);
  // One append of a size the active file takes whole, so nothing is sealed and
  // the raw path reads it in 64 KB pieces.
  const events = [], serialized = [];
  let bytes = 0, seq = 1;
  const thought = text => { const e = event(seq, 'thought', { text }); return { e, json: JSON.stringify(e), bytes: JSON.stringify(e).length + 2 }; };
  for (;;) { const next = thought('y'.repeat(300)); if (bytes + next.bytes + 400 > 65536) break; events.push(next.e); serialized.push(next.json); bytes += next.bytes; seq++; }
  // one more, sized to end 60 bytes short of the boundary
  const probe = thought(''); const last = thought('y'.repeat(65536 - 60 - bytes - probe.bytes));
  assert.equal(bytes + last.bytes, 65536 - 60);
  events.push(last.e); serialized.push(last.json); bytes += last.bytes; seq++;
  const stop = event(seq, 'stop', { turnId: 't1', stopReason: 'end_turn', response: detail(7) });
  const stopBytes = JSON.stringify(stop).length + 2;
  assert.ok(bytes < 65536 && bytes + stopBytes > 65536, 'the stop begins in one read and ends in the next');
  events.push(stop); serialized.push(JSON.stringify(stop));
  await store.appendEvents(ID, events, serialized);
  assert.equal(store._journal(ID).segments().some(segment => segment.compressed), false);
  assert.deepEqual((await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES })).map(e => e.seq), [stop.seq]);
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
  await store.appendEvents(ID, [event(1, 'turn_start', { turnId: 't1' }), event(2, 'stop', { turnId: 't1', stopReason: 'end_turn', response: detail(9) })]);
  // a stop half-written when the process died: it mentions the type, so the search hits it
  appendFileSync(hot, '\n\n{"eventVersion":1,"seq":99,"generation":"' + GEN + '","type":"stop","turnId":"torn"');
  assert.deepEqual((await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES })).map(e => e.seq), [1, 2]);
  appendFileSync(hot, '\n' + JSON.stringify({ ...event(100, 'stop', { turnId: 'future' }), eventVersion: ACP_EVENT_VERSION + 1 }) + '\n');
  await assert.rejects(store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES }), { code: 'history_schema_unsupported' });
});

test('the types must be identifiers, and none means nothing to read', async t => {
  const { store } = openStore(t);
  await store.appendEvents(ID, turn(1, 't1'));
  assert.deepEqual(await store.scanEvents(ID, { types: [] }), []);
  assert.deepEqual(await store.scanEvents(ID), []);
  for (const types of ['stop', ['stop"'], ['a-b'], [7], [null], ['turn_start', '']])
    await assert.rejects(store.scanEvents(ID, { types }), { code: 'bad_types' });
});

test('sinceSeq reads only what is newer: an appended boundary is found, an older one is not read again', async t => {
  const { store } = openStore(t);
  const batch = [event(1, 'turn_start', { turnId: 't1' })];
  for (let seq = 2; seq <= 60; seq++) batch.push(event(seq, 'thought', { text: 'z'.repeat(500) }));
  batch.push(event(61, 'stop', { turnId: 't1', stopReason: 'end_turn', response: detail(100) }));
  await appendInBatches(store, batch);
  const first = await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES });
  const tail = store.readEvents(ID, { tail: true, limit: 1 }).lastSeq;
  assert.equal(tail, 61);
  assert.equal(first.length, 2);

  await store.appendEvents(ID, [event(62, 'turn_start', { turnId: 't2', generation: 'bbbbbbbb-1111-4222-8333-444444444444' }),
    event(63, 'text', { text: 'a reply' }),
    event(64, 'stop', { turnId: 't2', stopReason: 'end_turn', generation: 'bbbbbbbb-1111-4222-8333-444444444444', response: detail(7) })]);
  // The skip, observed. A whole-journal scan must decompress every sealed block
  // — or the spy is not in the path and "none" below would mean nothing.
  const journal = store._journal(ID), decompressed = [], readSegment = journal.readSegment.bind(journal);
  journal.readSegment = segment => { decompressed.push(segment.lastSeq); return readSegment(segment); };
  await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES });
  const sealed = journal.segments().filter(segment => segment.compressed);
  assert.ok(sealed.length >= 2 && sealed.length === decompressed.length, 'the spy sees every sealed block on a whole-journal scan');
  assert.ok(sealed.every(segment => Number.isSafeInteger(segment.lastSeq) && segment.lastSeq <= tail), 'and every sealed block is indexed, ending at or before the cut');
  decompressed.length = 0;
  const later = await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES, sinceSeq: tail });
  assert.deepEqual(later.map(e => [e.seq, e.type]), [[62, 'turn_start'], [64, 'stop']], 'only what came after the cut');
  assert.deepEqual(decompressed, [], 'a tail read decompressed no sealed block: each was skipped by its index');
  assert.deepEqual((await store.scanEvents(ID, { types: TURN_BOUNDARY_TYPES, sinceSeq: 64 })).map(e => e.seq), [], 'nothing after the end');
});

/* ---------- the ledger ---------- */

test('a boundary is noted as it is written and read back from the file, never scanned', async t => {
  const { store, scans, file } = openStore(t);
  const ledger = createTurnLedger({ store });
  live(store, ID, [event(1, 'thought', { text: 'a private thought' }), event(2, 'thought', { text: 'another', append: true })]);
  assert.equal(existsSync(file), false, 'no boundary yet, no file');
  const start = event(3, 'turn_start', { turnId: 't1' });
  live(store, ID, [start, event(4, 'thought', { text: 'a private thought', turnId: 't1' })]);
  const stop = event(6, 'stop', { turnId: 't1', stopReason: 'end_turn', text: 'the reply', response: { ...detail(5000), text: 'the reply' } });
  live(store, ID, [event(5, 'usage', { turnId: 't1', usage: { used: 10 } }), stop]);
  // The live path appends one event at a time, so a boundary's coverage is its
  // own sequence. Two appends, two lines: the second must land after the first, not over it.
  assert.deepEqual(lines(file), [
    { through: 3, event: projectBoundary(start) },
    { through: 6, event: projectBoundary(stop) },
  ]);
  assert.deepEqual(projectBoundary(stop).response, { usage: detail(5000).usage }, 'of the response, only the token detail');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /generation|private thought|the reply/, 'no generation and no content in the file');

  const first = await ledger.boundaries(ID);
  assert.deepEqual(scans, [], 'read from the file, not from the journal');
  assert.deepEqual(first.events.map(e => [e.seq, e.type]), [[3, 'turn_start'], [6, 'stop']]);
  assert.equal(first.tailSeq, 6);
  assert.equal('generation' in first.events[0], false);

  // a fork writes in batches; its boundaries are noted the same way, complete
  // through the end of the batch — the thought after them included
  await store.appendEvents(ID, [...turn(7, 't2', 9), event(10, 'thought', { text: 'after' })]);
  assert.deepEqual(lines(file).slice(2).map(record => [record.through, record.event.seq]), [[10, 7], [10, 9]]);
  assert.deepEqual((await ledger.boundaries(ID)).events.map(e => e.seq), [3, 6, 7, 9]);
  assert.deepEqual(scans, [], 'still nothing read from the journal');
  const restarted = await createTurnLedger({ store }).boundaries(ID);
  assert.deepEqual(restarted.events, (await ledger.boundaries(ID)).events, 'and from the file alone, after a restart, the same');
  assert.deepEqual(scans, []);
});

test('after a restart the ledger is read from its file: the same boundaries, nothing scanned', async t => {
  const { store, scans } = openStore(t);
  createTurnLedger({ store });
  live(store, ID, turn(1, 't1'));
  const kept = await createTurnLedger({ store }).boundaries(ID);
  assert.deepEqual(kept.events.map(e => [e.seq, e.type]), [[1, 'turn_start'], [3, 'stop']]);
  assert.equal(kept.tailSeq, 3);
  assert.deepEqual(scans, [], 'the stop was the last event: the file is complete through the end');
});

test('token_usage calls are noted with their counts and model, and read back without content', async t => {
  const { store, file, scans } = openStore(t);
  const ledger = createTurnLedger({ store });
  const start = event(1, 'turn_start', { turnId: 'v2' });
  const call = event(2, 'token_usage', { turnId: 'v2', model: 'm', usage: { totalTokens: 23, inputTokens: 20, outputTokens: 3, cachedReadTokens: 10, cachedWriteTokens: 0 }, text: 'not kept' });
  const stop = event(3, 'stop', { turnId: 'v2', stopReason: 'end_turn', busy: false, pendingTurns: 0, response: { stopReason: 'end_turn', messageId: 'm' } });
  live(store, ID, [start, call, stop]);
  assert.deepEqual(projectBoundary(call), { type: 'token_usage', seq: 2, ts: call.ts, sessionId: 'agent-session', turnId: 'v2', usage: call.usage, model: 'm' });
  assert.equal(lines(file).some(row => row.event?.type === 'token_usage'), true);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /not kept|"text"/, 'the usage counts and model travel; prompt and reply content do not');
  const kept = await ledger.boundaries(ID);
  assert.deepEqual(kept.events.map(e => [e.seq, e.type]), [[1, 'turn_start'], [2, 'token_usage'], [3, 'stop']]);
  assert.deepEqual(scans, [], 'noted as it was written; read from the file');
});
test('a boundary-only ledger file from before token_usage is ignored and the journal is scanned once more', async t => {
  const { store, scans } = openStore(t);
  const start = event(1, 'turn_start', { turnId: 'v2' });
  const call = event(2, 'token_usage', { turnId: 'v2', model: 'm', usage: { totalTokens: 23, inputTokens: 20, outputTokens: 3, cachedReadTokens: 10, cachedWriteTokens: 0 } });
  const stop = event(3, 'stop', { turnId: 'v2', stopReason: 'end_turn', busy: false, pendingTurns: 0, response: { stopReason: 'end_turn', messageId: 'm' } });
  live(store, ID, [start, call, stop]);
  // What rc.239 left under the old suffix: complete through the stop, but no token_usage call.
  appendFileSync(store.derivedPath(ID, 'turns'), JSON.stringify({ through: 3, event: projectBoundary(start) }) + '\n' + JSON.stringify({ through: 3, event: projectBoundary(stop) }) + '\n');
  const kept = await createTurnLedger({ store }).boundaries(ID);
  assert.ok(scans.length > 0, 'the new suffix does not trust the old file');
  assert.deepEqual(kept.events.map(e => e.type), ['turn_start', 'token_usage', 'stop']);
  assert.equal(existsSync(store.derivedPath(ID, LEDGER_SUFFIX)), true, 'and the rebuilt ledger is kept under the new suffix');
});
test('what follows the last boundary is read once after a restart, and marked complete', async t => {
  const { store, scans, file } = openStore(t);
  createTurnLedger({ store });
  live(store, ID, [...turn(1, 't1'), event(4, 'thought', { text: 'after the last boundary' }), event(5, 'thought', { text: 'and more' })]);
  const kept = await createTurnLedger({ store }).boundaries(ID);
  assert.deepEqual(scans, [[ID.slice(-4), 3]], 'read from where the file stopped, not from the start');
  assert.deepEqual(kept.events.map(e => e.seq), [1, 3]);
  assert.equal(kept.tailSeq, 5);
  assert.deepEqual(lines(file).at(-1), { through: 5 }, 'a mark: complete through the end, nothing new found');
  scans.length = 0;
  assert.deepEqual((await createTurnLedger({ store }).boundaries(ID)).events, kept.events);
  assert.deepEqual(scans, [], 'and the next restart has nothing to read');
});

test('a journal that grew under a build keeping no file is completed from where the file stopped', async t => {
  const { store, path, scans, file } = openStore(t);
  createTurnLedger({ store });
  live(store, ID, turn(1, 't1'));
  const before = readFileSync(file, 'latin1');
  // another store over the same directory, with no guest: a build from before the ledger
  const older = new AcpStore({ storePath: path, journalBlockBytes: 4096 });
  live(older, ID, turn(4, 't2', 4000));
  assert.equal(readFileSync(file, 'latin1'), before, 'the older build appended to the journal and wrote no ledger');
  const kept = await createTurnLedger({ store }).boundaries(ID);
  assert.deepEqual(scans.map(([, since]) => since), [3], 'only what came after the file’s last record');
  assert.deepEqual(kept.events.map(e => [e.seq, e.type]), [[1, 'turn_start'], [3, 'stop'], [4, 'turn_start'], [6, 'stop']]);
  assert.deepEqual(lines(file).slice(2).map(record => [record.through, record.event.seq]), [[6, 4], [6, 6]]);
  assert.equal(kept.tailSeq, 6);
});

test('a line that did not finish writing is cut away, and the journal is read past it', async t => {
  const { store, file } = openStore(t);
  createTurnLedger({ store });
  live(store, ID, turn(1, 't1'));
  appendFileSync(file, '\n{"through":9,"even'); // the process died mid-append
  const torn = readFileSync(file, 'latin1');
  const parsed = parseLedger(torn);
  assert.equal(parsed.whole, torn.indexOf('{"through":9,"even'), 'the file ends where its last whole line does, before the fragment');
  assert.deepEqual([parsed.events.map(e => e.seq), parsed.through], [[1, 3], 3]);
  // a boundary appended after the crash lands behind the fragment
  live(store, ID, turn(4, 't2'));
  const kept = await createTurnLedger({ store }).boundaries(ID);
  assert.deepEqual(kept.events.map(e => e.seq), [1, 3, 4, 6]);
  assert.equal(readFileSync(file, 'latin1').includes('{"through":9,"even'), false, 'the fragment is gone');
  assert.deepEqual(lines(file).map(record => [record.through, record.event.seq]), [[1, 1], [3, 3], [6, 4], [6, 6]],
    'the two whole lines as they were, then the two the read found — complete through the end');
});

test('a Session let go of is read back from its file, not from its journal', async t => {
  const { store, scans } = openStore(t);
  const ledger = createTurnLedger({ store });
  live(store, ID, turn(1, 't1'));
  const first = await ledger.boundaries(ID);
  for (let n = 0; n < 32; n++) {
    const other = 'acp_' + String(n).padStart(4, '0');
    live(store, other, turn(1, 'x'));
    await ledger.boundaries(other);
  }
  const again = ledger.boundaries(ID);
  assert.notEqual(again, first, 'evicted, and read again');
  assert.deepEqual((await again).events, first.events);
  assert.deepEqual(scans, [], 'and never from the journal');
});

// A store that answers from a table, so every read is visible.
function fakeStore(dir) {
  const journals = new Map(), reads = [];
  const all = id => journals.get(id) || [];
  return { reads, journals,
    append(id, ...events) { journals.set(id, [...all(id), ...events]); },
    store: {
      onAppend: () => () => {},
      derivedPath: id => join(dir, id + '.turns'),
      readEvents: (id, { tail } = {}) => { reads.push(['tail', id]); assert.ok(tail); const events = all(id); return { events: events.slice(-1), lastSeq: events.at(-1)?.seq || 0 }; },
      scanEvents: async (id, { types, sinceSeq }) => { reads.push(['scan', id, sinceSeq, types]); return all(id).filter(e => e.seq > sinceSeq && types.includes(e.type)); },
    } };
}

test('concurrent callers share one read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-turn-ledger-'));
  const f = fakeStore(dir), ledger = createTurnLedger({ store: f.store });
  try {
    f.append(ID, { type: 'turn_start', seq: 1, generation: GEN, text: 'dropped' });
    const [a, b] = await Promise.all([ledger.boundaries(ID), ledger.boundaries(ID)]);
    assert.equal(a, b);
    assert.equal(f.reads.filter(r => r[0] === 'scan').length, 1);
    assert.equal('generation' in a.events[0], false, 'not sent: a reconnect must not reset a whole-Session count');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failing read leaves nothing behind that a later call could mistake for a ledger', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-turn-ledger-'));
  const f = fakeStore(dir); let fail = true;
  const store = { ...f.store, scanEvents: async (id, o) => { if (fail) throw Object.assign(new Error('disk'), { code: 'EIO' }); return f.store.scanEvents(id, o); } };
  const ledger = createTurnLedger({ store });
  try {
    f.append(ID, { type: 'stop', seq: 1 });
    await assert.rejects(ledger.boundaries(ID), { code: 'EIO' });
    assert.equal(existsSync(join(dir, ID + '.turns')), false, 'no file was written');
    fail = false;
    assert.deepEqual((await ledger.boundaries(ID)).events.map(e => e.seq), [1], 'the next call reads from the start and succeeds');
    assert.deepEqual(f.reads.filter(r => r[0] === 'scan').map(r => r[2]), [0], 'one scan, from the start');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a removed Session takes its ledger with it', async t => {
  const { store, file } = openStore(t);
  createTurnLedger({ store });
  live(store, ID, turn(1, 't1'));
  store.upsert(record());
  assert.equal(store.remove(ID), true);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(store.historyPath(ID)), false);
  assert.equal(store.remove('acp_unknown'), false, 'nothing to remove is not an error');
});

test('a guest of the write path cannot fail an append, and can leave', t => {
  const { store } = openStore(t);
  let told = 0;
  const leave = store.onAppend(() => { told++; throw new Error('a guest that cannot keep up'); });
  assert.doesNotThrow(() => live(store, ID, [event(1, 'thought', { text: 'x' }), event(2, 'turn_start', { turnId: 't1' })]));
  assert.equal(told, 2);
  assert.deepEqual(store.readEvents(ID).events.map(e => e.seq), [1, 2], 'the journal holds both');
  leave(); leave();
  live(store, ID, [event(3, 'thought')]);
  assert.equal(told, 2, 'and is told no more');
  assert.throws(() => store.onAppend(null), TypeError);
  assert.throws(() => store.derivedPath(ID, '../escape'), { code: 'bad_path' });
  assert.throws(() => store.derivedPath(ID, 'Turns'), { code: 'bad_path' });
  assert.equal(store.derivedPath(ID, 'turns-2_a'), join(store.path + '.events', Buffer.from(ID).toString('hex') + '.ndjson.turns-2_a'));
});

test('prewarm reads every journal once, lets one bad journal pass, and stops where it is told', async t => {
  const { store, path, scans } = openStore(t);
  const tails = [];
  const readEvents = store.readEvents.bind(store);
  store.readEvents = (id, options) => { tails.push(id); return readEvents(id, options); };
  const ledger = createTurnLedger({ store });
  live(store, ID, turn(1, 'a'));
  // written by a store with no guest, as under a build from before the ledger: no file until read
  const older = new AcpStore({ storePath: path, journalBlockBytes: 4096 });
  live(older, 'acp_b', turn(1, 'b')); live(older, 'acp_c', turn(1, 'c'));
  for (const id of ['acp_b', 'acp_c']) assert.equal(existsSync(store.derivedPath(id, LEDGER_SUFFIX)), false);
  const scan = store.scanEvents.bind(store);
  store.scanEvents = (id, options) => id === 'acp_b' ? Promise.reject(Object.assign(new Error('disk'), { code: 'EIO' })) : scan(id, options);
  await ledger.prewarm([ID, 'acp_b', 'acp_c']).done;
  assert.equal(existsSync(store.derivedPath(ID, LEDGER_SUFFIX)), true);
  assert.equal(existsSync(store.derivedPath('acp_b', LEDGER_SUFFIX)), false, 'the unreadable one');
  assert.equal(existsSync(store.derivedPath('acp_c', LEDGER_SUFFIX)), true, 'one unreadable journal is not the others');

  // A second pass over the same Sessions reads none of them again — only the
  // one that failed, from its start, once its disk is readable.
  store.scanEvents = scan;
  scans.length = 0;
  await createTurnLedger({ store }).prewarm([ID, 'acp_b', 'acp_c']).done;
  assert.deepEqual(scans, [['cp_b', 0]], 'only the journal that has no ledger yet');
  assert.equal(existsSync(store.derivedPath('acp_b', LEDGER_SUFFIX)), true, 'and now it has one');

  // Stopped mid-pass: the read in flight finishes; the next journal is not opened.
  live(older, 'acp_d', turn(1, 'd'));
  let release; const gate = new Promise(resolve => { release = resolve; });
  store.scanEvents = async (id, options) => { await gate; return scan(id, options); };
  tails.length = 0;
  const halt = createTurnLedger({ store }).prewarm(['acp_d', 'acp_c']);
  halt(); release(); await halt.done;
  assert.equal(existsSync(store.derivedPath('acp_d', LEDGER_SUFFIX)), true, 'the read in flight finished');
  assert.deepEqual(tails, ['acp_d'], 'and the next journal was never opened');
  assert.deepEqual(await ledger.prewarm(null).done, undefined);
});

test('a store without the means to keep a file still answers, by reading the journal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-turn-ledger-'));
  try {
    const f = fakeStore(dir);
    const { onAppend, derivedPath, ...least } = f.store; // the least a store offers the Host
    const ledger = createTurnLedger({ store: least });
    f.append(ID, { type: 'stop', seq: 1 }, { type: 'stop', seq: 2 });
    assert.deepEqual((await ledger.boundaries(ID)).events.map(e => e.seq), [1, 2]);
    assert.deepEqual(f.reads.filter(r => r[0] === 'scan').map(r => r[2]), [0], 'read from the journal, from its start');
    await ledger.boundaries(ID);
    assert.equal(f.reads.filter(r => r[0] === 'scan').length, 1, 'and remembered while the journal is still');
    assert.deepEqual(await ledger.prewarm([ID]).done, undefined, 'and it can be prewarmed with nowhere to write');
    assert.deepEqual(readdirSync(dir), [], 'nothing was written anywhere');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the Host starts the pass as it comes up, most recently used first, and stops it as it goes', () => {
  const source = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
  assert.match(source, /createTurnLedger\(\{ store: runtime\.store \}\)/);
  // The pass is the recorder's own and ends with the Host (lib/remote-turn-recorder.js prewarm(ids, signal)).
  assert.match(source, /ctx\.effect\(\(\) => recorder\.prewarm\(typeof runtime\.store\.list === 'function'\s*\? runtime\.store\.list\(\)\.sort\(\(a, b\) => b\.updatedAt - a\.updatedAt\)\.map\(session => session\.id\) : \[\], lifetime\.signal\)\);/,
    'one effect: the pass runs while the plugin lives and is stopped when it is disposed');
  assert.match(source, /acpTurnBoundaries: async args => \{\s*validateTurnBoundaryArgs\(args\);\s*await record\(args\);/,
    'asked only after the binding is recorded, like every other read of a Session');
});

/* ---------- the pieces on their own ---------- */

test('projectBoundary keeps what settles a turn and its tokens — no content, no generation', () => {
  const projected = projectBoundary({ type: 'stop', seq: 9116, ts: 1, generation: GEN, eventVersion: 1, agent: 'codex', model: 'm',
    sessionId: 's', turnId: 't', requestId: 'r', submitted: true, stopReason: 'end_turn', busy: false, pendingTurns: 0,
    response: { stopReason: 'end_turn', text: 'the reply', usage: { totalTokens: 6510734 }, _meta: { quota: { token_count: { total_tokens: 6510734 } } } },
    _meta: { top: true }, text: 'a thought', summary: 'a compaction summary', native: { anything: true } });
  assert.deepEqual(Object.keys(projected).sort(), ['busy', 'pendingTurns', 'requestId', 'response', 'seq', 'sessionId', 'stopReason', 'submitted', 'ts', 'turnId', 'type']);
  assert.deepEqual(projected.response, { usage: { totalTokens: 6510734 }, _meta: { quota: { token_count: { total_tokens: 6510734 } } } },
    'of the response, only what the token detail is read from: a reply an agent put there would not travel');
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

test('parseLedger: the last whole record says how far the ledger is complete', () => {
  const whole = [{ through: 3, event: { type: 'stop', seq: 3 } }, { through: 5 }, { through: 9, event: { type: 'turn_start', seq: 9 } }, { through: 9, event: { type: 'turn_start', seq: 9 } }]
    .map(record => JSON.stringify(record) + '\n').join('');
  assert.deepEqual(parseLedger(whole), { events: [{ type: 'stop', seq: 3 }, { type: 'turn_start', seq: 9 }], through: 9, whole: whole.length },
    'marks carry nothing, and a boundary recorded twice is one');
  assert.deepEqual(parseLedger(whole + '{"through":12,"ev'), { events: [{ type: 'stop', seq: 3 }, { type: 'turn_start', seq: 9 }], through: 9, whole: whole.length }, 'a torn line is not read');
  assert.deepEqual(parseLedger(''), { events: [], through: 0, whole: 0 });
  assert.deepEqual(parseLedger('\n\n'), { events: [], through: 0, whole: 2 });
  assert.deepEqual(parseLedger('{"through":"9"}\n{"through":10}\n'), { events: [], through: 0, whole: 0 }, 'a record without a sound sequence ends the file');
  // a line is decoded from its bytes, not from the one-byte-per-character text
  const quoted = JSON.stringify({ through: 1, event: { type: 'stop', seq: 1, turnId: '轮次' } });
  assert.deepEqual(parseLedger(Buffer.from(quoted, 'utf8').toString('latin1') + '\n').events, [{ type: 'stop', seq: 1, turnId: '轮次' }]);
});

test('the request is validated before anything is read', () => {
  for (const bad of [null, 'x', {}, { id: '' }, { id: 'acp_1' }, { dshSessionId: 's' }, { id: 'a', dshSessionId: '' }, { id: 'x'.repeat(129), dshSessionId: 's' }])
    assert.throws(() => validateTurnBoundaryArgs(bad), { code: 'invalid_turn_boundary_request' });
  assert.equal(validateTurnBoundaryArgs({ id: 'acp_1', dshSessionId: 'session-1' }).id, 'acp_1');
});
