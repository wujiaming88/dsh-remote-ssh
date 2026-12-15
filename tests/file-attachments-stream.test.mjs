import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFiles, TRANSFER_LIMIT } from '../lib/files.js';
import { attachmentIdentity, ATTACHMENT_LIMIT, attachmentCommand } from '../lib/file-attachments.js';
import { createSshExecutor, error } from '../lib/ssh.js';

// An attachment for a message is streamed: what the request yields goes to the remote staging file chunk by chunk under
// the upload's lock, and is linked into place only when the remote digest equals the Host's. Nothing of it is whole in
// the Host's memory, however large it is; what the page sends is what the Host forwards, as it comes.
const code = expected => e => { assert.equal(e.code, expected); return true; };
const MiB = 1024 * 1024;
const profile = { id: 'p', name: 'local fixture', host: 'never-connect.invalid', user: 'fixture', authMethod: 'key' };

/** The remote program and ssh are local: every command runs through /bin/sh on this machine. */
async function fixture(t, { acquire } = {}) {
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, 'dsh-attachment-stream-')));
  const remote = join(root, 'remote root');
  await mkdir(remote);
  const calls = { commands: [], written: [], children: [], permits: [] };
  const ssh = createSshExecutor({ executable: 'local-only', spawnFn(executable, args) {
    assert.equal(executable, 'local-only'); calls.commands.push(args.at(-1));
    const child = spawn('/bin/sh', ['-c', args.at(-1)], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: root, TMPDIR: root } });
    calls.children.push(child); return child;
  } });
  t.after(async () => {
    ssh.shutdown(); assert.equal(await realpath(root), root); assert.ok(root.startsWith(parent + '/dsh-attachment-stream-'));
    await rm(root, { recursive: true, force: true });
  });
  // What the Host hands to ssh is recorded as it is handed over, to see that each piece is the request's own chunk.
  const open = ssh.open.bind(ssh);
  const spy = { ...ssh, async open(...args) { const stream = await open(...args); const write = stream.stdin.write.bind(stream.stdin); stream.stdin.write = chunk => { calls.written.push(chunk); return write(chunk); }; return stream; } };
  const binding = { remote: true, cwd: root, workspace: { id: 'w', profileId: 'p', remotePath: remote, mirrorPath: root } };
  const files = createFiles({ ssh: spy, configuration: { profile: () => profile }, resolveSession: async sessionId => { assert.equal(sessionId, 'A'); return binding; }, acquire: acquire ? (p, options) => { calls.permits.push([p, options]); return acquire(p, options); } : undefined });
  const args = (name = 'document.bin', uploadId = randomUUID()) => ({ sessionId: 'A', uploadId, name });
  const directory = request => join(remote, ...attachmentIdentity(request).parts.slice(0, -1));
  const published = request => join(remote, ...attachmentIdentity(request).parts);
  return { root, remote, calls, files, args, directory, published, ssh: spy };
}

/** A file of `size` bytes in chunks of `chunk` bytes, each its own Buffer, made as it is asked for; its digest is kept as it goes. */
function streamOf(size, chunk = MiB) {
  const hash = createHash('sha256'); let given = 0;
  const source = (async function* () { while (given < size) { const part = Buffer.alloc(Math.min(chunk, size - given), 65 + (given / chunk) % 26); hash.update(part); given += part.length; yield part; } })();
  return { source, digest: () => 'sha256:' + hash.digest('hex') };
}
// What is left in an upload's directory besides its lock file: a published file, or a staging file a killed publisher left (the fixture's
// ssh is killed outright, as a publisher that was SIGKILLed is; one whose connection ended removes its own).
const residue = async directory => (await readdir(directory).catch(() => [])).filter(name => name !== '.lock');
const digestOf = async path => 'sha256:' + createHash('sha256').update(await readFile(path)).digest('hex');

