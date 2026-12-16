import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSshMux, controlPathFor, MUX_DEFAULTS } from '../lib/ssh-mux.js';
import { connectionKey, sshOptions } from '../lib/ssh.js';

const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, what, ms = 2000) { for (const end = performance.now() + ms; !predicate(); ) { if (performance.now() > end) assert.fail(what); await settle(2); } }
const code = expected => error => { assert.equal(error.code, expected); return true; };
const kerberos = { id: 'dev', name: 'dev', host: 'dev.example', user: 'me', authMethod: 'kerberos' };
const keyed = { id: 'key', name: 'key', host: 'key.example', user: 'me', authMethod: 'key', keyPath: '~/keys/a', port: 2222, proxyJump: 'jump@bastion' };
const exists = path => { try { lstatSync(path); return true; } catch { return false; } };

// A directory short enough for a socket path, owned by this test, mode 0700.
function directory(t, mode = 0o700) {
  const dir = realpathSync(mkdtempSync('/tmp/dsh-mux-'));
  chmodSync(dir, mode);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// Every ssh is standing in for: a master makes a real socket where it is told and exits 0 (or as told), `-O exit`
// removes it. What was asked of it is kept.
function fakeSpawn(t, behaviour = {}) {
  const api = {}; t.after(() => api.close());
  const calls = [], servers = [], pending = [];
  const spawnFn = (executable, args, options) => {
    if (behaviour.throw) throw new Error('no ssh here');
    const child = new EventEmitter(); child.kills = []; child.kill = signal => { child.kills.push(signal); return true; };
    const call = { executable, args, options, child }; calls.push(call);
    const path = args[args.indexOf('-S') + 1];
    if (args[0] === '-M') queueMicrotask(() => {
      if (behaviour.master === 'hang') { pending.push({ child, path }); return; }
      if (behaviour.master === 'no-socket') { child.emit('exit', 0); return; }
      if (behaviour.master === 'refused') { child.emit('exit', 255); return; }
      const server = createServer(); servers.push(server); server.listen(path, () => child.emit('exit', 0));
    });
    else if (args[0] === '-O') queueMicrotask(() => { try { unlinkSync(path); } catch {} child.emit('exit', 0); });
    return child;
  };
  const close = () => { for (const server of servers) server.close(); };
  // Ends a master left hanging: its socket is made and it exits 0.
  const finish = () => { const { child, path } = pending.shift(); const server = createServer(); servers.push(server); server.listen(path, () => child.emit('exit', 0)); };
  return Object.assign(api, { spawnFn, calls, servers, close, finish });
}
function counts() { const out = {}; return { counts: out, scheduler: { count: name => { out[name] = (out[name] || 0) + 1; }, failure: (key, code) => { out['failure:' + code] = (out['failure:' + code] || 0) + 1; return true; } } }; }

test('the control path is the key hashed under the directory, and null when it would be too long for a socket', () => {
  assert.deepEqual(MUX_DEFAULTS, { idleMs: 120000, maxSessionsPerMaster: 8, connectWaitMs: 20000, createBackoffMs: [2000, 60000] });
  const path = controlPathFor('some-key', '/tmp/ctl');
  assert.match(path, /^\/tmp\/ctl\/[0-9a-f]{32}$/);
  assert.equal(controlPathFor('some-key', '/tmp/ctl'), path, 'the same key gives the same path');
  assert.notEqual(controlPathFor('other', '/tmp/ctl'), path);
  assert.equal(controlPathFor({ host: 'h' }, '/tmp/ctl'), controlPathFor('[object Object]', '/tmp/ctl'), 'whatever is given is hashed as text');
  assert.equal(Buffer.byteLength(controlPathFor('k', '/tmp/' + 'x'.repeat(42))), 80, 'the longest path that still fits is kept');
  assert.equal(controlPathFor('k', '/tmp/' + 'x'.repeat(43)), null);
});

test('the master is asked for with -M -N -S and the profile\'s own options, carries no command, and is made once for everybody waiting', async t => {
  const dir = directory(t), fake = fakeSpawn(t), counter = counts(), asked = [];
  const mux = createSshMux({ ...fake, socketDir: dir, limits: { fallbackDir: null }, scheduler: counter.scheduler, beforeSsh: async (profile, signal) => { asked.push([profile.id, signal]); } });
  t.after(async () => { await mux.shutdown(); });
  const results = await Promise.all(Array.from({ length: 8 }, () => mux.acquire(kerberos)));
  assert.equal(fake.calls.length, 1, 'one master for eight waiters');
  const [call] = fake.calls;
  assert.equal(call.executable, 'ssh');
  assert.deepEqual(call.args, ['-M', '-N', '-S', controlPathFor(connectionKey(kerberos), dir), '-o', 'ControlPersist=120', ...sshOptions(kerberos).args, '--', 'me@dev.example']);
  assert.equal(call.args.at(-1), 'me@dev.example', 'nothing follows the destination: the master runs no command');
  assert.deepEqual(call.options, { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true });
  assert.equal(asked.length, 1, 'only the maker asks Kerberos'); assert.equal(asked[0][0], 'dev');
  assert.deepEqual(results.map(result => result.reused), [false, true, true, true, true, true, true, true], 'the first caller made it; the others were carried');
  assert.equal(results[0].created, true);
  assert.ok(results.every(result => result.controlPath === call.args[3]));
  assert.deepEqual(counter.counts, { masterCreated: 1 });
  assert.deepEqual(mux.metrics().hosts[connectionKey(kerberos)], { path: call.args[3], live: true, sessions: 8, failures: 0, backoffMs: 0 });
  assert.equal(mux.metrics().masters, 1); assert.equal(mux.metrics().enabled, true);
  results.forEach(() => mux.release(connectionKey(kerberos)));
  assert.equal(mux.metrics().sessions, 0);
  mux.release(connectionKey(kerberos)); mux.release('nobody');
  assert.equal(mux.metrics().sessions, 0, 'releasing past zero changes nothing');
  // A profile with a key never asks Kerberos at all; its options are the master's.
  const keyedResult = await mux.acquire(keyed);
  assert.equal(asked.length, 1);
  const keyedCall = fake.calls.at(-1);
  assert.deepEqual(keyedCall.args.slice(0, 6), ['-M', '-N', '-S', controlPathFor(connectionKey(keyed), dir), '-o', 'ControlPersist=120']);
  assert.ok(keyedCall.args.includes('-i') && keyedCall.args.includes('-J') && keyedCall.args.includes('2222') && !keyedCall.args.includes('GSSAPIAuthentication=yes'));
  assert.equal(keyedResult.reused, false);
});

test('a master carries at most so many commands at once; the rest connect on their own', async t => {
  const dir = directory(t), fake = fakeSpawn(t);
  const mux = createSshMux({ ...fake, socketDir: dir, limits: { fallbackDir: null, maxSessionsPerMaster: 2 } });
  t.after(async () => { await mux.shutdown(); });
  const first = await mux.acquire(kerberos), second = await mux.acquire(kerberos), third = await mux.acquire(kerberos);
  assert.equal(first.reused, false); assert.equal(second.reused, true); assert.equal(third, null);
  assert.equal(fake.calls.length, 1);
  mux.release(connectionKey(kerberos));
  assert.equal((await mux.acquire(kerberos)).reused, true);
  // A refused session lowers what the master is asked to carry, never below one.
  assert.equal(mux.refused(connectionKey(kerberos)), 1, 'two were being carried when the third was refused');
  assert.equal(mux.refused('nobody'), null);
  mux.release(connectionKey(kerberos)); mux.release(connectionKey(kerberos)); mux.release(connectionKey(kerberos));
  const one = await mux.acquire(kerberos); assert.equal(one.reused, true);
  assert.equal(await mux.acquire(kerberos), null);
});

test('a master that cannot be made sends that round away to connect on their own, and the next tries wait out a back-off', async t => {
  const dir = directory(t), behaviour = { master: 'refused' }, fake = fakeSpawn(t, behaviour), counter = counts();
  const mux = createSshMux({ ...fake, socketDir: dir, limits: { fallbackDir: null, createBackoffMs: [40, 80] }, scheduler: counter.scheduler, now: Date.now });
  t.after(async () => { await mux.shutdown(); });
  const round = await Promise.all([mux.acquire(kerberos), mux.acquire(kerberos), mux.acquire(kerberos)]);
  assert.deepEqual(round, [null, null, null]);
  assert.equal(fake.calls.length, 1); assert.deepEqual(counter.counts, { masterFailed: 1, 'failure:ssh_connection_failed': 1 });
  assert.equal(mux.metrics().hosts[connectionKey(kerberos)].failures, 1);
  assert.ok(mux.metrics().hosts[connectionKey(kerberos)].backoffMs > 30);
  assert.equal(await mux.acquire(kerberos), null, 'during the back-off nothing is made'); assert.equal(fake.calls.length, 1);
  await settle(60);
  assert.equal(await mux.acquire(kerberos), null); assert.equal(fake.calls.length, 2, 'after the back-off a master is tried again');
  assert.equal(mux.metrics().hosts[connectionKey(kerberos)].failures, 2, 'the back-off grows with each failure');
  behaviour.master = 'ok'; await settle(100);
  const made = await mux.acquire(kerberos);
  assert.equal(made.reused, false); assert.equal(mux.metrics().hosts[connectionKey(kerberos)].failures, 0); assert.equal(mux.metrics().hosts[connectionKey(kerberos)].backoffMs, 0);
  assert.equal(counter.counts.masterCreated, 1);
});

test('a master that does not answer in time is ended and counted as a timeout; one that cannot be started or leaves no socket is a failure', async t => {
  const behaviour = { master: 'hang' }, fake = fakeSpawn(t, behaviour), counter = counts();
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null, connectWaitMs: 20, createBackoffMs: [15, 30] }, scheduler: counter.scheduler });
  t.after(async () => { await mux.shutdown(); });
  const began = performance.now();
  assert.equal(await mux.acquire(kerberos), null);
  assert.ok(performance.now() - began >= 15); assert.ok(fake.calls[0].child.kills.includes('SIGKILL'), 'the master that did not answer is ended');
  assert.deepEqual(counter.counts, { masterFailed: 1, 'failure:ssh_timeout': 1 });
  behaviour.master = 'no-socket'; await settle(20);
  assert.equal(await mux.acquire(kerberos), null); assert.equal(counter.counts['failure:ssh_connection_failed'], 1);
  behaviour.throw = true; await settle(35);
  assert.equal(await mux.acquire(kerberos), null);
  assert.equal(counter.counts.masterFailed, 3); assert.equal(counter.counts['failure:ssh_connection_failed'], 1, 'a ssh that could not be started says nothing about the host');
  assert.equal(exists(fake.calls[0].args[3]), false);
});

