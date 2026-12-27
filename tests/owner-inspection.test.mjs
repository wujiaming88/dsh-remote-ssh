import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { createDurableBroker } from '../lib/durable-broker.js';
import { durableRemoteHelper } from '../lib/durable-launch.js';
import { inspectRemoteOwner } from '../lib/owner-inspection.js';

const profile = { id: 'local-test', host: 'never-connect.invalid', user: 'test-user', authMethod: 'key' };
const makeLocator = (root = '/remote-runtime') => ({ protocol: 'dsh-acp-broker/1', id: randomUUID(), epoch: randomUUID(),
  token: createHash('sha256').update(randomUUID()).digest('hex'), lastRemoteSeq: 0,
  binding: { profileId: profile.id, host: profile.host, user: profile.user, port: 22, proxyJump: '',
    generation: randomUUID(), agent: 'claude', remotePath: '/workspace', remoteRuntimeDir: root },
});
const write = (dir, name, value) => writeFileSync(join(dir, name), JSON.stringify(value), { mode: 0o600 });
const encode = value => JSON.stringify(value) + '\n';
const evidence = (locator, kind, headSeq = 0) => ({ kind, id: locator.id, epoch: locator.epoch, generation: locator.binding.generation, headSeq });

async function fixture(t) {
  const root = mkdtempSync(join(realpathSync('/tmp'), 'dsh-owner-inspect-'));
  const locator = makeLocator(root);
  const runs = join(root, 'durable-runs'), directory = join(runs, locator.id), socketPath = join(root, 'broker.sock');
  mkdirSync(runs, { mode: 0o700 }); mkdirSync(directory, { mode: 0o700 });
  write(directory, 'ready.json', { started: true });
  const { id, token, epoch, binding } = locator;
  write(directory, 'launch.json', { protocol: locator.protocol, id, epoch, binding, socketPath, tokenHash: createHash('sha256').update(token).digest('hex') });
  const bootstraps = [], children = [];
  const inspect = overrides => inspectRemoteOwner({ locator, profile, ...overrides, spawn(command, args, opts) {
    assert.equal(command, 'ssh');
    assert.equal(args.at(-2), `${profile.user}@${profile.host}`);
    assert.ok(args.every(arg => !arg.includes(token)));
    const child = spawn(process.execPath, ['-e', '(' + durableRemoteHelper.toString() + ')()'], opts);
    children.push(once(child, 'close'));
    const writeToStdin = child.stdin.write.bind(child.stdin);
    child.stdin.write = chunk => { bootstraps.push(chunk.trimEnd().split('\n').map(JSON.parse)); return writeToStdin(chunk); };
    return child;
  } });
  t.after(async () => {
    await Promise.all(children);
    assert.equal(root.startsWith(realpathSync('/tmp') + '/dsh-owner-inspect-'), true);
    rmSync(root, { recursive: true, force: true });
    for (const [bootstrap, attach, ...rest] of bootstraps) {
      assert.equal(bootstrap.create, false);
      for (const key of ['recover', 'recreate', 'wake', 'workerSource', 'workerHash']) assert.equal(Object.hasOwn(bootstrap, key), false);
      assert.deepEqual(bootstrap.identity, { id: attach.id, epoch: attach.epoch, token: attach.token, binding });
      assert.equal(attach.mode, 'observe'); assert.equal(attach.type, 'attach'); assert.deepEqual(rest, []);
    }
  });
  return { locator, runs, directory, socketPath, inspect, bootstraps };
}

test('real helper observes a live durable broker without taking its control fence', async t => {
  const f = await fixture(t), generation = f.locator.binding.generation;
  let starts = 0, handles = 0;
  const broker = createDurableBroker({ directory: f.directory, identity: f.locator, createSession: ({ onEvent }) => ({
    generation, eventSeq: 0, requests: new Map(), state() { return { status: 'ready', secret: 'not surfaced' }; },
    async start() { starts++; this.eventSeq++; onEvent({ eventVersion: 1, generation, seq: this.eventSeq, type: 'session' }); },
    async stop() { handles++; }, async dispose() {},
  }) });
  await broker.listen(f.socketPath); await broker.start();
  t.after(() => broker.dispose());
  const consumerId = randomUUID();
  async function control(expectedFence) {
    const socket = net.createConnection(f.socketPath);
    t.after(() => socket.destroy());
    socket.write(encode({ v: 1, type: 'attach', ...f.locator, consumerId, mode: 'control', afterSeq: 1, reconnect: !!expectedFence, expectedFence }));
    let data = '';
    for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
      data += chunk;
      if (data.includes('\n')) return JSON.parse(data.split('\n')[0]);
    }
  }
  const writer = await control();
  assert.equal(writer.type, 'attached');
  assert.ok(writer.fence > 0);
  assert.deepEqual(await f.inspect(), evidence(f.locator, 'attached', 1));
  const sameWriter = await control(writer.fence);
  assert.equal(sameWriter.type, 'attached'); assert.equal(sameWriter.fence, writer.fence);
  assert.deepEqual({ starts, handles }, { starts: 1, handles: 0 });
});

