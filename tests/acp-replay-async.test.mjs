// A subscriber whose cursor is older than the Session's memory window: its backlog is read from the
// journal once, in pages, between turns of the Host, and what the Session writes meanwhile is kept.
// Nothing is contacted: the journal is a real AcpStore in a temporary directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { AcpSession, AcpStore } from '../lib/acp.js';

const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
const turn = () => new Promise(resolve => setImmediate(resolve));
const code = expected => error => error && error.code === expected;
const seqs = events => events.map(event => event.seq);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const tempDir = t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-replay-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  return dir;
};

/** A Session with `count` journaled events, the newest `maxEvents` of them in memory, counting what it reads from the journal. */
function fixture(t, { count = 2500, maxEvents = 1000, scheduleReplay } = {}) {
  const store = new AcpStore({ storePath: join(tempDir(t), 'sessions.json') });
  const reads = [];
  const readEvents = store.readEvents.bind(store);
  store.readEvents = (id, options) => {
    const page = readEvents(id, options);
    reads.push({ sinceSeq: options.sinceSeq, limit: options.limit, returned: page.events.length });
    return page;
  };
  return { store, reads, ...sessionWith(store, count, maxEvents, scheduleReplay) };
}

function sessionWith(store, count, maxEvents, scheduleReplay) {
  const options = { profile, eventStore: store, maxEvents, onEvent: event => store.appendEvent(session.id, event) };
  if (scheduleReplay) options.scheduleReplay = scheduleReplay;
  const session = new AcpSession(options);
  for (let index = 1; index <= count; index++) session._emit({ type: 'text', text: 't' + index });
  return { session };
}

/** What subscribe() handed over while the whole backlog was read in one go: the reference for every other run. */
function synchronousReplay(session, cursor) {
  const events = [];
  let page;
  do {
    page = session.eventsSince(cursor, { limit: session.maxEvents });
    events.push(...page.events);
    cursor = page.cursor;
  } while (page.hasMore);
  return events;
}

test('a stale cursor is handed the backlog once, in pages of 1000, exactly as the synchronous replay did', async t => {
  const { session, reads } = fixture(t);
  const cursor = { generation: session.generation, seq: 0 };
  const expected = synchronousReplay(session, cursor);
  assert.deepEqual(seqs(expected), range(1, 2500));
  reads.length = 0;
  const seen = [];
  const unsubscribe = session.subscribe(event => seen.push(event), { cursor });
  // The first page is handed over before subscribe() returns; the rest takes turns of the Host.
  assert.deepEqual(seqs(seen), range(1, 1000));
  assert.equal(typeof unsubscribe, 'function');
  assert.equal(session.subscribers.size, 1);
  assert.equal(await unsubscribe.replay, true);
  assert.deepEqual(seqs(seen), seqs(expected), 'every event after the cursor, each once, in journal order');
  assert.deepEqual(seqs(seen), range(1, 2500), 'strictly increasing, without a gap');
  // Pages of 1000 from the journal until the cursor reaches the memory window; no page is read twice,
  // and the last 500 events, already in memory, are not read again.
  assert.deepEqual(reads.map(read => [read.sinceSeq, read.limit]), [[0, 1000], [1000, 1000]]);
  const returned = reads.reduce((sum, read) => sum + read.returned, 0);
  assert.ok(returned >= 2000 && returned <= 2000 + reads.length, 'the journal is read once: a page may look one event ahead');
  // Live output reaches the subscriber as it is written.
  session._emit({ type: 'text', text: 'live' });
  assert.deepEqual(seqs(seen).slice(-2), [2500, 2501]);
  unsubscribe();
  assert.equal(session.subscribers.size, 0);
  session._emit({ type: 'text', text: 'unheard' });
  assert.equal(seen.length, 2501);
});

test('a cursor of an earlier generation replays the journal from its start', async t => {
  const { session, reads } = fixture(t, { count: 1500 });
  const seen = [];
  const unsubscribe = session.subscribe(event => seen.push(event), { cursor: { generation: 'previous', seq: 1200 } });
  assert.deepEqual(seqs(seen), range(1, 1000));
  assert.equal(await unsubscribe.replay, true);
  assert.deepEqual(seqs(seen), range(1, 1500));
  assert.deepEqual(reads.map(read => read.sinceSeq), [0], 'the 500 events in memory are not read from the journal');
  unsubscribe();
});

