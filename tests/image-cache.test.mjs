import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageCache } from '../lib/image-cache.js';

// The cache alone, with a loader that answers at once or when told to: what is shared, what is kept, for how long, and
// what is counted. The remote read itself is lib/output-images.js' business (tests/output-images-raw.test.mjs).
const code = expected => error => { assert.equal(error.code, expected); return true; };
const key = (patch = {}) => ({ profile: 'p|u|h|22', binding: 'b', session: 's', generation: 'g', turn: 't', proof: 'pr', path: '/x.png', ...patch });
const image = (n, version = 'v' + n) => ({ value: { data: Buffer.alloc(n, n), mimeType: 'image/png', name: 'x.png' }, version, bytes: n });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(options = {}) {
  let clock = 1000;
  const cache = createImageCache({ now: () => clock, ...options });
  return { cache, advance: ms => { clock += ms; }, now: () => clock };
}

test('a key must name all seven parts of a proof, each as a non-empty string', async () => {
  const { cache } = fixture();
  for (const bad of [undefined, null, 'x', 42, {}, key({ profile: '' }), key({ binding: undefined }), key({ session: 7 }), key({ generation: null }), key({ turn: '' }), key({ proof: {} }), key({ path: '' })]) {
    assert.throws(() => cache.load(bad, { loader: async () => image(1) }), code('invalid_cache_key'));
  }
  assert.deepEqual(cache.metrics(), { hits: 0, misses: 0, loads: 0, joined: 0, unchanged: 0, failures: 0, aborted: 0, evicted: 0, tooLarge: 0, invalidations: 0, entries: 0, bytes: 0, inflight: 0 });
});

test('one read serves every request that proves the same image while it is in progress; each part of the key keeps its own', async () => {
  const { cache } = fixture(); const gate = deferred(); const asked = [];
  const loader = async ({ known, signal }) => { asked.push({ known, signal }); await gate.promise; return image(3); };
  const first = cache.load(key(), { loader }), second = cache.load(key(), { loader }), third = cache.load(key(), { loader });
  await tick();
  assert.equal(asked.length, 1, 'one read, however many wait'); assert.equal(asked[0].known, undefined);
  assert.equal(cache.metrics().inflight, 1); assert.equal(cache.metrics().loads, 1); assert.equal(cache.metrics().joined, 2);
  gate.resolve();
  const [a, b, c] = await Promise.all([first, second, third]);
  assert.strictEqual(a, b); assert.strictEqual(b, c); assert.equal(a.data.length, 3); assert.equal(a.name, 'x.png');
  assert.deepEqual(cache.metrics(), { hits: 0, misses: 3, loads: 1, joined: 2, unchanged: 0, failures: 0, aborted: 0, evicted: 0, tooLarge: 0, invalidations: 0, entries: 1, bytes: 3, inflight: 0 });
  // The same image under any other proof is another image: nothing is shared across hosts, bindings, Sessions, generations, turns or proofs.
  for (const field of ['profile', 'binding', 'session', 'generation', 'turn', 'proof', 'path']) await cache.load(key({ [field]: 'other' }), { loader: async () => image(1) });
  assert.equal(cache.metrics().loads, 8); assert.equal(cache.metrics().joined, 2); assert.equal(cache.metrics().entries, 8);
});

test('a fresh entry is served without asking; past its age the remote file is asked whether it is still the version read', async () => {
  const { cache, advance } = fixture({ maxAgeMs: 1000 }); const asked = [];
  const loader = async ({ known }) => { asked.push(known); return asked.length === 1 ? image(5) : { unchanged: true }; };
  const first = await cache.load(key(), { loader });
  assert.strictEqual(await cache.load(key(), { loader }), first, 'fresh: the same Buffer, no read');
  assert.strictEqual(await cache.load(key(), { loader }), first);
  assert.deepEqual(asked, [undefined]); assert.equal(cache.metrics().hits, 2);
  advance(999); await cache.load(key(), { loader }); assert.equal(asked.length, 1, 'still fresh at one byte short of its age');
  advance(1); const again = await cache.load(key(), { loader });
  assert.strictEqual(again, first); assert.deepEqual(asked, [undefined, 'v5'], 'stale: asked about the version that was read, and told it is unchanged');
  assert.equal(cache.metrics().unchanged, 1); assert.equal(cache.metrics().hits, 3); assert.equal(cache.metrics().misses, 2);
  advance(999); await cache.load(key(), { loader }); assert.equal(asked.length, 2, 'an entry confirmed unchanged is fresh again from that moment');
  advance(1); await cache.load(key(), { loader }); assert.equal(asked.length, 3);
});