test('real helper reads sleeping and terminal receipts without writing or replacing the owner', async t => {
  const f = await fixture(t);
  const { id, epoch, binding } = f.locator;
  const receipt = { v: 1, id, epoch, binding, generation: binding.generation, headSeq: 0, sessionId: 'fixture-session', sleptAt: 44 };
  write(f.directory, 'broker-owner.json', { ...receipt, pid: process.pid });
  write(f.directory, 'sleep.json', { ...receipt, pid: process.pid, state: { status: 'detached' } });
  assert.deepEqual(await f.inspect(), { kind: 'unknown', reason: 'owner-transition' });
  const exited = spawn(process.execPath, ['-e', '']); await once(exited, 'close');
  write(f.directory, 'broker-owner.json', { ...receipt, pid: exited.pid });
  write(f.directory, 'sleep.json', { ...receipt, pid: exited.pid, state: { status: 'detached' } });
  const contents = () => [readdirSync(f.runs).sort(), ...readdirSync(f.directory).sort().map(name => [name, readFileSync(join(f.directory, name), 'utf8')])];
  let before = contents();
  assert.deepEqual(await f.inspect(), { ...evidence(f.locator, 'sleeping'), sleptAt: 44 });
  assert.deepEqual(contents(), before);
  write(f.directory, 'terminal.json', { ...receipt, state: { status: 'closed' } });
  before = contents();
  assert.deepEqual(await f.inspect(), evidence(f.locator, 'terminal'));
  assert.deepEqual(contents(), before);
});

test('real helper treats missing, unauthenticated, wrong-epoch and transitioning owners as unknown', async t => {
  const f = await fixture(t);
  const u = reason => ({ kind: 'unknown', reason });
  assert.deepEqual(await f.inspect(), u('missing-owner'));
  assert.deepEqual(await f.inspect({ locator: { ...f.locator, token: 'a'.repeat(64) } }), u('identity-conflict'));
  assert.deepEqual(await f.inspect({ locator: { ...f.locator, epoch: randomUUID() } }), u('identity-conflict'));
  mkdirSync(f.directory + '.transition-lock', { mode: 0o700 });
  assert.deepEqual(await f.inspect(), u('owner-transition'));
  assert.equal(f.bootstraps.length, 4);
});

function fakeWire(reply, { split, close, fail } = {}) {
  return (..._args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => {};
    child.stdin.once('data', () => {
      child.stderr.write('raw remote stderr is private');
      queueMicrotask(() => {
        if (fail) child[fail].emit('error', Error('must not be surfaced'));
        if (close) child.emit('close', 2);
        if (reply === undefined) return;
        if (split) for (const part of reply) child.stdout.write(part);
        else child.stdout.write(reply);
      });
    });
    return child;
  };
}

test('one shot parses split frames and strips replay, requests, state and all error text', async () => {
  const locator = makeLocator();
  const { id, epoch, binding } = locator;
  const attached = { v: 1, type: 'attached', id, epoch, binding, generation: binding.generation, headSeq: 1, fence: null, state: { status: 'ready', secret: locator.token } };
  const parts = Buffer.from(encode({ v: 1, type: 'state', text: '你好' }) + encode({ v: 1, type: 'event', event: { eventVersion: 1, generation: binding.generation, seq: 1, private: locator.token } }) + encode(attached));
  const inspect = (reply, opts) => inspectRemoteOwner({ locator, profile, spawn: fakeWire(reply, opts) });
  assert.deepEqual(await inspect([...parts].map(byte => Buffer.from([byte])), { split: true }), evidence(locator, 'attached', 1));
  const u = reason => ({ kind: 'unknown', reason });
  const first = { ...attached, headSeq: 0 };
  for (const [frame, reason] of [
    [{ ...first, id: 'wrong' }, 'identity-conflict'],
    [{ ...first, epoch: 'wrong' }, 'identity-conflict'],
    [{ ...first, generation: 'wrong' }, 'identity-conflict'],
    [{ ...first, binding: { ...binding, remotePath: '/different' } }, 'identity-conflict'],
    [attached, 'cursor-conflict'],
    [{ ...first, persistenceFailure: { message: locator.token } }, 'persistence-unknown'],
    [{ ...first, outcome: 'unknown' }, 'persistence-unknown'],
    [{ ...first, state: { persistenceError: 'private' } }, 'persistence-unknown'],
    [{ ...first, state: { outcome: 'unknown' } }, 'persistence-unknown'],
    [{ ...first, sleeping: 'true' }, 'invalid-snapshot'],
    [{ ...first, sleeping: true }, 'owner-transition'],
    [{ ...first, sleeping: true, terminal: false }, 'owner-transition'],
    [{ ...first, sleeping: true, terminal: false, ownerAlive: false }, 'invalid-snapshot'],
    [{ ...first, terminal: true }, 'invalid-snapshot'],
    [{ ...first, terminal: null }, 'invalid-snapshot'],
    [{ ...first, state: { status: 'closed' } }, 'invalid-snapshot'],
    [{ ...first, state: { status: 'closing' } }, 'invalid-snapshot'],
    [{ ...first, fence: 1 }, 'invalid-snapshot'],
    [{ ...first, state: null }, 'invalid-snapshot'],
    [{ ...first, v: 2 }, 'invalid-snapshot'],
    [{ v: 1, type: 'result' }, 'invalid-snapshot'],
    [{ v: 1, type: 'event', event: { eventVersion: 1, generation: binding.generation, seq: 2 } }, 'cursor-conflict'],
    [{ v: 1, type: 'error', error: { code: locator.token, message: locator.token } }, 'remote-unavailable'],
    [{ v: 1, type: 'fatal', error: { code: 'cursor_gap', message: locator.token } }, 'cursor-conflict'],
  ]) assert.deepEqual(await inspect(encode(frame)), u(reason));
  assert.deepEqual(await inspect('not json\n'), u('invalid-snapshot'));
  assert.deepEqual(await inspect(Buffer.alloc(16 * 1024 * 1024 + 1)), u('replay-limit'));
  assert.deepEqual(await inspect(Buffer.alloc(64 * 1024 * 1024 + 1)), u('replay-limit'));
  assert.deepEqual(await inspect(undefined, { close: true }), u('transport-unavailable'));
  for (const fail of ['stdin', 'stdout', 'stderr']) assert.deepEqual(await inspect(undefined, { fail }), u('transport-unavailable'));
});

