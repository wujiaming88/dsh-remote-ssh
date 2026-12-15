// Reading a journal whose reader is already at its head, and stopping before `beforeSeq` without reading past it.
// The head is what this process has written or read a journal through; a reader at or past it is answered without
// listing, pinning or reading a segment, which is what every round of a copy delivery paid before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore } from '../lib/acp-store.js';

const event = (seq, text = `event-${seq}`) => ({ eventVersion: 1, generation: 'g', seq, type: 'text', text });
const seqs = events => events.map(e => e.seq);
const collect = async stream => { const out = []; for await (const ev of stream) out.push(ev); return out; };

function fixture(t, options) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-store-head-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new AcpStore({ storePath: join(dir, 'store.json'), ...options });
}
const record = (id, eventSeq) => ({ recordVersion: 3, id, profileId: 'p', workspaceId: 'w', agent: 'claude', cwd: '/remote', remotePath: '/remote',
  configuredRemotePath: '/remote', remoteRuntimeDir: '/runtime', agentPath: '/agent', sessionId: 'session', dshSessionId: 'dsh', permission: 'default',
  requestedPermission: 'default', generation: 'g', eventSeq, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [] });
// A journal no segment of which may be listed: a reader that touches it fails the test.
const sealed = store => { store._journal = () => ({ segments() { throw new Error('the journal was listed'); } }); return store; };

test('a stream from the head, or past it, yields nothing and touches no segment; one event behind reads the journal', async t => {
  const store = fixture(t);
  for (let seq = 1; seq <= 300; seq++) store.appendEvent('journal', event(seq));
  for (const sinceSeq of [300, 301, 10_000]) {
    store.resetReadStats();
    assert.deepEqual(await collect(sealed(store).streamEvents('journal', { sinceSeq })), []);
    assert.deepEqual(store.readStats, { segmentsRead: 0, eventsRead: 0, segmentsSkipped: 0 });
  }
});