test('a master that has been given up is made again by the next command, once, however many wait', async t => {
  const fake = fakeSpawn(t);
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null } });
  t.after(async () => { await mux.shutdown(); });
  const first = await mux.acquire(kerberos); assert.equal(fake.calls.length, 1);
  assert.equal(mux.invalidate(kerberos), true); assert.equal(mux.invalidate('nobody'), false);
  assert.equal(exists(first.controlPath), false, 'the stale socket is removed');
  assert.equal(mux.metrics().masters, 0);
  const again = await Promise.all([mux.acquire(kerberos), mux.acquire(kerberos), mux.acquire(kerberos)]);
  assert.equal(fake.calls.length, 2); assert.ok(again.every(result => result && result.controlPath === first.controlPath));
  // A file that is not a socket where the socket should be is cleared away.
  mux.invalidate(connectionKey(kerberos)); writeFileSync(first.controlPath, 'stale');
  assert.equal((await mux.acquire(kerberos)).reused, false); assert.equal(fake.calls.length, 3);
});

test('turning reuse off asks every master to exit and removes its socket; turning it back on makes masters again', async t => {
  const fake = fakeSpawn(t), counter = counts();
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null }, scheduler: counter.scheduler });
  t.after(async () => { await mux.shutdown(); });
  const first = await mux.acquire(kerberos);
  assert.equal(mux.enabled(), true);
  await mux.enabled(false);
  const exit = fake.calls.at(-1);
  assert.deepEqual(exit.args, ['-O', 'exit', '-S', first.controlPath, ...sshOptions(kerberos).args, '--', 'me@dev.example']);
  assert.equal(exists(first.controlPath), false); assert.equal(mux.metrics().masters, 0);
  assert.equal(await mux.acquire(kerberos), null); assert.equal(fake.calls.length, 2);
  assert.equal(counter.counts.reuseDisabled, 1);
  await mux.enabled(false); assert.equal(fake.calls.length, 2, 'already off: nothing to exit');
  await mux.enabled(true); assert.equal(mux.enabled(), true);
  assert.equal((await mux.acquire(kerberos)).reused, false); assert.equal(fake.calls.length, 3);
  assert.equal(counter.counts.masterCreated, 2);
});

