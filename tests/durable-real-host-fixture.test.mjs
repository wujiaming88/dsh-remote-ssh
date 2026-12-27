import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createRequire } from 'node:module';
import { closeFixtureExecution, durableRealHostFixture, fixtureCloseTargets, remoteDurableFixture, scopedDurableRuntimeFactory } from './helpers/durable-real-host-fixture.mjs';

const require = createRequire(import.meta.url);
const proc = '/fake-proc', marker = 'DSH_TEST_DURABLE_ROOT';
const root = '/tmp/dsh-durable-test-' + 'a'.repeat(32), nonce = 'c'.repeat(32);
const execution = '12345678-0000-4000-8000-123456789abc', epoch = '12345678-0000-4000-8000-123456789def';

test('the production Host test seam carries runtime isolation without accepting out-of-scope work', () => {
  const fixture = { workspace: root + '/workspace', runtime: root + '/runtime' };
  assert.throws(() => scopedDurableRuntimeFactory({ ...fixture, runtime: '/tmp/foreign' }), /Invalid durable test runtime scope/);
  const methods = ['create', 'probeRemote', 'preparationPlan', 'prepareRemote'];
  const runtime = scopedDurableRuntimeFactory(fixture, () => Object.fromEntries(methods.map(m => [m, (...args) => args])))({});
  for (const method of methods) {
    const args = { remotePath: fixture.workspace, remoteRuntimeDir: '/other' };
    assert.deepEqual(runtime[method](args, 'test'), [{ ...args, remoteRuntimeDir: fixture.runtime }, 'test']);
    assert.throws(() => runtime[method]({ remotePath: fixture.workspace + '/../outside' }), /Outside durable test workspace/);
    assert.throws(() => runtime[method](), /Outside durable test workspace/);
  }
});
const run = root + '/runtime/durable-runs/' + execution;
const processInfo = (pid, parent = 1, sid = pid, state = 'S', start = pid) => ({ pid, sid, parent, state, start });
const uid = 2000, caller = processInfo(100);
const info = (attrs = {}) => ({ isFile: () => false, isDirectory: () => true, mode: 0o700, uid, ...attrs });
const noent = () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
function fakeRemote() {
  const processes = [caller], entries = new Map(); let socketKills = [], copied = [];
  const stat = pid => processes.find(p => p.pid === Number(pid));
  const files = {
    readFileSync(path) {
      if (entries.has(path)) return entries.get(path).value;
      const [, , pid, file] = path.split('/'), p = stat(pid); if (!p) return noent();
      if (file === 'stat') return `${p.pid} (test) ${p.state} ${p.parent} ${p.sid} ${p.sid} ${Array(15).fill(0).join(' ')} ${p.start} 0`;
      if (file === 'environ') return p.env ?? '';
      if (file === 'cmdline') return p.args ?? '';
      return noent();
    },
    readlinkSync(path) {
      const [, , pid, type, fd] = path.split('/'), p = stat(pid); if (!p) return noent();
      return (type === 'cwd' ? p.cwd : p.fds?.[fd]) ?? noent();
    },
    statSync(path) {
      const p = stat(path.replace(proc + '/', ''));
      return p ? info({ uid: p.uid ?? uid }) : noent();
    },
    lstatSync(path) { return entries.get(path) ?? noent(); },
    realpathSync: path => path,
    readdirSync(path) {
      if (path === proc) return [...processes.map(p => String(p.pid)), 'sys'];
      if (path === run.slice(0, run.lastIndexOf('/')) && entries.has(run)) return [{ name: execution, isDirectory: () => true }];
      return noent();
    },
    mkdirSync(path) { if (entries.has(path)) throw new Error('exists'); entries.set(path, info()); },
    writeFileSync(path, value) { entries.set(path, info({ value, mode: 0o600, isFile: () => true, isDirectory: () => false })); },
    rmSync(path) { for (const key of entries.keys()) if (key === path || key.startsWith(path + '/')) entries.delete(key); },
  };
  const load = module => module === 'node:fs' ? files : module === 'node:child_process' ? { spawnSync: (...args) => { copied.push(args); return { status: 0 }; } } : require(module);
  const invoke = (operation, args = {}) => remoteDurableFixture({ operation, root, nonce, marker, ...args }, { proc, uid, load, self: caller.pid, signal: (...args) => socketKills.push(args) });
  return { invoke, processes, entries, files, socketKills, copied };
}

test('isolates preparation and does not adopt an existing or foreign scope', () => {
  const f = fakeRemote();
  assert.throws(() => f.invoke('setup', { root: '/tmp' }), /Invalid fixture scope/);
  assert.deepEqual(f.invoke('setup', { copyDependencies: true }), { prepared: true });
  assert.equal(f.copied[0][1].at(-1), root + '/runtime/node_modules');
  assert.throws(() => f.invoke('setup'), /exists/);
  assert.throws(() => f.invoke('remove', { nonce: 'b'.repeat(32) }), /ownership cannot be verified/);
  assert.ok(f.entries.has(root));
});