test('what the Session writes while the backlog is handed over is kept, and follows the backlog in order', async t => {
  const turns = [];
  const { session, reads } = fixture(t, { scheduleReplay: callback => turns.push(callback) });
  const seen = [];
  const unsubscribe = session.subscribe(event => seen.push(event), { cursor: { generation: session.generation, seq: 0 } });
  assert.equal(turns.length, 1, 'the rest of the backlog waits for a turn of the Host');
  assert.deepEqual(seqs(seen), range(1, 1000));
  // Written while the backlog waits: kept, not handed over ahead of the backlog.
  session._emit({ type: 'text', text: 'written during the replay' });
  assert.equal(seen.length, 1000);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(seen.length, 1000, 'other timers run; the backlog advances only when it is given its turn');
  turns.shift()();
  assert.deepEqual(seqs(seen).slice(-64), range(1001, 1064), 'a slice of 64 is handed over per turn');
  assert.equal(turns.length, 1, 'and the next turn is asked for');
  // The durable facade hands canonical events straight to the Session's subscribers; they are kept the same way.
  const canonical = { type: 'text', text: 'canonical', seq: 2502, generation: session.generation, eventVersion: 1, ts: Date.now() };
  session.eventSeq = canonical.seq;
  session.events.push(canonical);
  for (const observer of [...session.subscribers]) observer(canonical);
  assert.equal(seen.length, 1064);
  for (let guard = 0; seen.length < 2502; guard++) { assert.ok(guard < 100 && turns.length, 'the backlog keeps asking for turns until it is done'); turns.shift()(); }
  assert.deepEqual(seqs(seen), range(1, 2502), 'the backlog to its head, then what was written meanwhile, in the order it was written');
  assert.equal(await unsubscribe.replay, true);
  assert.equal(turns.length, 0, 'nothing is scheduled once the backlog has been handed over');
  session._emit({ type: 'text', text: 'live now' });
  assert.equal(seen.at(-1).seq, 2503, 'the subscriber is live');
  assert.ok(reads.every(read => read.returned <= 1000), 'no page holds more than its limit');
  unsubscribe();
});

test('with the default scheduler a slice is handed over per turn of the event loop, between other work', async t => {
  const { session } = fixture(t, { count: 1500 });
  const seen = [];
  const unsubscribe = session.subscribe(event => seen.push(event), { cursor: { generation: session.generation, seq: 0 } });
  assert.deepEqual(seqs(seen), range(1, 1000));
  // Callbacks asked for later run between the backlog's turns: the Host keeps serving while it is handed over.
  await turn();
  assert.deepEqual(seqs(seen).slice(-64), range(1001, 1064));
  await turn();
  assert.deepEqual(seqs(seen).slice(-64), range(1065, 1128));
  assert.equal(await unsubscribe.replay, true);
  assert.deepEqual(seqs(seen), range(1, 1500));
  unsubscribe();
});

test('a backlog that fits one page, or that the memory already holds, is handed over before subscribe() returns', t => {
  const { session, reads } = fixture(t, { count: 300 });
  const seen = [];
  const whole = session.subscribe(event => seen.push(event), { cursor: { generation: session.generation, seq: 0 } });
  assert.deepEqual(seqs(seen), range(1, 300));
  assert.equal(session.subscribers.size, 1);
  assert.equal(reads.length, 0, 'what is in memory is not read from the journal');
  const hot = [];
  const recent = session.subscribe(event => hot.push(event), { cursor: { generation: session.generation, seq: 295 } });
  assert.deepEqual(seqs(hot), range(296, 300));
  assert.equal(reads.length, 0, 'a hot attach reads no journal');
  const none = [];
  const live = session.subscribe(event => none.push(event), { replay: false });
  assert.deepEqual(none, []);
  session._emit({ type: 'text', text: 'one' });
  assert.deepEqual(seqs(none), [301]);
  assert.deepEqual(seqs(seen).slice(-1), [301]);
  assert.equal(session.subscribers.size, 3);
  for (const stop of [whole, recent, live]) { assert.equal(typeof stop, 'function'); assert.equal(typeof stop.replay?.then, 'function'); stop(); }
  assert.equal(session.subscribers.size, 0);
  assert.throws(() => session.subscribe(null), code('bad_request'));
});

test('unsubscribing while the backlog is handed over stops it: nothing more is read or handed over', async t => {
  const turns = [];
  const { session, reads } = fixture(t, { scheduleReplay: callback => turns.push(callback) });
  const seen = [];
  const unsubscribe = session.subscribe(event => seen.push(event), { cursor: { generation: session.generation, seq: 0 } });
  session._emit({ type: 'text', text: 'kept meanwhile' });
  assert.equal(reads.length, 1);
  unsubscribe();
  assert.equal(await unsubscribe.replay, false);
  assert.equal(session.subscribers.size, 0);
  const leftover = turns.shift();
  assert.equal(typeof leftover, 'function');
  leftover();
  unsubscribe();
  assert.equal(seen.length, 1000, 'the turn that was already asked for does nothing');
  assert.equal(reads.length, 1, 'and reads nothing');
  assert.equal(turns.length, 0);
  session._emit({ type: 'text', text: 'unheard' });
  assert.equal(seen.length, 1000);
});

