import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:net';
import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createSshMux, controlPathFor, MUX_DEFAULTS } from '../lib/ssh-mux.js';
import { createScheduler } from '../lib/scheduler.js';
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
// removes it. What was asked of it is kept, and a master says `behaviour.say` on its stderr before it ends or hangs.
function fakeSpawn(t, behaviour = {}) {
  const api = {}; t.after(() => api.close());
  const calls = [], servers = [], pending = [];
  const spawnFn = (executable, args, options) => {
    if (behaviour.throw) throw new Error('no ssh here');
    const child = new EventEmitter(); child.stderr = new PassThrough(); child.kills = []; child.kill = signal => { child.kills.push(signal); child.stderr.destroy(); return true; };
    const call = { executable, args, options, child }; calls.push(call);
    const path = args[args.indexOf('-S') + 1];
    // What the master said is read until its stderr ends, as with a process that has ended.
    const end = code => { if (behaviour.say) child.stderr.write(behaviour.say); child.stderr.destroy(); child.emit('exit', code); };
    if (args[0] === '-M') queueMicrotask(() => {
      if (behaviour.say) child.stderr.write(behaviour.say);
      if (behaviour.master === 'hang') { pending.push({ child, path }); return; }
      if (behaviour.master === 'no-socket') { end(0); return; }
      if (behaviour.master === 'refused') { end(255); return; }
      const server = createServer(); servers.push(server); server.listen(path, () => child.emit('exit', 0));
    });
    else if (args[0] === '-O') queueMicrotask(() => { try { unlinkSync(path); } catch {} child.emit('exit', 0); });
    return child;
  };
  const close = () => { for (const server of servers) server.close(); };
  // Ends a master left hanging: its socket is made and it exits 0.
  const finish = () => { const { child, path } = pending.shift(); const server = createServer(); servers.push(server); server.listen(path, () => { child.stderr.destroy(); child.emit('exit', 0); }); };
  return Object.assign(api, { spawnFn, calls, servers, close, finish });
}
// A scheduler as far as the mux can tell: what it was asked, and places that are handed out at once.
function counts() {
  const out = {}, permits = [];
  const scheduler = { count: name => { out[name] = (out[name] || 0) + 1; }, failure: (key, code) => { out['failure:' + code] = (out['failure:' + code] || 0) + 1; return true; },
    success: key => { out.success = (out.success || 0) + 1; },
    async acquire(key, lane, options) { out['acquire:' + lane] = (out['acquire:' + lane] || 0) + 1; const permit = { key, lane, options, released: 0, release() { this.released++; } }; permits.push(permit); return permit; } };
  return { counts: out, permits, scheduler };
}

