// The turn ledger's hot cache: a boundary written to a Session that is already held is added to what is held, in a
// linear step, instead of every boundary merging and sorting the whole cache again. Only an addition that is out of
// order — older than what is kept, which a journal that only grows cannot show — takes the general merge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore } from '../lib/acp-store.js';
import { appendBoundaryEvents, createTurnLedger, mergeBoundaryEvents, projectBoundary } from '../lib/turn-ledger.js';

const GEN = '478ae8bb-a66e-443f-9c1a-8fa5d73a7817';
const ID = 'acp_0123456789abcdef0123456789abcdef';
const event = (seq, type, extra = {}) => ({ eventVersion: 1, seq, ts: seq, generation: GEN, sessionId: 'agent-session', ...extra, type });
const seqs = events => events.map(e => e.seq);

test('an addition at least as new as what is kept is appended in order, and a repeated sequence takes the later reading', () => {
  const kept = [{ seq: 3, type: 'turn_start' }, { seq: 6, type: 'stop', stopReason: 'cancelled' }];
  const merged = appendBoundaryEvents(kept, [{ seq: 6, type: 'stop', stopReason: 'end_turn' }, { seq: 7, type: 'turn_start' }, { seq: 7, type: 'turn_start', turnId: 'again' }, { seq: 9, type: 'stop' }]);
  assert.deepEqual(merged, [{ seq: 3, type: 'turn_start' }, { seq: 6, type: 'stop', stopReason: 'end_turn' }, { seq: 7, type: 'turn_start', turnId: 'again' }, { seq: 9, type: 'stop' }]);
  assert.deepEqual(kept, [{ seq: 3, type: 'turn_start' }, { seq: 6, type: 'stop', stopReason: 'cancelled' }], 'what was kept is not changed');
  assert.deepEqual(mergeBoundaryEvents(kept, [{ seq: 6, type: 'stop', stopReason: 'end_turn' }, { seq: 7, type: 'turn_start', turnId: 'again' }, { seq: 9, type: 'stop' }]), merged, 'the same answer the general merge gives');
  assert.deepEqual(appendBoundaryEvents([], [{ seq: 1, type: 'stop' }]), [{ seq: 1, type: 'stop' }]);
  assert.deepEqual(appendBoundaryEvents(null, undefined), []);
  assert.deepEqual(appendBoundaryEvents([{ seq: 1, type: 'stop' }], []), [{ seq: 1, type: 'stop' }]);
  assert.deepEqual(appendBoundaryEvents([{ seq: 1, type: 'stop' }], 'not a list'), [{ seq: 1, type: 'stop' }]);
});

test('an addition older than what is kept, or without a sound sequence, takes the general merge', () => {
  const kept = [{ seq: 5, type: 'stop' }, { seq: 9, type: 'turn_start' }];
  assert.deepEqual(appendBoundaryEvents(kept, [{ seq: 7, type: 'stop' }]), [{ seq: 5, type: 'stop' }, { seq: 7, type: 'stop' }, { seq: 9, type: 'turn_start' }]);
  assert.deepEqual(appendBoundaryEvents(kept, [{ seq: 10, type: 'stop' }, { seq: 2, type: 'stop' }]), [{ seq: 2, type: 'stop' }, { seq: 5, type: 'stop' }, { seq: 9, type: 'turn_start' }, { seq: 10, type: 'stop' }],
    'an unsorted batch is the other disorder');
  assert.deepEqual(appendBoundaryEvents(kept, [{ type: 'stop' }, { seq: 1.5, type: 'stop' }]), kept, 'a boundary without a sound sequence is dropped, as by every reader');
});

test('the usual append reads what is kept only at its end: a boundary costs a linear step, not a merge of the whole cache', () => {
  let reads = 0;
  const counted = seq => { let value = seq; return { get seq() { reads++; return value; }, set seq(next) { value = next; }, type: 'stop' }; };
  const kept = Array.from({ length: 20_000 }, (_, index) => counted(index + 1));
  reads = 0;
  const merged = appendBoundaryEvents(kept, [{ seq: 20_001, type: 'stop' }]);
  assert.equal(merged.length, 20_001); assert.equal(merged.at(-1).seq, 20_001);
  assert.ok(reads <= 2, `the kept events were read ${reads} times, at their end only`);
  reads = 0;
  appendBoundaryEvents(kept, [{ seq: 20_000, type: 'stop' }, { seq: 20_001, type: 'stop' }]);
  assert.ok(reads <= 4, `the kept events were read ${reads} times, at their end only`);
  reads = 0;
  appendBoundaryEvents(kept, [{ seq: 1, type: 'stop' }]);
  assert.ok(reads > 20_000, 'the general merge reads every kept sequence, which is why it is not the usual path');
});

test('through the ledger: boundaries written to a held Session join its cache without a scan or a resort, and read back the same as a merge', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ledger-linear-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scans = [];
  const store = new AcpStore({ storePath: join(dir, 'sessions.json') });
  const scanEvents = store.scanEvents.bind(store);
  store.scanEvents = (id, options) => { scans.push(options.sinceSeq); return scanEvents(id, options); };
  const ledger = createTurnLedger({ store });
  // What the cache would hold if every boundary were merged the general way.
  let expected = [];
  const turn = (start, id) => [event(start, 'turn_start', { turnId: id }), event(start + 1, 'thought', { turnId: id, text: 'private' }), event(start + 2, 'stop', { turnId: id, stopReason: 'end_turn', response: { usage: { totalTokens: 10 }, text: 'private' } })];
  for (let index = 0; index < 300; index++) {
    const events = turn(index * 4 + 1, 'turn-' + index).concat(event(index * 4 + 4, 'usage', { usage: { used: 1 } }));
    // The first read opens the cache from the file the appends wrote; every later batch meets a held Session.
    if (index === 0) {
      await store.appendEvents(ID, events);
      assert.deepEqual(seqs((await ledger.boundaries(ID)).events), [1, 3]);
    } else await store.appendEvents(ID, events);
    expected = mergeBoundaryEvents(expected, events.filter(e => ['turn_start', 'stop'].includes(e.type)).map(projectBoundary));
  }
  const held = await ledger.boundaries(ID);
  assert.deepEqual(held.events, expected); assert.equal(held.tailSeq, 1200);
  assert.deepEqual(scans, [], 'every boundary was noted as it was written, before and after the cache was opened; the journal was never scanned');
  // An addition the cache already saw whole (a read that crossed an append) is still one event.
  await store.appendEvents(ID, [event(1201, 'stop', { turnId: 'turn-300', stopReason: 'end_turn' })]);
  await store.appendEvents(ID, [event(1201, 'stop', { turnId: 'turn-300', stopReason: 'end_turn', response: { usage: { totalTokens: 3 } } })]);
  const again = await ledger.boundaries(ID);
  assert.equal(again.events.filter(e => e.seq === 1201).length, 1);
  assert.deepEqual(again.events.at(-1).response, { usage: { totalTokens: 3 } }, 'the later reading is the one taken');
  assert.deepEqual(scans, []);
  // A cold ledger reads the file back, in order, and what follows in the journal is appended linearly too.
  const cold = await createTurnLedger({ store }).boundaries(ID);
  assert.deepEqual(cold.events, again.events);
  await store.appendEvents(ID, turn(1202, 'turn-301'));
  const grown = await createTurnLedger({ store }).boundaries(ID);
  assert.deepEqual(grown.events, (await ledger.boundaries(ID)).events);
  assert.deepEqual(seqs(grown.events).slice(-2), [1202, 1204]);
  assert.deepEqual(scans, []);
});