test('a stream that must read is not answered from the head: it reads, and a stream to the end learns the head', async t => {
  const store = fixture(t);
  for (let seq = 1; seq <= 50; seq++) store.appendEvent('journal', event(seq));
  assert.deepEqual(seqs(await collect(store.streamEvents('journal', { sinceSeq: 49 }))), [50], 'a reader one behind the head is answered');
  assert.deepEqual(seqs(await collect(store.streamEvents('journal', { sinceSeq: 49, beforeSeq: 60 }))), [50], 'past beforeSeq or not');
  // Nothing was appended in this way: the head is unknown until a reader has seen the journal's end.
  const other = fixture(t);
  for (let seq = 1; seq <= 50; seq++) other.appendEvent('journal', event(seq));
  other.eventHeads.clear();
  assert.deepEqual(seqs(await collect(other.streamEvents('journal', { sinceSeq: 40 }))), [41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
  assert.deepEqual(other.eventHeads.get('journal'), { seq: 50, generation: 'g' });
  other.resetReadStats();
  assert.deepEqual(await collect(other.streamEvents('journal', { sinceSeq: 50 })), []);
  assert.deepEqual(other.readStats, { segmentsRead: 0, eventsRead: 0, segmentsSkipped: 0 });
  // A stream stopped by `beforeSeq`, or cut short by its reader, did not see the end and teaches nothing.
  other.eventHeads.clear();
  await collect(other.streamEvents('journal', { sinceSeq: 40, beforeSeq: 45 }));
  assert.equal(other.eventHeads.has('journal'), false);
  other.eventHeads.clear();
  for await (const ev of other.streamEvents('journal')) { if (ev.seq === 3) break; }
  assert.equal(other.eventHeads.has('journal'), false);
  // An aborted stream is refused before anything is read, at the head or not.
  const controller = new AbortController(); controller.abort(new Error('stop streaming'));
  await assert.rejects(collect(sealed(store).streamEvents('journal', { sinceSeq: 300, signal: controller.signal })), /stop streaming/);
});

test('the head is what was appended, what a tail page saw from the newest segment, or what a forward page read to the end', async t => {
  const store = fixture(t);
  for (let seq = 1; seq <= 20; seq++) store.appendEvent('journal', event(seq));
  assert.deepEqual(store.eventHeads.get('journal'), { seq: 20, generation: 'g' }, 'an append shows the head');
  await store.appendEvents('journal', [event(21), event(22)]);
  assert.equal(store.eventHeads.get('journal').seq, 22);
  store.readEvents('journal', { tail: true, limit: 3 });
  assert.equal(store.eventHeads.get('journal').seq, 22, 'a tail page from the newest segment confirms it');
  store.eventHeads.clear();
  store.readEvents('journal', { tail: true, limit: 3 });
  assert.deepEqual(store.eventHeads.get('journal'), { seq: 22, generation: 'g' }, 'and is the first to learn it');
  store.eventHeads.clear();
  store.readEvents('journal', { sinceSeq: 10, limit: 5 });
  assert.equal(store.eventHeads.has('journal'), false, 'a forward page that stopped at its limit did not reach the end');
  store.readEvents('journal', { sinceSeq: 10, limit: 5 });
  store.readEvents('journal', { sinceSeq: 15, beforeSeq: 18 });
  assert.equal(store.eventHeads.has('journal'), false, 'nor one that stopped at beforeSeq');
  store.readEvents('journal', { sinceSeq: 12 });
  assert.deepEqual(store.eventHeads.get('journal'), { seq: 22, generation: 'g' }, 'one that read to the end did');
  store.eventHeads.clear();
  // A tail page that started from a cached offset in an older segment saw only that segment.
  store.readEvents('journal', { tail: true, beforeSeq: 10, limit: 3 });
  store.eventHeads.clear();
  assert.deepEqual(seqs(store.readEvents('journal', { tail: true, beforeSeq: 9, limit: 3 }).events), [6, 7, 8]);
  assert.equal(store.eventHeads.has('journal'), false);
});

test('a forward page at or past the head is answered without a segment, with the head it knows', t => {
  const store = fixture(t);
  for (let seq = 1; seq <= 30; seq++) store.appendEvent('journal', event(seq));
  store.resetReadStats();
  assert.deepEqual(store.readEvents('journal', { sinceSeq: 30 }), { events: [], lastSeq: 30, generation: 'g', hasMore: false, hasEarlier: false, oldestSeq: null });
  assert.deepEqual(store.readEvents('journal', { sinceSeq: 99, limit: 3, beforeSeq: 5 }), { events: [], lastSeq: 30, generation: 'g', hasMore: false, hasEarlier: false, oldestSeq: null });
  assert.deepEqual(store.readStats, { segmentsRead: 0, eventsRead: 0, segmentsSkipped: 0 });
  assert.deepEqual(seqs(store.readEvents('journal', { sinceSeq: 29 }).events), [30]);
  assert.ok(store.readStats.segmentsRead >= 1, 'one behind the head, the journal is read');
  store.resetReadStats();
  assert.deepEqual(store.readEvents('journal', { tail: true, limit: 2 }), store.readEvents('journal', { tail: true, limit: 2 }));
  store.upsert(record('journal', 30));
  store.remove('journal');
  assert.equal(store.eventHeads.has('journal'), false);
});

test('a segment that disappears while it is streamed ends the stream quietly and teaches nothing about the head', async t => {
  const store = fixture(t);
  for (let seq = 1; seq <= 30; seq++) store.appendEvent('journal', event(seq));
  store.eventHeads.clear();
  const stream = store._streamSegmentLines.bind(store);
  store._streamSegmentLines = async function* (journal, view) {
    yield* stream(journal, view);
    throw Object.assign(new Error('segment gone'), { code: 'ENOENT' });
  };
  assert.deepEqual(seqs(await collect(store.streamEvents('journal', { sinceSeq: 25 }))), [26, 27, 28, 29, 30], 'what was read before it vanished is handed over');
  assert.equal(store.eventHeads.has('journal'), false, 'a stream that lost a segment did not see the end');
  store._streamSegmentLines = async function* () { throw Object.assign(new Error('disk'), { code: 'EIO' }); };
  await assert.rejects(collect(store.streamEvents('journal')), { code: 'EIO' }, 'any other failure is still the reader’s');
});

test('a sealed block that begins at or past beforeSeq ends the stream before it is pinned; a beforeSeq in the hot tail is read to its event', async t => {
  const store = fixture(t, { journalBlockBytes: 400, journalMaxSealBytes: 1600 });
  for (let seq = 1; seq <= 300; seq++) store.appendEvent('pages', event(seq));
  const segments = store._journal('pages').segments(), sealedBlocks = segments.filter(segment => segment.compressed);
  assert.ok(sealedBlocks.length >= 20 && segments.at(-1).compressed === false, 'sealed blocks, then a raw hot tail');
  // 31 lies in a sealed block: the block that begins at or past 31 ends the stream, and the hot tail is never opened.
  assert.ok(sealedBlocks.some(segment => segment.firstSeq >= 31));
  store.resetReadStats();
  assert.deepEqual(seqs(await collect(store.streamEvents('pages', { beforeSeq: 31 }))), Array.from({ length: 30 }, (_, index) => index + 1));
  assert.equal(store.readStats.eventsRead, 30);
  assert.equal(store.readStats.segmentsSkipped, 1);
  assert.ok(store.readStats.segmentsRead <= sealedBlocks.length - 1, 'not every sealed block, and not the hot tail');
  // A beforeSeq inside the hot tail: every sealed block past it is skipped on its own and the tail is read up to its event.
  const beforeSeq = segments.at(-1).firstSeq ?? (sealedBlocks.at(-1).lastSeq + 1);
  store.resetReadStats();
  assert.deepEqual(seqs(await collect(store.streamEvents('pages', { beforeSeq }))), Array.from({ length: beforeSeq - 1 }, (_, index) => index + 1));
  assert.equal(store.readStats.eventsRead, beforeSeq, 'the event at beforeSeq is parsed to end the stream');
  assert.equal(store.readStats.segmentsSkipped, sealedBlocks.filter(segment => segment.firstSeq >= beforeSeq).length);
  assert.deepEqual(store.eventHeads.get('pages'), { seq: 300, generation: 'g' }, 'the head is what the appends showed, not what a stopped stream saw');
  // Since and before together: the same blocks are pruned, and the answer matches a forward page.
  store.resetReadStats();
  assert.deepEqual(seqs(await collect(store.streamEvents('pages', { sinceSeq: 100, beforeSeq: 111 }))), Array.from({ length: 10 }, (_, index) => index + 101));
  assert.deepEqual(seqs(store.readEvents('pages', { sinceSeq: 100, beforeSeq: 111 }).events), Array.from({ length: 10 }, (_, index) => index + 101));
});
