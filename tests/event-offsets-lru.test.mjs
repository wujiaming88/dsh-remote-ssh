// The byte-offset cache of tail pages is bounded over every Session at once: least recently read first, and within a
// Session its oldest pages. A page whose offset was let go is found by scanning a block backwards, as every page was
// before the cache existed, so nothing read after a trim differs from what a full cache would have answered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, EVENT_OFFSET_LIMIT } from '../lib/acp-store.js';

const event = (seq, text = `event-${seq}`) => ({ eventVersion: 1, generation: 'g', seq, type: 'text', text });
const seqs = events => events.map(e => e.seq);
const range = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);

function fixture(t, options) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-store-offsets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new AcpStore({ storePath: join(dir, 'store.json'), ...options });
}
const cached = store => [...store.eventOffsets.values()].reduce((sum, map) => sum + map.size, 0);

test('the default bound keeps twenty pages of a thousand events; a limit that is not usable is the default', t => {
  assert.equal(EVENT_OFFSET_LIMIT, 20_000);
  const store = fixture(t);
  assert.equal(store.eventOffsetLimit, EVENT_OFFSET_LIMIT); assert.equal(store.eventOffsetCount, 0);
  assert.equal(fixture(t, { eventOffsetLimit: 0 }).eventOffsetLimit, EVENT_OFFSET_LIMIT);
  assert.equal(fixture(t, { eventOffsetLimit: -1 }).eventOffsetLimit, EVENT_OFFSET_LIMIT);
  assert.equal(fixture(t, { eventOffsetLimit: 1.5 }).eventOffsetLimit, EVENT_OFFSET_LIMIT);
  assert.equal(fixture(t, { eventOffsetLimit: 50 }).eventOffsetLimit, 50);
});

test('over the bound, the Session read longest ago loses its oldest pages first; the Session being read keeps its own', t => {
  const store = fixture(t, { eventOffsetLimit: 300 });
  for (const id of ['a', 'b', 'c']) for (let seq = 1; seq <= 160; seq++) store.appendEvent(id, event(seq, 'x'.repeat(40)));
  const page = (id, beforeSeq) => store.readEvents(id, { tail: true, limit: 40, beforeSeq });
  const offsets = id => store.eventOffsets.get(id);
  // a and b fill two thirds of the bound.
  for (const id of ['a', 'b']) { let before; for (let index = 0; index < 3; index++) before = page(id, before).oldestSeq; }
  assert.equal(store.eventOffsetCount, 240); assert.equal(cached(store), 240);
  assert.deepEqual(range(1, 40).filter(seq => offsets('a').has(seq)), [], 'the oldest page of a was never read');
  // c's second page crosses the bound: twenty of a's entries go — the first a read, which are the oldest events of its
  // newest page — none of b's, none of c's.
  let before = page('c').oldestSeq;
  before = page('c', before).oldestSeq;
  assert.equal(store.eventOffsetCount, 300); assert.equal(cached(store), 300);
  assert.equal(offsets('a').size, 100); assert.equal(offsets('b').size, 120); assert.equal(offsets('c').size, 80);
  assert.deepEqual(range(121, 140).filter(seq => offsets('a').has(seq)), [], 'the first twenty entries a read are the first to go');
  assert.equal(offsets('a').has(120), true); assert.equal(offsets('a').has(141), true); assert.equal(offsets('a').has(41), true);
  // c goes on: a gives up its pages in the order it read them, down to the page it read last.
  before = page('c', before).oldestSeq;
  assert.equal(offsets('a').size, 60); assert.equal(offsets('a').has(81), false); assert.equal(offsets('a').has(101), true); assert.equal(offsets('a').has(61), true);
  before = page('c', before).oldestSeq;
  assert.deepEqual([...offsets('a').keys()], range(61, 80), 'only the page a read last is left');
  assert.equal(cached(store), 300);
  // a is read again: its last page is cached again (moved to the end, counted once) and the page before it is new; a
  // becomes the most recent, and b is now the Session read longest ago.
  page('a', 101);
  assert.deepEqual([...offsets('a').keys()], range(61, 100), 'twenty new entries of a, none of them let go');
  assert.equal(offsets('b').size, 100);
  assert.deepEqual(range(121, 140).filter(seq => offsets('b').has(seq)), []); assert.equal(offsets('b').has(120), true); assert.equal(offsets('b').has(141), true);
  assert.equal(cached(store), store.eventOffsetCount);
});