test('a file far past what a Buffer is held for is uploaded chunk by chunk, and nothing of it is whole in the Host', async t => {
  const f = await fixture(t); const request = f.args('large.bin'); const stream = streamOf(ATTACHMENT_LIMIT);
  const result = await f.files.uploadAttachment(request, stream.source, { size: ATTACHMENT_LIMIT });
  assert.equal(result.ok, true); assert.equal(result.attachment.size, ATTACHMENT_LIMIT); assert.equal(result.attachment.version, stream.digest());
  assert.equal(await digestOf(f.published(request)), result.attachment.version); assert.equal(f.calls.commands.length, 1, 'one connection');
  assert.equal((await f.files.referenceAttachment({ ...result.attachment, sessionId: 'A' })).type, 'text');
  assert.deepEqual(await residue(f.directory(request)), ['large.bin'], 'the published file alone: the staging file is gone once it was linked');
  assert.equal(f.calls.written.length, ATTACHMENT_LIMIT / MiB, 'each MiB written as it came');
  assert.ok(f.calls.written.every(chunk => Buffer.isBuffer(chunk) && chunk.length === MiB), 'no piece is larger than the chunk the request gave');
  assert.equal(f.calls.written.reduce((sum, chunk) => sum + chunk.length, 0), ATTACHMENT_LIMIT, 'and no byte was copied into a larger whole first');
  assert.deepEqual(await residue(f.directory(request)), ['large.bin'], 'only the published file remains, besides the lock that serializes the identity');
  // A file given whole is one chunk, as the route of a Buffer body sends it.
  const whole = Buffer.from('the whole of a small file'); const second = f.args('small.txt');
  f.calls.written.length = 0;
  const small = await f.files.uploadAttachment(second, whole);
  assert.equal(small.attachment.version, await digestOf(f.published(second))); assert.deepEqual(f.calls.written, [whole]);
  // The size the request states is what the Host holds the body to, before and while it moves.
  await assert.rejects(f.files.uploadAttachment(f.args('stated.bin'), ReadableNever(), { size: -1 }), code('invalid_size'));
  await assert.rejects(f.files.uploadAttachment(f.args('stated.bin'), ReadableNever(), {}), code('invalid_size'));
  await assert.rejects(f.files.uploadAttachment(f.args('stated.bin'), ReadableNever(), { size: TRANSFER_LIMIT + 1 }), code('file_too_large'));
  await assert.rejects(f.files.uploadAttachment(f.args('stated.bin'), ReadableNever(), { size: '4' }), code('invalid_size'));
  assert.equal(f.calls.commands.length, 3, 'none of them reached the remote host');
});

function ReadableNever() { return (async function* () { throw new Error('must not be read'); })(); }

