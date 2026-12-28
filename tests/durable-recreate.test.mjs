import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { durableRemoteHelper, buildDurableLaunchSpec } from '../lib/durable-launch.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync, chmodSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID, randomBytes, createHmac } from 'node:crypto';

// F4: explicit recreate of an owner lost to a persistence failure.
//
// These drive the PRODUCTION helper against a simulated filesystem, so they
// assert the branch's real effect rather than a copy of its policy. The first
// thing the ordinary fresh start does after the branch is create the owner
// directory; that mkdir is the boundary. Stopping there with a coded sentinel
// avoids simulating the whole launch filesystem (sockets, hard links, fsync)
// just to prove the branch ran. Nothing is spawned; no real disk is touched.

const require = createRequire(import.meta.url);
const currentUid = 501;
const root = '/shared/dependencies/runtime';
const identity = { id: 'recreate-test-identity', token: 'a'.repeat(64), binding: { generation: 'test' } };
const runs = root + '/durable-runs';
const directory = runs + '/' + identity.id;
const base = '/durable-runs/' + identity.id;

const dirStat = { uid: currentUid, gid: 20, mode: 0o700, isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false };
const fileStat = { uid: currentUid, gid: 20, mode: 0o600, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
const workerSource = 'worker-test-source';
const digest = data => createHash('sha256').update(data).digest('hex');
const workerSpec = { workerSource, workerHash: digest(workerSource), bootstrapSpec: { server: true } };
const launchRecord = (epoch, extra = {}) => ({ protocol: 'dsh-acp-broker/1', id: identity.id, epoch, binding: identity.binding, tokenHash: digest(identity.token), ...extra });
const ownerRecord = (epoch, extra = {}) => ({ v: 1, id: identity.id, epoch, binding: identity.binding, pid: 99999, ...extra });

async function runRecreate(options) {
  const owner = options.owner;
  const alivePid = options.alivePid === true;
  // An owner that is leaving is waited for only as long as the spec says; the harness says not at all.
  const spec = { exitWaitMs: 0, ...options.spec };
  const ops = [];
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.versions = { node: '22.0.0' };
  proc.getuid = () => currentUid;
  proc.pid = 4242;
  // signal 0 is a liveness probe only; anything else would be a real kill.
  proc.kill = (pid, signal) => {
    if (signal !== 0) throw new Error('recreate must only probe with signal 0');
    if (alivePid && pid === owner?.pid) return true;
    const missing = new Error('no such process');
    missing.code = 'ESRCH';
    throw missing;
  };
  // A string value is file contents; `true` marks a directory.
  const files = new Map();
  // What the host's proc filesystem says of a process: when it started (the helper reads it to tell a reused pid apart).
  for (const [pid, text] of Object.entries(options.procStat || {})) files.set('/proc/' + pid + '/stat', text);
  if (owner) {
    // The owner directory exists alongside its owner file; the helper checks
    // `existsSync(directory)` before it archives, so both must be present.
    files.set(directory, true);
    files.set(directory + '/broker-owner.json', JSON.stringify(ownerRecord(owner.epoch, owner)));
    files.set(directory + '/launch.json', JSON.stringify(launchRecord(owner.epoch, options.launch)));
  }
  const isDir = value => value === runs || files.get(value) === true;
  const rel = value => String(value).replace(root, '');
  const fs = {
    realpathSync() { return root; },
    statSync(value) { if (value === root) return dirStat; throw new Error('Unexpected stat: ' + value); },
    lstatSync(value) {
      if (isDir(value)) return dirStat;
      if (files.has(value)) return fileStat;
      const missing = new Error('no such file');
      missing.code = 'ENOENT';
      throw missing;
    },
    existsSync(value) { return isDir(value) || files.has(value); },
    mkdirSync(value) {
      ops.push(['mkdir', rel(value)]);
      if (value === directory) {
        // Boundary: the branch has fully run by the time the fresh start
        // creates the owner directory.
        const done = new Error('Recreate branch complete');
        done.code = 'test_recreate_done';
        throw done;
      }
      files.set(value, true);
    },
    writeFileSync(value, data) { ops.push(['write', rel(value)]); files.set(value, String(data)); },
    readFileSync(value) {
      if (!files.has(value)) { const missing = new Error('no such file'); missing.code = 'ENOENT'; throw missing; }
      return files.get(value);
    },
    renameSync(from, to) { ops.push(['rename', rel(from), rel(to)]); files.set(to, files.get(from)); files.delete(from); },
    rmSync(value) { ops.push(['rm', rel(value)]); files.delete(value); },
  };
  const output = new Promise(resolve => proc.stdout.once('data', chunk => resolve(JSON.parse(String(chunk)))));
  const sandboxRequire = name => {
    if (name === 'node:fs') return fs;
    if (name === 'node:child_process') return { spawn() { throw new Error('Must not spawn ACP'); } };
    if (name === 'node:net') return { createConnection() { throw new Error('Must not connect'); } };
    return require(name);
  };
  runInNewContext('(' + durableRemoteHelper.toString() + ')()', { Buffer, process: proc, require: sandboxRequire });
  proc.stdin.write(JSON.stringify({ v: 1, type: 'bootstrap', identity, create: false, recreate: true, runtimeDir: root, ...workerSpec, ...spec }) + '\n');
  return { frame: await output, ops };
}

test('recreate archives a dead owner directory and hands over to a fresh start', async () => {
  const result = await runRecreate({ owner: { id: identity.id, epoch: 'dead-epoch', pid: 99999 } });
  const ops = result.ops;
  // Reaching the owner-dir mkdir proves the branch completed and control passed
  // to the ordinary fresh start.
  assert.equal(result.frame.error.code, 'test_recreate_done');
  const rename = ops.find(op => op[0] === 'rename');
  assert.ok(rename, 'the dead owner directory is archived, never deleted');
  assert.equal(rename[1], base, 'the owner directory itself is set aside');
  assert.match(rename[2], /recreated-[0-9]+$/, 'archive name records why it was set aside');
  // Both archive and replacement directory publication happen under the same lock.
  const order = ops.filter(op => op[0] !== 'write').map(op => op[0]);
  assert.deepEqual(order, ['mkdir', 'rename', 'mkdir', 'rm']);
  assert.equal(ops.some(op => op[0] === 'rm' && op[1] === base), false, 'nothing of the old owner is deleted');
});

test('recreate refuses to archive an owner whose process is still alive', async () => {
  const result = await runRecreate({ owner: { id: identity.id, epoch: 'e', pid: 1234 }, alivePid: true });
  assert.equal(result.frame.type, 'fatal');
  assert.equal(result.frame.error.code, 'remote_owner_alive', 'a live owner is never replaced');
  assert.equal(result.ops.some(op => op[0] === 'rename'), false, 'nothing is archived');
  assert.equal(result.ops.some(op => op[0] === 'mkdir' && op[1] === base), false, 'no second owner directory is created');
  assert.ok(result.ops.some(op => op[0] === 'rm' && op[1] === base + '.transition-lock'), 'the lock is released even on refusal');
});

test('recreate refuses a directory that belongs to a different owner', async () => {
  const result = await runRecreate({ owner: { id: 'some-other-owner-xxxx', epoch: 'e', pid: 99999 } });
  assert.equal(result.frame.type, 'fatal');
  assert.equal(result.frame.error.code, 'remote_binding_mismatch');
  assert.equal(result.ops.some(op => op[0] === 'rename'), false, 'a foreign directory is left untouched');
});

test('recreate authenticates launch token, binding and epoch and cannot infer that an invalid PID exited', async () => {
  const owner = { id: identity.id, epoch: 'dead-epoch', pid: 99999 };
  for (const options of [
    { owner, launch: { tokenHash: digest('a different token') } },
    { owner, launch: { tokenHash: digest(identity.token) + '00' } },
    { owner, launch: { binding: { generation: 'elsewhere' } } },
    { owner, launch: { epoch: 'different-owner' } },
    { owner, spec: { identity: { ...identity, epoch: 'known-but-stale' } } },
    ...[undefined, 0, -1, 1.5, 0x80000000, '115'].map(pid => ({ owner: { ...owner, pid } })),
  ]) {
    const { frame, ops } = await runRecreate(options);
    assert.equal(frame.error.code, 'remote_binding_mismatch', JSON.stringify(options));
    assert.equal(ops.some(op => op[0] === 'rename' || op[0] === 'mkdir' && op[1] === base), false);
  }
  const invalidWorker = await runRecreate({ owner, spec: { workerHash: digest('other artifact') } });
  assert.equal(invalidWorker.frame.error.code, 'remote_worker_invalid');
  assert.equal(invalidWorker.ops.some(op => op[0] === 'rename'), false);
});

test('recreate requires the previous owner file as evidence and never invents one', async () => {
  // Recreate means "replace THIS lost owner", not "start anything". With no
  // broker-owner.json there is nothing proving the id ever had an owner, and
  // minting one would turn recreate into a way around the start-once tombstone.
  // The helper refuses at the read; nothing is archived or created.
  const result = await runRecreate({});
  assert.equal(result.frame.type, 'fatal');
  assert.equal(result.ops.some(op => op[0] === 'rename'), false, 'nothing is archived');
  assert.equal(result.ops.some(op => op[0] === 'mkdir' && op[1] === base), false, 'no owner directory is created without evidence');
  assert.ok(result.ops.some(op => op[0] === 'rm' && op[1] === base + '.transition-lock'), 'the lock is released even on refusal');
});

test('recreate refuses to combine with terminal recovery or a first start', async () => {
  // Contradictory requests: recovery verifies a clean close receipt, while
  // recreate exists precisely because there is none. Reject rather than let
  // one silently win.
  const recover = { seq: 1, turnId: 't', requestId: 'r', code: 1, closeOpId: 'c' };
  for (const extra of [{ recover }, { create: true }]) {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.versions = { node: '22.0.0' };
    proc.getuid = () => currentUid;
    const output = new Promise(resolve => proc.stdout.once('data', chunk => resolve(JSON.parse(String(chunk)))));
    const stubFs = { realpathSync: () => root, statSync: () => dirStat, mkdirSync() {}, lstatSync: () => dirStat };
    const sandboxRequire = name => (name === 'node:fs' ? stubFs : require(name));
    runInNewContext('(' + durableRemoteHelper.toString() + ')()', { Buffer, process: proc, require: sandboxRequire });
    proc.stdin.write(JSON.stringify({ v: 1, type: 'bootstrap', identity, create: false, recreate: true, ...extra, runtimeDir: root }) + '\n');
    const frame = await output;
    assert.equal(frame.type, 'fatal');
    assert.equal(frame.error.code, 'remote_recreate_invalid');
  }
});

test('the recreate flag reaches the launcher only when explicitly requested', () => {
  const baseSpec = { profile: { host: 'example.invalid', user: 'test', authMethod: 'key' }, identity, workerSource: 'worker-test-source', sessionOptions: {} };
  assert.equal(Object.hasOwn(buildDurableLaunchSpec(baseSpec).bootstrap, 'recreate'), false, 'an ordinary resume never recreates');
  assert.equal(buildDurableLaunchSpec({ ...baseSpec, recreate: false }).bootstrap.recreate, undefined, 'a falsy flag is not forwarded');
  assert.equal(buildDurableLaunchSpec({ ...baseSpec, recreate: true }).bootstrap.recreate, true, 'an explicit recreate reaches the launcher');
  assert.equal(buildDurableLaunchSpec({ ...baseSpec, recreate: true, resumeFallback: true }).bootstrap.resumeFallback, true, 'a reboot rebuild lets the worker fall back to a fresh Agent session');
  assert.equal(buildDurableLaunchSpec({ ...baseSpec, resumeFallback: true }).bootstrap.resumeFallback, undefined, 'the fallback flag never travels without a recreate');
});

// ---- Wake of a hibernated owner (sleeping protocol) ----

const sleepRecord = (extra = {}) => ({ v: 1, id: identity.id, epoch: 'sleeping-epoch', binding: identity.binding, pid: 99999, headSeq: 7, generation: 'test', sessionId: 'agent-session', resumeSessionId: 'agent-session', sleptAt: 1, state: { status: 'detached', sleeping: true }, requests: [], forkReservation: null, ...extra });
// Drives the production helper's wake branch the same way, stopping where the fresh start creates the owner directory.
async function runWake(options = {}) {
  // The wake passes the preflight before it sets anything aside, so the artifact must be intact.

  const spec = { wake: { epoch: 'sleeping-epoch', headSeq: 7, nextEpoch: options.nextEpoch }, exitWaitMs: 0, ...workerSpec };
  return runBranch(options, spec);
}
async function runBranch(options, spec) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough(); proc.stdout = new PassThrough();
  proc.versions = { node: '22.0.0' }; proc.getuid = () => currentUid; proc.pid = 4242;
  proc.kill = (pid, signal) => {
    if (signal !== 0) throw new Error('wake must only probe with signal 0');
    if (options.alivePid === true) return true;
    const missing = new Error('no such process'); missing.code = 'ESRCH'; throw missing;
  };
  const files = new Map();
  for (const [pid, text] of Object.entries(options.procStat || {})) files.set('/proc/' + pid + '/stat', text);
  files.set(directory, true);
  files.set(directory + '/launch.json', JSON.stringify(launchRecord('sleeping-epoch', options.launch)));
  files.set(directory + '/broker-owner.json', JSON.stringify(ownerRecord('sleeping-epoch', options.owner)));
  if (options.sleep !== null) files.set(directory + '/sleep.json', JSON.stringify(options.sleep || sleepRecord()));
  if (options.closed) files.set(directory + '/terminal.json', JSON.stringify(options.closed));
  const ops = [];
  const isDir = value => value === runs || files.get(value) === true;
  const rel = value => String(value).replace(root, '');
  const fs = {
    realpathSync() { return root; },
    statSync(value) { if (value === root) return dirStat; throw new Error('Unexpected stat: ' + value); },
    lstatSync(value) { if (isDir(value)) return dirStat; if (files.has(value)) return fileStat; const missing = new Error('no such file'); missing.code = 'ENOENT'; throw missing; },
    existsSync(value) { return isDir(value) || files.has(value); },
    mkdirSync(value) {
      ops.push(['mkdir', rel(value)]);
      if (value === directory) { const done = new Error('Wake branch complete'); done.code = 'test_wake_done'; throw done; }
      files.set(value, true);
    },
    writeFileSync(value, data) { ops.push(['write', rel(value)]); files.set(value, String(data)); },
    readFileSync(value) { if (!files.has(value)) { const missing = new Error('no such file'); missing.code = 'ENOENT'; throw missing; } return files.get(value); },
    renameSync(from, to) { ops.push(['rename', rel(from), rel(to)]); files.set(to, files.get(from)); files.delete(from); },
    rmSync(value) { ops.push(['rm', rel(value)]); files.delete(value); },
  };
  const output = new Promise(resolve => proc.stdout.once('data', chunk => resolve(JSON.parse(String(chunk)))));
  const sandboxRequire = name => {
    if (name === 'node:fs') return fs;
    if (name === 'node:child_process') return { spawn() { throw new Error('Must not spawn ACP'); } };
    if (name === 'node:net') return { createConnection() { throw new Error('Must not connect'); } };
    return require(name);
  };
  runInNewContext('(' + durableRemoteHelper.toString() + ')()', { Buffer, process: proc, require: sandboxRequire, setTimeout });
  proc.stdin.write(JSON.stringify({ v: 1, type: 'bootstrap', identity, create: false, runtimeDir: root, sessionOptions: {}, ...spec }) + '\n');
  return { frame: await output, ops };
}

