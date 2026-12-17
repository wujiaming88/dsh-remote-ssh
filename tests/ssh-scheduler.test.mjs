import test from 'node:test';
import { realHostTest } from './helpers/real-host-lock.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createSshExecutor, sshArgs, connectionKey, classifySshFailure } from '../lib/ssh.js';
import { createScheduler } from '../lib/scheduler.js';
import { createSshMux } from '../lib/ssh-mux.js';

const profile = (extra = {}) => ({ id: 'p', name: 'Fixture only', host: 'never-connect.invalid', user: 'fixture', authMethod: 'key', ...extra });
const kerberos = () => profile({ authMethod: 'kerberos' });
const code = expected => error => { assert.equal(error.code, expected); return true; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const CONTROL = ['-o', 'ControlMaster=no', '-o', 'ControlPath=/tmp/ctl/abc'];
function fakeExecutor(t, options = {}) {
  const children = [];
  const executor = createSshExecutor({ ...options, spawnFn(executable, args, spawnOptions) {
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kills: [], args, spawnOptions });
    child.kill = signal => { child.kills.push(signal); return true; };
    children.push(child); return child;
  } });
  t.after(() => { executor.shutdown(); options.scheduler?.shutdown?.(); });
  return { executor, children };
}
const finish = (child, exitCode, out = '', err = '') => { if (out) child.stdout.write(out); if (err) child.stderr.write(err); child.emit('close', exitCode); };
// A scheduler and a mux as far as the executor can tell: what they were asked, and what they answer.
function spies({ reuse = true, reject = null } = {}) {
  const log = { acquired: [], released: 0, setBytes: [], success: [], failure: [], counts: {}, mux: [] };
  const scheduler = { async acquire(profileOrKey, lane, options) { if (reject) throw reject; log.acquired.push([profileOrKey, lane, options]); return { host: 'k', queuedMs: 0, release() { log.released++; }, setBytes(n) { log.setBytes.push(n); } }; },
    success: key => log.success.push(key), failure: (key, cause) => log.failure.push([key, cause]), count: name => { log.counts[name] = (log.counts[name] || 0) + 1; } };
  const mux = { async acquire(profile, signal, options) { log.mux.push(['acquire', profile.host, signal, ...(options ? [options] : [])]); return reuse ? { controlPath: '/tmp/ctl/abc', reused: true } : null; }, release: key => log.mux.push(['release', key]),
    invalidate: key => log.mux.push(['invalidate', key]), refused: key => log.mux.push(['refused', key]), making: profile => { log.mux.push(['making', profile.host]); return null; } };
  return { log, scheduler, mux };
}

test('the connection key is the connection: host, user, port, way in and identity, and nothing else', () => {
  const key = connectionKey(profile({ port: 2222, proxyJump: 'jump', keyPath: '~/k' }));
  assert.equal(connectionKey(profile({ id: 'other', name: 'Other', port: 2222, proxyJump: 'jump', keyPath: '~/k', remoteRoot: '/x' })), key);
  for (const changed of [{ port: 22 }, { proxyJump: '' }, { keyPath: '' }, { authMethod: 'kerberos' }, { user: 'someone' }, { host: 'elsewhere' }]) assert.notEqual(connectionKey(profile({ port: 2222, proxyJump: 'jump', keyPath: '~/k', ...changed })), key);
  assert.equal(connectionKey(profile()), connectionKey(profile({ port: 22 })), 'no port named is 22');
  assert.throws(() => connectionKey(null), code('invalid_profile'));
  assert.match(key, /^[0-9a-f]{32}$/);
});