test('a file that changed is read again and replaces what was kept; its bytes are counted', async () => {
  const { cache, advance } = fixture({ maxAgeMs: 10 });
  let reads = 0;
  const loader = async ({ known }) => { assert.equal(known, ['v1', 'v2'][reads - 1]); reads++; return image(3 + reads, ['v1', 'v2'][reads - 1]); };
  const one = await cache.load(key(), { loader }); advance(11);
  const two = await cache.load(key(), { loader });
  assert.notStrictEqual(one, two); assert.equal(one.data.length, 4); assert.equal(two.data.length, 5); assert.equal(reads, 2);
  assert.equal(cache.metrics().entries, 1); assert.equal(cache.metrics().bytes, 5); assert.equal(cache.metrics().unchanged, 0);
});

test('what the loader says wrong is refused, and what failed is not kept', async () => {
  const { cache } = fixture();
  await assert.rejects(cache.load(key(), { loader: async () => ({ unchanged: true }) }), code('remote_protocol_error'));
  for (const bad of [undefined, null, {}, { value: { data: 1 }, version: '', bytes: 1 }, { value: { data: 1 }, bytes: 1 }, { version: 'v', bytes: 1 }]) {
    await assert.rejects(cache.load(key(), { loader: async () => bad }), code('remote_protocol_error'));
  }
  const refusal = Object.assign(new Error('not_regular_file'), { code: 'not_regular_file' }); let tries = 0;
  const loader = async () => { if (++tries === 1) throw refusal; return image(2); };
  await assert.rejects(cache.load(key(), { loader }), error => error === refusal);
  assert.equal(cache.metrics().failures, 1); assert.equal(cache.metrics().entries, 0); assert.equal(cache.metrics().inflight, 0);
  assert.equal((await cache.load(key(), { loader })).data.length, 2, 'a failed read is not remembered as one');
});

test('a request that goes away stops waiting; the read is stopped only when it was the last one waiting', async () => {
  const { cache } = fixture(); const gate = deferred(); let shared;
  const loader = async ({ signal }) => { shared = signal; await gate.promise; return image(1); };
  const abort = new AbortController();
  const one = cache.load(key(), { loader, signal: abort.signal }), two = cache.load(key(), { loader });
  await tick(); abort.abort();
  await assert.rejects(one, code('ssh_cancelled')); assert.equal(shared.aborted, false, 'one still waits');
  gate.resolve(); assert.equal((await two).data.length, 1);
  const gate2 = deferred(); let shared2;
  const slow = async ({ signal }) => { shared2 = signal; await gate2.promise; return image(1); };
  const last = new AbortController(); const three = cache.load(key({ path: '/slow' }), { loader: slow, signal: last.signal });
  await tick(); last.abort();
  await assert.rejects(three, code('ssh_cancelled')); assert.equal(shared2.aborted, true, 'nobody waits: the read is stopped');
  assert.equal(cache.metrics().inflight, 0);
  // The loader's own refusal of the stopped read is counted as what it was.
  gate2.resolve(); await tick(); assert.equal(cache.metrics().entries, 2, 'a read nobody waits for any more may still be kept when it completes');
  const fourth = deferred(); let shared4;
  const cancelled = async ({ signal }) => { shared4 = signal; await fourth.promise; signal.throwIfAborted(); return image(1); };
  const gone = new AbortController(); const five = cache.load(key({ path: '/never' }), { loader: cancelled, signal: gone.signal });
  await tick(); gone.abort(); await assert.rejects(five, code('ssh_cancelled')); fourth.resolve();
  await assert.rejects(cache.load(key(), { loader: async () => image(1), signal: AbortSignal.abort() }), code('ssh_cancelled'));
  assert.equal(cache.metrics().aborted, 1, 'the read stopped with its last waiter, once it ends, is one aborted read');
  assert.equal(cache.metrics().loads, 3, 'a request already over starts no read');
});

