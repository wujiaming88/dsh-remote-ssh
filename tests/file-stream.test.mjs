import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, rm, realpath, symlink, utimes, open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createSshExecutor, quote, TRANSFER_IDLE_MS } from '../lib/ssh.js';
import { createFiles, TRANSFER_LIMIT } from '../lib/files.js';
import { transferCommand } from '../lib/file-stream.js';
import { spawnShim } from './helpers/ssh-shim.mjs';

// Files moved to and from a conversation's remote workspace as streams (lib/file-stream.js through lib/files.js). The
// remote program is the real one, run here by a stand-in for ssh (tests/helpers/ssh-shim.mjs); the workspace is a
// directory of this machine. No remote host is contacted.

const profile = (extra = {}) => ({ id: 'test-profile', name: 'Fixture only', host: 'never-connect.invalid', user: 'fixture', authMethod: 'key', ...extra });
const code = expected => error => { assert.equal(error.code, expected, error.message); return true; };
const MiB = 1024 * 1024;
const sha = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const digestOf = async path => { const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return 'sha256:' + hash.digest('hex'); };
async function until(predicate, label, ms = 10_000) {
  const end = Date.now() + ms; let value = await predicate();
  while (!value) { assert.ok(Date.now() < end, 'Timed out waiting for ' + label); await new Promise(resolve => setTimeout(resolve, 20)); value = await predicate(); }
  return value;
}
const memory = () => { const { rss, heapUsed, arrayBuffers } = process.memoryUsage(); return { rss, heapUsed, arrayBuffers }; };
const MiBs = bytes => (bytes / MiB).toFixed(1);
/** The source as the Host reads it, with the Host's memory watched after every chunk. */
async function* watched(source, peak) {
  for await (const chunk of source) { yield chunk; const now = memory(); for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], now[key]); }
}