test('a command given a control path is carried by it; without one its arguments are exactly what they always were', () => {
  const plain = sshArgs(profile(), 'true');
  assert.deepEqual(plain, ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-p', '22', '--', 'fixture@never-connect.invalid', 'true']);
  assert.deepEqual(sshArgs(profile(), 'true', {}), plain);
  const carried = sshArgs(profile(), 'true', { controlPath: '/tmp/ctl/abc' });
  assert.deepEqual(carried.slice(0, -3), [...plain.slice(0, -3), ...CONTROL]);
  assert.deepEqual(carried.slice(-3), ['--', 'fixture@never-connect.invalid', 'true']);
  assert.equal(classifySshFailure('mux_client_request_session: session request failed: Session open refused by peer\r\n'), 'ssh_mux_session_refused');
  assert.equal(classifySshFailure('Permission denied (publickey).'), 'ssh_authentication_failed');
});

test('without a scheduler and a mux the executor spawns as it did: synchronously for a profile that needs no Kerberos check', async t => {
  const { executor, children } = fakeExecutor(t);
  const pending = executor.run(profile(), 'true');
  assert.equal(children.length, 1, 'the process starts before the caller gets a turn');
  assert.deepEqual(children[0].args, sshArgs(profile(), 'true'));
  finish(children[0], 0, 'ok'); assert.equal((await pending).stdout, 'ok');
  const asked = [];
  const kerberosExecutor = fakeExecutor(t, { beforeSsh: async () => { asked.push(1); } });
  const waiting = kerberosExecutor.executor.run(kerberos(), 'true');
  assert.equal(kerberosExecutor.children.length, 0, 'Kerberos is asked first');
  await settle(); assert.equal(asked.length, 1); assert.equal(kerberosExecutor.children.length, 1);
  finish(kerberosExecutor.children[0], 0); await waiting;
});

test('a caller that names no lane is classed by what it moves, and what it does name is passed on', async t => {
  const { log, scheduler } = spies(), { executor, children } = fakeExecutor(t, { scheduler });
  const options = { signal: new AbortController().signal, priority: 'foreground', waitOnBreaker: true, maxHoldMs: 7 };
  const runs = [
    [executor.run(profile(), 'a', options), 'rpc', 0],
    [executor.run(profile(), 'b', { input: 'a'.repeat(256 * 1024) }), 'rpc', 262144],
    [executor.run(profile(), 'c', { input: Buffer.alloc(256 * 1024 + 1) }), 'bulk', 262145],
    [executor.run(profile(), 'd', { maxBytes: 2 * 1024 * 1024 + 1 }), 'bulk', 0],
    [executor.run(profile(), 'e', { lane: 'control' }), 'control', 0],
  ];
  await settle();
  // Each of these also connects on its own (no mux here), so each takes a `connect` place as well: not part of what this pins.
  assert.deepEqual(log.acquired.filter(([, lane]) => lane !== 'connect').map(([asked, lane]) => [asked.host, lane]), [['never-connect.invalid', 'rpc'], ['never-connect.invalid', 'rpc'], ['never-connect.invalid', 'bulk'], ['never-connect.invalid', 'bulk'], ['never-connect.invalid', 'control']]);
  assert.deepEqual(log.acquired[0][2], { bytes: 0, priority: 'foreground', signal: options.signal, waitOnBreaker: true, maxHoldMs: 7 });
  assert.deepEqual(log.acquired[2][2], { bytes: 262145, priority: undefined, signal: undefined, waitOnBreaker: undefined, maxHoldMs: undefined });
  assert.equal(children.length, 5);
  runs.forEach(([promise], index) => finish(children[index], 0));
  await Promise.all(runs.map(([promise]) => promise));
  // Each command held two places, its lane's and a `connect` place for the connection it made on its own.
  assert.equal(log.released, 10, 'every permit is released once the command has ended');
  assert.equal(log.success.length, 5);
});

test('with a standing connection available the command is given its path, Kerberos is not asked again, and the connection is reported', async t => {
  const asked = [], { log, scheduler, mux } = spies({ reuse: true });
  const { executor, children } = fakeExecutor(t, { scheduler, mux, beforeSsh: async () => { asked.push(1); } });
  const first = executor.run(kerberos(), 'true');
  await settle();
  assert.equal(children.length, 1);
  assert.deepEqual(children[0].args, sshArgs(kerberos(), 'true', { controlPath: '/tmp/ctl/abc' }));
  assert.ok(children[0].args.includes('ControlPath=/tmp/ctl/abc') && children[0].args.indexOf('ControlPath=/tmp/ctl/abc') < children[0].args.indexOf('--'));
  assert.equal(asked.length, 0, 'the standing connection has authenticated already');
  assert.deepEqual(log.mux, [['acquire', 'never-connect.invalid', undefined]]);
  finish(children[0], 0, 'ok');
  assert.equal((await first).ok, true);
  assert.deepEqual(log.counts, { reused: 1 }); assert.deepEqual(log.success, [connectionKey(kerberos())]); assert.deepEqual(log.mux.at(-1), ['release', connectionKey(kerberos())]);
  assert.equal(log.released, 1);
  // Without a standing connection the command connects on its own, and asks Kerberos first as it always did.
  const own = spies({ reuse: false }), askedOwn = [];
  const direct = fakeExecutor(t, { ...own, beforeSsh: async () => { askedOwn.push(1); } });
  const second = direct.executor.run(kerberos(), 'true');
  assert.equal(direct.children.length, 0); await settle(); assert.equal(askedOwn.length, 1);
  assert.deepEqual(direct.children[0].args, sshArgs(kerberos(), 'true'));
  finish(direct.children[0], 0);
  await second;
  assert.deepEqual(own.log.counts, { new: 1 });
  assert.deepEqual(own.log.mux, [['acquire', 'never-connect.invalid', undefined], ['making', 'never-connect.invalid'], ['acquire', 'never-connect.invalid', undefined, { standingOnly: true }]], 'asked once more, with its place, for a master that stands: none does');
});

test('a standing connection that is gone is given up; one that only looked alive is not counted as reused', async t => {
  const { log, scheduler, mux } = spies();
  const { executor, children } = fakeExecutor(t, { scheduler, mux });
  const lost = executor.run(profile(), 'true');
  await settle(); finish(children[0], 255, '', 'Connection closed by remote host\r\n');
  assert.equal((await lost).code, 'ssh_connection_failed');
  assert.deepEqual(log.failure, [[connectionKey(profile()), 'ssh_connection_failed']]); assert.equal(log.success.length, 0);
  assert.deepEqual(log.mux.filter(([name]) => name !== 'acquire'), [['invalidate', connectionKey(profile())], ['release', connectionKey(profile())]]);
  // A command that ran and failed over the standing connection says nothing against the host.
  const ran = executor.run(profile(), 'false'); await settle(); finish(children[1], 1, 'partial');
  assert.equal((await ran).code, 'ssh_command_failed');
  assert.deepEqual(log.success, [connectionKey(profile())]); assert.equal(log.mux.filter(([name]) => name === 'invalidate').length, 1);
  // ssh falls back to a connection of its own when the socket does not answer, and says so.
  const fallback = executor.run(profile(), 'true'); await settle();
  finish(children[2], 0, 'ok', 'Control socket connect(/tmp/ctl/abc): No such file or directory\r\n');
  assert.equal((await fallback).ok, true);
  assert.equal(log.mux.filter(([name]) => name === 'invalidate').length, 2);
  assert.deepEqual(log.counts, { reused: 2, new: 1 });
  // A fallback that then could not connect is the host's failure, and the master is given up all the same.
  const unreachable = executor.run(profile(), 'true'); await settle();
  finish(children[3], 255, '', 'Control socket connect(/tmp/ctl/abc): No such file or directory\r\nConnection refused');
  assert.equal((await unreachable).code, 'ssh_connection_failed');
  assert.deepEqual(log.failure, [[connectionKey(profile()), 'ssh_connection_failed'], [connectionKey(profile()), 'ssh_connection_failed']]);
  assert.equal(log.mux.filter(([name]) => name === 'invalidate').length, 3);
  assert.deepEqual(log.counts, { reused: 2, new: 2 });
});

test('a session the standing connection would not take is its own failure, never an authentication failure', async t => {
  const { log, scheduler, mux } = spies();
  const { executor, children } = fakeExecutor(t, { scheduler, mux });
  const refused = executor.run(profile(), 'true');
  await settle(); finish(children[0], 255, '', 'mux_client_request_session: session request failed: Session open refused by peer\r\nPermission denied (publickey)\r\n');
  const result = await refused;
  assert.equal(result.code, 'ssh_mux_session_refused');
  assert.deepEqual(log.mux.filter(([name]) => name !== 'acquire'), [['refused', connectionKey(profile())], ['release', connectionKey(profile())]]);
  assert.deepEqual(log.counts, { reused: 1, muxSessionRefused: 1 });
  assert.equal(log.failure.length, 0, 'the host is fine; the master was just full');
});

test('a read-only command that came to nothing because the connection failed is started once more; nothing else ever is', async t => {
  const { executor, children } = fakeExecutor(t);
  const again = executor.run(profile(), 'ls', { idempotent: true }); await settle();
  finish(children[0], 255, '', 'Connection refused'); await settle();
  assert.equal(children.length, 2, 'the read-only command is started again');
  finish(children[1], 0, 'a b');
  assert.deepEqual(await again, { ok: true, exitCode: 0, stdout: 'a b', stderr: '' });
  // A command its caller did not declare read-only is never started again, whatever it is.
  const once = executor.run(profile(), 'rm -rf x'); await settle(); finish(children[2], 255, '', 'Connection refused');
  assert.equal((await once).code, 'ssh_connection_failed'); assert.equal(children.length, 3);
  const wrote = executor.run(profile(), 'ls', { idempotent: true }); await settle(); finish(children[3], 255, 'listing begun', 'Connection closed');
  assert.equal((await wrote).code, 'ssh_connection_failed'); assert.equal(children.length, 4, 'a command that had begun to answer is not repeated');
  const auth = executor.run(profile(), 'ls', { idempotent: true }); await settle(); finish(children[4], 255, '', 'Permission denied (publickey).');
  assert.equal((await auth).code, 'ssh_authentication_failed'); assert.equal(children.length, 5);
  const twice = executor.run(profile(), 'ls', { idempotent: true }); await settle(); finish(children[5], 255, '', 'Connection refused'); await settle();
  finish(children[6], 255, '', 'Connection refused');
  assert.equal((await twice).code, 'ssh_connection_failed'); assert.equal(children.length, 7, 'once more, not for ever');
  const slow = executor.run(profile(), 'ls', { idempotent: true }); await settle(); finish(children[7], 255, '', 'Connection timed out');
  assert.equal((await slow).code, 'ssh_timeout'); assert.equal(children.length, 8, 'a timeout is not a connection that failed');
});

test('what the scheduler refuses is refused as it is, and nothing is started; a transfer holds its permit until it has ended', async t => {
  const refused = spies({ reject: Object.assign(new Error('full'), { code: 'ssh_queue_full' }) });
  const { executor, children } = fakeExecutor(t, refused);
  await assert.rejects(executor.run(profile(), 'true'), code('ssh_queue_full'));
  await assert.rejects(executor.open(profile(), 'cat f', { bytes: 10 }), code('ssh_queue_full'));
  assert.equal(children.length, 0); assert.equal(refused.log.released, 0);
  const { log, scheduler } = spies();
  const streams = fakeExecutor(t, { scheduler });
  const transfer = await streams.executor.open(profile(), 'cat f', { expectedBytes: 4096 });
  assert.deepEqual(log.acquired.map(([asked, lane, options]) => [asked.host, lane, options]), [['never-connect.invalid', 'bulk', { bytes: 4096, priority: undefined, signal: undefined, waitOnBreaker: undefined, maxHoldMs: undefined }]]);
  assert.deepEqual(streams.children[0].args, sshArgs(profile(), 'cat f'), 'a transfer never takes a control path');
  assert.equal(log.mux.length, 0, 'and never asks for a standing connection');
  transfer.reserve(9000); transfer.reserve(9000);
  assert.deepEqual(log.setBytes, [9000, 9000]);
  assert.equal(log.released, 0, 'the bytes stay reserved while the transfer runs');
  let done = false; transfer.done.then(() => { done = true; });
  finish(streams.children[0], 0, 'data');
  await transfer.done;
  assert.equal(done, true); assert.equal(log.released, 1); assert.deepEqual(log.counts, { new: 1 }); assert.deepEqual(log.success, [connectionKey(profile())]);
  // A transfer that could not connect counts against the host; one cut by the caller does not.
  const failed = await streams.executor.open(profile(), 'cat g');
  finish(streams.children[1], 255, '', 'Connection refused');
  assert.equal((await failed.done).code, 'ssh_connection_failed'); assert.deepEqual(log.failure, [[connectionKey(profile()), 'ssh_connection_failed']]);
  const cut = await streams.executor.open(profile(), 'cat h'); cut.cancel(); streams.children[2].emit('close', null);
  assert.equal((await cut.done).code, 'ssh_cancelled'); assert.equal(log.failure.length, 1); assert.equal(log.released, 3);
});

test('a real scheduler with the executor: permits come from the lane, and a circuit that opens refuses rpc at once', async t => {
  const scheduler = createScheduler({ limits: { lanes: { rpc: { host: 1, global: 1 } } } });
  const { executor, children } = fakeExecutor(t, { scheduler });
  const first = executor.run(profile(), 'true'); await settle();
  const second = executor.run(profile(), 'true'); await settle();
  assert.equal(children.length, 1); assert.equal(scheduler.metrics().lanes.rpc.queued, 1);
  finish(children[0], 0); await first; await settle();
  assert.equal(children.length, 2, 'the second starts once the first has released its permit');
  finish(children[1], 255, '', 'Connection refused'); await second;
  assert.deepEqual(scheduler.metrics().hosts[connectionKey(profile())], { breaker: 'closed', failures: 1, coolDownMs: 0 });
  for (let n = 0; n < 4; n++) scheduler.failure(connectionKey(profile()), 'ssh_connection_failed');
  assert.equal(scheduler.state(connectionKey(profile())), 'open');
  await assert.rejects(executor.run(profile(), 'true'), code('remote_host_circuit_open'));
  assert.equal(children.length, 2);
});

test('disposal while a command runs reports the connection it had, and cancels as before', async t => {
  const { log, scheduler, mux } = spies();
  const { executor, children } = fakeExecutor(t, { scheduler, mux });
  const pending = executor.run(profile(), 'true'); await settle();
  executor.shutdown();
  await assert.rejects(pending, code('ssh_cancelled'));
  assert.deepEqual(children[0].kills, ['SIGKILL']);
  assert.deepEqual(log.counts, { reused: 1 }); assert.equal(log.released, 1);
  assert.deepEqual(log.mux.filter(([name]) => name !== 'acquire'), [['release', connectionKey(profile())]]);
});

// On a real host, named with DSH_REAL_HOST: a Kerberos profile. What no stand-in can show: that OpenSSH carries a
// command over the master the mux made, that the master is made once for many commands and once again after it was
// given up, that Kerberos is asked only when a master is made, and that a transfer never takes the control path.
const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
if (target) {
  // The real-host cases below hold the host one at a time (tests/helpers/real-host-lock.mjs).
  const hostTest = realHostTest(test);
  const real = { id: target.id || 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos', keyPath: '', proxyJump: target.proxyJump || '', remoteRoot: target.remoteRoot || '~' };
  function realFixture(t) {
    const dir = realpathSync(mkdtempSync('/tmp/dsh-real-'));
    const asked = [], spawned = [];
    const beforeSsh = async () => { asked.push(1); }, scheduler = createScheduler();
    const mux = createSshMux({ socketDir: dir, scheduler, beforeSsh, limits: { fallbackDir: null } });
    const ssh = createSshExecutor({ beforeSsh, scheduler, mux, spawnFn(executable, args, options) { spawned.push(args); return spawn(executable, args, options); } });
    t.after(async () => { ssh.shutdown(); await mux.shutdown(); scheduler.shutdown(); rmSync(dir, { recursive: true, force: true }); });
    return { asked, spawned, scheduler, mux, ssh, dir };
  }
  const control = (real, path, command) => spawnSync('ssh', ['-O', command, '-S', path, '-p', String(real.port), '--', real.user + '@' + real.host], { encoding: 'utf8', timeout: 15000 });

  hostTest('on a real host, short commands are carried by one standing connection, made once after one Kerberos check', { timeout: 120000 }, async t => {
    const f = realFixture(t), key = connectionKey(real);
    const first = await f.ssh.run(real, 'printf first');
    assert.equal(first.ok, true, first.stderr || first.error);
    assert.equal(f.scheduler.metrics().ssh.masterCreated, 1); assert.equal(f.scheduler.metrics().ssh.new + f.scheduler.metrics().ssh.reused, 1);
    const askedAfterMaster = f.asked.length;
    assert.equal(askedAfterMaster, 1, 'Kerberos is asked when the master is made, by its maker');
    const second = await f.ssh.run(real, 'printf second');
    assert.equal(second.stdout, 'second'); assert.equal(second.ok, true, second.stderr);
    assert.equal(f.asked.length, askedAfterMaster, 'a command carried by the master does not ask Kerberos');
    assert.equal(f.scheduler.metrics().ssh.reused, 1); assert.equal(f.scheduler.metrics().ssh.new, 1);
    const path = f.mux.metrics().hosts[key].path;
    assert.ok(f.spawned.every(args => args.includes('ControlPath=' + path) && !args.includes('-M')), 'both commands were carried by the master; the master itself was made by the mux');
    assert.equal(f.mux.metrics().masters, 1);
    const check = control(real, path, 'check');
    assert.equal(check.status, 0, 'the master answers ssh -O check: ' + check.stderr);
    assert.match(check.stderr, /Master running/);
    assert.deepEqual(f.scheduler.metrics().hosts[key], { breaker: 'closed', failures: 0, coolDownMs: 0 });
  });

  hostTest('on a real host, a master that was given up is made again by the next commands, once, however many wait', { timeout: 120000 }, async t => {
    const f = realFixture(t), key = connectionKey(real);
    assert.equal((await f.ssh.run(real, 'true')).ok, true);
    const path = f.mux.metrics().hosts[key].path;
    // The master dies as one does that the Host no longer trusts: asked to exit, its socket gone.
    assert.equal(control(real, path, 'exit').status, 0);
    assert.equal(f.mux.invalidate(key), true);
    assert.equal(spawnSync('test', ['-e', path]).status, 1, 'the socket is gone');
    const results = await Promise.all(Array.from({ length: 4 }, () => f.ssh.run(real, 'printf ok')));
    assert.ok(results.every(result => result.ok && result.stdout === 'ok'), JSON.stringify(results.map(result => result.stderr || result.stdout)));
    assert.equal(f.scheduler.metrics().ssh.masterCreated, 2, 'one new master for four waiting commands');
    assert.equal(f.asked.length, 2, 'and one more Kerberos check, for its making');
    assert.equal(f.mux.metrics().masters, 1);
    assert.equal(spawnSync('test', ['-e', path]).status, 0, 'the socket is back at the same path');
  });

  hostTest('on a real host, a transfer never takes the control path, and shutdown leaves no socket', { timeout: 120000 }, async t => {
    const f = realFixture(t), key = connectionKey(real);
    assert.equal((await f.ssh.run(real, 'true')).ok, true);
    const path = f.mux.metrics().hosts[key].path;
    const upload = await f.ssh.run(real, 'cat > /dev/null', { input: Buffer.alloc(300 * 1024, 65), timeoutMs: 60000 });
    assert.equal(upload.ok, true, upload.stderr);
    assert.ok(!f.spawned.at(-1).some(arg => arg.startsWith('ControlPath=')), 'a large input is a transfer on its own connection');
    assert.equal(f.scheduler.metrics().lanes.bulk.admitted, 1);
    const download = await f.ssh.open(real, 'head -c 4096 /dev/zero');
    const chunks = []; for await (const chunk of download.stdout) chunks.push(chunk);
    assert.equal((await download.done).ok, true);
    assert.equal(Buffer.concat(chunks).length, 4096);
    assert.ok(!f.spawned.at(-1).some(arg => arg.startsWith('ControlPath=')), 'a transfer opened as a stream never takes the control path');
    assert.equal(f.scheduler.metrics().lanes.bulk.inflight, 0, 'the transfer\'s permit is released when it has ended');
    await f.mux.shutdown();
    assert.equal(spawnSync('test', ['-e', path]).status, 1, 'shutdown removed the socket');
    assert.equal(f.mux.enabled(), false);
  });
}

test('a transfer whose ssh cannot be started fails as it always did, and its permit is given back', async () => {
  const { log, scheduler } = spies();
  const executor = createSshExecutor({ scheduler, spawnFn() { throw new Error('fixture unavailable'); } });
  await assert.rejects(executor.open(profile(), 'cat f', { bytes: 10 }), code('ssh_spawn_failed'));
  assert.equal(log.released, 1, 'the reserved permit is released when nothing was started');
  assert.deepEqual(log.counts, {}, 'nothing was counted for a connection that never began');
});

// A command that connects on its own — no reuse master stood for it — is one more connection the host must authenticate,
// and sshd drops connections that pile up unauthenticated. The scheduler's `connect` places bound them per host: a place
// is held until the host has answered that connection with a byte, or it has ended.
test('without a reuse master, at most two connections to one host are waiting to be answered; the next starts when one is answered', async t => {
  const scheduler = createScheduler({ limits: { lanes: { connect: { host: 2, global: 8 } } } }), { executor, children } = fakeExecutor(t, { scheduler });
  const runs = ['a', 'b', 'c', 'd'].map(command => executor.run(profile(), command));
  await settle(); await settle();
  assert.equal(children.length, 2, 'the third and fourth wait for a place');
  assert.equal(scheduler.metrics().lanes.connect.queued, 2);
  // The host answers the first with a byte: its place is let go, and the third connection starts.
  children[0].stdout.write('a'); await settle(); await settle();
  assert.equal(children.length, 3, 'one place let go, one connection started');
  // A connection that ends without a byte lets its place go too.
  finish(children[1], 255, '', 'ssh: connect to host never-connect.invalid port 22: Connection timed out'); await settle(); await settle();
  assert.equal(children.length, 4, 'every connection has started');
  finish(children[0], 0); finish(children[2], 0, 'c'); finish(children[3], 0, 'd');
  const results = await Promise.all(runs);
  assert.deepEqual(results.map(result => [result.ok, result.stdout]), [[true, 'a'], [false, ''], [true, 'c'], [true, 'd']]);
  const lane = scheduler.metrics().lanes.connect;
  assert.equal(lane.admitted, 4); assert.equal(lane.queued, 0); assert.equal(lane.rejected, 0);
});
test('a command that connects on its own while the place is cancelled never starts, and the place is not held', async t => {
  const scheduler = createScheduler({ limits: { lanes: { connect: { host: 1, global: 1 } } } }), { executor, children } = fakeExecutor(t, { scheduler });
  const first = executor.run(profile(), 'a');
  for (let i = 0; children.length < 1 && i < 20; i++) await settle();
  assert.equal(children.length, 1);
  const controller = new AbortController();
  const second = executor.run(profile(), 'b', { signal: controller.signal });
  await settle(); await settle(); assert.equal(children.length, 1, 'the second waits for the one place'); controller.abort();
  await assert.rejects(second, code('ssh_cancelled'));
  finish(children[0], 0); await first;
  await settle();
  assert.equal(children.length, 1, 'the cancelled command never connected');
  const lane = scheduler.metrics().lanes.connect;
  assert.equal(lane.queued, 0, 'its place was given back');
});

// A command that gave up waiting for a master that was being made (lib/ssh-mux.js waits no longer than the grace),
// or came after the grace, holds a `connect` place and is about to connect on its own. It asks the mux once more for a
// master that stands by then, and is carried if one does: the master's making goes on after the grace, and is often
// done while the command waits for its place.
test('with its connect place in hand, a command that was to connect on its own is carried by a master that stands by then; without one it connects as before', async t => {
  const { log, scheduler } = spies(), asked = [];
  let standing = null;
  const mux = { async acquire(profile, signal, options) { asked.push(options ?? null); return options?.standingOnly ? standing : null; }, release: key => log.mux.push(['release', key]),
    invalidate: key => log.mux.push(['invalidate', key]), refused: key => log.mux.push(['refused', key]), making: () => null };
  const { executor, children } = fakeExecutor(t, { scheduler, mux });
  standing = { controlPath: '/tmp/ctl/abc', reused: true };
  const carried = executor.run(profile(), 'true'); await settle();
  assert.deepEqual(asked, [null, { standingOnly: true }], 'asked once more, and only for a master that stands');
  assert.equal(children.length, 1); assert.ok(children[0].args.includes('ControlPath=/tmp/ctl/abc'), 'carried, not connected on its own');
  assert.deepEqual(log.acquired.map(([, lane]) => lane), ['rpc', 'connect']);
  assert.equal(log.released, 1, 'the connect place is given back at once');
  finish(children[0], 0, 'ok'); assert.equal((await carried).stdout, 'ok');
  assert.deepEqual(log.counts, { reused: 1 }); assert.deepEqual(log.mux.filter(([name]) => name !== 'acquire'), [['release', connectionKey(profile())]]);
  assert.equal(log.released, 2, 'and its lane\'s place when the command has ended');
  // With no master standing by then, the command connects on its own and keeps its place until the host answers.
  standing = null;
  const own = executor.run(profile(), 'true'); await settle();
  assert.equal(children.length, 2); assert.ok(!children[1].args.some(arg => arg.startsWith('ControlPath=')));
  assert.equal(log.released, 2, 'the connect place is held by the connection'); assert.deepEqual(log.counts, { reused: 1 });
  finish(children[1], 0); await own; assert.equal(log.released, 4); assert.deepEqual(log.counts, { reused: 1, new: 1 });
});

test('cancelled while it asks for a standing master, a command gives back every place it holds and starts nothing', async t => {
  // The asking is where the cancellation lands: once with no master to carry the command, once with one, and once
  // with the asking itself refused because the command was cancelled.
  for (const [answer, refuse] of [[null, false], [{ controlPath: '/tmp/ctl/abc', reused: true }, false], [null, true]]) {
    const { log, scheduler } = spies();
    const controller = new AbortController(), released = [];
    const mux = { async acquire(profile, signal, options) { if (!options?.standingOnly) return null; controller.abort(); assert.equal(signal.aborted, true); if (refuse) throw Object.assign(new Error('SSH operation cancelled'), { code: 'ssh_cancelled' }); return answer; },
      release: key => released.push(key), invalidate() {}, refused() {}, making: () => null };
    const { executor, children } = fakeExecutor(t, { scheduler, mux });
    await assert.rejects(executor.run(profile(), 'true', { signal: controller.signal }), code('ssh_cancelled'));
    assert.equal(children.length, 0, 'nothing is started');
    assert.equal(log.released, 2, 'the lane\'s place and the connect place are both given back');
    assert.deepEqual(released, answer ? [connectionKey(profile())] : [], 'a master taken for a moment is let go');
  }
});

test('a transfer is never carried, not even by a master that stands by the time it holds its connect place', async t => {
  const { log, scheduler } = spies(), asked = [];
  const mux = { async acquire(profile, signal, options) { asked.push(options ?? null); return { controlPath: '/tmp/ctl/abc', reused: true }; },
    release: key => log.mux.push(['release', key]), invalidate() {}, refused() {}, making: () => null };
  const { executor, children } = fakeExecutor(t, { scheduler, mux });
  const upload = executor.run(profile(), 'cat > /dev/null', { input: Buffer.alloc(256 * 1024 + 1) }); await settle();
  assert.deepEqual(asked, [], 'the mux is not asked, before, while it waits or with its place'); assert.deepEqual(log.mux, []);
  assert.ok(!children[0].args.some(arg => arg.startsWith('ControlPath=')), 'a connection of its own');
  assert.deepEqual(log.acquired.map(([, lane]) => lane), ['bulk', 'connect']);
  finish(children[0], 0); await upload;
  assert.equal(log.released, 2, 'the bulk place and the connect place'); assert.deepEqual(log.mux, []); assert.deepEqual(log.counts, { new: 1 });
});

// The place a command waits for to connect on its own may be a long time coming while the master it gave up on is
// still being made. The command watches that making: the moment the master stands it is carried, and the place it
// waited for is no longer asked for. A making that ends without a master leaves it waiting for its place, as before.
test('while it waits for a place to connect on its own, a command watches the master being made and is carried the moment it stands', async t => {
  const { log, scheduler } = spies(), asked = [], held = [];
  // A scheduler whose connect places are granted only when the test says so, and dropped when their signal is aborted, as the real one drops them.
  const acquire = scheduler.acquire;
  scheduler.acquire = (profileOrKey, lane, options) => {
    if (lane !== 'connect') return acquire(profileOrKey, lane, options);
    log.acquired.push([profileOrKey, lane, options]);
    return new Promise((resolve, reject) => { held.push({ resolve, reject, options }); options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('SSH operation cancelled'), { code: 'ssh_cancelled' })), { once: true }); });
  };
  let endMaking, standing = null;
  const making = new Promise(resolve => { endMaking = resolve; });
  const mux = { async acquire(profile, signal, options) { asked.push(options ?? null); return options?.standingOnly ? standing : null; }, making: () => making,
    release: key => log.mux.push(['release', key]), invalidate() {}, refused() {} };
  const { executor, children } = fakeExecutor(t, { scheduler, mux });
  const waiting = executor.run(profile(), 'true'); await settle();
  assert.deepEqual(asked, [null], 'nothing is asked for a master that is only being made'); assert.equal(children.length, 0, 'no place, no connection');
  assert.equal(held.length, 1);
  // The master stands: the command is carried at once, and the place it waited for is let go.
  standing = { controlPath: '/tmp/ctl/abc', reused: true }; endMaking('path'); await settle();
  assert.deepEqual(asked, [null, { standingOnly: true }]);
  assert.equal(children.length, 1); assert.ok(children[0].args.includes('ControlPath=/tmp/ctl/abc'));
  assert.equal(held[0].options.signal.aborted, true, 'the place is no longer wanted');
  finish(children[0], 0, 'ok'); assert.equal((await waiting).stdout, 'ok');
  assert.equal(log.released, 1, 'only its lane\'s place was ever held'); assert.deepEqual(log.mux, [['release', connectionKey(profile())]]);
  assert.deepEqual(log.counts, { reused: 1 });
  // A making that ends without a master leaves the command waiting for its place; with it, it connects on its own.
  let current; mux.making = () => current;
  standing = null;
  current = Promise.resolve(null);
  const second = executor.run(profile(), 'true'); await settle();
  assert.equal(held.length, 2); assert.equal(held[1].options.signal.aborted, false, 'the place is still wanted');
  held[1].resolve({ host: 'k', queuedMs: 0, released: false, release() { log.released++; } });
  await settle();
  assert.equal(children.length, 2); assert.ok(!children[1].args.some(arg => arg.startsWith('ControlPath=')), 'no master stands: its own connection');
  assert.deepEqual(asked.at(-1), { standingOnly: true }, 'asked once more with the place in hand');
  finish(children[1], 0); await second; assert.equal(log.released, 3, 'its lane\'s place, and the connect place once the host had answered');
  // Cancelled while it watches: the place it waited for is let go and nothing is started.
  const controller = new AbortController();
  current = new Promise(() => {});
  const third = executor.run(profile(), 'true', { signal: controller.signal }); await settle();
  assert.equal(held.length, 3); controller.abort();
  await assert.rejects(third, code('ssh_cancelled'));
  assert.equal(held[2].options.signal.aborted, true); assert.equal(children.length, 2); assert.equal(log.released, 4, 'only its lane\'s place');
});

