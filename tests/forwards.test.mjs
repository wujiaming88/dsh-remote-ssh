import test from 'node:test';
import { isAccepted } from '../src/client/api.js';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateForward, createForwards, FORWARD_LIMITS } from '../lib/forwards.js';
import { sshArgs, terminalSshArgs, forwardSshArgs } from '../lib/ssh.js';

const profile = { id: 'p1', name: 'box', host: '10.0.0.5', user: 'me', authMethod: 'kerberos', remoteRoot: '~' };

// A process that ends when it is told to, and says on its stderr what it is told to say.
class Child extends EventEmitter {
  constructor() { super(); this.stderr = new PassThrough(); this.signals = []; }
  kill(signal) { this.signals.push(signal); const exited = signal === 'SIGTERM' || this.signals.includes('SIGTERM'); if (exited) setImmediate(() => this.emit('exit', 0, signal)); return true; }
}
function fixture(t, { fail = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-forwards-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spawned = [];
  const spawnFn = (file, args, options) => { const child = new Child(); spawned.push({ file, args, options, child }); if (fail) { child.stderr.write(fail); setImmediate(() => child.emit('exit', 255, null)); } return child; };
  const stateFile = join(dir, 'state', 'forwards.json');
  const forwards = createForwards({ stateFile, profileOf: id => id === 'p1' ? profile : (() => { throw Object.assign(new Error('x'), { code: 'invalid_profile' }); })(), spawnFn, limits: { ...FORWARD_LIMITS, settleMs: 30, stopMs: 200 } });
  return { forwards, spawned, stateFile };
}

test('A forward is a loopback port on one side and a target on the other; a reverse one needs a confirmation', () => {
  assert.deepEqual(validateForward({ id: '11111111-1111-4111-8111-111111111111', profileId: 'p1', direction: 'local', listenPort: 3000, targetPort: 3000 }),
    { id: '11111111-1111-4111-8111-111111111111', profileId: 'p1', direction: 'local', listenPort: 3000, targetHost: '127.0.0.1', targetPort: 3000 });
  assert.equal(validateForward({ profileId: 'p1', direction: 'reverse', listenPort: 8080, targetPort: 80, targetHost: 'localhost', confirm: true }).targetHost, 'localhost');
  assert.throws(() => validateForward({ profileId: 'p1', direction: 'reverse', listenPort: 8080, targetPort: 80 }), { code: 'confirmation_required' });
  for (const bad of [null, {}, { profileId: 'p1', direction: 'tunnel', listenPort: 1, targetPort: 1 }, { profileId: 'p1', direction: 'local', listenPort: 0, targetPort: 1 },
    { profileId: 'p1', direction: 'local', listenPort: 70000, targetPort: 1 }, { profileId: 'p1', direction: 'local', listenPort: 1, targetPort: 'x' },
    { profileId: 'p1', direction: 'local', listenPort: 1, targetPort: 1, targetHost: '-oProxyCommand=evil' }, { profileId: 'p1', direction: 'local', listenPort: 1, targetPort: 1, targetHost: 'a b' },
    { profileId: 'p1', direction: 'local', listenPort: 1, targetPort: 1, targetHost: 'me@host' }]) assert.throws(() => validateForward(bad), { code: 'invalid_forward' }, JSON.stringify(bad));
});

test('The three ways of reaching a host share one set of ssh options, and each adds only what its purpose needs', () => {
  const common = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-p', '22', '-o', 'GSSAPIAuthentication=yes', '-o', 'PreferredAuthentications=gssapi-with-mic'];
  assert.deepEqual(sshArgs(profile, 'true'), ['-T', ...common, '--', 'me@10.0.0.5', 'true']);
  assert.deepEqual(terminalSshArgs(profile, 'cd -- ~'), ['-tt', ...common, '--', 'me@10.0.0.5', 'cd -- ~']);
  assert.deepEqual(forwardSshArgs(profile, { direction: 'local', listenPort: 3000, targetHost: '127.0.0.1', targetPort: 4000 }),
    ['-N', '-o', 'ExitOnForwardFailure=yes', ...common, '-L', '127.0.0.1:3000:127.0.0.1:4000', '--', 'me@10.0.0.5']);
  assert.deepEqual(forwardSshArgs(profile, { direction: 'reverse', listenPort: 3000, targetHost: 'localhost', targetPort: 4000 }),
    ['-N', '-o', 'ExitOnForwardFailure=yes', ...common, '-R', '127.0.0.1:3000:localhost:4000', '--', 'me@10.0.0.5']);
});

test('A forward is saved, started as its own ssh process, and reported by what that process did', async t => {
  const { forwards, spawned, stateFile } = fixture(t);
  await forwards.load();
  const saved = await forwards.set({ profileId: 'p1', direction: 'local', listenPort: 3000, targetPort: 3000 });
  // Each answer is one the client's `api()` accepts; the first version of these was not, and read as a failure in the app.
  assert.equal(isAccepted(saved), true, 'set');
  assert.equal(saved.state, 'stopped'); assert.equal(saved.id.length, 36);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).forwards.length, 1); assert.equal(statSync(stateFile).mode & 0o777, 0o600);
  const started = await forwards.start({ id: saved.id });
  assert.equal(isAccepted(started), true, 'start');
  assert.equal(started.state, 'running');
  assert.equal(spawned.length, 1); assert.equal(spawned[0].file, 'ssh');
  assert.deepEqual(spawned[0].args.slice(-4), ['-L', '127.0.0.1:3000:127.0.0.1:3000', '--', 'me@10.0.0.5']);
  assert.deepEqual(spawned[0].options.stdio, ['ignore', 'ignore', 'pipe']);
  assert.equal((await forwards.list()).forwards[0].state, 'running');
  await assert.rejects(forwards.set({ ...saved, listenPort: 3001 }), { code: 'forward_running' });
  await assert.rejects(forwards.remove({ id: saved.id }), { code: 'forward_running' });
  const stopped = await forwards.stop({ id: saved.id });
  assert.equal(isAccepted(stopped), true, 'stop');
  assert.equal(stopped.state, 'exited'); assert.deepEqual(spawned[0].child.signals, ['SIGTERM']); assert.equal(stopped.error, undefined, 'a forward that ended cleanly carries no error');
  assert.equal((await forwards.stop({ id: saved.id })).state, 'exited', 'stopping what is not running changes nothing');
  await assert.rejects(forwards.start({ id: '00000000-0000-4000-8000-000000000000' }), { code: 'forward_not_found' });
  // Saved forwards are found again after a restart, and none of them is running.
  const again = createForwards({ stateFile, profileOf: () => profile, spawnFn: () => new Child() }); await again.load();
  assert.deepEqual((await again.list()).forwards.map(f => [f.direction, f.listenPort, f.state]), [['local', 3000, 'stopped']]);
  assert.equal((await again.remove({ id: saved.id })).removed, true);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).forwards.length, 0);
});

