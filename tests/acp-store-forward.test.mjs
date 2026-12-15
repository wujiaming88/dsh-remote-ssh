import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { AcpStore } from '../lib/acp-store.js';

const event = seq => ({ eventVersion: 1, generation: 'g', seq, ts: seq * 10, type: seq % 10 === 0 ? 'stop' : 'text', text: `e${seq}` });
const seqs = events => events.map(ev => ev.seq);
const range = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);
const comparable = page => { const { firstOffset, ...rest } = page; return rest; };

function fixture(t, options) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-store-forward-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new AcpStore({ storePath: join(dir, 'store.json'), ...options });
}

// A journal written through many small sealed blocks, and a reference scan
// of its raw bytes that reads everything and filters in memory.
function multiBlockJournal(t) {
  const store = fixture(t, { journalBlockBytes: 400, journalMaxSealBytes: 1600 }), id = 'pages';
  const expected = range(1, 300).map(event);
  for (const ev of expected) store.appendEvent(id, ev);
  const segments = store._journal(id).segments(), sealed = segments.filter(segment => segment.compressed);
  assert.ok(sealed.length >= 20, 'the journal is spread over many indexed blocks');
  const all = [];
  for (const segment of segments) {
    const raw = segment.compressed ? gunzipSync(readFileSync(segment.path)) : readFileSync(segment.path);
    for (const line of raw.toString('utf8').split('\n')) if (line.trim()) all.push(JSON.parse(line));
  }
  assert.deepEqual(seqs(all), range(1, 300));
  const naive = ({ sinceSeq = 0, beforeSeq, limit = 1000 }) => {
    const matched = all.filter(ev => ev.seq > Number(sinceSeq) && (beforeSeq == null || ev.seq < Number(beforeSeq)));
    return { events: matched.slice(0, limit), hasMore: matched.length > limit, oldestSeq: matched[0]?.seq || null };
  };
  const sizes = sealed.map(segment => segment.eventCount);
  return { store, id, expected, segments, sealed, minBlock: Math.min(...sizes), maxBlock: Math.max(...sizes), naive };
}

async function collect(stream) {
  const events = [];
  for await (const ev of stream) events.push(ev);
  return events;
}

test('forward pages read only the blocks that can hold them, stop at the limit + 1, and match a naive scan', t => {
  const { store, id, segments, minBlock, maxBlock, naive } = multiBlockJournal(t);
  const limit = 25, totals = { segmentsRead: 0, eventsRead: 0, segmentsSkipped: 0 };
  let sinceSeq = 0, pages = 0;
  for (;;) {
    store.resetReadStats();
    const page = store.readEvents(id, { sinceSeq, limit }), reference = naive({ sinceSeq, limit });
    assert.deepEqual(seqs(page.events), seqs(reference.events));
    assert.equal(page.hasMore, reference.hasMore);
    assert.equal(page.oldestSeq, reference.oldestSeq);
    assert.equal(page.hasEarlier, false);
    assert.ok(store.readStats.eventsRead <= limit + 1 + maxBlock - 1, `page ${pages}: read ${store.readStats.eventsRead} events for at most ${limit + 1} matches`);
    assert.ok(store.readStats.segmentsRead <= Math.ceil((limit + 1) / minBlock) + 1, `page ${pages}: read ${store.readStats.segmentsRead} blocks`);
    assert.equal(typeof page.generation, 'string');
    for (const key of Object.keys(totals)) totals[key] += store.readStats[key];
    pages++;
    if (!page.hasMore) break;
    sinceSeq = page.events.at(-1).seq;
  }
  assert.equal(pages, 12);
  assert.ok(totals.eventsRead <= 300 + pages * (maxBlock - 1), `read ${totals.eventsRead} events over ${pages} pages; a scan per page would read ${pages * 300}`);
  assert.ok(totals.segmentsRead * 10 < pages * segments.length, `read ${totals.segmentsRead} blocks over ${pages} pages; a scan per page would read ${pages * segments.length}`);

  store.resetReadStats();
  const first = store.readEvents(id, { limit: 5 });
  assert.deepEqual(seqs(first.events), range(1, 5));
  assert.equal(first.hasMore, true);
  assert.equal(store.readStats.eventsRead, 6, 'the extra match that proves hasMore is the last line read');
  assert.ok(store.readStats.segmentsRead <= 2);

  store.resetReadStats();
  const whole = store.readEvents(id, { limit: 1000 });
  assert.deepEqual(seqs(whole.events), range(1, 300));
  assert.equal(whole.hasMore, false);
  assert.equal(whole.lastSeq, 300, 'a page that reaches the end reports the journal head');
  assert.equal(whole.generation, 'g');
  assert.equal(store.readStats.eventsRead, 300);
  assert.equal(store.readStats.segmentsRead, segments.length);
  assert.equal(store.readStats.segmentsSkipped, 0);
});

