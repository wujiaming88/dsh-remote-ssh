import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { createSshExecutor } from '../lib/ssh.js';
import { createImageCache } from '../lib/image-cache.js';
import { streamReader, parseFrame } from '../lib/file-stream.js';
import { createOutputImages, outputImageHandler, createToolImages, toolImageHandler, OUTPUT_IMAGE_LIMIT } from '../lib/output-images.js';

// The image as raw bytes: one line naming the size, the bytes, one line naming the digest; held once, as one Buffer; read
// once for every request proving the same image, and remembered for a while under the file version it was read at.
const code = expected => error => { assert.equal(error.code, expected); return true; };
const PROFILE = { id: 'profile-1', name: 'Fixture', host: 'remote.invalid', user: 'fixture', authMethod: 'key' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3 * 1024 * 1024 + 17, 66)]);
const SMALL = PNG.subarray(0, 301);
const baseArgs = () => ({ id: 'acp', dshSessionId: 'dsh', turnId: 'turn-1', generation: 'gen-1', fromSeq: 1, throughSeq: 1, sourceSessionId: 'remote-session', href: 'shot.png' });
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const version = size => size + ':1700000000000000000';
const frame = (bytes, versionOf = version) => [JSON.stringify({ ok: true, size: bytes.length, version: versionOf(bytes.length) }) + '\n', bytes, JSON.stringify({ ok: true, version: versionOf(bytes.length), digest: digest(bytes) }) + '\n'];

/** A remote program's answer as a stream that yields no more than `step` bytes at a time, then ends as `end` says. */
function answer(parts, { step = Infinity, end = { ok: true, exitCode: 0, stderr: '' } } = {}) {
  const whole = Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
  let cancelled = false;
  const stdout = Readable.from((function* () { for (let at = 0; at < whole.length; at += step) yield whole.subarray(at, at + step); })());
  return { stdin: new PassThrough(), stdout, done: Promise.resolve(end), cancelled: () => cancelled, touched: () => {}, cancel: () => { cancelled = true; } };
}

/** Every process is local; ssh and user config are never opened. */
async function fixture(t, { resolved = {}, record: recordImpl = null, cache = null, acquire = undefined, open = null } = {}) {
  const parent = await realpath(tmpdir());
  const base = await realpath(await mkdtemp(join(parent, 'dsh-output-image-raw-')));
  const home = join(base, 'home'); await mkdir(home);
  // The workspace root is this directory, so a relative href names a file here; shot.png is the image every proof names.
  await writeFile(join(base, 'shot.png'), PNG);
  t.after(async () => { rm(base, { recursive: true, force: true }); });
  const calls = { record: 0, ssh: 0, opens: 0 }; const commands = [];
  const ssh = createSshExecutor({ executable: 'output-image-fixture', spawnFn(executable, args) {
    assert.equal(executable, 'output-image-fixture'); const command = args.at(-1); commands.push(command); calls.ssh++;
    return spawn('/bin/sh', ['-c', command], { cwd: base, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: home, LANG: 'C' } });
  } });
  t.after(() => ssh.shutdown());
  const defaultResolved = { remote: true, workspace: { id: 'ws', profileId: 'profile-1', remotePath: '~', mirrorPath: join(base, 'mirror') }, binding: { id: 'acp', profileId: 'profile-1' }, canonicalRemotePath: base, ...resolved };
  const record = recordImpl || (async args => { calls.record++; assert.equal(args.id, 'acp'); return { session: { id: 'acp' }, state: { sessionId: 'remote-session' }, resolved: defaultResolved }; });
  const runtime = { events: async () => ({ events: [{ seq: 1, type: 'text', text: '![x](shot.png)', generation: 'gen-1', sessionId: 'remote-session', turnId: 'turn-1', append: true, messageId: 'm1' }], reset: false, hasMore: false, cursor: { generation: 'gen-1', seq: 1 } }) };
  const configuration = { profile: () => PROFILE };
  const options = { record, runtime, configuration, ssh: { ...ssh, open: async (...args) => { calls.opens++; return open ? open(...args) : ssh.open(...args); } }, cache, acquire };
  const toolRuntime = { events: async () => ({ events: [{ seq: 5, type: 'tool_call', toolCallId: 'call-1', kind: 'read', status: 'completed', locations: [{ path: 'shot.png' }], generation: 'gen-1', sessionId: 'remote-session' }], reset: false, hasMore: false, cursor: { generation: 'gen-1', seq: 5 } }) };
  const output = createOutputImages(options), tools = createToolImages({ ...options, runtime: toolRuntime });
  return { base, home, calls, commands, record, runtime, toolRuntime, ssh, options, output, tools, resolved: defaultResolved };
}