test('wake proves the sleeping owner is gone, sets its directory aside as slept, and hands over to a fresh start', async () => {
  const result = await runWake();
  assert.equal(result.frame.error.code, 'test_wake_done');
  const rename = result.ops.find(op => op[0] === 'rename');
  assert.ok(rename, 'the sleeping owner directory is archived, never deleted');
  assert.equal(rename[1], base); assert.match(rename[2], /slept-[0-9]+$/);
  const order = result.ops.filter(op => op[0] !== 'write').map(op => [op[0], op[1]]);
  assert.deepEqual(order, [['mkdir', base + '.transition-lock'], ['rename', base], ['mkdir', base], ['rm', base + '.transition-lock']], 'lock held across archive and fresh directory publication');
  assert.equal(result.ops.some(op => op[0] === 'rm' && op[1] === base), false);
});

test('wake refuses an owner whose process is still running, and releases its lock', async () => {
  const result = await runWake({ alivePid: true, nextEpoch: randomUUID() });
  assert.equal(result.frame.type, 'fatal'); assert.equal(result.frame.error.code, 'remote_owner_alive');
  assert.equal(result.ops.some(op => op[0] === 'rename'), false, 'nothing is archived');
  assert.equal(result.ops.some(op => op[0] === 'mkdir' && op[1] === base), false, 'no second owner directory');
  assert.ok(result.ops.some(op => op[0] === 'rm' && op[1] === base + '.transition-lock'));
});

