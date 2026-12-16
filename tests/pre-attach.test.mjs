import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreAttach, PREATTACH_LIMIT } from '../lib/pre-attach.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); promise.catch(() => {}); return { promise, resolve, reject }; };
const record = (id, host) => ({ id, host });
function fixture(t, records, { place, attach, candidates } = {}) {
  const aborted = new AbortController(), warned = [], attached = [], inFlight = new Map();
  let running = 0, most = 0;
  const work = createPreAttach({
    signal: aborted.signal, candidates: candidates || (() => records),
    place: place || (async value => value.host ? { host: value.host } : null),
    attach: attach || (async value => {
      attached.push(value.id); const count = (inFlight.get(value.host) || 0) + 1; inFlight.set(value.host, count); most = Math.max(most, count);
      await tick(); inFlight.set(value.host, inFlight.get(value.host) - 1);
    }),
    warn: (value, error) => warned.push([value?.id, error.message]),
  });
  t.after(async () => { aborted.abort(); await work.stop(); });
  return { work, warned, attached, abort: () => aborted.abort(), most: () => most };
}

test('the conversations are attached one at a time on a host, and one host does not wait for another', async () => {
  const order = [], active = new Map(); let mostA = 0;
  const work = createPreAttach({ signal: new AbortController().signal, candidates: () => [record('a1', 'A'), record('a2', 'A'), record('b1', 'B'), record('b2', 'B')],
    place: async value => ({ host: value.host }),
    attach: async value => {
      order.push(value.id); active.set(value.host, (active.get(value.host) || 0) + 1);
      if (value.host === 'A') mostA = Math.max(mostA, active.get('A'));
      await tick(); await tick(); active.set(value.host, active.get(value.host) - 1);
    }, warn: () => assert.fail('nothing is reported') });
  await work.start(); await work.stop();
  assert.deepEqual(order.slice(0, 2), ['a1', 'b1'], 'each host begins with its own first conversation');
  assert.deepEqual(order.filter(id => id[0] === 'a'), ['a1', 'a2'], 'a host takes its conversations in order');
  assert.equal(mostA, 1, 'never two links at once on one host');
  assert.deepEqual(order, ['a1', 'b1', 'a2', 'b2']);
});

test('nothing is attached before the Host lets it begin, and stop waits for what is in progress', async t => {
  const gate = deferred(); let began = 0;
  const f = fixture(t, [record('a1', 'A'), record('a2', 'A')], { attach: async value => { f.attached.push(value.id); began++; await gate.promise; } });
  await tick();
  assert.deepEqual(f.attached, [], 'created, the work waits');
  f.work.start(); await tick();
  assert.deepEqual(f.attached, ['a1'], 'the first is in progress; the second waits for it on the same host');
  let stopped = false;
  const stopping = f.work.stop().then(() => { stopped = true; });
  await tick();
  assert.equal(stopped, false, 'stop waits for the link being made');
  f.abort(); gate.resolve(); await stopping;
  assert.deepEqual(f.attached, ['a1'], 'what was queued behind it is not begun');
  assert.equal(f.work.start(), f.work.start(), 'begun once, however often it is asked');
});

test('a conversation with nothing to attach is passed over without a word; one that cannot be placed is reported', async t => {
  const f = fixture(t, [record('archived'), record('gone', 'A'), record('kept', 'A')], { place: async value => {
    if (value.id === 'gone') throw new Error('DSH Session not found');
    return value.host ? { host: value.host } : null;
  } });
  await f.work.start(); await f.work.stop();
  assert.deepEqual(f.attached, ['kept']);
  assert.deepEqual(f.warned, [['gone', 'DSH Session not found']]);
});

test('a failure to attach is reported and does not stop the rest', async t => {
  const f = fixture(t, [record('a1', 'A'), record('a2', 'A'), record('b1', 'B')], { attach: async value => {
    f.attached.push(value.id);
    if (value.id === 'a1') throw Object.assign(new Error('Owner lost'), { code: 'remote_broker_lost' });
  } });
  await f.work.start(); await f.work.stop();
  assert.deepEqual(f.attached.slice(0, 1), ['a1']);
  assert.deepEqual([...f.attached].sort(), ['a1', 'a2', 'b1'], 'the other conversations are still attached');
  assert.ok(f.attached.indexOf('a1') < f.attached.indexOf('a2'), 'in their order on the host');
  assert.deepEqual(f.warned, [['a1', 'Owner lost']], 'and only the failure is reported');
});

test('an attach cut short by the stop is not reported, and a list that cannot be read is', async t => {
  const gate = deferred();
  const f = fixture(t, [record('a1', 'A')], { attach: async () => { await gate.promise; throw Object.assign(new Error('detached'), { code: 'remote_detached' }); } });
  f.work.start(); await tick();
  const stopping = f.work.stop(); f.abort(); gate.resolve(); await stopping;
  assert.deepEqual(f.warned, [], 'the Host letting go is not a failure of the conversation');
  const broken = fixture(t, [], { candidates: () => { throw new Error('store unreadable'); } });
  await broken.work.start(); await broken.work.stop();
  assert.deepEqual(broken.warned, [[undefined, 'store unreadable']]);
});