test('an image arrives as its raw bytes in one Buffer of its own size, through one connection, with no base64 and no copy for the response', async t => {
  const f = await fixture(t, { cache: createImageCache() });
  const result = await f.output.read(baseArgs());
  assert.deepEqual(result.data, PNG); assert.equal(result.mimeType, 'image/png'); assert.equal(result.name, 'shot.png');
  assert.equal(result.data.byteLength, PNG.length); assert.equal(result.data.buffer.byteLength, PNG.length, 'one allocation of exactly the image, not a view of a larger one');
  assert.equal(f.calls.ssh, 1); assert.equal(f.calls.opens, 1);
  assert.ok(!f.commands[0].includes('base64') && !f.commands[0].includes('b64'), 'nothing is encoded');
  assert.match(f.commands[0], /python3 -c '[\s\S]*' 'read' '.*shot\.png' '52428800' '-'$/, 'the remote program is given the operation, the path, the limit and no known version');
  assert.equal(f.commands[0].split('shot.png').length, 2, 'the path is named once, as an argument');
  let ended; const res = { headersSent: false, writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { ended = body; } };
  const req = Object.assign(new EventEmitter(), { method: 'GET', url: '/remote-ssh/v3/output-image?' + new URLSearchParams(baseArgs()) });
  await outputImageHandler({ authorize: () => () => true, images: f.output })(req, res);
  assert.equal(res.status, 200); assert.strictEqual(ended, result.data, 'the response is the Buffer that was read, not a copy'); assert.equal(res.headers['content-length'], PNG.length);
  const toolArgs = { ...baseArgs(), seq: 5, toolCallId: 'call-1' };
  const tool = await f.tools.read(toolArgs); assert.strictEqual(tool.data.byteLength, PNG.length); assert.equal(tool.data.buffer.byteLength, PNG.length);
  await toolImageHandler({ authorize: () => () => true, images: f.tools })(Object.assign(new EventEmitter(), { method: 'GET', url: '/remote-ssh/v3/tool-image?' + new URLSearchParams(toolArgs) }), res);
  assert.strictEqual(ended, tool.data); assert.equal(f.calls.ssh, 2);
});

test('an answer is read correctly however its bytes are split, and its first and last lines cannot be longer than a frame', async () => {
  for (const [bytes, step] of [[SMALL, 1], [SMALL, 2], [SMALL, 3], [SMALL, 7], [PNG, 64 * 1024], [PNG, 1024 * 1024 + 3]]) {
    const stream = answer(frame(bytes), { step });
    const input = streamReader(stream.stdout);
    const header = parseFrame(await input.line(64 * 1024));
    assert.equal(header.size, bytes.length); assert.deepEqual(await input.buffer(header.size), bytes);
    assert.equal(parseFrame(await input.line(64 * 1024)).digest, digest(bytes));
  }
  // A line that never ends is not gathered without bound.
  const long = answer(['{"ok":true,"size":1,' + ' '.repeat(70 * 1024)]);
  const input = streamReader(long.stdout);
  await assert.rejects(input.line(64 * 1024), code('remote_protocol_error'));
  // What there is of a line when the output ends is returned as such.
  const short = answer(['{"ok":true}']); const last = streamReader(short.stdout);
  assert.equal(await last.line(64 * 1024), '{"ok":true}'); assert.equal(await last.line(64 * 1024), '');
});