test('a command asked for as standingOnly is carried by a master that stands, and is not run without one: no place, no Kerberos, nothing for the breaker', async t => {
  // With a master standing it is carried as any reused command, and only the mux is asked.
  const standing = spies({ reuse: true }), asked = [];
  const carried = fakeExecutor(t, { ...standing, beforeSsh: async () => { asked.push(1); } });
  const first = carried.executor.run(kerberos(), 'true', { standingOnly: true });
  await settle();
  assert.deepEqual(standing.log.mux, [['acquire', 'never-connect.invalid', undefined, { standingOnly: true }]]);
  assert.ok(carried.children[0].args.includes('ControlPath=/tmp/ctl/abc'));
  assert.equal(asked.length, 0);
  finish(carried.children[0], 0, 'ok');
  assert.equal((await first).ok, true);
  assert.deepEqual(standing.log.acquired.map(([profile, lane]) => [profile.host, lane]), [['never-connect.invalid', 'rpc']], 'carried on the short-command lane, as every reused command');
  assert.deepEqual(standing.log.counts, { reused: 1 });
  // Without one it is not run at all: what a page that only watches asks for, so that watching costs a Session nothing.
  const bare = spies({ reuse: false }), askedNone = [];
  const { executor, children } = fakeExecutor(t, { ...bare, beforeSsh: async () => { askedNone.push(1); } });
  const result = await executor.run(kerberos(), 'true', { standingOnly: true });
  assert.deepEqual(result, { ok: false, code: 'ssh_no_standing_connection', error: 'No standing connection for this host' });
  assert.equal(children.length, 0, 'nothing was started');
  assert.equal(askedNone.length, 0, 'Kerberos was not asked');
  assert.deepEqual(bare.log.acquired.map(([profile, lane]) => lane), ['rpc'], 'only a place on the short-command lane, given back at once');
  assert.equal(bare.log.released, 1);
  assert.equal(bare.log.acquired.some(([, lane]) => lane === 'connect'), false, 'never a place to connect');
  assert.deepEqual(bare.log.counts, {}, 'and the host\u2019s breaker heard nothing');
  assert.deepEqual(bare.log.mux, [['acquire', 'never-connect.invalid', undefined, { standingOnly: true }]], 'asked once, for a standing master only');
});