test('wake authenticates the launch record and cross-checks the sleep receipt with the broker PID', async () => {
  for (const [options, code] of [
    [{ launch: { tokenHash: digest('another token') } }, 'remote_binding_mismatch'],
    [{ launch: { binding: { generation: 'other' } } }, 'remote_binding_mismatch'],
    [{ launch: { epoch: 'replacement' } }, 'remote_sleep_mismatch'],
    [{ sleep: sleepRecord({ pid: 400 }) }, 'remote_sleep_corrupt'],
    [{ sleep: sleepRecord({ pidStart: 1 }), owner: { pidStart: 2 } }, 'remote_sleep_corrupt'],
    [{ sleep: sleepRecord({ pidStart: 1 }) }, 'remote_sleep_corrupt'],
    [{ closed: {} }, 'remote_session_closed'],
  ]) {
    const { frame, ops } = await runWake({ ...options, nextEpoch: randomUUID() });
    assert.equal(frame.error.code, code, JSON.stringify(options));
    assert.equal(ops.some(op => op[0] === 'rename' || op[0] === 'mkdir' && op[1] === base), false);
  }
});

test('wake refuses a sleep record that differs from the receipt the Host keeps', async () => {
  for (const sleep of [sleepRecord({ epoch: 'other-epoch' }), sleepRecord({ headSeq: 6 })]) {
    const result = await runWake({ sleep });
    assert.equal(result.frame.error.code, 'remote_sleep_mismatch');
    assert.equal(result.ops.some(op => op[0] === 'rename'), false);
  }
});

test('wake without a sleep record, or with a corrupt one, is an owner lost or unreadable, never replaced', async () => {
  const lost = await runWake({ sleep: null });
  assert.equal(lost.frame.error.code, 'remote_broker_lost', 'no terminal record and no sleep record: the owner is lost');
  assert.equal(lost.ops.some(op => op[0] === 'rename'), false);
  for (const sleep of [sleepRecord({ id: 'someone-else' }), sleepRecord({ v: 2 }), sleepRecord({ pid: 0 }), sleepRecord({ sessionId: '' }), sleepRecord({ state: { status: 'ready' } }), sleepRecord({ persistenceFailure: 'EIO' }), sleepRecord({ binding: { generation: 'other' } })]) {
    const result = await runWake({ sleep });
    assert.equal(result.frame.error.code, 'remote_sleep_corrupt', JSON.stringify(sleep));
    assert.equal(result.ops.some(op => op[0] === 'rename'), false);
  }
});

test('wake refuses a directory that belongs to a different owner, and contradictory inputs', async () => {
  const foreign = await runWake({ owner: { id: 'some-other-owner-xxxx', epoch: 'e' } });
  assert.equal(foreign.frame.error.code, 'remote_binding_mismatch');
  assert.equal(foreign.ops.some(op => op[0] === 'rename'), false);
  for (const extra of [{ create: true }, { recreate: true }, { recover: { seq: 1, turnId: 't', requestId: 'r', code: 1, closeOpId: 'c' } }, { wake: { epoch: 'e' } }, { wake: { epoch: 'e', headSeq: -1 } }, { wake: 'e' }]) {
    const result = await runBranch({}, { wake: { epoch: 'sleeping-epoch', headSeq: 7 }, exitWaitMs: 0, ...extra });
    assert.equal(result.frame.error.code, 'remote_wake_invalid', JSON.stringify(extra));
    assert.equal(result.ops.some(op => op[0] === 'rename' || op[0] === 'mkdir' && (op[1] === base || op[1] === base + '.transition-lock')), false, 'nothing is set aside, locked or created');
  }
});

test('wake rejects invalid or unchanged target epochs before starting a transition', async () => {
  const epoch = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  for (const nextEpoch of [null, 7, '', 'not-a-uuid', `${epoch}\n`, epoch.replace('4ccc', '7ccc'), epoch.replace('8ddd', '7ddd'), epoch, epoch.toUpperCase()]) {
    const { frame, ops } = await runBranch({}, { wake: { epoch, headSeq: 7, nextEpoch }, ...workerSpec });
    assert.equal(frame.error.code, 'remote_wake_invalid', JSON.stringify(nextEpoch));
    assert.deepEqual(ops, [], 'invalid target cannot lock, archive, or publish an owner');
  }
});

