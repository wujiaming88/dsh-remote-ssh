// The conversation statistics' step-level TTFT/TPS reading: the Host's answer is validated, asked for per binding and
// turn boundary, retried while pending, and shown only while it still belongs to the same binding and boundary state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount, newHooks, page, settle, unmountAll } from './helpers/client-standins.mjs';

page();
const standins = globalThis.__ecStandins;
const { readSessionMetrics, useSessionMetrics } = await import('../src/client/session-metrics.js');
const { SessionStatsPill } = await import('../src/client/usage.js');
const { locale } = await import('../src/client/shared.js');
const { messages: usageMessages } = await import('../src/client/usage.js');
const zh = usageMessages.zh;
locale.t = (key, params = {}) => String(zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));

const metrics = { turns: 13, steps: 605, llmMs: 2_708_572, toolMs: 2_787_882, ttft: { count: 37, averageMs: 61_991 }, tps: 303.4 };
const ready = { ok: true, state: 'ready', metrics };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a metrics answer is read only when it carries the complete counts and times; a zero TPS is a reading, junk timing is omitted', () => {
  assert.deepEqual(readSessionMetrics(ready), metrics);
  const zero = { turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttft: null, tps: 0 };
  assert.deepEqual(readSessionMetrics({ ok: true, state: 'ready', metrics: zero }), zero);
  assert.deepEqual(readSessionMetrics({ ok: true, state: 'ready', metrics: { turns: 1, steps: 2, llmMs: 0, toolMs: 0, ttft: { count: 2, averageMs: 0 }, tps: null } }),
    { turns: 1, steps: 2, llmMs: 0, toolMs: 0, ttft: { count: 2, averageMs: 0 }, tps: null });
  for (const bad of [
    { ...metrics, turns: -1 }, { ...metrics, turns: 1.5 }, { ...metrics, steps: '2' }, { ...metrics, steps: -1 },
    { ...metrics, llmMs: -1 }, { ...metrics, toolMs: NaN }, { ...metrics, llmMs: undefined },
    { ttft: metrics.ttft, tps: metrics.tps },
  ]) assert.equal(readSessionMetrics({ ok: true, state: 'ready', metrics: bad }), null);
  const invalidTimings = readSessionMetrics({ ok: true, state: 'ready', metrics: { ...metrics, ttft: { count: 0, averageMs: 1 }, tps: NaN } });
  assert.equal(invalidTimings.turns, 13); assert.equal(invalidTimings.ttft, null); assert.equal(invalidTimings.tps, null, 'junk timing fields are omitted, never shown');
  assert.equal(readSessionMetrics({ ok: true, state: 'pending' }), null);
  assert.equal(readSessionMetrics({ ok: false }), null);
  assert.equal(readSessionMetrics(null), null);
});

test('the hook asks by binding and turn boundary, shows a ready reading, and never shows it across a changed boundary', async () => {
  const calls = [], observed = [];
  let reply = ready;
  standins.api = (method, args) => { calls.push([method, args]); return Promise.resolve(reply); };
  function Probe(props) { observed.push(useSessionMetrics(props.state, props.dshSessionId)); return null; }
  const context = newHooks();
  const first = { binding: { id: 'b1' }, turns: { t: { startSeq: 1, endSeq: 5 } } };
  mount(Probe, { state: first, dshSessionId: 'd1' }, context);
  assert.equal(observed.at(-1), null, 'nothing before the answer');
  await settle();
  mount(Probe, { state: first, dshSessionId: 'd1' }, context);
  assert.deepEqual(observed.at(-1), metrics);
  assert.deepEqual(calls, [['acpSessionMetrics', { id: 'b1', dshSessionId: 'd1' }]]);
  mount(Probe, { state: first, dshSessionId: 'd1' }, context);
  await settle();
  assert.equal(calls.length, 1, 'the same binding and boundary state does not ask again');

  const next = { binding: { id: 'b1' }, turns: { t: { startSeq: 1, endSeq: 9 } } };
  const nextReply = { ...ready, metrics: { ...metrics, ttft: { count: 38, averageMs: 62_000 }, tps: 304 } };
  reply = nextReply;
  mount(Probe, { state: next, dshSessionId: 'd1' }, context);
  assert.equal(observed.at(-1), null, 'a reading for the old turn boundary is not shown for the new one');
  await settle();
  mount(Probe, { state: next, dshSessionId: 'd1' }, context);
  assert.deepEqual(observed.at(-1), nextReply.metrics);
  assert.equal(calls.length, 2);

  const other = { binding: { id: 'b2' }, turns: { t: { startSeq: 1, endSeq: 9 } } };
  reply = ready;
  mount(Probe, { state: other, dshSessionId: 'd1' }, context);
  assert.equal(observed.at(-1), null, 'a reading for another binding is not shown');
  await settle();
  mount(Probe, { state: other, dshSessionId: 'd1' }, context);
  assert.deepEqual(observed.at(-1), metrics);
  assert.deepEqual(calls.at(-1), ['acpSessionMetrics', { id: 'b2', dshSessionId: 'd1' }]);
  unmountAll();
});

