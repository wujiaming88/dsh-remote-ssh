import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, JOURNAL_BATCH_MAX_BYTES, JOURNAL_BATCH_MAX_EVENTS, JOURNAL_CRITICAL_TYPES } from '../lib/acp-store.js';

const event = (seq, type = 'thought', text = `t-${seq}`) => ({ eventVersion: 1, generation: 'g', seq, ts: seq, type, text });
const entry = ev => '\n' + JSON.stringify(ev) + '\n';
const entries = events => events.map(entry).join('');
const seqs = events => events.map(ev => ev.seq);
const range = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);
const id = 'batch';

// A store whose journals fsync through a counter, so a test can say how many
// writes reached the disk without timing anything.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-journal-batch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const syncs = [];
  const store = new AcpStore({ storePath: join(dir, 'store.json'), journalDurable: true,
    journalBlockBytes: 64 * 1024 * 1024, journalMaxSealBytes: 64 * 1024 * 1024, journalSyncFile: () => { syncs.push(syncs.length); } });
  const file = store.historyPath(id);
  return { store, syncs, file };
}

test('a thousand events cost a handful of fsyncs, each batch one write, and the journal bytes are exact', async t => {
  const { store, syncs, file } = fixture(t);
  const events = range(1, 1000).map(seq => event(seq));
  await store.appendEvents(id, events);
  assert.equal(JOURNAL_BATCH_MAX_EVENTS, 256);
  assert.equal(syncs.length, Math.ceil(events.length / JOURNAL_BATCH_MAX_EVENTS), 'one fsync per batch, the last one after the window');
  assert.ok(syncs.length * 10 < events.length, 'far fewer fsyncs than events');
  assert.equal(readFileSync(file, 'utf8'), entries(events), 'the batches are exactly the per-event bytes, in order');
  assert.deepEqual(seqs(store.readEvents(id, { limit: 1000 }).events), range(1, 1000));

  const bytes = Buffer.byteLength(JSON.stringify(event(1001, 'thought', 'y'.repeat(16 * 1024)))) + 2;
  const perBatch = Math.ceil(JOURNAL_BATCH_MAX_BYTES / bytes);
  const big = (first, count) => range(first, first + count - 1).map(seq => event(seq, 'thought', 'y'.repeat(16 * 1024)));
  let mark = syncs.length;
  const full = store.appendEvents(id, big(1001, perBatch));
  assert.equal(syncs.length, mark + 1, 'a batch at the byte limit is written inside the call, without waiting');
  await full;
  assert.equal(syncs.length, mark + 1);
  mark = syncs.length;
  const overflowing = store.appendEvents(id, big(1001 + perBatch, perBatch + 2));
  assert.equal(syncs.length, mark + 1, 'the full batch went out at once');
  await overflowing;
  assert.equal(syncs.length, mark + 2, 'the remainder followed after the window');
});

test('a promise settles only once its batch is on disk, and the window flushes what is waiting', async t => {
  const { store, syncs, file } = fixture(t);
  const seen = [];
  store.onAppend((key, events) => seen.push([key, ...seqs(events)]));
  let settled = false;
  const pending = store.appendEvents(id, [event(1)]).then(() => { settled = true; });
  assert.equal(settled, false);
  assert.equal(syncs.length, 0);
  assert.equal(existsSync(file), false);
  await pending;
  assert.equal(settled, true);
  assert.equal(syncs.length, 1);
  assert.equal(readFileSync(file, 'utf8'), entry(event(1)));
  assert.deepEqual(seen, [[id, 1]]);
});