async function fixture(t, { fault = '', idleMs, env, banner = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-stream-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = join(root, 'remote'), mirrorPath = join(root, 'mirror');
  await mkdir(remote); await mkdir(mirrorPath);
  const commands = [];
  const ssh = createSshExecutor({ executable: 'local-fixture-only', spawnFn(executable, args) {
    assert.equal(executable, 'local-fixture-only'); commands.push(args.at(-1));
    // `banner`: the remote shell prints a line before the program's own output, as a shell profile can.
    return spawnShim((banner ? 'printf \'welcome to the host\\n\'; ' : '') + args.at(-1), { fault, env });
  } });
  t.after(() => ssh.shutdown());
  if (idleMs) { const open = ssh.open.bind(ssh); ssh.open = (p, command, options) => open(p, command, { ...options, idleMs }); }
  const binding = { remote: true, cwd: mirrorPath, workspace: { id: 'workspace', profileId: 'test-profile', mirrorPath, remotePath: remote } };
  const files = createFiles({ ssh, configuration: { profile: () => profile() }, resolveSession: async id => { assert.equal(id, 'session'); return binding; } });
  /** A download as a route reads it: the description, the bytes, the digest the Host checked. */
  const download = async (path, options) => {
    const parts = []; for await (const part of files.download({ sessionId: 'session', path }, options)) parts.push(part);
    return { ...parts[0], data: Buffer.concat(parts.filter(Buffer.isBuffer)), version: parts.at(-1).version };
  };
  return { root, remote, mirrorPath, binding, files, commands, ssh, download, names: async () => (await readdir(remote)).sort(),
    upload: (path, source, extra = {}, options) => files.upload({ sessionId: 'session', path, ...extra }, source, options) };
}

test('a file far larger than 64 MiB goes to and from the workspace byte for byte, and the Host holds none of it in memory', { timeout: 240_000 }, async t => {
  const f = await fixture(t);
  const SIZE = 300 * MiB; assert.ok(SIZE > 4 * TRANSFER_LIMIT);
  // The file on the remote host, written a mebibyte at a time; its digest is taken from the same bytes.
  const source = join(f.remote, 'source.bin'); const expected = createHash('sha256'); const handle = await open(source, 'wx');
  for (let written = 0; written < SIZE; written += MiB) { const chunk = randomBytes(MiB); expected.update(chunk); await handle.write(chunk); }
  await handle.close(); const version = 'sha256:' + expected.digest('hex');
  const before = memory(); const peak = { ...before };
  // Down: through the Host, into a digest of what arrived.
  let started = performance.now(); const down = createHash('sha256'); let received = 0, checked;
  for await (const part of watched(f.files.download({ sessionId: 'session', path: 'source.bin' }), peak)) {
    if (Buffer.isBuffer(part)) { down.update(part); received += part.length; } else if (part.version) checked = part.version;
    else assert.deepEqual([part.size, part.name, part.mime, part.inline], [SIZE, 'source.bin', 'application/octet-stream', false]);
  }
  const downMs = performance.now() - started; const afterDown = memory();
  // Up: the same bytes, read from a file in the chunks a page's request arrives in, to a new name in the workspace.
  started = performance.now();
  const uploaded = await f.upload('copy.bin', watched(createReadStream(source, { highWaterMark: 64 * 1024 }), peak), { size: SIZE });
  const upMs = performance.now() - started;
  const after = memory();
  for (const key of Object.keys(peak)) t.diagnostic(`Host ${key} in MiB: before ${MiBs(before[key])}, after the download ${MiBs(afterDown[key])}, at most during ${MiBs(peak[key])}, after ${MiBs(after[key])}`);
  t.diagnostic(`300 MiB down in ${Math.round(downMs)} ms (${Math.round(SIZE / MiB / (downMs / 1000))} MiB/s); 300 MiB up in ${Math.round(upMs)} ms (${Math.round(SIZE / MiB / (upMs / 1000))} MiB/s)`);
  assert.equal(received, SIZE); assert.equal(checked, version); assert.equal('sha256:' + down.digest('hex'), version, 'what arrived is the file, byte for byte');
  assert.deepEqual([uploaded.ok, uploaded.size, uploaded.version, uploaded.remotePath], [true, SIZE, version, join(f.remote, 'copy.bin')]);
  assert.equal(await digestOf(join(f.remote, 'copy.bin')), version, 'what was written is what was sent, byte for byte');
  // Nothing of the file stayed in the Host: not in its heap, not in buffers, and its resident memory did not grow by a file's worth.
  assert.ok(peak.heapUsed - before.heapUsed < 32 * MiB, `heap used grew by ${MiBs(peak.heapUsed - before.heapUsed)} MiB`);
  assert.ok(peak.arrayBuffers - before.arrayBuffers < 64 * MiB, `buffers grew by ${MiBs(peak.arrayBuffers - before.arrayBuffers)} MiB`);
  assert.ok(peak.rss - before.rss < 128 * MiB, `resident memory grew by ${MiBs(peak.rss - before.rss)} MiB`);
  assert.deepEqual(await f.names(), ['copy.bin', 'source.bin'], 'no temporary file is left by an upload that succeeded');
});

test('a path outside the workspace is refused before any byte moves, in either direction, and so is a link that leads out of it', async t => {
  const f = await fixture(t);
  await assert.rejects(f.download('../escape'), code('path_outside_workspace'));
  await assert.rejects(f.upload('../escape', Readable.from([Buffer.from('x')]), { size: 1 }), code('path_outside_workspace'));
  assert.equal(f.commands.length, 0, 'nothing was run on the remote host');
  const outside = join(f.root, 'outside'); await mkdir(outside); await writeFile(join(outside, 'secret'), 'outside-fixture-only');
  await symlink(outside, join(f.remote, 'escape'));
  await assert.rejects(f.download('escape/secret'), code('path_outside_workspace'));
  await assert.rejects(f.upload('escape/new', Readable.from([Buffer.from('x')]), { size: 1 }), code('path_outside_workspace'));
  assert.equal(f.commands.length, 2, 'each was run and refused by the remote program');
  assert.deepEqual(await readdir(outside), ['secret']); assert.equal(await readFile(join(outside, 'secret'), 'utf8'), 'outside-fixture-only');
  await writeFile(join(f.remote, 'inside.txt'), 'inside'); await symlink(join(f.remote, 'inside.txt'), join(f.remote, 'link.txt'));
  await assert.rejects(f.download('link.txt'), code('not_regular_file'));
  await assert.rejects(f.upload('link.txt', Readable.from([Buffer.from('x')]), { size: 1 }), code('symlink_write_refused'));
  await assert.rejects(f.download('missing.txt'), code('file_io_error'));
  f.binding.archived = true;
  await assert.rejects(f.upload('x', Readable.from([]), { size: 0 }), code('session_archived'));
  f.binding.remote = false;
  await assert.rejects(f.download('inside.txt'), code('not_remote_workspace'));
  assert.equal(f.commands.length, 5);
});

test('an upload replaces a file only when asked and only over the version it was told; its name is one argument of the remote program', async t => {
  const f = await fixture(t); const name = "literal ' $(printf bad).txt"; const first = await f.upload(name, Readable.from([Buffer.from('first')]), { size: 5 });
  assert.match(first.version, /^sha256:[0-9a-f]{64}$/); assert.equal(first.size, 5);
  await assert.rejects(f.upload(name, Readable.from([Buffer.from('again')]), { size: 5 }), code('file_exists'));
  assert.equal(await readFile(join(f.remote, name), 'utf8'), 'first');
  await assert.rejects(f.upload(name, Readable.from([Buffer.from('stale')]), { size: 5, overwrite: true, expectedVersion: sha('another') }), code('file_conflict'));
  assert.equal(await readFile(join(f.remote, name), 'utf8'), 'first');
  assert.equal((await f.upload(name, Readable.from([Buffer.from('stale')]), { size: 5, overwrite: true, expectedVersion: first.version })).version, sha('stale'));
  assert.equal((await f.download(name)).data.toString(), 'stale');
  assert.ok(f.commands.every(command => command.includes(quote(join(f.remote, name)))), 'the path is quoted whole, as an argument');
  // A file replaced keeps its permissions.
  await writeFile(join(f.remote, 'kept.txt'), 'kept'); await (await import('node:fs/promises')).chmod(join(f.remote, 'kept.txt'), 0o640);
  await f.upload('kept.txt', Readable.from([Buffer.from('new!')]), { size: 4, overwrite: true });
  assert.equal((await stat(join(f.remote, 'kept.txt'))).mode & 0o777, 0o640);
  // An empty file.
  const empty = await f.upload('empty.bin', Readable.from([]), { size: 0 });
  assert.deepEqual([empty.ok, empty.size, empty.version], [true, 0, sha('')]);
  assert.equal((await f.download('empty.bin')).data.length, 0);
});

test('an upload that stops before its last byte, or sends more than it said, leaves no temporary file and the target as it was', async t => {
  const f = await fixture(t); const target = join(f.remote, 'target.bin'); await writeFile(target, 'as it was');
  await assert.rejects(f.upload('target.bin', Readable.from([Buffer.alloc(65536)]), { size: 2 * MiB, overwrite: true }), code('upload_interrupted'));
  await assert.rejects(f.upload('target.bin', Readable.from([Buffer.alloc(10)]), { size: 5, overwrite: true }), code('upload_size_mismatch'));
  await assert.rejects(f.upload('target.bin', Readable.from([Buffer.alloc(1)])), code('invalid_size'));
  await assert.rejects(f.upload('target.bin', Readable.from([Buffer.alloc(1)]), { size: -1 }), code('invalid_size'));
  // The page goes away while the body is still coming: the transfer is cancelled and the remote program is stopped.
  const controller = new AbortController();
  const body = Readable.from((async function* () { for (let n = 0; ; n++) { yield Buffer.alloc(64 * 1024); if (n === 8) controller.abort(); } })());
  await assert.rejects(f.upload('target.bin', body, { size: 8 * MiB, overwrite: true }, { signal: controller.signal }), code('ssh_cancelled'));
  await until(async () => !(await f.names()).some(name => name.startsWith('.dsh-upload-')), 'the temporary file to be removed');
  assert.deepEqual(await f.names(), ['target.bin']); assert.equal(await readFile(target, 'utf8'), 'as it was');
});

test('a remote upload whose connection is lost removes its temporary file; one left by a process that was killed is removed by a later upload', async t => {
  const f = await fixture(t); const target = join(f.remote, 'target.txt'); await writeFile(target, 'as it was');
  for (const signal of ['SIGHUP', 'SIGTERM']) {
    // The program as sshd runs it, with a mebibyte announced and some of it sent; then the connection is gone.
    const child = spawn('/bin/sh', ['-c', transferCommand('upload', { remotePath: target, root: f.remote }, [String(MiB), '1', '-'])], { stdio: ['pipe', 'pipe', 'pipe'] });
    let errors = ''; child.stderr.on('data', chunk => { errors += chunk; });
    child.stdin.write(Buffer.alloc(65536, 7));
    await until(async () => (await f.names()).some(name => name.startsWith('.dsh-upload-')), 'the temporary file');
    const [exitCode] = await Promise.all([once(child, 'close'), child.kill(signal)]);
    assert.notEqual(exitCode, 0, signal + ': ' + errors); assert.deepEqual(await f.names(), ['target.txt'], signal);
  }
  assert.equal(await readFile(target, 'utf8'), 'as it was');
  // A temporary file older than any transfer that could still be moving is gone; one that may be being written stays.
  const stale = join(f.remote, '.dsh-upload-stale'), fresh = join(f.remote, '.dsh-upload-fresh');
  await writeFile(stale, 'left by a process that was killed'); await writeFile(fresh, 'being written now');
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000); await utimes(stale, twoHoursAgo, twoHoursAgo);
  await f.upload('other.txt', Readable.from([Buffer.from('new')]), { size: 3 });
  assert.deepEqual(await f.names(), ['.dsh-upload-fresh', 'other.txt', 'target.txt']);
});