test('the control path is the key hashed under the directory, and null when it would be too long for a socket', () => {
  assert.deepEqual(MUX_DEFAULTS, { idleMs: 120000, maxSessionsPerMaster: 8, connectWaitMs: 20000, waitGraceMs: 5000, createBackoffMs: [2000, 60000] });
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
  assert.deepEqual(call.args, ['-M', '-N', '-S', controlPathFor(connectionKey(kerberos), dir), '-o', 'ControlPersist=120', '-o', 'LogLevel=DEBUG2', ...sshOptions(kerberos).args, '--', 'me@dev.example']);
  assert.equal(call.args.at(-1), 'me@dev.example', 'nothing follows the destination: the master runs no command');
  assert.deepEqual(call.options, { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  assert.equal(asked.length, 1, 'only the maker asks Kerberos'); assert.equal(asked[0][0], 'dev');
  assert.deepEqual(results.map(result => result.reused), [false, true, true, true, true, true, true, true], 'the first caller made it; the others were carried');
  assert.equal(results[0].created, true);
  assert.ok(results.every(result => result.controlPath === call.args[3]));
  // The master is one connection the host authenticates: it took a `connect` place ahead of commands that connect on their own, held it for at most the grace, and gave it back.
  assert.deepEqual(counter.counts, { 'acquire:connect': 1, masterCreated: 1, success: 1 });
  assert.deepEqual(counter.permits[0].options, { priority: 'foreground', maxHoldMs: 5000 }); assert.equal(counter.permits[0].key, connectionKey(kerberos)); assert.equal(counter.permits[0].released, 1);
  assert.equal(call.child.stderr.destroyed, true, 'the pipe that carried what ssh said is let go once the master has forked');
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
  assert.equal(fake.calls.length, 1); assert.deepEqual(counter.counts, { 'acquire:connect': 1, masterFailed: 1, 'failure:ssh_connection_failed': 1 });
  assert.equal(counter.permits[0].released, 1, 'the place is given back when the attempt has ended');
  assert.equal(mux.metrics().hosts[connectionKey(kerberos)].failures, 1);
  assert.ok(mux.metrics().hosts[connectionKey(kerberos)].backoffMs > 30);
  assert.equal(await mux.acquire(kerberos), null, 'during the back-off nothing is made'); assert.equal(fake.calls.length, 1);
  await settle(60);
  assert.equal(await mux.acquire(kerberos), null); assert.equal(fake.calls.length, 2, 'after the back-off a master is tried again');
  assert.equal(mux.metrics().hosts[connectionKey(kerberos)].failures, 2, 'the back-off grows with each failure');
  assert.equal(counter.counts['acquire:connect'], 2, 'each attempt takes its own place');
  behaviour.master = 'ok'; await settle(100);
  const made = await mux.acquire(kerberos);
  assert.equal(made.reused, false); assert.equal(mux.metrics().hosts[connectionKey(kerberos)].failures, 0); assert.equal(mux.metrics().hosts[connectionKey(kerberos)].backoffMs, 0);
  assert.deepEqual(counter.counts, { 'acquire:connect': 3, masterCreated: 1, masterFailed: 2, success: 1, 'failure:ssh_connection_failed': 2 });
  assert.ok(counter.permits.every(permit => permit.released === 1));
});

test('a master that does not answer in time is ended and counted as a timeout; one that cannot be started or leaves no socket is a failure', async t => {
  const behaviour = { master: 'hang' }, fake = fakeSpawn(t, behaviour), counter = counts();
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null, connectWaitMs: 20, createBackoffMs: [15, 30] }, scheduler: counter.scheduler });
  t.after(async () => { await mux.shutdown(); });
  const began = performance.now();
  assert.equal(await mux.acquire(kerberos), null);
  assert.ok(performance.now() - began >= 15); assert.ok(fake.calls[0].child.kills.includes('SIGKILL'), 'the master that did not answer is ended');
  assert.deepEqual(counter.counts, { 'acquire:connect': 1, masterFailed: 1, 'failure:ssh_timeout': 1 });
  behaviour.master = 'no-socket'; await settle(20);
  assert.equal(await mux.acquire(kerberos), null); assert.equal(counter.counts['failure:ssh_connection_failed'], 1);
  behaviour.throw = true; await settle(35);
  assert.equal(await mux.acquire(kerberos), null);
  assert.deepEqual(counter.counts, { 'acquire:connect': 3, masterFailed: 3, 'failure:ssh_timeout': 1, 'failure:ssh_connection_failed': 1 }, 'a ssh that could not be started says nothing about the host');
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

// Measured on devbox (OpenSSH 10.5 against 9.2): a master is made in 0.43–0.5 s, and its ssh says nothing at all
// when the host stops answering during authentication, so a master ended after the wait had neither an exit code nor a
// message of its own. What it last said is the only way to tell that from a host that closed the connection.
test('what ssh said while the master was not made ends the warning', async t => {
  const warnings = [], logger = { warn: (...args) => warnings.push(args) };
  const closed = fakeSpawn(t, { master: 'refused', say: 'kex_exchange_identification: Connection closed by remote host\r\nConnection closed by dev.example port 22\r\n' });
  const refused = createSshMux({ ...closed, socketDir: directory(t), limits: { fallbackDir: null }, logger });
  assert.equal(await refused.acquire(kerberos), null);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0], ['SSH connection master for %s was not made (%s): commands connect on their own for %d ms', connectionKey(kerberos), 'ssh exited 255; ssh said: kex_exchange_identification: Connection closed by remote host | Connection closed by dev.example port 22', 2000]);
  assert.equal(closed.calls[0].child.stderr.destroyed, true, 'the pipe is let go once the attempt has ended');
  await refused.shutdown();
  // Ended after the wait: the warning names the wait and the line ssh stood at.
  const stuck = fakeSpawn(t, { master: 'hang', say: 'debug1: Next authentication method: gssapi-with-mic\ndebug2: we sent a gssapi-with-mic packet, wait for reply\r\n' });
  const mux = createSshMux({ ...stuck, socketDir: directory(t), limits: { fallbackDir: null, connectWaitMs: 30 }, logger });
  const began = performance.now();
  assert.equal(await mux.acquire(kerberos), null);
  assert.ok(performance.now() - began >= 25, 'the full wait was given');
  assert.equal(warnings[1][2], 'the connection did not establish within 30 ms; ssh said: debug1: Next authentication method: gssapi-with-mic | debug2: we sent a gssapi-with-mic packet, wait for reply');
  assert.ok(stuck.calls[0].child.kills.includes('SIGKILL'));
  await mux.shutdown();
  // A master that is made says just as much, and none of it is a warning.
  const made = fakeSpawn(t, { say: 'debug1: forking to background\r\n' }), quiet = [];
  const ok = createSshMux({ ...made, socketDir: directory(t), limits: { fallbackDir: null }, logger: { warn: (...args) => quiet.push(args) } });
  assert.equal((await ok.acquire(kerberos)).reused, false); assert.equal(quiet.length, 0);
  assert.equal(made.calls[0].child.stderr.destroyed, true);
  await ok.shutdown();
});

