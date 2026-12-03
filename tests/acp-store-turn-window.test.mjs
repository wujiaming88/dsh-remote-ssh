import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore } from '../lib/acp-store.js';

// Turn-aligned history paging, modelled on the native DSH window
// (minMessages + minTurns, cut on a turn boundary). The previous fixed
// event-count page cut turns in half and covered only ~2 turns per page, which
// is what made history feel like "only the latest turn is reachable".
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-turn-pages-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new AcpStore({ storePath: join(dir, 'store.json') });
}
const ev = (seq, type, text) => ({ eventVersion: 1, generation: 'g', seq, type, text });
// `turns` turns of `per` events each; each turn begins with a turn_start.
function journal(store, id, turns, per) {
  let seq = 1;
  for (let t = 1; t <= turns; t++) {
    store.appendEvent(id, ev(seq++, 'turn_start', 'turn ' + t));
    for (let k = 1; k < per; k++) store.appendEvent(id, ev(seq++, 'text', `t${t}-${k}`));
  }
  return seq - 1;
}
const turnOf = seq => Math.floor((seq - 1) / 20) + 1;   // for per=20

test('a turn-aligned page ends on a turn boundary and covers whole turns', t => {
  const store = fixture(t), id = 'aligned';
  journal(store, id, 10, 20);                       // 200 events, turns of 20
  const page = store.readEvents(id, { tail: true, limit: 2000, turnWindow: { minTurns: 3 } });
  const seqs = page.events.map(e => e.seq);
  // Exactly the last 3 whole turns: turns 8,9,10 => seq 141..200.
  assert.deepEqual([seqs[0], seqs.at(-1)], [141, 200]);
  assert.equal(page.events[0].type, 'turn_start', 'page begins at a turn boundary');
  assert.equal(page.events.filter(e => e.type === 'turn_start').length, 3, 'exactly minTurns turn starts');
  assert.equal(page.hasEarlier, true, 'older turns remain');
  assert.equal(page.oldestSeq, 141);
});

test('walking backwards with turnWindow yields disjoint whole turns down to seq 1', t => {
  const store = fixture(t), id = 'walk';
  journal(store, id, 10, 20);
  let before = null, all = [], pages = 0;
  for (;;) {
    const page = store.readEvents(id, { tail: true, beforeSeq: before, limit: 2000, turnWindow: { minTurns: 3 } });
    assert.equal(page.events[0]?.type, 'turn_start', 'every page starts on a boundary');
    all = [...page.events.map(e => e.seq), ...all]; pages++;
    if (!page.hasEarlier) break;
    before = page.oldestSeq; assert.ok(Number.isSafeInteger(before) && before >= 1);
  }
  assert.deepEqual(all, Array.from({ length: 200 }, (_, i) => i + 1), 'no gaps, no duplicates, every event');
  assert.equal(all[0], 1, 'reached the very first event');
  assert.equal(pages, 4, '10 turns / 3 per page => 3,3,3,1');
});

test('the last page holds the remaining turns and reports no earlier history', t => {
  const store = fixture(t), id = 'last';
  journal(store, id, 4, 20);
  const page = store.readEvents(id, { tail: true, beforeSeq: 41, limit: 2000, turnWindow: { minTurns: 3 } });
  assert.deepEqual([page.events[0].seq, page.events.at(-1).seq], [1, 40], 'the first two turns');
  assert.equal(page.hasEarlier, false, 'nothing before seq 1');
});

test('the hard limit still caps a page when turns are huge', t => {
  const store = fixture(t), id = 'cap';
  journal(store, id, 5, 200);                       // 1000 events, turns of 200
  const page = store.readEvents(id, { tail: true, limit: 250, turnWindow: { minTurns: 3 } });
  assert.equal(page.events.length, 250, 'ceiling honoured');
  assert.equal(page.hasEarlier, true);
  // The ceiling may cut mid-turn; that is the documented fallback, not a bug.
  assert.equal(page.events.at(-1).seq, 1000);
});

test('without turnWindow the legacy fixed-count behaviour is unchanged', t => {
  const store = fixture(t), id = 'legacy';
  journal(store, id, 10, 20);
  const page = store.readEvents(id, { tail: true, limit: 50 });
  assert.equal(page.events.length, 50);
  assert.deepEqual([page.events[0].seq, page.events.at(-1).seq], [151, 200]);
  assert.equal(page.hasEarlier, true);
  const single = store.readEvents(id, { tail: true, limit: 500 });
  assert.equal(single.events.length, 200); assert.equal(single.hasEarlier, false);
});

test('a page stopped by the turn rule still reports hasEarlier (the stranding bug)', t => {
  const store = fixture(t), id = 'strand';
  journal(store, id, 6, 20);                        // 120 events
  // Page is far smaller than `limit`, so a `>= limit` test would wrongly say
  // "no earlier history" and the reader could never page again.
  const page = store.readEvents(id, { tail: true, limit: 1000, turnWindow: { minTurns: 2 } });
  assert.equal(page.events.length, 40, '2 turns, well under the limit');
  assert.equal(page.hasEarlier, true, 'must still report older history');
  const next = store.readEvents(id, { tail: true, beforeSeq: page.oldestSeq, limit: 1000, turnWindow: { minTurns: 2 } });
  assert.deepEqual([next.events[0].seq, next.events.at(-1).seq], [41, 80], 'next two whole turns');
});

test('turn_start at the very first event yields hasEarlier=false', t => {
  const store = fixture(t), id = 'first';
  journal(store, id, 3, 20);
  const page = store.readEvents(id, { tail: true, beforeSeq: 41, limit: 2000, turnWindow: { minTurns: 3 } });
  assert.deepEqual([page.events[0].seq, page.events.at(-1).seq], [1, 40]);
  assert.equal(page.hasEarlier, false);
});