test('protects a detached owner, its children, a reparented marked child and a recorded PID but not unrelated/reused PIDs', () => {
  const f = fakeRemote(); f.invoke('setup');
  f.files.mkdirSync(run); f.files.writeFileSync(run + '/broker-owner.json', JSON.stringify({ id: execution, epoch, pid: 301, pidStart: 12 }));
  f.processes.push(
    { ...processInfo(201), args: 'node\0' + root + '/runtime/durable-workers/worker.mjs\0' },
    processInfo(202, 201, 202),
    { ...processInfo(203), env: 'PATH=/bin\0' + marker + '=' + root + '\0' },
    { ...processInfo(204), cwd: root + '-foreign/workspace' },
    { ...processInfo(205, 201, 201, 'Z'), cwd: root },
    processInfo(301, 1, 301, 'S', 12),
  );
  assert.deepEqual(f.invoke('scan').processes.map(p => p.pid), [201, 203, 301, 202]);
  assert.deepEqual(f.invoke('memory'), { pssKiB: 0, unavailable: 4, processes: 4 });
  assert.equal(f.invoke('remove').removed, false);
  assert.ok(f.entries.has(root));
  const seen = f.invoke('scan').processes;
  delete f.processes.find(p => p.pid === 203).env;
  assert.ok(f.invoke('scan', { seen }).processes.some(p => p.pid === 203), 'an observed process stays in scope even after it loses a marker');
  f.processes.splice(1, 3);
  f.processes.find(p => p.pid === 301).start++; // same PID, another process
  assert.deepEqual(f.invoke('remove'), { removed: true, processes: [] });
  assert.equal(f.entries.has(root), false);
});

test('rebuild fault requires matching isolated worker receipt, epoch and open worker.log', () => {
  const f = fakeRemote(); f.invoke('setup');
  const owner = { ...processInfo(201), args: 'node\0' + root + '/runtime/durable-workers/worker.mjs\0', fds: {} };
  f.processes.push(owner);
  f.files.writeFileSync(run + '/broker-owner.json', JSON.stringify({ id: execution, epoch, pid: owner.pid, pidStart: owner.start }));
  assert.throws(() => f.invoke('fault', { execution, epoch }), /Cannot verify/);
  owner.fds[1] = run + '/worker.log';
  assert.throws(() => f.invoke('fault', { execution, epoch: execution }), /Cannot verify/);
  assert.deepEqual(f.socketKills, []);
  assert.deepEqual(f.invoke('fault', { execution, epoch }), { ended: 201 });
  assert.deepEqual(f.socketKills, [[201, 'SIGKILL']]);
});

const live = { pid: 17, start: 124, worker: false };
const op = script => /"operation":"([a-z]+)"/.exec(script)[1];
function mockFixture(results) {
  const calls = [];
  const fixture = durableRealHostFixture({ wait: async () => {}, attempts: 2, markSsh: () => () => calls.push('restore'), onHost: script => {
    const operation = op(script); calls.push(operation);
    const result = results.shift(); if (result instanceof Error) throw result;
    return JSON.stringify(result);
  } });
  return { calls, fixture };
}

test('closes before disposal, records failures, waits for descendants and rechecks on removal', async () => {
  const { calls, fixture } = mockFixture([{ prepared: true }, { processes: [live] }, { processes: [] }, { removed: true, processes: [] }]);
  await fixture.setup();
  const close = () => [
    { label: 'sleeping', close: () => { calls.push('close1'); return { ok: true, closed: true }; } },
    { label: 'failed', close: () => { calls.push('close2'); throw Object.assign(new Error('lost'), { code: 'remote_broker_lost' }); } },
    { label: 'missing acknowledgement', close: () => ({ ok: true }) },
  ];
  const cleanup = fixture.cleanup({ close, dispose: () => calls.push('dispose') });
  assert.equal(fixture.cleanup(), cleanup);
  const report = await cleanup;
  assert.deepEqual(calls, ['setup', 'close1', 'close2', 'dispose', 'scan', 'scan', 'restore']);
  assert.equal(report.removed, false, 'a failed close preserves evidence even after attributed processes leave');
  assert.deepEqual(report.closes.map(c => c.label), ['sleeping']);
  assert.deepEqual(report.failures.map(f => [f.phase, f.code]), [['close:failed', 'remote_broker_lost'], ['close:missing acknowledgement', '']]);
});

