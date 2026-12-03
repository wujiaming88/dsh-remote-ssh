import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { durableRemoteHelper, buildDurableLaunchSpec } from '../lib/durable-launch.js';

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

async function runRecreate(options) {
  const owner = options.owner;
  const alivePid = options.alivePid === true;
  const spec = options.spec || {};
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
  if (owner) {
    // The owner directory exists alongside its owner file; the helper checks
    // `existsSync(directory)` before it archives, so both must be present.
    files.set(directory, true);
    files.set(directory + '/broker-owner.json', JSON.stringify(owner));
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
  proc.stdin.write(JSON.stringify({ v: 1, type: 'bootstrap', identity, create: false, recreate: true, runtimeDir: root, ...spec }) + '\n');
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
  // Order is the safety property: lock, archive, unlock, only then create.
  const order = ops.filter(op => op[0] !== 'write').map(op => op[0]);
  assert.deepEqual(order, ['mkdir', 'rename', 'rm', 'mkdir']);
  assert.equal(ops.some(op => op[0] === 'rm' && op[1] === base), false, 'nothing of the old owner is deleted');
});

test('recreate refuses to archive an owner whose process is still alive', async () => {
  const result = await runRecreate({ owner: { id: identity.id, epoch: 'e', pid: 1234 }, alivePid: true });
  assert.equal(result.frame.type, 'fatal');
  assert.equal(result.frame.error.code, 'remote_owner_alive', 'a live owner is never replaced');
  assert.equal(result.ops.some(op => op[0] === 'rename'), false, 'nothing is archived');
  assert.equal(result.ops.some(op => op[0] === 'mkdir' && op[1] === base), false, 'no second owner directory is created');
  assert.ok(result.ops.some(op => op[0] === 'rm' && op[1] === base + '.recreate-lock'), 'the lock is released even on refusal');
});

test('recreate refuses a directory that belongs to a different owner', async () => {
  const result = await runRecreate({ owner: { id: 'some-other-owner-xxxx', epoch: 'e', pid: 99999 } });
  assert.equal(result.frame.type, 'fatal');
  assert.equal(result.frame.error.code, 'remote_binding_mismatch');
  assert.equal(result.ops.some(op => op[0] === 'rename'), false, 'a foreign directory is left untouched');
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
  assert.ok(result.ops.some(op => op[0] === 'rm' && op[1] === base + '.recreate-lock'), 'the lock is released even on refusal');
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
});