test('sinceSeq skips the sealed blocks wholly at or before it and beforeSeq stops at the first event past it', t => {
  const { store, id, sealed, minBlock, maxBlock, naive } = multiBlockJournal(t);
  store.resetReadStats();
  const late = store.readEvents(id, { sinceSeq: 290, limit: 100 });
  assert.deepEqual(seqs(late.events), seqs(naive({ sinceSeq: 290, limit: 100 }).events));
  assert.equal(late.hasMore, false);
  assert.equal(store.readStats.segmentsSkipped, sealed.filter(segment => segment.lastSeq <= 290).length);
  assert.ok(store.readStats.segmentsRead >= Math.ceil(10 / maxBlock) - 1 && store.readStats.segmentsRead <= Math.ceil(10 / minBlock) + 1);
  assert.equal(late.lastSeq, 300);
  assert.equal(late.generation, 'g');

  store.resetReadStats();
  const bounded = store.readEvents(id, { beforeSeq: 31, limit: 1000 });
  assert.deepEqual(seqs(bounded.events), range(1, 30));
  assert.equal(bounded.hasMore, false);
  assert.equal(store.readStats.eventsRead, 31, 'reading stops at the first event at or past beforeSeq');
  assert.ok(store.readStats.segmentsRead >= Math.ceil(31 / maxBlock) && store.readStats.segmentsRead <= Math.ceil(31 / minBlock));

  store.resetReadStats();
  const window = store.readEvents(id, { sinceSeq: 100, beforeSeq: 111, limit: 1000 });
  assert.deepEqual(seqs(window.events), range(101, 110));
  assert.equal(store.readStats.segmentsSkipped, segmentsOutside(sealed, 100, 111));
});

// Sealed blocks indexed wholly outside (sinceSeq, beforeSeq): what a reader must not decompress.
function segmentsOutside(sealed, since, before) {
  return sealed.filter(segment => segment.lastSeq <= since || segment.firstSeq >= before).length;
}

test('pruned forward pages and streams agree with a single-file layout and a naive scan', async t => {
  const { store, id, naive } = multiBlockJournal(t);
  const legacy = fixture(t, { journalBlockBytes: 4 * 1024 * 1024, journalMaxSealBytes: 4 * 1024 * 1024 });
  for (const seq of range(1, 300)) legacy.appendEvent('pages', event(seq));
  assert.equal(legacy._journal('pages').segments().length, 1);
  for (const options of [{ limit: 1000 }, { sinceSeq: 40, beforeSeq: 121, limit: 9 }, { sinceSeq: 125, limit: 100 }, { sinceSeq: 7, limit: 13 },
    { beforeSeq: 3, limit: 1000 }, { sinceSeq: 299, limit: 1000 }, { sinceSeq: 300, limit: 10 }, { sinceSeq: 1, beforeSeq: 2, limit: 1 }]) {
    store.resetReadStats();
    const pruned = store.readEvents(id, options), plain = legacy.readEvents('pages', options), reference = naive(options);
    assert.deepEqual(comparable(pruned), comparable(plain), JSON.stringify(options));
    assert.deepEqual({ events: pruned.events, hasMore: pruned.hasMore, oldestSeq: pruned.oldestSeq }, reference, JSON.stringify(options));
    assert.equal(pruned.hasEarlier, false);
    // Head values come from what a page read. Only a page that neither stopped
    // early nor pruned a block has seen the whole journal; segments past an
    // early stop are never visited, so they count as neither read nor skipped.
    if (options.beforeSeq == null && !pruned.hasMore && !store.readStats.segmentsSkipped) {
      assert.equal(pruned.lastSeq, 300, JSON.stringify(options));
      assert.equal(pruned.generation, 'g', JSON.stringify(options));
    } else assert.ok(pruned.lastSeq >= (pruned.events.at(-1)?.seq || 0), JSON.stringify(options));
  }
  for (const options of [{ sinceSeq: 50, beforeSeq: 60 }, { beforeSeq: 2 }, { sinceSeq: 299 }, {}]) {
    store.resetReadStats();
    const streamed = await collect(store.streamEvents(id, options));
    assert.deepEqual(seqs(streamed), seqs(naive(options).events), JSON.stringify(options));
    assert.deepEqual(streamed, await collect(legacy.streamEvents('pages', options)), JSON.stringify(options));
  }
});