test('critical events bypass the window and take the waiting batch with them', async t => {
  const { store, syncs, file } = fixture(t);
  const seen = [];
  store.onAppend((key, events) => seen.push(seqs(events)));
  await store.appendEvents(id, [event(1)]);
  let seq = 2;
  for (const type of ['turn_start', 'user_message', 'stop', 'error', 'queue_snapshot', 'steering_result']) {
    assert.equal(JOURNAL_CRITICAL_TYPES.has(type), true);
    const waiting = event(seq++, 'thought'), critical = event(seq++, type);
    const before = syncs.length, disk = readFileSync(file, 'utf8');
    const first = store.appendEvents(id, [waiting]);
    assert.equal(syncs.length, before, 'an ordinary event waits for the window');
    const second = store.appendEvents(id, [critical]);
    assert.equal(syncs.length, before + 1, `${type} is written inside the call that queued it`);
    await Promise.all([first, second]);
    assert.equal(syncs.length, before + 1, 'the waiting event went in the same write');
    assert.equal(readFileSync(file, 'utf8'), disk + entries([waiting, critical]));
  }
  assert.equal(JOURNAL_CRITICAL_TYPES.size, 6);
  assert.deepEqual(seen[0], [1]);
  assert.ok(seen.slice(1).every(batch => batch.length === 2), 'each critical flush carried the waiting event');
  assert.deepEqual(seen.flat(), range(1, seq - 1));
  // A whole call that holds a critical event is gathered first: its guests see one batch, complete through the call's last event.
  const before = syncs.length, disk = readFileSync(file, 'utf8');
  const gathered = [event(seq++, 'thought'), event(seq++, 'turn_start'), event(seq++, 'thought'), event(seq++, 'stop'), event(seq++, 'thought')];
  const whole = store.appendEvents(id, gathered);
  assert.equal(syncs.length, before + 1, 'written inside the call, without the window');
  await whole;
  assert.equal(readFileSync(file, 'utf8'), disk + entries(gathered));
  assert.deepEqual(seen.at(-1), gathered.map(ev => ev.seq));
});

test('a write that fails rejects its whole batch, tells no guest, writes nothing, and leaves later appends working', async t => {
  const { store, syncs, file } = fixture(t);
  const seen = [];
  store.onAppend((key, events) => seen.push(seqs(events)));
  await store.appendEvents(id, [event(1)]);
  // A journal file that is no longer private fails the journal's own check before a byte is written.
  chmodSync(file, 0o644);
  const waiting = store.appendEvents(id, [event(2)]);
  const forced = store.appendEvents(id, [event(3, 'stop')]);
  await assert.rejects(forced, { code: 'unsafe_file' });
  await assert.rejects(waiting, { code: 'unsafe_file' });
  assert.throws(() => store.appendEvent(id, event(4)), { code: 'unsafe_file' });
  const beforeSync = store.appendEvents(id, [event(5)]);
  assert.throws(() => store.appendEvent(id, event(6)), { code: 'unsafe_file' });
  await assert.rejects(beforeSync, { code: 'unsafe_file' });
  const flushed = store.appendEvents(id, [event(8)]).catch(error => error);
  assert.throws(() => store.flush(id), { code: 'unsafe_file' });
  assert.equal((await flushed).code, 'unsafe_file');
  assert.deepEqual(seen, [[1]], 'no guest was told of a failed batch');
  assert.equal(readFileSync(file, 'utf8'), entry(event(1)), 'nothing of a failed batch reached the journal');
  chmodSync(file, 0o600);
  const before = syncs.length;
  await store.appendEvents(id, [event(7)]);
  assert.equal(syncs.length, before + 1);
  assert.deepEqual(seqs(store.readEvents(id).events), [1, 7]);
  assert.deepEqual(seen, [[1], [7]]);
});

test('guests see each whole batch, in order, only after it is on disk', async t => {
  const { store, file } = fixture(t);
  const batches = [];
  store.onAppend((key, events) => {
    assert.equal(key, id);
    assert.equal(readFileSync(file, 'utf8').endsWith(entries(events)), true, 'the batch is on disk when the guest is told');
    batches.push(seqs(events));
  });
  const events = range(1, 300).map(seq => event(seq));
  await store.appendEvents(id, events);
  assert.deepEqual(batches, [range(1, JOURNAL_BATCH_MAX_EVENTS), range(JOURNAL_BATCH_MAX_EVENTS + 1, 300)]);
  assert.equal(readFileSync(file, 'utf8'), entries(events));
});