test('a directory replaced by a link while an upload runs leads nowhere: the upload fails, and nothing is written outside the workspace', async t => {
  const f = await fixture(t); const outside = join(f.root, 'outside'), docs = join(f.remote, 'docs');
  await mkdir(outside); await mkdir(docs);
  const body = (async function* () {
    yield Buffer.alloc(65536, 1);
    await until(async () => (await readdir(docs)).some(name => name.startsWith('.dsh-upload-')), 'the temporary file');
    await rename(docs, join(f.remote, 'docs-moved')); await symlink(outside, docs);
    yield Buffer.alloc(65536, 2);
  })();
  await assert.rejects(f.upload('docs/plan.md', body, { size: 2 * 65536 }), code('file_conflict'));
  assert.deepEqual(await readdir(outside), []); assert.deepEqual(await readdir(join(f.remote, 'docs-moved')), []);
  await assert.rejects(f.upload('docs/plan.md', Readable.from([Buffer.from('x')]), { size: 1 }), code('path_outside_workspace'));
});

test('a file that does not arrive intact is said so, and nothing replaces the target', async t => {
  // Up: a byte of every chunk is changed on the way to the remote host.
  const up = await fixture(t, { fault: 'corrupt-up' }); await writeFile(join(up.remote, 'target.bin'), 'as it was');
  await assert.rejects(up.upload('target.bin', Readable.from([Buffer.alloc(2 * MiB, 65)]), { size: 2 * MiB, overwrite: true }), code('transfer_mismatch'));
  assert.deepEqual(await up.names(), ['target.bin']); assert.equal((await stat(join(up.remote, 'target.bin'))).size, 9);
  // Down: a byte of every chunk is changed on the way to the Host. All of it arrives; the digests do not agree.
  const down = await fixture(t, { fault: 'corrupt-down' }); await writeFile(join(down.remote, 'file.bin'), Buffer.alloc(2 * MiB, 66));
  for (const receipt of [false, true]) {
    // The last chunk is withheld until the check has passed, unless a receipt is to follow and say what the check found.
    const arrived = createHash('sha256'); let received = 0;
    await assert.rejects(async () => { for await (const part of down.files.download({ sessionId: 'session', path: 'file.bin' }, { receipt })) if (Buffer.isBuffer(part)) { arrived.update(part); received += part.length; } }, error => {
      assert.equal(error.code, 'transfer_mismatch', error.message); assert.match(error.message, /did not arrive intact/); return true; });
    assert.ok(receipt ? received === 2 * MiB : received < 2 * MiB && received > 2 * MiB - MiB, 'bytes forwarded: ' + received);
    assert.notEqual('sha256:' + arrived.digest('hex'), sha(Buffer.alloc(2 * MiB, 66)));
  }
  // Down: the file changes while it is being read.
  const changed = await fixture(t, { fault: 'slow-down' }); const file = join(changed.remote, 'file.bin'); await writeFile(file, Buffer.alloc(1 * MiB, 67));
  const reading = changed.files.download({ sessionId: 'session', path: 'file.bin' });
  await reading.next(); await reading.next();
  await utimes(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  await assert.rejects(async () => { for await (const _part of reading) { /* the rest of the file */ } }, code('file_changed'));
});

test('a connection that is lost while a file moves is reported, and nothing half done is kept', async t => {
  const down = await fixture(t, { fault: 'die-down' }); await writeFile(join(down.remote, 'file.bin'), Buffer.alloc(2 * MiB, 68));
  await assert.rejects(down.download('file.bin'), code('ssh_command_failed'));
  const up = await fixture(t, { fault: 'die-up' }); await writeFile(join(up.remote, 'target.bin'), 'as it was');
  await assert.rejects(up.upload('target.bin', Readable.from([Buffer.alloc(2 * MiB, 69)]), { size: 2 * MiB, overwrite: true }), code('ssh_command_failed'));
  await until(async () => !(await up.names()).some(name => name.startsWith('.dsh-upload-')), 'the temporary file to be removed');
  assert.deepEqual(await up.names(), ['target.bin']);
  // The remote host without Python 3 is said so before any byte.
  const missing = await fixture(t, { env: { PATH: '/nonexistent' } });
  await assert.rejects(missing.download('x'), code('remote_python_missing'));
  await assert.rejects(missing.upload('x', Readable.from([Buffer.from('x')]), { size: 1 }), code('remote_python_missing'));
});

test('a download whose answer does not begin with the remote program\u2019s own word is refused before a byte; an upload is answered by the program\u2019s last word', async t => {
  const f = await fixture(t, { banner: true });
  await writeFile(join(f.remote, 'file.txt'), 'text');
  await assert.rejects(f.download('file.txt'), code('remote_protocol_error'));
  const uploaded = await f.upload('new.txt', Readable.from([Buffer.from('text')]), { size: 4 });
  assert.deepEqual([uploaded.ok, uploaded.size], [true, 4]);
  assert.deepEqual(await f.names(), ['file.txt', 'new.txt']);
});

test('a transfer that stops making progress is ended; one that keeps moving is not, however long it takes', { timeout: 30_000 }, async t => {
  assert.equal(TRANSFER_IDLE_MS, 60_000, 'a minute without a byte');
  const stalled = await fixture(t, { fault: 'stall-down', idleMs: 1000 }); await writeFile(join(stalled.remote, 'file.bin'), Buffer.alloc(256 * 1024, 70));
  const started = performance.now();
  await assert.rejects(stalled.download('file.bin'), code('transfer_stalled'));
  const stalledAfter = performance.now() - started;
  assert.ok(stalledAfter < 5000, 'ended by the idle limit (' + Math.round(stalledAfter) + ' ms)');
  // One chunk every 100 ms for well over the idle limit: the whole file still arrives.
  const slow = await fixture(t, { fault: 'slow-down', idleMs: 1000 }); const file = Buffer.alloc(2 * MiB, 71); await writeFile(join(slow.remote, 'file.bin'), file);
  const again = performance.now(); const result = await slow.download('file.bin');
  const took = performance.now() - again;
  assert.deepEqual([result.data.equals(file), result.version], [true, sha(file)]);
  assert.ok(took > 2000, 'the transfer lasted ' + Math.round(took) + ' ms, twice the idle limit, and was not cut off');
});

test('the ssh executor ends a transfer that moves nothing, cancels one on request, and starts none once disposed', async () => {
  const children = [];
  const spawnFn = () => {
    const child = new EventEmitter(); Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kills: [] });
    child.kill = signal => { child.kills.push(signal); return true; }; children.push(child); return child;
  };
  const executor = createSshExecutor({ spawnFn });
  const end = (child, code = null) => { child.stdout.end(); child.emit('close', code); };
  // Nothing moves: killed when the idle limit passes, and `done` says why.
  const stalled = await executor.open(profile(), 'true', { idleMs: 40 });
  await new Promise(resolve => setTimeout(resolve, 100)); end(children[0]);
  assert.deepEqual([await stalled.done, children[0].kills], [{ ok: false, exitCode: null, code: 'transfer_stalled', error: 'No data moved for 0 s' }, ['SIGKILL']]);
  // Bytes that keep moving put the limit off, until the transfer is cancelled.
  const moving = await executor.open(profile(), 'true', { idleMs: 60 });
  for (let n = 0; n < 6; n++) { await new Promise(resolve => setTimeout(resolve, 20)); moving.touched(); }
  assert.deepEqual(children[1].kills, []);
  moving.cancel(); end(children[1]);
  assert.deepEqual([(await moving.done).code, children[1].kills], ['ssh_cancelled', ['SIGKILL']]);
  // A signal aborts it too.
  const controller = new AbortController(); const signalled = await executor.open(profile(), 'true', { signal: controller.signal });
  controller.abort(); end(children[2]);
  assert.equal((await signalled.done).code, 'ssh_cancelled');
  // A program that ends well is said to, with what it wrote on standard error; one that fails with ssh's own classification.
  const fine = await executor.open(profile(), 'true');
  children[3].stderr.write('a warning\n'); end(children[3], 0);
  assert.deepEqual(await fine.done, { ok: true, exitCode: 0, stderr: 'a warning\n' });
  const failed = await executor.open(profile(), 'true');
  children[4].stderr.write('Permission denied (publickey)\n'); end(children[4], 255);
  assert.deepEqual(await failed.done, { ok: false, exitCode: 255, stderr: 'Permission denied (publickey)\n', code: 'ssh_authentication_failed', error: 'Permission denied (publickey)' });
  // One under way when the executor is shut down is killed, and none is started after that.
  const running = await executor.open(profile(), 'true');
  executor.shutdown();
  assert.deepEqual(children[5].kills, ['SIGKILL']); end(children[5]);
  assert.equal((await running.done).code, 'ssh_cancelled');
  await assert.rejects(executor.open(profile(), 'true'), code('ssh_cancelled'));
  await assert.rejects(executor.run(profile(), 'true'), code('ssh_cancelled'));
  assert.equal(children.length, 6, 'nothing was started for either');
  // ssh that cannot be started.
  const broken = createSshExecutor({ spawnFn() { throw new Error('spawn ssh ENOENT'); } });
  await assert.rejects(broken.open(profile(), 'true'), error => error.code === 'ssh_spawn_failed' && error.message === 'spawn ssh ENOENT');
});