test('retains the scope when verification fails, any attributed process remains or the final guard catches a race', async () => {
  for (const [responses, expected] of [
    [[new Error('not reachable')], ['scan']],
    [[{}], ['scan']],
    [[{ processes: [live] }, { processes: [live] }], ['scan', 'scan']],
    [[{ processes: [] }, { removed: false, processes: [live] }], ['scan', 'remove']],
  ]) {
    const { calls, fixture } = mockFixture([{ prepared: true }, ...responses]); await fixture.setup();
    const report = await fixture.cleanup();
    assert.deepEqual(calls, ['setup', ...expected, 'restore']);
    assert.equal(report.removed, false); assert.equal(report.failures[0].phase, 'verify/remove');
  }
});

test('does not remove during a launch or after disposal failure', async () => {
  const { calls, fixture } = mockFixture([{ prepared: true }]); await fixture.setup();
  let finish; const launch = fixture.run(() => new Promise(resolve => { finish = resolve; }));
  const report = await fixture.cleanup({ dispose: () => { throw new Error('not shut down'); } });
  finish(); await launch;
  assert.equal(report.removed, false);
  assert.deepEqual(report.failures.map(f => f.phase), ['in-flight', 'dispose']);
  assert.deepEqual(calls, ['setup', 'restore']);
  await assert.rejects(fixture.run(() => assert.fail('unexpected launch')), /already closing/);
});

test('cleanup requires the exact private execution and never invokes the interactive close route', async () => {
  const fixture = { root, workspace: root + '/workspace', runtime: root + '/runtime' };
  const bind = { remotePath: fixture.workspace, remoteRuntimeDir: fixture.runtime, dshSessionId: 'native' };
  const owned = { id: execution, epoch, binding: bind };
  const rec = (id, remoteExecution, dshSessionId = 'native') => ({ id, dshSessionId, remoteExecution });
  const list = [rec('running', owned), rec('sleeping', { ...owned, sleeping: true }), rec('partial', { ...owned, epoch: undefined }),
    { ...rec('closed', owned), closedAt: 112 }, rec('elsewhere', owned, 'other')];
  const seen = []; let live;
  const runtime = {
    list: args => { assert.deepEqual(args, { side: true }); return list; },
    store: { get: id => list.find(row => row.id === id) }, get: () => live,
    close: (id, args) => { seen.push([id, args]); return { ok: true, closed: true }; },
  };
  const host = { runtime, api: { acpClose: () => assert.fail('the interactive route can wake sleepers') } };
  assert.deepEqual(fixtureCloseTargets(null, []), []);
  const [running, sleeping, partial] = fixtureCloseTargets(host, ['native'], fixture);
  assert.equal((await running.close()).closed, true);
  assert.equal((await sleeping.close()).closed, true);
  await assert.rejects(partial.close(), /exact durable binding and epoch/);
  await assert.rejects(closeFixtureExecution(runtime, 'elsewhere', fixture, 'native'), /exact durable binding and epoch/);
  await assert.rejects(closeFixtureExecution(runtime, 'running', { ...fixture, runtime: '/outside' }), /exact durable binding and epoch/);
  list[0].remoteExecution = { ...owned, binding: { ...bind, remoteRuntimeDir: '/shared' } };
  await assert.rejects(running.close(), /exact durable binding and epoch/);
  list[0].remoteExecution = owned;
  live = { remoteExecution: { ...owned, epoch: execution } };
  await assert.rejects(running.close(), /attached execution changed/);
  assert.deepEqual(seen, [['running', { preserveHistory: true }], ['sleeping', { preserveHistory: true }]]);
});


test('test-local ssh adapter marks Node launches, preserving other commands and arguments', async t => {
  const localDirectory = mkdtempSync(join(tmpdir(), 'dsh-test-fake-ssh-'));
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; rmSync(localDirectory, { recursive: true, force: true }); });
  writeFileSync(join(localDirectory, 'ssh'), '#!/bin/bash\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  process.env.PATH = localDirectory + delimiter + oldPath;
  const fixture = durableRealHostFixture({ localDirectory, onHost: script => JSON.stringify(op(script) === 'setup' ? { prepared: true } : { removed: true, processes: [] }) });
  await fixture.setup();
  for (const command of ["exec /bin/bash -ic 'script'", "exec '/some/node' -e 'script'", 'sh -s']) {
    const result = spawnSync('ssh', ['-T', '--', 'fake@example', command], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const last = command === 'sh -s' ? command : `export ${marker}=${fixture.root}; ${command}`;
    assert.deepEqual(result.stdout.trim().split('\n'), ['-T', '--', 'fake@example', last]);
  }
  await fixture.cleanup();
  assert.equal(process.env.PATH, localDirectory + delimiter + oldPath);
});