test('a subscriber that leaves from inside a slice, or while its kept events are handed over, gets nothing more', async t => {
  const turns = [];
  const { session } = fixture(t, { scheduleReplay: callback => turns.push(callback) });
  const seen = [];
  let stop = null;
  stop = session.subscribe(event => { seen.push(event); if (event.seq === 1100) stop(); }, { cursor: { generation: session.generation, seq: 0 } });
  turns.shift()();
  assert.equal(seen.length, 1064);
  turns.shift()();
  assert.equal(seen.at(-1).seq, 1100, 'it left in the middle of a slice');
  assert.equal(await stop.replay, false);
  assert.equal(session.subscribers.size, 0);
  assert.equal(turns.length, 0);
  const tail = [];
  let leave = null;
  leave = session.subscribe(event => { tail.push(event); if (event.seq === 2501) leave(); }, { cursor: { generation: session.generation, seq: 0 } });
  session._emit({ type: 'text', text: 'kept 1' });
  session._emit({ type: 'text', text: 'kept 2' });
  for (let guard = 0; turns.length; guard++) { assert.ok(guard < 100); turns.shift()(); }
  assert.deepEqual(seqs(tail), range(1, 2501), 'the whole backlog, then the first of what was kept, made it leave');
  assert.equal(await leave.replay, false);
  assert.equal(session.subscribers.size, 0);
  session._emit({ type: 'text', text: 'unheard' });
  assert.equal(tail.length, 2501);
});

test('the Session letting go of its subscribers ends a backlog still being handed over', async t => {
  const turns = [];
  const { session, reads } = fixture(t, { scheduleReplay: callback => turns.push(callback) });
  const seen = [];
  const unsubscribe = session.subscribe(event => seen.push(event), { cursor: { generation: session.generation, seq: 0 } });
  assert.equal(reads.length, 1);
  await session.dispose();
  turns.shift()();
  assert.equal(await unsubscribe.replay, false);
  assert.equal(session.subscribers.size, 0);
  assert.equal(reads.length, 1);
  assert.equal(seen.length, 1000, 'the lifecycle event written at the end was not handed over');
});

test('a page that cannot be read lets the subscriber go: the first page is refused in subscribe(), a later one in the replay promise', async t => {
  const store = new AcpStore({ storePath: join(tempDir(t), 'sessions.json') });
  const readEvents = store.readEvents.bind(store);
  let failing = true;
  store.readEvents = (id, options) => {
    if (failing) throw Object.assign(new Error('journal unavailable'), { code: 'EIO' });
    return readEvents(id, options);
  };
  const turns = [];
  const { session } = sessionWith(store, 2500, 1000, callback => turns.push(callback));
  const seen = [];
  assert.throws(() => session.subscribe(event => seen.push(event), { cursor: 'bad' }), code('bad_cursor'));
  assert.equal(seen.length, 0);
  assert.equal(session.subscribers.size, 0, 'a cursor that cannot be read subscribes nothing');
  assert.throws(() => session.subscribe(event => seen.push(event), { cursor: { generation: session.generation, seq: 0 } }), code('EIO'));
  assert.equal(session.subscribers.size, 0, 'a first page that cannot be read subscribes nothing, as it always did');
  assert.equal(seen.length, 0);
  failing = false;
  const unsubscribe = session.subscribe(event => seen.push(event), { cursor: { generation: session.generation, seq: 0 } });
  assert.deepEqual(seqs(seen), range(1, 1000));
  failing = true;
  turns.shift()();
  await assert.rejects(unsubscribe.replay, code('EIO'));
  assert.equal(session.subscribers.size, 0, 'the subscriber is let go');
  assert.equal(turns.length, 0, 'and nothing more is read');
  assert.equal(seen.length, 1000);
});

const BACKLOG_MARKER = Object.freeze({ historical: true });