test('pending is retried after the shared backoff; an unavailable or failed answer hides the reading and is not retried', async () => {
  let calls = 0;
  standins.api = () => { calls += 1; return Promise.resolve(calls === 1 ? { ok: true, state: 'pending' } : ready); };
  const observed = [];
  function Probe(props) { observed.push(useSessionMetrics(props.state, props.dshSessionId)); return null; }
  const state = { binding: { id: 'b' }, turns: {} }, context = newHooks();
  mount(Probe, { state, dshSessionId: 'd' }, context);
  await settle();
  mount(Probe, { state, dshSessionId: 'd' }, context);
  assert.equal(observed.at(-1), null);
  assert.equal(calls, 1);
  await delay(300);
  await settle();
  assert.equal(calls, 2, 'the pending answer scheduled the next ask');
  mount(Probe, { state, dshSessionId: 'd' }, context);
  assert.deepEqual(observed.at(-1), metrics);
  unmountAll();

  let failedCalls = 0;
  standins.api = () => { failedCalls += 1; return Promise.resolve(failedCalls === 1 ? { ok: false, error: { code: 'boom' } } : { ok: true, state: 'unavailable' }); };
  const failureContext = newHooks();
  mount(Probe, { state, dshSessionId: 'd' }, failureContext);
  await settle();
  mount(Probe, { state, dshSessionId: 'd' }, failureContext);
  assert.equal(observed.at(-1), null);
  assert.equal(failedCalls, 1, 'a failed answer is not retried behind the page');
  await delay(300);
  await settle();
  assert.equal(failedCalls, 1);
  unmountAll();
});

test('no binding or Session asks nothing, and unmounting cancels a pending retry', async () => {
  let calls = 0;
  standins.api = () => { calls += 1; return Promise.resolve({ ok: true, state: 'pending' }); };
  const observed = [];
  function Probe(props) { observed.push(useSessionMetrics(props.state, props.dshSessionId)); return null; }
  const context = newHooks();
  mount(Probe, { state: { turns: {} }, dshSessionId: 'd' }, context);
  mount(Probe, { state: { binding: { id: 'b' }, turns: {} }, dshSessionId: '' }, context);
  assert.equal(calls, 0);
  assert.equal(observed.at(-1), null);
  const state = { binding: { id: 'b' }, turns: {} };
  mount(Probe, { state, dshSessionId: 'd' }, context);
  await settle();
  assert.equal(calls, 1);
  unmountAll();
  await delay(300);
  assert.equal(calls, 1, 'a pending retry does not fire after the page is gone');
});

test('the statistics dialog draws native model/tool/TTFT/TPS rows only when the Host measured them', () => {
  const counts = { turns: 2, steps: 5 };
  const rowsOf = props => Object.fromEntries(mount(SessionStatsPill, props, newHooks()).props.rows);
  const rows = rowsOf({ metrics: { ...counts, llmMs: 4000, toolMs: 5200, ttft: { count: 2, averageMs: 4000 }, tps: 42.25 } });
  assert.deepEqual(rows, {
    [zh['stats.llmTime']]: '4秒',
    [zh['stats.toolTime']]: '5.2秒',
    [zh['stats.ttftLabel']]: '4秒',
    [zh['stats.tpsLabel']]: '42 tok/s',
  });
  const none = rowsOf({ metrics: { ...counts, llmMs: 0, toolMs: 0, ttft: null, tps: null } });
  assert.deepEqual(none, {}, 'no measurement, no timing row');
  const ttftOnly = rowsOf({ metrics: { ...counts, llmMs: 0, toolMs: 0, ttft: { count: 2, averageMs: 4000 }, tps: null } });
  assert.deepEqual(Object.keys(ttftOnly), [zh['stats.ttftLabel']]);
  assert.deepEqual(rowsOf({ metrics: { ...counts, llmMs: 0, toolMs: 0, ttft: null, tps: 0 } }), { [zh['stats.tpsLabel']]: '0 tok/s' }, 'zero TPS is a reading');
  unmountAll();
});
