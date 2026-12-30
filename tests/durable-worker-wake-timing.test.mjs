import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { AcpSession } from '../lib/acp.js';
import { runDurableWorker } from '../lib/durable-worker.js';

function fixture(t) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-wake-'));
  const socketPath = join(directory, 's');
  const readyPath = join(directory, 'ready.json');
  const identity = { id: randomUUID(), epoch: randomUUID(), token: randomBytes(32).toString('hex'), binding: {} };
  let broker;
  t.after(async () => {
    try { await broker?.dispose(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  });
  return {
    socketPath,
    readyPath,
    epoch: identity.epoch,
    get broker() { return broker; },
    async run(options) {
      const config = Object.defineProperties({ directory, socketPath, identity }, Object.getOwnPropertyDescriptors(options));
      broker = await runDurableWorker(config);
      assert.equal(statSync(readyPath).mode & 0o777, 0o600);
      return readFileSync(readyPath, 'utf8');
    },
  };
}

test('traced success samples entry, completed listen, and awaited Agent start', async t => {
  const f = fixture(t);
  let now = 90_000_000n;
  const samples = [];
  t.mock.method(process.hrtime, 'bigint', () => {
    samples.push([now, existsSync(f.socketPath)]);
    return now;
  });
  t.mock.method(AcpSession.prototype, 'start', async function () {
    assert.equal(existsSync(f.readyPath), false);
    await setImmediate();
    now += 27_250_000n;
    this.status = 'ready';
  });
  const ready = await f.run({
    traceWake: true,
    get sessionOptions() {
      now += 14_900_000n;
      return { title: 'not part of wake timing' };
    },
  });
  assert.deepEqual(samples, [[90_000_000n, false], [104_900_000n, true], [132_150_000n, true]]);
  assert.deepEqual(JSON.parse(ready), { ok: true, epoch: f.epoch, wakeTiming: { setupMs: 14, agentMs: 27 } });
});

test('absent and truthy non-boolean trace settings preserve exact ready content', async t => {
  const clock = t.mock.method(process.hrtime, 'bigint');
  t.mock.method(AcpSession.prototype, 'start', async function () { this.status = 'ready'; });
  for (const options of [{}, { traceWake: false }, { traceWake: 1 }]) {
    const f = fixture(t);
    assert.equal(await f.run(options), JSON.stringify({ ok: true, epoch: f.epoch }));
  }
  assert.equal(clock.mock.callCount(), 0);
});

test('traced startup rejection leaves the existing failure receipt and socket', async t => {
  const f = fixture(t);
  t.mock.method(AcpSession.prototype, 'start', async () => {
    throw Object.assign(new Error('fixture startup rejection'), { code: 'fixture_failure' });
  });
  assert.equal(await f.run({ traceWake: true }), JSON.stringify({
    ok: false, epoch: f.epoch, error: { code: 'fixture_failure', message: 'fixture startup rejection' },
  }));
  assert.equal(statSync(f.socketPath).isSocket(), true);
});

test('a Linux worker samples detached sleep, and stops poller after sleep', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'linux' });
  t.after(() => Object.defineProperty(process, 'platform', descriptor));
  t.mock.method(AcpSession.prototype, 'start', async function () { this.status = 'ready'; });
  const f = fixture(t);
  await f.run({ detachedIdleMs: 100 });
  let calls = 0;
  t.mock.method(f.broker, 'pollDetachedSleep', async () => { calls += 1; return true; });
  await delay(250);
  assert.ok(calls >= 1, 'the detached sleep policy poller runs');
  const afterSleep = calls;
  await delay(150);
  assert.equal(calls, afterSleep, 'the poller stops after the owner reports asleep');
});

test('a Linux detached sleep poll failure stops and reports one typed record', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'linux' });
  t.after(() => Object.defineProperty(process, 'platform', descriptor));
  t.mock.method(AcpSession.prototype, 'start', async function () { this.status = 'ready'; });
  const chunks = [];
  t.mock.method(process.stderr, 'write', chunk => { chunks.push(String(chunk)); return true; });
  const f = fixture(t);
  await f.run({ detachedIdleMs: 100 });
  let calls = 0;
  t.mock.method(f.broker, 'pollDetachedSleep', async () => {
    calls += 1;
    throw Object.assign(new Error('fixture sleep failure'), { code: 'fixture_sleep' });
  });
  await delay(250);
  assert.equal(calls, 1, 'a failed poll is not retried');
  const record = chunks.map(line => { try { return JSON.parse(line); } catch { return null; } })
    .find(entry => entry?.code === 'remote_autonomous_sleep_failed');
  assert.deepEqual(record, { code: 'remote_autonomous_sleep_failed', reason: 'fixture_sleep' });
});

test('the durable worker tells the transport which Agent it launches, so ACP v2 is negotiated', () => {
  const source = readFileSync(new URL('../lib/durable-worker.js', import.meta.url), 'utf8');
  assert.match(source, /connectImpl:args=>connectAcp\(\{\.\.\.args,agent:sessionOptions\.agent,/, 'the embedded launch has no payload, so the Agent rides the connection options');
});