test('streamEvents skips the sealed blocks outside its range and stops past beforeSeq', async t => {
  const { store, id, sealed, segments, minBlock, maxBlock } = multiBlockJournal(t);
  store.resetReadStats();
  assert.deepEqual(seqs(await collect(store.streamEvents(id, { beforeSeq: 31 }))), range(1, 30));
  // A sealed block that begins at or past beforeSeq ends the stream before it is pinned or parsed: the event at 31 is
  // parsed only when it lies in the unindexed hot tail. The blocks after such a one are never visited, so — like the
  // segments past an early stop above — they count as neither read nor skipped.
  const stopBlock = sealed.findIndex(segment => segment.firstSeq >= 31);
  const read = stopBlock >= 0 ? 30 : 31;
  assert.equal(store.readStats.eventsRead, read);
  assert.ok(store.readStats.segmentsRead >= Math.ceil(read / maxBlock) && store.readStats.segmentsRead <= Math.ceil(read / minBlock));
  assert.equal(store.readStats.segmentsSkipped, stopBlock >= 0 ? 1 : segmentsOutside(sealed, 0, 31));

  store.resetReadStats();
  assert.deepEqual(seqs(await collect(store.streamEvents(id, { sinceSeq: 290 }))), range(291, 300));
  assert.equal(store.readStats.segmentsSkipped, sealed.filter(segment => segment.lastSeq <= 290).length);
  assert.ok(store.readStats.segmentsRead >= Math.ceil(10 / maxBlock) - 1 && store.readStats.segmentsRead <= Math.ceil(10 / minBlock) + 1);

  store.resetReadStats();
  assert.deepEqual(seqs(await collect(store.streamEvents(id, { sinceSeq: 100, beforeSeq: 111 }))), range(101, 110));
  // Every block before sinceSeq is skipped on its own; the first block at or past beforeSeq is the one that ends the
  // stream, and the blocks after it are never visited.
  assert.equal(store.readStats.segmentsSkipped, sealed.filter(segment => segment.lastSeq <= 100).length + Math.min(1, sealed.filter(segment => segment.firstSeq >= 111).length));
  assert.ok(store.readStats.segmentsRead <= Math.ceil(10 / minBlock) + 2, 'nothing after the block that ends the stream is read');

  store.resetReadStats();
  assert.deepEqual(seqs(await collect(store.streamEvents(id))), range(1, 300));
  assert.equal(store.readStats.segmentsSkipped, 0);
  assert.equal(store.readStats.segmentsRead, segments.length);
});

test('scanEvents and tail pages count the blocks they skip', async t => {
  const { store, id, sealed, segments } = multiBlockJournal(t);
  store.resetReadStats();
  assert.deepEqual(seqs(await store.scanEvents(id, { types: ['stop'], sinceSeq: 295 })), [300]);
  assert.equal(store.readStats.segmentsSkipped, sealed.filter(segment => segment.lastSeq <= 295).length);
  assert.ok(store.readStats.segmentsRead <= 2);
  store.resetReadStats();
  assert.equal((await store.scanEvents(id, { types: ['stop'] })).length, 30);
  assert.equal(store.readStats.segmentsSkipped, 0);
  assert.equal(store.readStats.segmentsRead, segments.length);

  store.resetReadStats();
  assert.deepEqual(seqs(store.readEvents(id, { tail: true, limit: 5 }).events), range(296, 300));
  assert.ok(store.readStats.segmentsRead <= 2, 'the hot tail and at most one block before it');
  assert.equal(store.readStats.segmentsSkipped, 0);
  store.resetReadStats();
  assert.deepEqual(seqs(store.readEvents(id, { tail: true, beforeSeq: 100, sinceSeq: 90, limit: 5 }).events), range(95, 99));
  // Newest first: every block at or past beforeSeq is visited and skipped, the hot tail is read for the head, and the blocks before sinceSeq are never reached.
  assert.equal(store.readStats.segmentsSkipped, sealed.filter(segment => segment.firstSeq >= 100).length);
  assert.ok(store.readStats.segmentsRead <= 3);
  assert.deepEqual(Object.keys(store.resetReadStats()).sort(), ['eventsRead', 'segmentsRead', 'segmentsSkipped']);
  assert.deepEqual(store.readStats, { segmentsRead: 0, eventsRead: 0, segmentsSkipped: 0 });
});