test('the subscriber is told what is backlog: every page of it as fn(event, { historical: true }), what is written meanwhile and after as fn(event)', async t => {
  const turns = [];
  const { session } = fixture(t, { count: 1500, scheduleReplay: callback => turns.push(callback) });
  const seen = [];
  const unsubscribe = session.subscribe((event, meta) => seen.push({ seq: event.seq, meta }), { cursor: { generation: session.generation, seq: 0 } });
  const marked = entries => { for (const entry of entries) assert.deepEqual(entry.meta, BACKLOG_MARKER, 'event ' + entry.seq); };
  // The first page, handed over before subscribe() returns.
  assert.deepEqual(seqs(seen), range(1, 1000));
  marked(seen);
  assert.ok(Object.isFrozen(seen[0].meta), 'a marker the subscriber cannot change for the next event');
  // A later page, slice by slice, as the Host gives its turns: marked the same way.
  turns.shift()();
  assert.deepEqual(seqs(seen).slice(-64), range(1001, 1064));
  marked(seen.slice(1000));
  // Written while the backlog waits: kept, and handed over after the backlog without the marker,
  // since it is live output whatever the backlog's timing.
  session._emit({ type: 'text', text: 'written during the replay' });
  for (let guard = 0; turns.length; guard++) { assert.ok(guard < 100, 'the backlog keeps asking for turns until it is done'); turns.shift()(); }
  assert.equal(await unsubscribe.replay, true);
  assert.deepEqual(seqs(seen), range(1, 1501), 'the backlog to its head, then what was written meanwhile');
  marked(seen.slice(0, 1500));
  assert.equal(seen[1500].meta, undefined, 'the kept event is live output: no second argument');
  // Live output from here on: no second argument either.
  session._emit({ type: 'text', text: 'live' });
  assert.equal(seen.at(-1).seq, 1502);
  assert.equal(seen.at(-1).meta, undefined);
  unsubscribe();
});

test('a backlog handed over in one go is marked like a later page, and a subscriber that asked for no replay is called without a second argument', t => {
  const { session } = fixture(t, { count: 800 });
  const inMemory = [];
  const fromCursor = session.subscribe((event, meta) => inMemory.push({ seq: event.seq, meta }), { cursor: { generation: session.generation, seq: 700 } });
  assert.deepEqual(seqs(inMemory), range(701, 800));
  for (const entry of inMemory) assert.deepEqual(entry.meta, BACKLOG_MARKER);
  // A whole journal that fits one page is still backlog, handed over before subscribe() returns.
  const onePage = [];
  const whole = session.subscribe((event, meta) => onePage.push({ seq: event.seq, meta }), { cursor: { generation: session.generation, seq: 0 }, replay: true });
  assert.deepEqual(seqs(onePage), range(1, 800));
  for (const entry of onePage) assert.deepEqual(entry.meta, BACKLOG_MARKER);
  const live = [];
  const fresh = session.subscribe((event, meta) => live.push({ seq: event.seq, meta }), { replay: false });
  assert.deepEqual(live, []);
  session._emit({ type: 'text', text: 'live' });
  assert.deepEqual(seqs(live), [801]);
  assert.equal(live[0].meta, undefined);
  for (const entry of [...inMemory, ...onePage].filter(entry => entry.seq === 801)) assert.equal(entry.meta, undefined);
  for (const stop of [fromCursor, whole, fresh]) stop();
  assert.equal(session.subscribers.size, 0);
});

test('a subscriber that throws on an event is still handed everything else: the backlog goes on, and so does the Session', async t => {
  const turns = [];
  const { session } = fixture(t, { count: 1100, scheduleReplay: callback => turns.push(callback) });
  const seen = [];
  let failures = 0;
  const unsubscribe = session.subscribe(event => {
    seen.push(event.seq);
    // On the first page, on a later slice, on a kept event and on live output alike.
    if (event.seq % 3 === 0 || event.seq >= 1101) { failures++; throw new Error('subscriber failed on ' + event.seq); }
  }, { cursor: { generation: session.generation, seq: 0 } });
  assert.deepEqual(seen, range(1, 1000), 'the first page is handed over whole');
  assert.ok(failures > 0);
  session._emit({ type: 'text', text: 'kept' });
  for (let guard = 0; turns.length; guard++) { assert.ok(guard < 100, 'the backlog keeps asking for turns until it is done'); turns.shift()(); }
  assert.equal(await unsubscribe.replay, true, 'a subscriber that throws does not fail or stop the backlog');
  assert.deepEqual(seen, range(1, 1101), 'every event of the backlog, then what was kept');
  session._emit({ type: 'text', text: 'live' });
  assert.deepEqual(seen.slice(-2), [1101, 1102], 'and live output afterwards');
  assert.equal(session.persistenceError, null, 'the Session itself is unaffected');
  unsubscribe();
});
