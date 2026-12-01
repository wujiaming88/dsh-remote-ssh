import test from 'node:test';
import assert from 'node:assert/strict';
import { createSentImageLoader } from '../src/client/sent-image-loader.js';

const ready = (url, revoked = []) => ({ status: 'ready', url, dispose() { if (!revoked.includes(url)) revoked.push(url); } });
function deferred() { let resolve; const promise = new Promise(value => { resolve = value; }); return { promise, resolve }; }
const src = '/remote-ssh/v3/message-image?id=a&dshSessionId=s&turnId=t&index=0';

test('Session loader single-flights an exact route, peeks its URL and invalidates only that entry', async () => {
  const pending = deferred(), revoked = []; let calls = 0;
  const load = createSentImageLoader({ load: () => ++calls === 1 ? pending.promise : Promise.resolve(ready('blob:second', revoked)) });
  const first = load(src), second = load(src); assert.equal(first, second); assert.equal(calls, 1); assert.equal(load.peek(src), undefined);
  pending.resolve(ready('blob:first', revoked)); assert.equal(await first, 'blob:first'); assert.equal(load.peek(src), 'blob:first');
  assert.equal(await load(src), 'blob:first'); assert.equal(calls, 1);
  load.invalidate(src); assert.deepEqual(revoked, ['blob:first']); assert.equal(load.peek(src), undefined);
  assert.equal(await load(src), 'blob:second'); assert.equal(calls, 2); load.dispose(); assert.deepEqual(revoked, ['blob:first', 'blob:second']);
});

test('failed reads evict their entry so a retry performs a fresh read', async () => {
  let calls = 0; const revoked = [];
  const load = createSentImageLoader({ load: async () => ++calls === 1 ? { status: 'unavailable', dispose() {} } : ready('blob:retry', revoked) });
  await assert.rejects(load(src), /unavailable/); assert.equal(load.peek(src), undefined);
  assert.equal(await load(src), 'blob:retry'); assert.equal(calls, 2); load.dispose();
});

test('invalidating a pending entry disposes its late resource without admitting it', async () => {
  const pending = deferred(), revoked = [];
  const load = createSentImageLoader({ load: () => pending.promise });
  const result = load(src), rejection = assert.rejects(result, /released/); load.invalidate(src);
  pending.resolve(ready('blob:late-invalidate', revoked)); await rejection;
  assert.deepEqual(revoked, ['blob:late-invalidate']); assert.equal(load.peek(src), undefined); load.dispose();
});

test('Session disposal aborts reads, rejects late admission and releases only owned resources', async () => {
  const pending = deferred(), revoked = [], signals = []; let calls = 0;
  const load = createSentImageLoader({ load: (_src, { signal }) => { calls++; signals.push(signal); return pending.promise; } });
  const result = load(src), rejection = assert.rejects(result, /released/); load.dispose();
  assert.equal(signals[0].aborted, true); assert.equal(load.peek(src), undefined);
  pending.resolve(ready('blob:after-dispose', revoked)); await rejection;
  assert.deepEqual(revoked, ['blob:after-dispose']);
  await assert.rejects(load(src), /disposed/); assert.equal(calls, 1); load.dispose();
});