test("A forward that cannot be set up says what ssh said, as soon as ssh has said it", async t => {
  const { forwards } = fixture(t, { fail: 'bind [127.0.0.1]:3000: Address already in use\r\n' });
  const { id } = await forwards.set({ profileId: 'p1', direction: 'local', listenPort: 3000, targetPort: 3000 });
  const started = await forwards.start({ id });
  assert.equal(started.state, 'exited'); assert.equal(started.exitCode, 255); assert.equal(started.error, 'bind [127.0.0.1]:3000: Address already in use');
});

test('A forward for a connection that does not exist is not started; a reverse one is not saved without its confirmation', async t => {
  const { forwards, spawned } = fixture(t);
  const { id } = await forwards.set({ profileId: 'p1', direction: 'reverse', listenPort: 8080, targetPort: 80, confirm: true });
  assert.equal((await forwards.start({ id })).state, 'running');
  assert.ok(spawned[0].args.includes('-R'), 'the reverse forward asks the remote side to listen');
  const other = await forwards.set({ profileId: 'p9', direction: 'local', listenPort: 1, targetPort: 1 });
  await assert.rejects(forwards.start({ id: other.id }), { code: 'invalid_profile' });
  assert.equal(spawned.length, 1);
  await assert.rejects(forwards.set({ profileId: 'p1', direction: 'reverse', listenPort: 1, targetPort: 1 }), { code: 'confirmation_required' });
  await forwards.shutdown();
  assert.deepEqual(spawned[0].child.signals, ['SIGTERM']);
  assert.equal((await forwards.list()).forwards.find(f => f.id === id).state, 'exited');
});

test('Saved forwards that cannot be read are not loaded, and that is said', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-forwards-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'forwards.json');
  writeFileSync(stateFile, '{not json');
  const forwards = createForwards({ stateFile, profileOf: () => profile, spawnFn: () => new Child() }); await forwards.load();
  const list = await forwards.list();
  assert.equal(list.warning, 'The saved port forwards could not be read; none was loaded'); assert.deepEqual(list.forwards, []);
  writeFileSync(stateFile, JSON.stringify({ version: 1, forwards: [{ profileId: 'p1', direction: 'local', listenPort: 99999, targetPort: 1 }] }));
  const next = createForwards({ stateFile, profileOf: () => profile, spawnFn: () => new Child() }); await next.load();
  assert.equal((await next.list()).forwards.length, 0, 'a saved forward that is not valid is not loaded');
  assert.ok((await next.list()).warning);
});