test('the budget is of bytes and of entries: the least recently used goes first, and what is larger than the whole budget is served but not kept', async () => {
  const { cache } = fixture({ maxBytes: 10, maxEntries: 2 });
  const load = (name, n) => cache.load(key({ path: name }), { loader: async () => image(n) });
  await load('/a', 4); await load('/b', 4);
  await load('/a', 4); assert.equal(cache.metrics().hits, 1, 'a is the most recently used again');
  await load('/c', 2);
  assert.equal(cache.metrics().evicted, 1, 'three entries are one too many: the least recently used, b, is forgotten');
  assert.equal(cache.metrics().bytes, 6); assert.equal(cache.metrics().entries, 2);
  let reads = 0; await cache.load(key({ path: '/b' }), { loader: async () => { reads++; return image(4); } });
  assert.equal(reads, 1, 'b is read again: it was the one forgotten'); assert.equal(cache.metrics().evicted, 2, 'and now a, the least recently used, makes room'); assert.equal(cache.metrics().bytes, 6);
  assert.equal(await cache.invalidate(k => k.path === '/c'), 1); assert.equal(cache.metrics().bytes, 4); assert.equal(cache.metrics().invalidations, 1);
  await load('/d', 11);
  assert.equal(cache.metrics().tooLarge, 1); assert.equal(await cache.invalidate(() => true), 1, 'the large image was not among what was kept'); assert.equal(cache.metrics().bytes, 0);
  await load('/e', 3); await load('/f', 3); await load('/g', 3);
  assert.equal(cache.metrics().entries, 2); assert.equal(cache.metrics().evicted, 3); assert.equal(cache.metrics().bytes, 6);
  await load('/h', 5);
  assert.equal(cache.metrics().entries, 2); assert.equal(cache.metrics().evicted, 4, 'the byte budget makes room too'); assert.equal(cache.metrics().bytes, 8);
  assert.equal(await cache.invalidate(k => k.path === '/zzz'), 0);
});

test('what is forgotten while a read is in progress is not stored when that read ends, and what it confirms unchanged is not kept again', async () => {
  const { cache, advance } = fixture({ maxAgeMs: 5 });
  const gate = deferred();
  const fresh = cache.load(key(), { loader: () => gate.promise });
  await tick(); assert.equal(cache.invalidate(k => k.path === '/x.png'), 0);
  gate.resolve(image(2)); assert.equal((await fresh).data.length, 2, 'the requests that waited still receive what they asked for');
  assert.equal(cache.metrics().entries, 0, 'but nothing of it is kept after the invalidation'); assert.equal(cache.metrics().invalidations, 0);
  // Whichever keys an invalidation named, a read in progress when it came keeps nothing after it: nothing is told of what it would have held.
  const gate2 = deferred(); const other = cache.load(key(), { loader: () => gate2.promise });
  await tick(); assert.equal(cache.invalidate(k => k.path === '/elsewhere'), 0); gate2.resolve(image(2)); await other;
  assert.equal(cache.metrics().entries, 0);
  // Past its age the remote file is asked; confirmed unchanged while the entry is forgotten, the entry is not kept again.
  await cache.load(key(), { loader: async () => image(2) }); advance(6);
  const gate3 = deferred(); let asked;
  const revalidating = cache.load(key(), { loader: ({ known }) => { asked = known; return gate3.promise; } });
  await tick(); assert.equal(asked, 'v2'); assert.equal(cache.invalidate(() => true), 1);
  gate3.resolve({ unchanged: true }); assert.equal((await revalidating).data.length, 2);
  assert.equal(cache.metrics().entries, 0, 'confirmed unchanged, yet forgotten: it is not kept again'); assert.equal(cache.metrics().unchanged, 1); assert.equal(cache.metrics().invalidations, 1);
});

test('clear forgets everything and stops every read in progress', async () => {
  const { cache } = fixture(); let shared;
  await cache.load(key({ path: '/kept' }), { loader: async () => image(2) });
  const reading = cache.load(key({ path: '/reading' }), { loader: async ({ signal }) => { shared = signal; await new Promise(resolve => setTimeout(resolve, 20)); signal.throwIfAborted(); return image(1); } });
  await tick();
  assert.equal(cache.clear(), 1); assert.equal(shared.aborted, true);
  await assert.rejects(reading, error => error.name === 'AbortError', 'the read was stopped, and its waiter hears it'); await tick();
  assert.deepEqual(cache.metrics(), { hits: 0, misses: 2, loads: 2, joined: 0, unchanged: 0, failures: 0, aborted: 1, evicted: 0, tooLarge: 0, invalidations: 1, entries: 0, bytes: 0, inflight: 0 });
  assert.equal(cache.clear(), 0);
});