test('the wake evidence reaches the launcher only when given, with the exit wait bounded', () => {
  const baseSpec = { profile: { host: 'example.invalid', user: 'test', authMethod: 'key' }, identity, workerSource: 'worker-test-source', sessionOptions: {} };
  assert.equal(Object.hasOwn(buildDurableLaunchSpec(baseSpec).bootstrap, 'wake'), false);
  assert.equal(Object.hasOwn(buildDurableLaunchSpec(baseSpec).bootstrap, 'exitWaitMs'), false);
  const spec = buildDurableLaunchSpec({ ...baseSpec, wake: { epoch: 'e', headSeq: 3 }, exitWaitMs: 99999 });
  assert.deepEqual(spec.bootstrap.wake, { epoch: 'e', headSeq: 3 });
  const nextEpoch = randomUUID();
  assert.deepEqual(buildDurableLaunchSpec({ ...baseSpec, wake: { epoch: 'e', headSeq: 3, nextEpoch } }).bootstrap.wake, { epoch: 'e', headSeq: 3, nextEpoch });
  assert.equal(spec.bootstrap.exitWaitMs, 10000, 'the wait is bounded');
  assert.ok(spec.bootstrap.workerHash, 'a wake publishes the worker artifact like a first start');
  assert.equal(spec.fallbackArgs, undefined, 'a wake runs through the login shell, as a start does');
  assert.equal(Object.hasOwn(spec.bootstrap, 'traceWake'), false);
  assert.equal(Object.hasOwn(buildDurableLaunchSpec({ ...baseSpec, traceWake: true }).bootstrap, 'traceWake'), false);
  assert.equal(buildDurableLaunchSpec({ ...baseSpec, wake: { epoch: 'e', headSeq: 3 }, traceWake: true }).bootstrap.traceWake, true);
});