test('stopped before it began, nothing is attached', async t => {
  const f = fixture(t, [record('a1', 'A')]);
  f.abort(); await f.work.start(); await f.work.stop();
  assert.deepEqual(f.attached, []);
  assert.equal(PREATTACH_LIMIT, 4);
});

test('the limit is on what is attached: a conversation passed over does not use it up', async () => {
  const attached = [];
  const work = createPreAttach({ signal: new AbortController().signal, limit: 2, warn: () => assert.fail('nothing is reported'),
    candidates: () => [record('archived'), record('a1', 'A'), record('closed'), record('a2', 'A'), record('a3', 'A')],
    place: async value => value.host ? { host: value.host } : null, attach: async value => { attached.push(value.id); } });
  await work.start(); await work.stop();
  assert.deepEqual(attached, ['a1', 'a2'], 'the first two that have something to attach, not the first two of the list');
});

// Given an `acquire` — the Host's scheduler, asked for a permit of its attach lane — each attachment waits for that
// permit instead of the chain kept here, and the limit and the sifting of candidates are as they were.
function scheduled(t, records, { acquire, attach } = {}) {
  const aborted = new AbortController(), warned = [], attached = [], acquired = [], released = [];
  const work = createPreAttach({ signal: aborted.signal, candidates: () => records,
    place: async value => value.host ? { host: value.host } : null, acquire: async (where, record) => { acquired.push([where.host, record.id]); return acquire ? acquire(where, record) : { release: () => released.push(record.id) }; },
    attach: attach || (async value => { attached.push(value.id); await tick(); }), warn: (value, error) => warned.push([value?.id, error.message]) });
  t.after(async () => { aborted.abort(); await work.stop(); });
  return { work, warned, attached, acquired, released, abort: () => aborted.abort() };
}

test('given an acquire, the scheduler admits each attach, a host\'s conversations are still attached one at a time, and the limit is still on what is attached', async t => {
  let onA = 0, most = 0;
  const f = scheduled(t, [record('a1', 'A'), record('a2', 'A'), record('archived'), record('a3', 'A'), record('b1', 'B'), record('c1', 'C')],
    { attach: async value => { f.attached.push(value.id); if (value.host === 'A') most = Math.max(most, ++onA); await tick(); if (value.host === 'A') onA--; } });
  await f.work.start(); await f.work.stop();
  assert.equal(f.attached[0], 'a1');
  assert.deepEqual(f.attached.filter(id => id !== 'b1'), ['a1', 'a2', 'a3'], 'host A attaches its conversations one after another, while host B does not wait for them');
  assert.equal(most, 1, 'one link at a time on host A, as without a scheduler: the permit is taken inside the host\'s turn');
  assert.deepEqual([...f.attached].sort(), ['a1', 'a2', 'a3', 'b1'], 'four are attached; the one passed over did not use up the limit');
  assert.deepEqual(f.acquired.map(([host, id]) => [host, id]).filter(([host]) => host === 'A'), [['A', 'a1'], ['A', 'a2'], ['A', 'a3']], 'the permit is asked for with what place said, and the record');
  assert.deepEqual([...f.released].sort(), ['a1', 'a2', 'a3', 'b1'], 'every permit is released once its link is made');
  assert.deepEqual(f.warned, []);
});

test('a permit that is not granted is reported and that conversation is not attached; a permit is released when its attach fails too', async t => {
  const released = [];
  const f = scheduled(t, [record('a1', 'A'), record('a2', 'A'), record('b1', 'B')], {
    acquire: async (where, value) => { if (value.id === 'a1') throw Object.assign(new Error('The host\'s circuit is open'), { code: 'remote_host_circuit_open' }); return () => released.push(value.id); },
    attach: async value => { f.attached.push(value.id); if (value.id === 'a2') throw Object.assign(new Error('Owner lost'), { code: 'remote_broker_lost' }); } });
  await f.work.start(); await f.work.stop();
  assert.deepEqual([...f.attached].sort(), ['a2', 'b1']);
  assert.deepEqual(f.warned, [['a1', 'The host\'s circuit is open'], ['a2', 'Owner lost']]);
  assert.deepEqual(released.sort(), ['a2', 'b1'], 'a release function is accepted as the permit');
});

test('while a permit is waited for, stop waits; the Host letting go meanwhile attaches nothing and reports nothing', async t => {
  const gate = deferred();
  const f = scheduled(t, [record('a1', 'A'), record('a2', 'A')], { acquire: async () => { await gate.promise; return null; } });
  f.work.start(); await tick();
  assert.deepEqual(f.attached, []);
  let stopped = false;
  const stopping = f.work.stop().then(() => { stopped = true; });
  await tick(); assert.equal(stopped, false, 'stop waits for the permit being waited for');
  f.abort(); gate.resolve(); await stopping;
  assert.deepEqual(f.attached, []); assert.deepEqual(f.warned, []);
});
