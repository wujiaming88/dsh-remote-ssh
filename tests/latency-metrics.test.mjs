import test from 'node:test';
import assert from 'node:assert/strict';
import { createLatencyMetrics, createTimedImageRead, LATENCY_ACTIONS } from '../lib/latency-metrics.js';

const clock = () => { let t = 0; return { now: () => t, advance: ms => { t += ms; } }; };

test('a finished wait is sampled by name and reported with its count, percentiles and maximum', () => {
  const latency = createLatencyMetrics({ now: Date.now });
  for (const ms of [120, 40, 300, 80, 60]) assert.equal(latency.sample('open.attach', ms), true);
  assert.deepEqual(latency.snapshot(), { 'open.attach': { count: 5, lastMs: 60, p50Ms: 80, p95Ms: 264, p99Ms: 292.8, maxMs: 300 } });
  // A name nothing measured is left out; it is never a row of zeros.
  assert.equal(Object.keys(latency.snapshot()).length, 1);
});

test('a name that is not one of the measured waits, or a duration that is not one, is refused rather than counted', () => {
  const latency = createLatencyMetrics();
  assert.throws(() => latency.sample('open.attch', 10), RangeError);
  assert.throws(() => latency.start('prompt.firstevent'), RangeError);
  for (const bad of [NaN, Infinity, -1, '5', undefined]) assert.equal(latency.sample('image.read', bad), false);
  assert.deepEqual(latency.snapshot(), {});
  assert.ok(LATENCY_ACTIONS.every(name => typeof name === 'string'), 'the names are the contract the Host reports');
});

test('start records the wait when it ends, once; measure times a promise and settles as it did', async () => {
  const time = clock(), latency = createLatencyMetrics({ now: time.now });
  const opened = latency.start('open.wake');
  time.advance(3200);
  assert.equal(opened(), true);
  time.advance(100);
  assert.equal(opened(), false, 'a wait is recorded once, however many times its end is reported');
  const value = await latency.measure('image.read', () => (async () => { time.advance(450); return 'png'; })());
  // A promise handed over already begun is timed from the call: the clock cannot reach back before it.
  const begun = (async () => { time.advance(70); return 'early'; })();
  await latency.measure('image.cached', begun);
  assert.equal(latency.snapshot()['image.cached'].maxMs, 0);
  assert.equal(value, 'png');
  await assert.rejects(latency.measure('link.reconnect', () => (async () => { time.advance(9000); throw new Error('dropped'); })()), /dropped/);
  assert.deepEqual(latency.snapshot(), {
    'open.wake': { count: 1, lastMs: 3200, p50Ms: 3200, p95Ms: 3200, p99Ms: 3200, maxMs: 3200 },
    'image.read': { count: 1, lastMs: 450, p50Ms: 450, p95Ms: 450, p99Ms: 450, maxMs: 450 },
    'image.cached': { count: 1, lastMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 },
    'link.reconnect': { count: 1, lastMs: 9000, p50Ms: 9000, p95Ms: 9000, p99Ms: 9000, maxMs: 9000 },
  });
  latency.reset();
  assert.deepEqual(latency.snapshot(), {});
});

test('only the most recent waits are kept, so a long-lived Host reports recent experience and bounded memory', () => {
  const latency = createLatencyMetrics({ reservoir: 3 });
  for (const ms of [10, 20, 30, 40, 50]) latency.sample('steer.injected', ms);
  assert.deepEqual(latency.snapshot()['steer.injected'], { count: 3, lastMs: 50, p50Ms: 40, p95Ms: 49, p99Ms: 49.8, maxMs: 50 });
});

// An image read for display is timed, and one the cache served meanwhile is told apart from one read from the host.
test('an image read is timed as image.read, or image.cached when the Host\'s cache served a hit meanwhile; a failing read is timed too', async () => {
  let time = 1000; const latency = createLatencyMetrics({ now: () => time });
  const cache = { metrics: () => ({ hits: cacheHits }) }; let cacheHits = 0;
  const timed = createTimedImageRead(latency, cache, () => time);
  const bytes = new Uint8Array([1, 2, 3]), asked = [];
  const store = { async read(args, signal) { asked.push([args, signal]); await new Promise(resolve => setTimeout(resolve, 5)); time += 40; return { data: bytes, mimeType: 'image/png' }; } };
  const signal = new AbortController().signal;
  assert.deepEqual(await timed(store, { id: 'a' }, signal), { data: bytes, mimeType: 'image/png' });
  assert.deepEqual(asked, [[{ id: 'a' }, signal]], 'the store is asked as it was, with the caller\'s signal');
  assert.deepEqual(latency.snapshot()['image.read'], { count: 1, lastMs: 40, p50Ms: 40, p95Ms: 40, p99Ms: 40, maxMs: 40 });
  assert.equal(latency.snapshot()['image.cached'], undefined, 'nothing was served from the cache');
  // The same read while the cache serves a hit: counted as cached, with the same wait.
  cacheHits = 1;
  await timed({ async read() { cacheHits++; time += 25; return { data: bytes }; } }, { id: 'b' }, signal);
  assert.deepEqual(latency.snapshot()['image.cached'], { count: 1, lastMs: 25, p50Ms: 25, p95Ms: 25, p99Ms: 25, maxMs: 25 });
  assert.equal(latency.snapshot()['image.read'].count, 1);
  // A read that fails is timed as a read, and the failure is the store\'s own.
  await assert.rejects(timed({ async read() { time += 10; throw Object.assign(new Error('gone'), { code: 'image_unavailable' }); } }, { id: 'c' }, signal), /gone/);
  assert.equal(latency.snapshot()['image.read'].count, 2); assert.equal(latency.snapshot()['image.read'].lastMs, 10);
});