test('a command waits for a master being made no longer than the grace; the making goes on, and whoever comes after the grace does not wait at all', async t => {
  const behaviour = { master: 'hang' }, fake = fakeSpawn(t, behaviour), counter = counts();
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null, waitGraceMs: 40, connectWaitMs: 5000 }, scheduler: counter.scheduler });
  t.after(async () => { await mux.shutdown(); });
  const began = performance.now();
  assert.deepEqual(await Promise.all([mux.acquire(kerberos), mux.acquire(kerberos), mux.acquire(kerberos)]), [null, null, null], 'the maker and the waiters all go and connect on their own');
  const waited = performance.now() - began;
  assert.ok(waited >= 35 && waited < 1000, 'about one grace in all: ' + waited);
  assert.equal(fake.calls.length, 1, 'one making, still going on'); assert.equal(fake.calls[0].child.kills.length, 0, 'and not ended by the grace');
  assert.equal(mux.metrics().masters, 0); assert.deepEqual(counter.counts, { 'acquire:connect': 1 });
  assert.equal(counter.permits[0].released, 0, 'the place is held while the making goes on');
  const late = performance.now();
  assert.equal(await mux.acquire(kerberos), null); assert.ok(performance.now() - late < 30, 'a late arrival does not wait for the grace again');
  assert.equal(fake.calls.length, 1, 'nor does it start a second making');
  // The master that was being made all along stands at last: the next command is carried by it, and nothing is made again.
  fake.finish(); await until(() => mux.metrics().masters === 1, 'the master is made');
  assert.equal((await mux.acquire(kerberos)).reused, true); assert.equal(fake.calls.length, 1);
  assert.deepEqual(counter.counts, { 'acquire:connect': 1, masterCreated: 1, success: 1 }); assert.equal(counter.permits[0].released, 1);
  mux.release(connectionKey(kerberos));
  // A grace of zero waits for nothing: the first commands connect on their own, and the master is made for the next.
  const none = createSshMux({ ...fakeSpawn(t), socketDir: directory(t), limits: { fallbackDir: null, waitGraceMs: 0 } });
  const began0 = performance.now();
  assert.deepEqual(await Promise.all([none.acquire(kerberos), none.acquire(kerberos)]), [null, null]); assert.ok(performance.now() - began0 < 30);
  await until(() => none.metrics().masters === 1, 'the master is made all the same');
  assert.equal((await none.acquire(kerberos)).reused, true);
  await none.shutdown();
});