test('a transfer for a Kerberos profile waits for its credentials before ssh starts, and starts nothing if the wait is cancelled or the executor is shut down', async () => {
  const children = []; let release, calls = 0, gate = Promise.resolve();
  const spawnFn = () => {
    const child = new EventEmitter(); Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kills: [] });
    child.kill = signal => { child.kills.push(signal); return true; }; children.push(child); return child;
  };
  const executor = createSshExecutor({ spawnFn, beforeSsh: async () => { calls++; await gate; } });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  gate = new Promise(resolve => { release = resolve; });
  const waiting = executor.open(profile({ authMethod: 'kerberos' }), 'transfer');
  await tick(); assert.deepEqual([calls, children.length], [1, 0], 'the credentials are waited for first');
  release(); const stream = await waiting; assert.equal(children.length, 1);
  children[0].stdout.end(); children[0].emit('close', 0); assert.equal((await stream.done).ok, true);
  // Cancelled while the credentials are being obtained: ssh is never started.
  gate = new Promise(resolve => { release = resolve; }); const controller = new AbortController();
  const cancelled = executor.open(profile({ authMethod: 'kerberos' }), 'transfer', { signal: controller.signal });
  await tick(); controller.abort(); release();
  await assert.rejects(cancelled, code('ssh_cancelled')); assert.equal(children.length, 1);
  // The executor is shut down while it waits.
  gate = new Promise(resolve => { release = resolve; });
  const stopped = executor.open(profile({ authMethod: 'kerberos' }), 'transfer');
  await tick(); executor.shutdown(); release();
  await assert.rejects(stopped, code('ssh_cancelled')); assert.equal(children.length, 1);
  // A helper that fails for its own reasons does not keep a transfer from starting, as with any other command.
  const open = createSshExecutor({ spawnFn, beforeSsh: async () => { throw Object.assign(Error('helper unavailable'), { code: 'kerberos_refresh_failed' }); } });
  const stream2 = await open.open(profile({ authMethod: 'kerberos' }), 'transfer'); assert.equal(children.length, 2);
  children[1].stdout.end(); children[1].emit('close', 0); assert.equal((await stream2.done).ok, true); open.shutdown();
});