test('a synchronous append writes the waiting asynchronous batch first, in order', async t => {
  const { store, syncs, file } = fixture(t);
  const batches = [];
  store.onAppend((key, events) => batches.push(seqs(events)));
  await store.appendEvents(id, [event(1)]);
  const waiting = store.appendEvents(id, [event(2), event(3)]);
  const before = syncs.length;
  store.appendEvent(id, event(4));
  assert.equal(syncs.length, before + 1, 'one write held the waiting batch and the synchronous event');
  assert.equal(readFileSync(file, 'utf8'), entries([1, 2, 3, 4].map(seq => event(seq))));
  assert.deepEqual(batches, [[1], [2, 3, 4]]);
  await waiting;
  assert.deepEqual(batches, [[1], [2, 3, 4]]);
  assert.throws(() => store.appendEvent(id, { ...event(5), eventVersion: 2 }), { code: 'history_schema_unsupported' });
  assert.deepEqual(seqs(store.readEvents(id).events), [1, 2, 3, 4], 'an invalid event is not queued');
});

test('direct readers flush the open batch before touching the disk', async t => {
  const { store, file } = fixture(t);
  await store.appendEvents(id, [event(1)]);
  void store.appendEvents(id, [event(2)]);
  assert.deepEqual(seqs(store.readEvents(id).events), [1, 2]);
  void store.appendEvents(id, [event(3)]);
  assert.equal(typeof store.historyPath(id), 'string');
  assert.equal(readFileSync(file, 'utf8').endsWith(entry(event(3))), true);
  void store.appendEvents(id, [event(4)]);
  assert.ok(store.segmentsOf(id).length >= 1);
  assert.equal(readFileSync(file, 'utf8').endsWith(entry(event(4))), true);
  void store.appendEvents(id, [event(5)]);
  assert.deepEqual(seqs(await store.scanEvents(id, { types: ['thought'] })), [1, 2, 3, 4, 5]);
  void store.appendEvents(id, [event(6)]);
  const streamed = [];
  for await (const ev of store.streamEvents(id)) streamed.push(ev.seq);
  assert.deepEqual(streamed, [1, 2, 3, 4, 5, 6]);
  void store.appendEvents(id, [event(7)]);
  assert.deepEqual(await store.compactBase(id), { compressed: 0, bytes: 0 });
  void store.appendEvents(id, [event(8)]);
  store.flush(id);
  assert.equal(readFileSync(file, 'utf8').endsWith(entry(event(8))), true);
  assert.deepEqual(seqs(store.readEvents(id).events), range(1, 8));
});

test('a blocked events directory rejects the queued batch without keeping it, and the next append retries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-journal-batch-blocked-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storePath = join(dir, 'store.json');
  writeFileSync(storePath + '.events', 'not a directory');
  const store = new AcpStore({ storePath });
  const blocked = error => ['EEXIST', 'ENOTDIR'].includes(error.code);
  await assert.rejects(store.appendEvents('retry', [event(1), event(2, 'stop')]), blocked);
  assert.equal(store.eventDirectoryReady, null);
  await assert.rejects(store.appendEvents('retry', [event(3)]), blocked);
  assert.equal(store.eventDirectoryReady, null);
  unlinkSync(storePath + '.events');
  await store.appendEvents('retry', [event(4)]);
  assert.deepEqual(seqs(store.readEvents('retry').events), [4], 'the rejected events were not kept for a later write');
});

test('removing a Session rejects the batch that still waited for it', async t => {
  const { store } = fixture(t);
  const record = { recordVersion: 3, id, profileId: 'p', workspaceId: 'w', agent: 'claude', cwd: '/tmp', remotePath: '/tmp', configuredRemotePath: '/tmp',
    remoteRuntimeDir: '/tmp', agentPath: '/tmp/agent', sessionId: 's', dshSessionId: 'd', permission: '', requestedPermission: '', generation: 'g',
    eventSeq: 0, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [] };
  store.upsert(record);
  const waiting = store.appendEvents(id, [event(1)]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.remove(id), true);
  await assert.rejects(waiting, { code: 'journal_removed' });
  assert.equal(store.batches.size, 0);
});