test('shutdown asks every master to exit and leaves no socket behind', async t => {
  const fake = fakeSpawn(t), dir = directory(t);
  const mux = createSshMux({ ...fake, socketDir: dir, limits: { fallbackDir: null } });
  const first = await mux.acquire(kerberos), second = await mux.acquire(keyed);
  assert.equal(readdirSync(dir).length, 2);
  await mux.shutdown();
  assert.deepEqual(fake.calls.slice(2).map(call => call.args.slice(0, 3)), [['-O', 'exit', '-S'], ['-O', 'exit', '-S']], 'each of the two masters is asked to exit');
  assert.equal(readdirSync(dir).length, 0); assert.equal(mux.enabled(), false);
  assert.equal(await mux.acquire(kerberos), null);
  assert.equal(exists(first.controlPath) || exists(second.controlPath), false);
});

test('reuse is off when the socket directory is not private, or no path is short enough; a short directory is used when the configured one is too long', async t => {
  const open = directory(t, 0o755), fake = fakeSpawn(t), counter = counts();
  const unsafe = createSshMux({ ...fake, socketDir: open, limits: { fallbackDir: null }, scheduler: counter.scheduler });
  assert.equal(await unsafe.acquire(kerberos), null); assert.equal(fake.calls.length, 0);
  assert.equal(counter.counts.reuseDisabled, 1);
  assert.equal((await unsafe.acquire(kerberos)), null); assert.equal(counter.counts.reuseDisabled, 1, 'the directory is judged once');
  // A directory made by the mux is 0700.
  const nested = join(open, 'ctl', 'deep'), made = createSshMux({ ...fake, socketDir: nested, limits: { fallbackDir: null } });
  assert.ok(await made.acquire(kerberos)); assert.equal(lstatSync(nested).mode & 0o777, 0o700);
  await made.shutdown();
  const deep = join(open, 'x'.repeat(60)), long = createSshMux({ ...fake, socketDir: deep, limits: { fallbackDir: null }, scheduler: counter.scheduler });
  assert.equal(await long.acquire(kerberos), null); assert.equal(counter.counts.reuseDisabled, 2); assert.equal(exists(deep), false, 'nothing is made of a directory that cannot be used');
  const short = directory(t), fallback = createSshMux({ ...fake, socketDir: deep, limits: { fallbackDir: short }, scheduler: counter.scheduler });
  const result = await fallback.acquire(kerberos);
  assert.equal(result.controlPath, controlPathFor(connectionKey(kerberos), short));
  assert.equal(exists(deep), false, 'the long directory is not even made');
  await fallback.shutdown();
  // Given no directory at all, the short one of the system's own is tried.
  const system = createSshMux({ ...fake, limits: { fallbackDir: short } });
  assert.ok(await system.acquire(kerberos)); await system.shutdown();
});