// The standalone helper as the Host's link runs it: a process of its own, fed the bootstrap line and then frames,
// mapped onto lib/durable-launch.js for coverage the way tests/fixtures/durable-host.mjs maps it.
const helperUrl = new URL('../lib/durable-launch.js', import.meta.url);
const helperPrefix = readFileSync(helperUrl, 'utf8').indexOf('function durableRemoteHelper()') - 1;
assert.ok(helperPrefix > 0, 'the helper source is found in lib/durable-launch.js');
const helperProgram = ' '.repeat(helperPrefix) + '(' + durableRemoteHelper.toString() + ')()';
const sha256 = value => createHash('sha256').update(value).digest('hex');
async function sleepingOwner(t, { record = true, alive = false } = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-sleeping-')); chmodSync(root, 0o700);
  const cleanup = [];
  t.after(async () => {
    try { for (const dispose of cleanup.reverse()) await dispose(); }
    finally { assert.equal(dirname(root), realpathSync(tmpdir())); rmSync(root, { recursive: true, force: true }); }
  });
  const runtimeDir = join(root, 'runtime'), runs = join(runtimeDir, 'durable-runs'), sockets = join(root, 'sockets');
  for (const dir of [runtimeDir, runs, sockets]) { mkdirSync(dir, { mode: 0o700 }); }
  const id = randomUUID(), token = randomBytes(32).toString('hex'), epoch = randomUUID(), generation = randomUUID();
  const binding = { agent: 'claude', cwd: root, remotePath: root, generation };
  const directory = join(runs, id); mkdirSync(directory, { mode: 0o700 });
  // A process that has already exited stands in for the hibernated owner.
  const sleeper = spawn(process.execPath, ['-e', alive ? 'setInterval(()=>{},1000)' : '']);
  const exited = once(sleeper, 'exit');
  if (!alive) await exited;
  async function stopSleeper() { if (sleeper.exitCode == null && sleeper.signalCode == null) sleeper.kill(); await exited; }
  cleanup.push(stopSleeper);
  const events = [1, 2].map(seq => ({ eventVersion: 1, generation, seq, type: seq === 1 ? 'session' : 'lifecycle', status: seq === 1 ? undefined : 'detached' }));
  const put = (name, value) => writeFileSync(join(directory, name), typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  put('broker-events.ndjson', events.map(event => JSON.stringify(event)).join('\n') + '\n');
  // An operation the sleeping owner admitted before it hibernated, with the digest the helper would compute for it.
  const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
  const digestKey = createHmac('sha256', token).update('dsh-acp-broker/1 operation digest').digest();
  const digestOf = (method, args) => createHmac('sha256', digestKey).update(canonical({ method, args })).digest('hex');
  put('broker-operations.ndjson', JSON.stringify({ opId: 'admitted-earlier', method: 'prompt', digest: digestOf('prompt', { text: 'x' }), status: 'accepted' }) + '\n');
  put('launch.json', { protocol: 'dsh-acp-broker/1', id, epoch, binding, tokenHash: sha256(token), socketPath: join(sockets, 'broker.sock'), workerHash: sha256('worker'), createdAt: Date.now() });
  put('ready.json', { ok: true, epoch });
  put('broker-owner.json', { v: 1, id, epoch, binding, pid: sleeper.pid, ...(alive ? {} : { pidStart: 4242 }) });
  // The record names when its process started, as the worker writes it where the host tells; the process is gone either way.
  if (record) put('sleep.json', { v: 1, id, epoch, binding, pid: sleeper.pid, ...(alive ? {} : { pidStart: 4242 }), headSeq: 2, generation, sessionId: 'remote-1', resumeSessionId: 'remote-1', sleptAt: 5, state: { status: 'detached' }, requests: [], forkReservation: null, agent: 'claude' });
  const identity = { id, token, binding, epoch };
  return { root, runtimeDir, directory, id, token, epoch, generation, identity, stopSleeper, cleanup };
}
function startHelper(owner, spec = {}, { env, clock } = {}) {
  const prefix = clock === 'timer' ? 'const nativeTimer = setTimeout; global.setTimeout = (callback, delay) => nativeTimer(callback, delay === 60000 ? 500 : delay);' :
    clock === 'monotonic' ? 'let calls = 0; Object.defineProperty(require("node:perf_hooks").performance, "now", { value: () => ++calls < 3 ? 0 : 60000 });' : '';
  const child = spawn(process.execPath, ['-e', prefix + 'new (require("node:vm").Script)(process.argv[1],{filename:process.argv[2]}).runInThisContext()', helperProgram, helperUrl.href], { stdio: ['pipe', 'pipe', 'pipe'], env });
  const out = [], stderr = []; let buffered = '';
  child.stdout.on('data', chunk => { buffered += String(chunk); let end; while ((end = buffered.indexOf('\n')) >= 0) { const line = buffered.slice(0, end); buffered = buffered.slice(end + 1); if (line.trim()) out.push(JSON.parse(line)); } });
  child.stderr.on('data', chunk => stderr.push(String(chunk)));
  child.stdin.on('error', () => {});
  child.stdin.write(JSON.stringify({ v: 1, type: 'bootstrap', identity: owner.identity, sessionOptions: { id: owner.id, agent: 'claude', permission: 'default', eventSeq: 2 }, create: false, workerSource: 'worker', workerHash: sha256('worker'), runtimeDir: owner.runtimeDir, bootstrapSpec: {}, adapterBootstrapSource: '', readyWaitMs: 1000, exitWaitMs: 500, ...spec }) + '\n');
  const replies = () => out.slice();
  const exit = once(child, 'close').then(([code]) => ({ out, code, stderr: stderr.join('') }));
  const send = frame => child.stdin.write(JSON.stringify({ v: 1, epoch: owner.epoch, fence: 1, ...frame }) + "\n");
  return { child, replies, send, write(...frames) { return child.stdin.write(frames.map(frame => JSON.stringify(frame) + '\n').join('')); }, exit, async end() { child.stdin.end(); return exit; } };
}
async function serve(owner, frames, { until, spec } = {}) {
  const helper = startHelper(owner, spec);
  for (const frame of frames) { helper.send(frame); if (until) await until(helper.replies); }
  return helper.end();
}
const settled = async (read, what) => { for (const end = Date.now() + 5000; !read();) { if (Date.now() > end) assert.fail(what + ' was not answered in time'); await new Promise(resolve => setTimeout(resolve, 20)); } };
const attachSleeping = (owner, mode = 'control') => ({ type: 'attach', id: owner.id, token: owner.token, consumerId: 'host', afterSeq: 2, mode });
const closeSleeping = { type: 'call', opId: 'close-race', method: 'close', args: {} };
const wakeSpec = owner => ({ ...workerSpec, wake: { epoch: owner.epoch, headSeq: 2 }, exitWaitMs: 3000 });
const terminalFile = owner => join(owner.directory, 'terminal.json');
const holdHelper = (owner, spec, testOptions) => {
  const helper = startHelper(owner, spec, testOptions);
  owner.cleanup.push(async () => { if (helper.child.exitCode == null && helper.child.signalCode == null) helper.child.kill(); await helper.end(); });
  return helper;
};

const continuationSpec = owner => ({ wakeContinuation: 1, exitWaitMs: 0,
  bootstrapSpec: { action: 'start', agent: 'claude', remotePath: owner.root, runtimeDir: owner.runtimeDir, agentPath: '', server: true },
  sessionOptions: { id: owner.id, cwd: owner.root, agent: 'claude', permission: 'default', eventSeq: 1, requests: [] },
});
function commitWake(owner, offer, extra = {}) {
  const { bootstrapSpec, sessionOptions } = continuationSpec(owner);
  const { epoch, ...identity } = owner.identity;
  return { v: 1, type: 'wake_commit', nonce: offer.nonce, bootstrap: {
    v: 1, type: 'bootstrap', identity, runtimeDir: owner.runtimeDir, bootstrapSpec, adapterBootstrapSource: '',
    sessionOptions: { ...sessionOptions, eventSeq: offer.headSeq, resumeSessionId: 'remote-1', replayedIds: { toolCalls: [], messages: [] } },
    wake: { epoch, headSeq: offer.headSeq, nextEpoch: randomUUID() }, workerSource, workerHash: sha256(workerSource), ...extra,
  } };
}
async function offered(owner, options) {
  const helper = holdHelper(owner, continuationSpec(owner), options);
  helper.send({ ...attachSleeping(owner), afterSeq: 0, reconnect: false });
  await settled(() => helper.replies().length >= 3 || helper.child.exitCode !== null, 'wake offer');
  const replies = helper.replies();
  assert.deepEqual(replies.map(frame => frame.type), ['event', 'event', 'wake_offer']);
  assert.deepEqual(replies.slice(0, 2).map(frame => frame.event.seq), [1, 2]);
  const offer = replies[2];
  assert.deepEqual(offer, { v: 1, type: 'wake_offer', id: owner.id, epoch: owner.epoch, binding: owner.identity.binding, generation: owner.generation, headSeq: 2, nonce: offer.nonce });
  assert.match(offer.nonce, /^[a-f0-9-]{36}$/);
  assert.deepEqual(readdirSync(dirname(owner.directory)), [owner.id], 'an offer does not start a transition');
  return { helper, offer };
}

test('single-SSH wake replays the old journal, then runs an interactive shell and hands off the authenticated stream', { timeout: 15000 }, async t => {
  const owner = await sleepingOwner(t);
  const home = join(owner.root, 'home'); mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, '.bashrc'), 'echo local-rc-chatter; export TEST_WAKE_ENV=interactive\n');
  const { helper, offer } = await offered(owner, { env: { HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin' } });
  const fakeSource = [
    'import net from "node:net"; import {writeFileSync} from "node:fs"; import {join} from "node:path";',
    'let raw=""; for await(const chunk of process.stdin) raw+=chunk;',
    'const {directory,socketPath,identity}=JSON.parse(raw);',
    'const server=net.createServer(socket=>{ let input=""; socket.on("data",chunk=>{ input+=chunk; let end; while ((end=input.indexOf("\\n"))>=0){ const frame=JSON.parse(input.slice(0,end));input=input.slice(end+1);',
    'const {epoch,expectedFence,fence,reconnect,token,...attach}=frame;',
    'const message=frame.type==="attach"?{v:1,type:"attached",epoch:identity.epoch,attach,clean:token===identity.token&&epoch===undefined&&expectedFence===undefined&&fence===undefined&&reconnect===undefined,shell:process.env.TEST_WAKE_ENV}:{v:1,type:"echo",label:frame.label};',
    'socket.write(JSON.stringify(message)+"\\n"); } }); socket.on("close",()=>server.close()); socket.on("error",()=>{}); });',
    'server.listen(socketPath,()=>writeFileSync(join(directory,"ready.json"),"{}",{mode:0o600,flag:"wx"}));',
    'setTimeout(()=>process.exit(0),5000).unref();',
  ].join(' ');
  const req = commitWake(owner, offer, { workerSource: fakeSource, workerHash: sha256(fakeSource) });
  owner.cleanup.push(() => {
    const current = JSON.parse(readFileSync(join(owner.directory, 'launch.json'), 'utf8'));
    if (current.epoch === owner.epoch) return;
    const socketDir = dirname(current.socketPath);
    assert.equal(dirname(socketDir), realpathSync('/tmp'));
    assert.match(socketDir, /[/]dsh-acp-[a-zA-Z0-9]+$/);
    rmSync(socketDir, { recursive: true, force: true });
  });
  helper.write(req, { v: 1, type: 'test', label: 'buffered remainder' });
  await settled(() => helper.replies().length >= 5, 'replacement attached and forwarded remainder');
  helper.write({ v: 1, type: 'test', label: 'subsequent input' });
  await settled(() => helper.replies().length >= 6, 'forwarded subsequent input');
  const [, , , attached, first, second] = helper.replies();
  assert.deepEqual(attached, { v: 1, type: 'attached', epoch: req.bootstrap.wake.nextEpoch, attach: { v: 1, type: 'attach', id: owner.id, consumerId: 'host', afterSeq: 2, mode: 'control' }, clean: true, shell: 'interactive' });
  assert.deepEqual([first.label, second.label], ['buffered remainder', 'subsequent input']);
  assert.match((await helper.end()).stderr, /local-rc-chatter/);
  assert.equal(readdirSync(dirname(owner.directory)).filter(name => name.startsWith(owner.id + '.slept-')).length, 1);
});

test('wake offer rejects changed bootstraps, stale/invalid commits and EOF without any transition', { timeout: 15000 }, async t => {
  const owner = await sleepingOwner(t);
  const bad = [
    request => { request.nonce = randomUUID(); },
    request => { request.type = 'detach'; },
    request => { request.fence = 1; },
    request => { request.bootstrap = null; },
    ...['create', 'recover', 'recreate', 'wakeContinuation'].map(key => request => { request.bootstrap[key] = true; }),
    ...['id', 'token', 'binding', 'epoch'].map(key => request => { request.bootstrap.identity[key] = 'different'; }),
    ...['action', 'agent', 'remotePath', 'runtimeDir', 'agentPath'].map(key => request => { request.bootstrap.bootstrapSpec[key] = 'different'; }),
    ...['epoch', 'headSeq', 'nextEpoch'].map(key => request => { request.bootstrap.wake[key] = 'different'; }),
    ...['cwd', 'eventSeq', 'resumeSessionId'].map(key => request => { request.bootstrap.sessionOptions[key] = 'different'; }),
    ...['runtimeDir', 'adapterBootstrapSource', 'workerHash'].map(key => request => { request.bootstrap[key] = 'different'; }),
    request => { request.bootstrap.workerSource = 'x'.repeat(4*1024*1024); request.bootstrap.workerHash = sha256(request.bootstrap.workerSource); },
  ];
  for (const mutate of bad) {
    const { helper, offer } = await offered(owner);
    const request = commitWake(owner, offer); mutate(request); helper.write(request, commitWake(owner, offer));
    const { out } = await helper.exit;
    assert.deepEqual(out.slice(3).map(frame => frame.error?.code), ['remote_wake_commit_invalid']);
    assert.deepEqual(readdirSync(dirname(owner.directory)), [owner.id]);
  }
  const { helper } = await offered(owner);
  assert.deepEqual((await helper.end()).out.map(frame => frame.type), ['event', 'event', 'wake_offer']);
  assert.equal(JSON.parse(readFileSync(join(owner.directory, 'launch.json'), 'utf8')).epoch, owner.epoch);
});

test('the offer has a bounded timer and checks its monotonic deadline again before spawn', { timeout: 10000 }, async t => {
  const owner = await sleepingOwner(t);
  for (const clock of ['timer', 'monotonic']) {
    const { helper, offer } = await offered(owner, { clock });
    if (clock === 'monotonic') helper.write(commitWake(owner, offer));
    assert.equal((await helper.exit).out.at(-1).error.code, 'remote_wake_offer_expired');
    assert.deepEqual(readdirSync(dirname(owner.directory)), [owner.id]);
  }
});

test('observer, reconnect, live owner, and closed owner attach without offering a wake', { timeout: 12000 }, async t => {
  const owner = await sleepingOwner(t), live = await sleepingOwner(t, { alive: true });
  for (const [target, attach] of [[owner, attachSleeping(owner, 'observe')], [owner, { ...attachSleeping(owner), reconnect: true }], [live, attachSleeping(live)]]) {
    assert.deepEqual((await serve(target, [attach], { spec: continuationSpec(target) })).out.map(frame => frame.type), ['attached']);
  }
  const close = await serve(owner, [attachSleeping(owner), closeSleeping]);
  assert.equal(close.out.at(-1).value.closed, true);
  assert.deepEqual((await serve(owner, [attachSleeping(owner)], { spec: continuationSpec(owner) })).out.map(frame => frame.type), ['attached']);
});

test('an authenticated attach and a contiguous old journal are mandatory before a wake offer', async t => {
  const owner = await sleepingOwner(t);
  const denied = await serve(owner, [{ ...attachSleeping(owner), token: 'incorrect' }], { spec: continuationSpec(owner) });
  assert.deepEqual(denied.out.map(frame => frame.error?.code), ['authentication_failed']);
  const journal = join(owner.directory, 'broker-events.ndjson');
  const first = readFileSync(journal, 'utf8').split('\n')[0];
  writeFileSync(journal, first + '\n' + JSON.stringify({ ...JSON.parse(first), seq: 3 }) + '\n');
  const corrupt = await serve(owner, [{ ...attachSleeping(owner), afterSeq: 0 }], { spec: continuationSpec(owner) });
  assert.deepEqual(corrupt.out.map(frame => [frame.type, frame.error?.code]), [['event', undefined], ['fatal', 'remote_terminal_corrupt']]);
  assert.deepEqual(readdirSync(dirname(owner.directory)), [owner.id]);
});

test('a close that wins after the offer still blocks commit under the transition lock', { timeout: 12000 }, async t => {
  const owner = await sleepingOwner(t);
  const { helper, offer } = await offered(owner, { env: { HOME: owner.root, PATH: dirname(process.execPath) + ':/usr/bin:/bin' } });
  const result = await serve(owner, [attachSleeping(owner), closeSleeping]);
  assert.equal(result.out.at(-1).value.closed, true);
  helper.write(commitWake(owner, offer));
  assert.equal((await helper.exit).out.at(-1).error.code, 'remote_session_closed');
  assert.deepEqual(readdirSync(dirname(owner.directory)), [owner.id]);
});

test('observer and conditional close cannot terminate a sleeping owner', async t => {
  const owner = await sleepingOwner(t);
  for (const [mode, call, expected] of [
    ['observe', closeSleeping, 'writer_fenced'],
    ['control', { ...closeSleeping, recover: { seq: 2 } }, 'bad_call'],
    ['control', { ...closeSleeping, args: { extra: 1 } }, 'bad_call'],
  ]) {
    const { out } = await serve(owner, [attachSleeping(owner, mode), call]);
    assert.deepEqual([out[0].type, out[1]?.error.code], ['attached', expected]);
    assert.equal(existsSync(terminalFile(owner)), false);
  }
});

test('close takes the transition lock first, prevents wake, and leaves a terminal tombstone', { timeout: 12000 }, async t => {
  const owner = await sleepingOwner(t, { alive: true });
  // Even with an authenticated control link the record must not be closed while the sleeper is alive.
  const refused = await serve(owner, [attachSleeping(owner), closeSleeping], { spec: { exitWaitMs: 0 } });
  assert.equal(refused.out[1]?.error.code, 'remote_owner_alive');
  assert.equal(existsSync(terminalFile(owner)), false);
  const closer = holdHelper(owner, { exitWaitMs: 3000 });
  closer.send(attachSleeping(owner));
  // This helper waits for the living PID before answering its sleeping attach.
  await settled(() => closer.replies().length, 'live sleeping attach');
  closer.send(closeSleeping);
  await settled(() => existsSync(owner.directory + '.transition-lock'), 'close lock');
  assert.equal((await serve(owner, [], { spec: wakeSpec(owner) })).out[0]?.error.code, 'remote_wake_in_progress');
  assert.equal(existsSync(terminalFile(owner)), false);
  await owner.stopSleeper();
  await settled(() => closer.replies().length === 2, 'close result');
  assert.equal(closer.replies()[1].value.closed, true);
  assert.equal((await serve(owner, [], { spec: wakeSpec(owner) })).out[0]?.error.code, 'remote_session_closed');
  assert.equal((await serve(owner, [], { spec: { ...workerSpec, recreate: true } })).out[0]?.error.code, 'remote_session_closed');
  assert.deepEqual(readdirSync(dirname(owner.directory)), [owner.id]);
  assert.equal((await closer.end()).code, 0);
});

test('one wake wins; concurrent transitions and an earlier sleeping control link cannot mutate its replacement', { timeout: 12000 }, async t => {
  const owner = await sleepingOwner(t, { alive: true });
  const closer = holdHelper(owner, { exitWaitMs: 0 });
  closer.send(attachSleeping(owner));
  await settled(() => closer.replies().length, 'sleeping control attach');
  // This local stand-in represents spawn only. It publishes a private readiness file, then exits without starting ACP.
  const workerSource = [
    'import {writeFileSync} from "node:fs"; import {join} from "node:path";',
    'let input=""; for await (const chunk of process.stdin) input+=chunk;',
    'const {directory,identity}=JSON.parse(input);',
    'writeFileSync(join(directory,"ready.json"),JSON.stringify({ok:true,epoch:identity.epoch}),{mode:0o600,flag:"wx"});',
  ].join(' ');
  // Clean only this helper's own socket directory once its process has stopped.
  owner.cleanup.push(() => {
    if (!existsSync(join(owner.directory, 'launch.json'))) return;
    const current = JSON.parse(readFileSync(join(owner.directory, 'launch.json'), 'utf8'));
    if (current.epoch !== owner.epoch) {
      const socketDir = dirname(current.socketPath);
      assert.equal(dirname(socketDir), realpathSync('/tmp'));
      assert.match(socketDir, /[/]dsh-acp-[a-zA-Z0-9]+$/);
      rmSync(socketDir, { recursive: true, force: true });
    }
  });
  const nextEpoch = randomUUID();
  const targeted = { ...wakeSpec(owner), wake: { ...wakeSpec(owner).wake, nextEpoch } };
  const waker = holdHelper(owner, { ...targeted, workerSource, workerHash: sha256(workerSource) });
  await settled(() => existsSync(owner.directory + '.transition-lock'), 'wake lock');
  for (const [spec, expected] of [
    [wakeSpec(owner), 'remote_wake_in_progress'],
    [{ ...workerSpec, recreate: true }, 'remote_recreate_in_progress'],
    [{ ...workerSpec, recover: { seq: 2, closeOpId: 'c', turnId: 't', requestId: 'r', code: 1 } }, 'remote_recovery_in_progress'],
    [{}, 'remote_owner_starting'],
  ]) assert.equal((await serve(owner, [], { spec })).out[0]?.error.code, expected);
  closer.send({ ...closeSleeping, opId: 'during-wake' });
  await settled(() => closer.replies().length === 2, 'blocked close');
  assert.equal(closer.replies()[1].error.code, 'remote_transition_in_progress');
  await owner.stopSleeper();
  await settled(() => existsSync(join(owner.directory, 'ready.json')) && !existsSync(owner.directory + '.transition-lock'), 'replacement publication');
  const current = JSON.parse(readFileSync(join(owner.directory, 'launch.json'), 'utf8'));
  assert.equal(current.epoch, nextEpoch, 'launcher metadata names precisely the requested target');
  assert.equal(JSON.parse(readFileSync(join(owner.directory, 'ready.json'), 'utf8')).epoch, nextEpoch, 'worker gets the identical epoch');
  closer.send(closeSleeping);
  await settled(() => closer.replies().length === 3, 'stale close');
  assert.equal(closer.replies()[2].error.code, 'remote_binding_mismatch');
  assert.equal((await serve(owner, [], { spec: { ...wakeSpec(owner), identity: { ...owner.identity, epoch: undefined } } })).out[0]?.error.code, 'remote_sleep_mismatch');
  assert.equal((await serve(owner, [], { spec: targeted })).out[0]?.error.code, 'remote_binding_mismatch', 'an exact target cannot authorize reusing a replacement for the stale wake');
  assert.equal(existsSync(terminalFile(owner)), false);
  const archives = readdirSync(dirname(owner.directory)).filter(name => name.startsWith(owner.id + '.slept-'));
  assert.equal(archives.length, 1);
  assert.equal(existsSync(join(dirname(owner.directory), archives[0], 'terminal.json')), false);
  await closer.end(); await waker.end();
});

test('the standalone helper serves a sleeping owner: its status, a refusal for work, a close once, and nothing else', { timeout: 20000 }, async t => {
  const owner = await sleepingOwner(t);
  let sent = 0;
  const { out, code } = await serve(owner, [
    { type: 'attach', id: owner.id, token: owner.token, consumerId: 'host', afterSeq: 2, mode: 'control' },
    { type: 'ack', throughSeq: 3 },
    { type: 'ack', throughSeq: 2 },
    { type: 'call', opId: 'status-1', method: 'status', args: {} },
    { type: 'call', opId: 'prompt-1', method: 'prompt', args: { text: 'too late', requestId: 'late' } },
    { type: 'call', opId: 'prompt-1', method: 'status', args: {} },
    { type: 'call', opId: 'admitted-earlier', method: 'prompt', args: { text: 'x' }, fence: 2 },
    { type: 'call', opId: 'admitted-earlier', method: 'prompt', args: { text: 'y' } },
    { type: 'call', opId: 'admitted-earlier', method: 'prompt', args: { text: 'x' } },
    { type: 'call', opId: 'close-1', method: 'close', args: {} },
    { type: 'call', opId: 'close-2', method: 'close', args: {} },
    { type: 'call', opId: 'after-close', method: 'status', args: {}, epoch: randomUUID() },
  ], { until: async replies => { sent++; await settled(() => replies().length >= [1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11][sent - 1], 'reply ' + sent); } });
  assert.equal(code, 0, 'the helper ends cleanly when its link closes');
  const [attached, badAck, answered, refused, reanswered, fenced, conflict, unknown, closed, again, mismatched] = out;
  assert.deepEqual([badAck.type, badAck.error.code], ['error', 'bad_ack'], 'an acknowledgement beyond the record is refused');
  assert.deepEqual([answered.type, answered.opId, answered.value.sleeping, answered.value.terminal, answered.value.ownerAlive, answered.value.state.status], ['result', 'status-1', true, false, false, 'detached'], 'a status is answered from the record, and says it sleeps');
  assert.deepEqual([refused.type, refused.opId, refused.error.code], ['error', 'prompt-1', 'owner_hibernated'], 'work is refused by name');
  assert.deepEqual([reanswered.type, reanswered.opId, reanswered.value.sleeping], ['result', 'prompt-1', true], 'a refusal leaves no operation record: the id is free for a query under the same id');
  assert.deepEqual([fenced.type, fenced.opId, fenced.error.code], ['error', 'admitted-earlier', 'writer_fenced'], 'a writer with another fence is refused');
  assert.deepEqual([unknown.type, unknown.opId, unknown.error.code], ['error', 'admitted-earlier', 'remote_outcome_unknown'], 'an operation admitted earlier without a durable result is not answered anew');
  assert.deepEqual([conflict.type, conflict.opId, conflict.error.code], ['error', 'admitted-earlier', 'operation_conflict'], 'an operation id belongs to one set of arguments');
  assert.deepEqual([closed.type, closed.value], ['result', { closed: true, sleeping: true }], 'the person\'s explicit close ends the record here');
  assert.deepEqual([again.type, again.value], ['result', { closed: true, sleeping: true, alreadyClosed: true }], 'and is answered as already done');
  assert.deepEqual([mismatched.type, mismatched.error.code], ['error', 'epoch_mismatch']);
  const terminal = JSON.parse(readFileSync(join(owner.directory, 'terminal.json'), 'utf8'));
  assert.equal(terminal.v, 1); assert.equal(terminal.id, owner.id); assert.equal(terminal.epoch, owner.epoch); assert.equal(terminal.headSeq, 2);
  assert.deepEqual([terminal.state.status, terminal.state.lifecycle, terminal.state.detached], ['closed', 'closed', false]); assert.equal(typeof terminal.closedAt, 'number');
  assert.equal(existsSync(join(owner.directory, 'sleep.json')), true, 'the sleeping record stays as it was');
});

test('the standalone helper reports an owner that left neither a sleeping nor a closed record as lost', { timeout: 20000 }, async t => {
  const owner = await sleepingOwner(t, { record: false });
  const { out, code } = await serve(owner, []);
  assert.equal(code, 2);
  assert.deepEqual([out[0].type, out[0].error.code], ['fatal', 'remote_broker_lost'], 'nothing is served and nothing is started');
});

test('a missing socket directory after a host restart is a lost owner, not a raw ENOENT transport error', { timeout: 20000 }, async t => {
  const owner = await sleepingOwner(t, { record: false });
  rmSync(join(owner.root, 'sockets'), { recursive: true, force: true });
  for (const ready of [true, false]) {
    if (!ready) rmSync(join(owner.directory, 'ready.json'));
    const { out, code } = await serve(owner, [], { spec: { readyWaitMs: 50 } });
    assert.equal(code, 2);
    assert.deepEqual([out[0].type, out[0].error.code], ['fatal', 'remote_broker_lost'], 'ready=' + ready);
    assert.equal(out[0].error.details?.socketGone, true, 'the client may recover a rebooted host automatically');
    assert.match(out[0].error.message, /outcome is unknown/i);
    assert.doesNotMatch(out[0].error.message, /ENOENT|lstat/);
  }
});

test('a sleeping receipt survives a missing /tmp socket directory after a host restart', { timeout: 20000 }, async t => {
  const owner = await sleepingOwner(t);
  rmSync(join(owner.root, 'sockets'), { recursive: true, force: true });
  const { out } = await serve(owner, [attachSleeping(owner)]);
  assert.deepEqual(out.map(frame => frame.type), ['attached']);
  assert.deepEqual([out[0].sleeping, out[0].terminal, out[0].ownerAlive], [true, false, false]);
});

// ---- A pid the host gave to another process since the owner left ----

// A stat line whose 22nd field (the start time) is `start`: the comm may hold parentheses, so the helper counts from its end.
const statLine = (pid, start) => `${pid} (node (worker)) S 1 ${pid} ` + Array(16).fill(0).join(' ') + ` ${start}\n`;

test('recreate tells a reused pid from the owner by the start time it recorded: the same process is alive, another one is gone', async () => {
  const owner = { id: identity.id, epoch: 'dead-epoch', pid: 1234, pidStart: 500 };
  // The probe finds a process under the pid, and it started when the owner recorded: it is the owner, still running.
  const same = await runRecreate({ owner, alivePid: true, procStat: { 1234: statLine(1234, 500) } });
  assert.equal(same.frame.error.code, 'remote_owner_alive'); assert.equal(same.ops.some(op => op[0] === 'rename'), false, 'the owner is left alone');
  // The probe finds a process under the pid, but it started at another time: the owner is gone, and its directory is set aside.
  const reused = await runRecreate({ owner, alivePid: true, procStat: { 1234: statLine(1234, 999) } });
  assert.equal(reused.frame.error.code, 'test_recreate_done');
  assert.match(reused.ops.find(op => op[0] === 'rename')[2], /recreated-[0-9]+$/, 'archived, never deleted');
  // A start time that is none, or a host that tells none, keeps the probe as it was.
  for (const pidStart of ['nonsense', 0, -1]) {
    const kept = await runRecreate({ owner: { ...owner, pidStart }, alivePid: true, procStat: { 1234: statLine(1234, 999) } });
    assert.equal(kept.frame.error.code, 'remote_owner_alive', 'a start time of ' + JSON.stringify(pidStart) + ' is no start time');
  }
  const untold = await runRecreate({ owner, alivePid: true });
  assert.equal(untold.frame.error.code, 'remote_owner_alive', 'no proc filesystem, or the process not listed: the probe alone decides');
  assert.equal((await runRecreate({ owner, procStat: { 1234: statLine(1234, 500) } })).frame.error.code, 'test_recreate_done', 'and a process the probe does not find is gone, whatever it recorded');
});

test('wake tells a reused pid from the sleeping owner the same way, and an old record without a start time as before', async () => {
  const sleep = sleepRecord({ pid: 1234, pidStart: 500 });
  const owner = { pid: 1234, pidStart: 500 };
  const same = await runWake({ owner, sleep, alivePid: true, procStat: { 1234: statLine(1234, 500) } });
  assert.equal(same.frame.error.code, 'remote_owner_alive'); assert.equal(same.ops.some(op => op[0] === 'rename'), false);
  const reused = await runWake({ owner, sleep, alivePid: true, procStat: { 1234: statLine(1234, 999) } });
  assert.equal(reused.frame.error.code, 'test_wake_done');
  assert.deepEqual(reused.ops.filter(op => op[0] !== 'write').map(op => [op[0], op[1]]), [['mkdir', base + '.transition-lock'], ['rename', base], ['mkdir', base], ['rm', base + '.transition-lock']], 'proved gone, set aside, and a fresh owner started');
  // A record from before start times were written: the probe alone decides, and a live owner is never archived.
  const old = await runWake({ owner: { pid: 1234 }, sleep: sleepRecord({ pid: 1234 }), alivePid: true, procStat: { 1234: statLine(1234, 999) } });
  assert.equal(old.frame.error.code, 'remote_owner_alive'); assert.equal(old.ops.some(op => op[0] === 'rename'), false);
});