/** A body of `size` bytes that stops for good after `chunks` chunks, until `letGo()` is called, and goes on then; `held` says when it has stopped. */
function pausableBody(size, chunks) {
  const state = { held: false, letGo: null };
  state.source = (async function* () {
    for (let i = 0; i < chunks; i++) yield Buffer.alloc(MiB, 65 + i);
    state.held = true; await new Promise(resolve => { state.letGo = resolve; });
    for (let given = chunks * MiB; given < size; given += MiB) yield Buffer.alloc(Math.min(MiB, size - given), 90);
  })();
  return state;
}
async function untilThat(read) { for (const end = Date.now() + 10000; !read() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(read(), 'the body was moving'); }

test('a body that is not the size it was said to hold publishes nothing and leaves no staging file', async t => {
  const f = await fixture(t);
  const more = f.args('more.bin'), fewer = f.args('fewer.bin'), lying = f.args('lying.bin');
  await assert.rejects(f.files.uploadAttachment(more, streamOf(3 * MiB).source, { size: 2 * MiB }), code('upload_size_mismatch'));
  await assert.rejects(f.files.uploadAttachment(fewer, streamOf(MiB).source, { size: 2 * MiB }), code('upload_interrupted'));
  // The last chunk decides: what was said to be the end of the file is not.
  const short = (async function* () { yield Buffer.alloc(2 * MiB); yield Buffer.alloc(1); })();
  await assert.rejects(f.files.uploadAttachment(lying, short, { size: 2 * MiB + 1000 }), code('upload_interrupted'));
  for (const request of [more, fewer, lying]) await assert.rejects(readFile(f.published(request)), { code: 'ENOENT' });
  // A body that fails on the way is the failure given, and publishes nothing either.
  const broken = f.args('broken.bin'); const failure = Object.assign(new Error('the request ended'), { code: 'request_aborted' });
  await assert.rejects(f.files.uploadAttachment(broken, (async function* () { yield Buffer.alloc(10); throw failure; })(), { size: 20 }), e => e === failure);
  await assert.rejects(readFile(f.published(broken)), { code: 'ENOENT' });
  // The remote program removes the staging file of a body that ends early, when it is told so by the connection rather than killed.
  const ended = f.args('ended.bin'); const identity = attachmentIdentity(ended);
  const stopped = await f.ssh.run(profile, attachmentCommand({ action: 'upload', root: f.remote, identity, size: 100 }), { input: Buffer.alloc(10) });
  assert.equal(JSON.parse(stopped.stdout).code, 'upload_interrupted'); assert.deepEqual(await residue(f.directory(ended)), []);
  // Access that lapses after the last byte left the Host is still before anything is published: the check made there is the one that fails.
  const revoked = f.args('revoked.bin'); let checks = 0;
  await assert.rejects(f.files.uploadAttachment(revoked, streamOf(MiB).source, { size: MiB, beforeWrite: () => { if (++checks > 1) throw error('remote_access_denied', 'revoked before the digest'); } }), code('remote_access_denied'));
  assert.equal(checks, 2, 'asked once before the body and once before the digest');
  await assert.rejects(readFile(f.published(revoked)), { code: 'ENOENT' });
  // And before the first byte, nothing is read at all.
  let read = false; const early = f.args('early.bin');
  await assert.rejects(f.files.uploadAttachment(early, (async function* () { read = true; yield Buffer.alloc(10); })(), { size: 10, beforeWrite: () => { throw error('remote_access_denied', 'revoked before the body'); } }), code('remote_access_denied'));
  assert.equal(read, false); assert.equal(f.calls.commands.length, 6);
  // A staging file a killed publisher left is recovered under the lock by the next upload of that identity, which publishes what it sends.
  assert.ok((await residue(f.directory(more))).every(name => /^\.pending-[0-9a-f]{32}$/.test(name)), 'nothing but a staging file was left');
  const whole = streamOf(MiB); const again = await f.files.uploadAttachment(more, whole.source, { size: MiB });
  assert.equal(again.attachment.version, whole.digest()); assert.deepEqual(await residue(f.directory(more)), ['more.bin']);
});

test('a refusal the remote program states before the body has ended is the answer, not the broken pipe it causes', async t => {
  const f = await fixture(t); const request = f.args('conflict.bin');
  // Something in the upload's directory that is not its own makes the remote program refuse, under its lock, as the body still arrives.
  await mkdir(f.directory(request), { recursive: true }); await writeFile(join(f.directory(request), 'stray'), 'not a staging file');
  const body = streamOf(8 * MiB);
  await assert.rejects(f.files.uploadAttachment(request, body.source, { size: 8 * MiB }), code('file_conflict'));
  assert.equal(f.calls.written.length < 8, true, 'the body stopped as the refusal came');
  await assert.rejects(readFile(f.published(request)), { code: 'ENOENT' });
  assert.equal(await readFile(join(f.directory(request), 'stray'), 'utf8'), 'not a staging file', 'nothing of a refused upload is written or removed');
  // What the connection itself says when it goes is the answer when the program said nothing. The body is held back
  // after three chunks, so the end of it — and with it the digest that publishes — has not left the Host when the
  // remote program is killed outright, as a publisher that lost its connection is not.
  const lost = f.args('lost.bin'); const paused = pausableBody(8 * MiB, 3);
  const uploading = f.files.uploadAttachment(lost, paused.source, { size: 8 * MiB });
  await untilThat(() => paused.held);
  f.calls.children.at(-1).kill('SIGKILL'); paused.letGo();
  await assert.rejects(uploading, e => typeof e.code === 'string' && e.code !== 'upload_interrupted' && e.code !== 'upload_size_mismatch' && !/^The upload ended/.test(e.message));
  await assert.rejects(readFile(f.published(lost)), { code: 'ENOENT' });
  // The same upload, asked for again, publishes what was asked for, over whatever staging file the lost one left.
  const again = streamOf(MiB); const retried = await f.files.uploadAttachment(lost, again.source, { size: MiB });
  assert.equal(retried.attachment.version, again.digest()); assert.deepEqual(await residue(f.directory(lost)), ['lost.bin']);
});

test('an upload stopped on request ends before anything is published, and a later one under the same identity publishes', async t => {
  const f = await fixture(t); const request = f.args('stopped.bin');
  await assert.rejects(f.files.uploadAttachment(request, ReadableNever(), { size: 10, signal: AbortSignal.abort() }), code('ssh_cancelled'));
  assert.equal(f.calls.commands.length, 0, 'nothing started for a request already over');
  const stop = new AbortController(); const body = pausableBody(8 * MiB, 3);
  const uploading = f.files.uploadAttachment(request, body.source, { size: 8 * MiB, signal: stop.signal });
  await untilThat(() => body.held);
  stop.abort(); body.letGo();
  await assert.rejects(uploading, code('ssh_cancelled'));
  await assert.rejects(readFile(f.published(request)), { code: 'ENOENT' });
  const whole = streamOf(2 * MiB); const done = await f.files.uploadAttachment(request, whole.source, { size: 2 * MiB }); const expected = whole.digest();
  assert.equal(done.attachment.version, expected); assert.equal(await digestOf(f.published(request)), expected);
  assert.deepEqual(await residue(f.directory(request)), ['stopped.bin']);
});

test('an optional acquire is asked for each upload with its size and signal, and released however the upload ends', async t => {
  const log = []; let refuse = false;
  const acquire = async (p, { bytes, signal }) => { log.push(['acquire', p.id, bytes, signal instanceof AbortSignal]); if (refuse) throw Object.assign(new Error('the host is given a rest'), { code: 'scheduler_refused' }); return { release: () => log.push(['released']) }; };
  const f = await fixture(t, { acquire }); const request = f.args('permitted.bin');
  await f.files.uploadAttachment(request, streamOf(MiB).source, { size: MiB });
  assert.deepEqual(log, [['acquire', 'p', MiB, false], ['released']]);
  log.length = 0; refuse = true;
  await assert.rejects(f.files.uploadAttachment(f.args('refused.bin'), streamOf(MiB).source, { size: MiB }), code('scheduler_refused'));
  assert.deepEqual(log, [['acquire', 'p', MiB, false]]); assert.equal(f.calls.commands.length, 1, 'no connection without a permit');
  log.length = 0; await assert.rejects(f.files.uploadAttachment(f.args('refused.bin'), streamOf(MiB).source, { size: MiB, signal: AbortSignal.abort() }), code('ssh_cancelled'));
  assert.deepEqual(log, [], 'a request already over asks for nothing');
  log.length = 0; refuse = false;
  await assert.rejects(f.files.uploadAttachment(f.args('short.bin'), streamOf(MiB).source, { size: 2 * MiB }), code('upload_interrupted'));
  assert.deepEqual(log, [['acquire', 'p', 2 * MiB, false], ['released']], 'released after a failure too');
  log.length = 0; const plain = await createFiles({ ssh: { open: async () => { throw error('ssh_spawn_failed', 'no ssh'); } }, configuration: { profile: () => profile }, resolveSession: async () => ({ remote: true, cwd: f.root, workspace: { id: 'w', profileId: 'p', remotePath: f.remote, mirrorPath: f.root } }), acquire: () => () => log.push('released') });
  await assert.rejects(plain.uploadAttachment(f.args('plain.bin'), Buffer.from('x')), code('ssh_spawn_failed'));
  assert.deepEqual(log, ['released'], 'a permit given as a function is called');
});