test('a caller cancelled while the master is being made gives up; the making goes on for those still waiting', async t => {
  const behaviour = { master: 'hang' }, fake = fakeSpawn(t, behaviour);
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null, connectWaitMs: 5000 } });
  t.after(async () => { await mux.shutdown(); });
  const abort = new AbortController();
  const cancelled = mux.acquire(kerberos, abort.signal), patient = mux.acquire(kerberos);
  abort.abort();
  await assert.rejects(cancelled, code('ssh_cancelled'));
  await assert.rejects(mux.acquire(kerberos, abort.signal), code('ssh_cancelled'));
  assert.equal(mux.metrics().sessions, 0, 'the cancelled caller holds no session');
  fake.finish();
  const made = await patient; assert.equal(made.reused, true, 'whoever still waited is carried by the master that was made'); assert.ok(made.controlPath); assert.equal(fake.calls.length, 1);
});

test('a profile that cannot be used is left to the command itself, and a Kerberos check that fails does not stop the master', async t => {
  const fake = fakeSpawn(t);
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null }, beforeSsh: async () => { throw Object.assign(new Error('helper unavailable'), { code: 'kerberos_refresh_failed' }); } });
  t.after(async () => { await mux.shutdown(); });
  assert.equal(await mux.acquire({ host: 'no-user' }), null); assert.equal(fake.calls.length, 0);
  assert.equal((await mux.acquire(kerberos)).reused, false, 'OpenSSH stays the authority on authentication');
});