test('the making of a master takes a connect place ahead of the commands that connect on their own, gives it up with the grace, and is refused as the scheduler refuses it', async t => {
  const behaviour = { master: 'ok' }, fake = fakeSpawn(t, behaviour), warnings = [];
  const scheduler = createScheduler({ limits: { lanes: { connect: { host: 1, global: 1 } } } }), key = connectionKey(kerberos);
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null, waitGraceMs: 40, connectWaitMs: 5000 }, scheduler, logger: { warn: (...args) => warnings.push(args) } });
  t.after(async () => { await mux.shutdown(); scheduler.shutdown(); });
  // A command's own connection holds the one place: no master is started until it is let go.
  const held = await scheduler.acquire(key, 'connect');
  const asking = mux.acquire(kerberos); await settle(5);
  assert.equal(fake.calls.length, 0, 'nothing is started without a place'); assert.equal(scheduler.metrics().lanes.connect.queued, 1);
  held.release();
  assert.equal((await asking)?.reused, false); assert.equal(fake.calls.length, 1);
  assert.equal(scheduler.metrics().lanes.connect.inflight, 0, 'the place is given back once the master is made');
  assert.equal(scheduler.metrics().lanes.connect.admitted, 2);
  assert.deepEqual(scheduler.metrics().hosts[key], { breaker: 'closed', failures: 0, coolDownMs: 0 }, 'a master that was made is a connection the host took');
  assert.equal(warnings.length, 0);
  // A master that is slow keeps its place only for the grace: after it nobody waits for it, and the place is the commands'.
  mux.invalidate(key); behaviour.master = 'hang';
  assert.equal(await mux.acquire(kerberos), null);
  assert.equal(fake.calls.length, 2, 'the making was started with the place');
  await until(() => scheduler.metrics().lanes.connect.inflight === 0, 'the place is given up with the grace');
  assert.equal(fake.calls[1].child.kills.length, 0, 'while the making goes on');
  fake.finish(); await until(() => mux.metrics().masters === 1, 'made all the same');
  mux.invalidate(key);
  // What the scheduler refuses is the reason, and nothing is started or held against the host.
  scheduler.shutdown();
  assert.equal(await mux.acquire(kerberos), null);
  assert.equal(fake.calls.length, 2, 'nothing was started');
  assert.equal(warnings.length, 1); assert.equal(warnings[0][2], 'SSH operation cancelled', 'the scheduler\'s own reason');
  assert.deepEqual(scheduler.metrics().ssh, { new: 0, reused: 0, masterCreated: 2, masterFailed: 1, muxSessionRefused: 0, reuseDisabled: 0 });
});

test('the making in progress is known while it goes on, and is nothing once it has ended or never began', async t => {
  const behaviour = { master: 'hang' }, fake = fakeSpawn(t, behaviour);
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null, waitGraceMs: 20, connectWaitMs: 5000 } });
  t.after(async () => { await mux.shutdown(); });
  assert.equal(mux.making(kerberos), null, 'nothing is being made'); assert.equal(mux.making({ host: 'no-user' }), null);
  assert.equal(await mux.acquire(kerberos), null, 'the grace has passed');
  const making = mux.making(kerberos); assert.ok(making instanceof Promise, 'the making goes on all the same');
  fake.finish(); assert.equal(await making, controlPathFor(connectionKey(kerberos), dirname(mux.metrics().hosts[connectionKey(kerberos)].path)));
  assert.equal(mux.making(kerberos), null, 'and is over');
  // A making that comes to nothing answers null just the same.
  behaviour.master = 'refused'; mux.invalidate(connectionKey(kerberos));
  const failed = mux.acquire(kerberos), failedMaking = mux.making(kerberos);
  assert.equal(await failed, null); assert.equal(await failedMaking, null); assert.equal(mux.making(kerberos), null);
});

test('a standing master is there for a command that holds a place to connect on its own; with none standing nothing is made and nobody waits', async t => {
  const behaviour = { master: 'hang' }, fake = fakeSpawn(t, behaviour), key = connectionKey(kerberos);
  const mux = createSshMux({ ...fake, socketDir: directory(t), limits: { fallbackDir: null, waitGraceMs: 40, connectWaitMs: 5000 } });
  t.after(async () => { await mux.shutdown(); });
  const began = performance.now();
  assert.equal(await mux.acquire(kerberos, undefined, { standingOnly: true }), null, 'nothing stands and nothing is made');
  assert.ok(performance.now() - began < 30); assert.equal(fake.calls.length, 0);
  const maker = mux.acquire(kerberos); await settle(5);
  const during = performance.now();
  assert.equal(await mux.acquire(kerberos, undefined, { standingOnly: true }), null, 'a master being made is not a standing one');
  assert.ok(performance.now() - during < 30, 'and nobody waits for it'); assert.equal(fake.calls.length, 1);
  assert.equal(await maker, null, 'the maker itself has given up by the grace');
  fake.finish(); await until(() => mux.metrics().masters === 1, 'the master is made');
  const standing = await mux.acquire(kerberos, undefined, { standingOnly: true });
  assert.equal(standing.reused, true); assert.ok(exists(standing.controlPath)); assert.equal(standing.controlPath, controlPathFor(key, dirname(standing.controlPath)));
  assert.equal(fake.calls.length, 1, 'still nothing made by the asking'); assert.equal(mux.metrics().hosts[key].sessions, 1);
  // A master that cannot take another command is not offered as standing either.
  assert.equal(mux.refused(key), 1); mux.release(key);
  assert.equal((await mux.acquire(kerberos, undefined, { standingOnly: true })).reused, true);
  assert.equal(await mux.acquire(kerberos, undefined, { standingOnly: true }), null);
  mux.release(key);
});