test('missing data, changed endpoints, preflight, timeout and cancellation cannot spawn or leak diagnostics', async () => {
  const locator = makeLocator();
  const u = reason => ({ kind: 'unknown', reason });
  const noSpawn = () => assert.fail('must not spawn');
  const inspect = overrides => inspectRemoteOwner({ locator, profile, spawn: noSpawn, ...overrides });
  assert.deepEqual(await inspectRemoteOwner(), u('invalid-locator'));
  for (const fields of [{ protocol: 'old' }, { id: 'short' }, { id: 1234567891234567 }, { token: null }, { token: 'bad' }, { epoch: '' }, { binding: [] },
    { binding: { ...locator.binding, generation: '' } }, { binding: { ...locator.binding, agent: '' } },
    { binding: { ...locator.binding, remoteRuntimeDir: null } }, { lastRemoteSeq: -1 }]) {
    assert.deepEqual(await inspect({ locator: { ...locator, ...fields } }), u('invalid-locator'));
  }
  assert.deepEqual(await inspect({ profile: null }), u('identity-conflict'));
  for (const fields of [{ host: 'wrong' }, { user: 'wrong' }, { port: 23 }, { proxyJump: 'wrong' }, { id: 'wrong' }]) {
    assert.deepEqual(await inspect({ profile: { ...profile, ...fields } }), u('identity-conflict'));
  }
  assert.deepEqual(await inspect({ signal: AbortSignal.abort() }), u('cancelled'));
  const kerberos = { ...profile, authMethod: 'kerberos' };
  assert.deepEqual(await inspect({ profile: kerberos, beforeSsh: () => { throw Error(locator.token); } }), u('transport-unavailable'));
  let preflightSignal;
  const timeout = await inspect({ profile: kerberos, timeoutMs: 20, beforeSsh: (_profile, signal) => {
    preflightSignal = signal; return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  } });
  assert.deepEqual(timeout, u('timeout')); assert.equal(preflightSignal.aborted, true);
  assert.deepEqual(await inspect({ timeoutMs: 0, spawn() { throw Error(locator.token); } }), u('transport-unavailable'));
  const controller = new AbortController();
  const result = inspect({ signal: controller.signal, spawn: fakeWire() });
  controller.abort();
  assert.deepEqual(await result, u('cancelled'));
});
test('an exited sleeping owner can return one canonical detachment but never a mixed replay', async () => {
  const locator = makeLocator(), { id, epoch, binding } = locator;
  const base = { v: 1, type: 'attached', id, epoch, binding, generation: binding.generation, terminal: false, sleeping: true, ownerAlive: false, state: { status: 'detached' } };
  const detachment = { eventVersion: 1, generation: binding.generation, seq: 1, type: 'lifecycle', status: 'detached', ts: 15 };
  const inspect = (events, extra = {}) => inspectRemoteOwner({ locator, profile, spawn: fakeWire(events.map(event => encode({ v: 1, type: 'event', event })).join('') + encode({ ...base, headSeq: events.length, ...extra })) });
  assert.deepEqual(await inspect([detachment]), { ...evidence(locator, 'sleeping', 1), detachment });
  assert.deepEqual(await inspect([{ ...detachment, type: 'text', text: 'not returned' }, { ...detachment, seq: 2 }]), evidence(locator, 'sleeping', 2));
  assert.deepEqual(await inspect([detachment], { ownerAlive: true }), { kind: 'unknown', reason: 'owner-transition' });
});