test('a Session alone over the bound keeps only its newest entries, and a Session let go of takes its entries with it', t => {
  const store = fixture(t, { eventOffsetLimit: 50 });
  for (let seq = 1; seq <= 100; seq++) store.appendEvent('solo', event(seq));
  store.readEvents('solo', { tail: true, limit: 100 });
  assert.equal(store.eventOffsetCount, 50); assert.equal(cached(store), 50);
  assert.equal(store.eventOffsets.get('solo').has(1), false); assert.equal(store.eventOffsets.get('solo').has(51), true);
  assert.equal(store.eventOffsets.get('solo').has(100), true);
  store.readEvents('solo', { tail: true, beforeSeq: 91, limit: 10 });
  assert.equal(store.eventOffsetCount, 50, 're-reading a page that is still cached adds nothing');
  assert.equal(store.eventOffsets.get('solo').has(51), true);
  store.upsert({ recordVersion: 3, id: 'solo', profileId: 'p', workspaceId: 'w', agent: 'claude', cwd: '/remote', remotePath: '/remote', configuredRemotePath: '/remote',
    remoteRuntimeDir: '/runtime', agentPath: '/agent', sessionId: 'session', dshSessionId: 'dsh', permission: 'default', requestedPermission: 'default', generation: 'g',
    eventSeq: 100, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [] });
  assert.equal(store.remove('solo'), true);
  assert.equal(store.eventOffsetCount, 0); assert.equal(store.eventOffsets.has('solo'), false); assert.equal(store.eventHeads.has('solo'), false);
});

test('a page whose offset was let go is read by scanning backwards, and the answer is the same', t => {
  const store = fixture(t, { eventOffsetLimit: 60 });
  for (let seq = 1; seq <= 400; seq++) store.appendEvent('pages', event(seq, 'y'.repeat(60)));
  const full = fixture(t);
  for (let seq = 1; seq <= 400; seq++) full.appendEvent('pages', event(seq, 'y'.repeat(60)));
  const walk = target => { const out = []; let before; do { const page = target.readEvents('pages', { tail: true, limit: 20, beforeSeq: before }); out.unshift(...seqs(page.events)); before = page.oldestSeq; } while (before > 1); return out; };
  assert.deepEqual(walk(store), Array.from({ length: 400 }, (_, index) => index + 1));
  assert.deepEqual(walk(full), Array.from({ length: 400 }, (_, index) => index + 1));
  assert.ok(store.eventOffsetCount <= 60); assert.equal(full.eventOffsetCount, 400);
  // Reading the same page again, cached or not, is the same page.
  for (const beforeSeq of [201, 61, 2]) assert.deepEqual(seqs(store.readEvents('pages', { tail: true, limit: 20, beforeSeq }).events), seqs(full.readEvents('pages', { tail: true, limit: 20, beforeSeq }).events));
});

test('a change of layout or a shrink empties the cache of that Session and the count follows', t => {
  const store = fixture(t, { eventOffsetLimit: 1000, journalBlockBytes: 400, journalMaxSealBytes: 1600 });
  for (let seq = 1; seq <= 40; seq++) store.appendEvent('rolling', event(seq));
  store.readEvents('rolling', { tail: true, limit: 30 });
  const count = store.eventOffsetCount;
  assert.ok(count > 0 && count <= 30);
  // More appends seal the active block: the layout changes, and the offsets of the old layout are dropped.
  for (let seq = 41; seq <= 120; seq++) store.appendEvent('rolling', event(seq));
  store.readEvents('rolling', { tail: true, limit: 30 });
  assert.equal(store.eventOffsetCount, store.eventOffsets.get('rolling').size);
  assert.equal(cached(store), store.eventOffsetCount);
  assert.ok(store.eventOffsets.get('rolling').size <= 30, 'only the page read after the change is cached');
});