test('a refusal before the first line is the answer itself; one after it is on standard error; a short image is said to be short', async t => {
  const cases = [
    // The remote program's own refusal, written before any byte of the image.
    { parts: [JSON.stringify({ ok: false, code: 'file_too_large', error: 'file_too_large' }) + '\n'], end: { ok: false, exitCode: 1, stderr: '' }, expected: 'file_too_large' },
    // The remote program refused after its first line: its words are on standard error, where no image byte can be mistaken for them.
    { parts: [frame(PNG)[0], PNG.subarray(0, 100)], end: { ok: false, exitCode: 1, stderr: JSON.stringify({ ok: false, code: 'file_changed', error: 'file_changed' }) + '\n' }, expected: 'file_changed' },
    // The connection broke: nothing more came, and the connection's own reason is given.
    { parts: [frame(PNG)[0], PNG.subarray(0, 100)], end: { ok: false, exitCode: 255, code: 'ssh_connection_failed', error: 'ssh: connect to host remote.invalid port 22: Connection closed', stderr: 'ssh: connect to host remote.invalid port 22: Connection closed\r\n' }, expected: 'ssh_connection_failed' },
    // The program ended as if fine, yet the image is short: it is not passed on.
    { parts: [frame(PNG)[0], PNG.subarray(0, 100)], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'image_interrupted' },
    { parts: [frame(PNG)[0], PNG], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'image_interrupted' },
    // The digest is not the digest of what arrived.
    { parts: [frame(PNG)[0], PNG, JSON.stringify({ ok: true, version: version(PNG.length), digest: 'sha256:' + '0'.repeat(64) }) + '\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'transfer_mismatch' },
    { parts: [frame(PNG)[0], PNG, JSON.stringify({ ok: true, version: 'other', digest: digest(PNG) }) + '\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'transfer_mismatch' },
    // A first line that is not a bounded header.
    { parts: ['not json\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'remote_protocol_error' },
    { parts: [JSON.stringify({ ok: true, size: '4', version: 'v' }) + '\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'remote_protocol_error' },
    { parts: [JSON.stringify({ ok: true, size: OUTPUT_IMAGE_LIMIT + 1, version: 'v' }) + '\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'remote_protocol_error' },
    { parts: [JSON.stringify({ ok: true, size: -1, version: 'v' }) + '\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'remote_protocol_error' },
    { parts: [JSON.stringify({ ok: true, size: 4 }) + '\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'remote_protocol_error' },
    // Nothing was asked about a version, so a program that says "unchanged" is not making sense.
    { parts: [JSON.stringify({ ok: true, unchanged: true }) + '\n'], end: { ok: true, exitCode: 0, stderr: '' }, expected: 'remote_protocol_error' },
  ];
  for (const { parts, end, expected } of cases) {
    const stream = answer(parts, { step: parts.some(part => Buffer.isBuffer(part) && part.length > 1024) ? Infinity : 5, end });
    const f = await fixture(t, { open: async () => stream });
    await assert.rejects(f.output.read(baseArgs()), code(expected));
    assert.equal(stream.cancelled(), true, 'the connection is closed whatever the answer'); assert.equal(f.calls.ssh, 0);
  }
});

test('with a cache, one image read by many requests at once costs one connection; what was read is asked about, not read again, past its age', async t => {
  let clock = 1000; const cache = createImageCache({ now: () => clock, maxAgeMs: 1000 });
  const f = await fixture(t, { cache });
  const path = join(f.base, 'shot.png'); await writeFile(path, PNG);
  const record = async args => ({ session: { id: 'acp' }, state: { sessionId: 'remote-session' }, resolved: { ...f.resolved, canonicalRemotePath: f.base } });
  f.options.record = record;
  const service = createOutputImages({ ...f.options, record });
  const args = { ...baseArgs(), href: 'shot.png' };
  const reads = await Promise.all([service.read(args), service.read(args), service.read(args)]);
  assert.ok(reads[0] === reads[1] && reads[1] === reads[2], 'one Buffer for all'); assert.equal(f.calls.ssh, 1);
  assert.deepEqual(cache.metrics(), { hits: 0, misses: 3, loads: 1, joined: 2, unchanged: 0, failures: 0, aborted: 0, evicted: 0, tooLarge: 0, invalidations: 0, entries: 1, bytes: PNG.length, inflight: 0 });
  assert.strictEqual(await service.read(args), reads[0]); assert.equal(f.calls.ssh, 1, 'fresh: no connection'); assert.equal(cache.metrics().hits, 1);
  clock += 1001; assert.strictEqual(await service.read(args), reads[0]);
  assert.equal(f.calls.ssh, 2, 'stale: one connection to ask about the file'); assert.match(f.commands[1], /'52428800' '\d+:\d+'$/, 'asked about the version read before');
  assert.equal(cache.metrics().unchanged, 1); assert.equal(cache.metrics().entries, 1); assert.equal(cache.metrics().bytes, PNG.length);
  // The file changed: it is read again, whole, and what was kept is replaced.
  clock += 1001; const changed = Buffer.concat([PNG, Buffer.from([1])]); await writeFile(path, changed);
  const next = await service.read(args);
  assert.notStrictEqual(next, reads[0]); assert.equal(next.data.length, changed.length); assert.equal(f.calls.ssh, 3); assert.equal(cache.metrics().bytes, changed.length);
  // Nothing kept is served past a change of binding: the key holds the binding, and a mismatch found after a read forgets what was read under it.
  clock += 1001; let after = 0;
  f.options.record = async () => ({ session: { id: 'acp' }, state: { sessionId: 'remote-session' }, resolved: { ...f.resolved, canonicalRemotePath: f.base, binding: { id: 'acp', profileId: 'profile-1' } } });
  const changing = createOutputImages({ ...f.options, record: async args => after++ ? { session: { id: 'acp' }, state: { sessionId: 'remote-session' }, resolved: { ...f.resolved, canonicalRemotePath: f.base, binding: { id: 'other' } } } : f.options.record(args) });
  await assert.rejects(changing.read(args), code('binding_mismatch')); assert.equal(cache.metrics().entries, 0, 'the binding changed while reading: what was read under it is forgotten');
  const rehashed = await service.read(args); assert.equal(rehashed.data.length, changed.length); assert.equal(cache.metrics().entries, 1); assert.equal(f.calls.ssh, 5, 'read again: what was read under the old binding was forgotten');
  let recorded = 0;
  const gone = createOutputImages({ ...f.options, record: async args => recorded++ ? { session: { id: 'acp' }, state: { sessionId: 'recreated' }, resolved: { ...f.resolved, canonicalRemotePath: f.base } } : f.options.record(args) });
  await assert.rejects(gone.read(args), code('source_session_mismatch')); assert.equal(cache.metrics().entries, 0, 'the source Session changed while reading: its images are forgotten');
  assert.equal(cache.metrics().invalidations, 2); assert.equal(f.calls.ssh, 5, 'what was read again was still fresh; it is the mismatch after it that forgets it');
});

test('access revoked while an image was read forgets that Session\'s images; nothing of an unauthorized request reaches the cache', async t => {
  let clock = 0; const cache = createImageCache({ now: () => clock });
  const f = await fixture(t, { cache });
  const path = join(f.base, 'shot.png'); await writeFile(path, PNG);
  const record = async () => ({ session: { id: 'acp' }, state: { sessionId: 'remote-session' }, resolved: { ...f.resolved, canonicalRemotePath: f.base } });
  const output = createOutputImages({ ...f.options, record }), tools = createToolImages({ ...f.options, record, runtime: f.toolRuntime });
  const args = { ...baseArgs(), href: 'shot.png' }; let allowed = true;
  const authorize = () => () => allowed;
  const request = url => Object.assign(new EventEmitter(), { method: 'GET', url });
  const response = () => ({ headersSent: false, writeHead(status) { this.status = status; this.headersSent = true; }, end(body) { this.body = body; } });
  const outputUrl = '/remote-ssh/v3/output-image?' + new URLSearchParams(args), toolArgs = { ...args, seq: 5, toolCallId: 'call-1' }, toolUrl = '/remote-ssh/v3/tool-image?' + new URLSearchParams(toolArgs);
  let res = response(); await outputImageHandler({ authorize, images: output })(request(outputUrl), res); assert.equal(res.status, 200); assert.equal(cache.metrics().entries, 1);
  allowed = false; res = response(); await outputImageHandler({ authorize, images: output })(request(outputUrl), res);
  assert.equal(res.status, 403); assert.equal(JSON.parse(res.body).error.code, 'remote_access_denied'); assert.equal(cache.metrics().entries, 0, 'forgotten as soon as access is gone');
  allowed = true; clock += 1; res = response(); await outputImageHandler({ authorize, images: output })(request(outputUrl), res); assert.equal(cache.metrics().entries, 1, 'and read again when it is granted');
  allowed = false; res = response(); await toolImageHandler({ authorize, images: tools })(request(toolUrl), res); assert.equal(res.status, 403); assert.equal(cache.metrics().entries, 0);
  assert.equal(f.calls.ssh, 3, 'each image read once: the second output image was forgotten before it was asked for again');
  // A service without the cache has nothing to forget, and the refusal is the same.
  const bare = createOutputImages({ ...f.options, cache: null, record });
  res = response(); await outputImageHandler({ authorize, images: bare })(request(outputUrl), res); assert.equal(res.status, 403); assert.equal(cache.metrics().entries, 0);
  assert.equal(f.calls.ssh, 4);
});

test('an optional acquire is asked before the connection and released after it, and its refusal starts nothing', async t => {
  const log = [];
  const permits = { grant: () => ({ release: () => log.push('released') }), refuse: async () => { throw Object.assign(new Error('queued behind a broken host'), { code: 'scheduler_refused' }); } };
  const f = await fixture(t, { acquire: async (profile, { signal }) => { log.push(['acquire', profile.id, signal instanceof AbortSignal, signal?.aborted]); return permits.grant(); } });
  const path = join(f.base, 'shot.png'); await writeFile(path, PNG);
  const record = async () => ({ session: { id: 'acp' }, state: { sessionId: 'remote-session' }, resolved: { ...f.resolved, canonicalRemotePath: f.base } });
  const service = createOutputImages({ ...f.options, record });
  const asked = ['acquire', 'profile-1', true, false];
  await service.read(baseArgs(), new AbortController().signal); assert.deepEqual(log, [asked, 'released']); assert.equal(f.calls.ssh, 1);
  log.length = 0; await rm(join(f.base, 'shot.png'));
  await assert.rejects(service.read(baseArgs(), new AbortController().signal), code('image_io_error'));
  assert.deepEqual(log, [asked, 'released'], 'released after a refusal too');
  f.options.acquire = permits.refuse; const refused = createOutputImages({ ...f.options, record }); const before = f.calls.ssh;
  await assert.rejects(refused.read(baseArgs(), new AbortController().signal), code('scheduler_refused')); assert.equal(f.calls.ssh, before, 'no connection without a permit');
  // A permit given as a plain function is called to be released.
  log.length = 0; await writeFile(join(f.base, 'shot.png'), PNG); f.options.acquire = async () => () => log.push('released');
  await createOutputImages({ ...f.options, record }).read(baseArgs(), new AbortController().signal); assert.deepEqual(log, ['released']);
});
