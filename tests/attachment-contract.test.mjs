import test from 'node:test';
import { realHostTest } from './helpers/real-host-lock.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, realpath, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { createFiles } from '../lib/files.js';
import { IMAGE_ATTACHMENT_LIMIT, BATCH_ATTACHMENT_LIMIT, isCanonicalBase64 } from '../lib/file-attachments.js';
import { createSshExecutor, error, quote } from '../lib/ssh.js';
import { normalizeAttachments } from '../lib/workspace-backend.js';
import { AcpSession } from '../lib/acp.js';
import { createImageCache } from '../lib/image-cache.js';
import { createOutputImages } from '../lib/output-images.js';
import { createScheduler } from '../lib/scheduler.js';

// One contract for every image sent to an Agent, inline or named by its path in the workspace, from the file on the
// remote host to the prompt: what is within the limit goes whole, what is beyond it is refused before a byte of it
// is read, and the refusal is the same one either way.
const MiB = 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = size => Buffer.concat([PNG_MAGIC, Buffer.alloc(size - PNG_MAGIC.length, 66)]);
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const profile = { id: 'p', name: 'local fixture', host: 'never-connect.invalid', user: 'fixture', authMethod: 'key' };

test('canonical base64 validation is a linear scan with the old acceptance', () => {
  for (const valid of ['', 'AA==', 'AAA=', 'AAAA']) assert.equal(isCanonicalBase64(valid), true, valid);
  for (const invalid of ['A', 'AAA', 'AAAA=', 'AA=A', 'A===', '====', 'not-base64', 'AA==AA']) assert.equal(isCanonicalBase64(invalid), false, invalid);
});

// The Host's own preparePrompt (lib/index.js), run with a real Session file service and a real ACP Session: what the
// page asks for by path is read by the service, normalized as the Host normalizes it, admitted as the recorder admits
// it, and what the Agent is prompted with is what the ACP Session makes of it.
const source = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of Object.values(node)) { const found = find(child, predicate); if (found) return found; }
  return null;
}
const prepareNode = find(ast, value => value.type === 'FunctionDeclaration' && value.id?.name === 'preparePrompt');
assert.ok(prepareNode, 'the Host prepares a prompt through one function');
const hostPreparePrompt = new Function('record', 'files', 'normalizeAttachments', 'attachRecorder', 'recorder', 'error', 'BATCH_ATTACHMENT_LIMIT', 'randomUUID', 'sideChats', 'createHash',
  source.slice(prepareNode.start, prepareNode.end) + '\nreturn preparePrompt;');

/** A Session whose Agent takes images, the recorder's view of what was admitted, and the Host's preparePrompt over a local Python. */
async function fixture(t) {
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, 'dsh-attachment-contract-')));
  const remote = join(root, 'remote root'), mirror = join(root, 'mirror');
  await mkdir(remote); await mkdir(mirror);
  const commands = [];
  const ssh = createSshExecutor({ executable: 'local-only', spawnFn(executable, args) {
    assert.equal(executable, 'local-only'); commands.push(args.at(-1));
    return spawn('/bin/sh', ['-c', args.at(-1)], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: root, TMPDIR: root } });
  } });
  t.after(async () => { ssh.shutdown(); assert.ok(root.startsWith(parent + '/dsh-attachment-contract-')); await rm(root, { recursive: true, force: true }); });
  const binding = { remote: true, cwd: mirror, workspace: { id: 'w', profileId: 'p', remotePath: remote, mirrorPath: mirror } };
  const files = createFiles({ ssh, configuration: { profile: () => profile }, resolveSession: async () => binding });
  const session = new AcpSession({ id: 'test', agent: 'claude', profile, remotePath: '/unused' });
  session.capabilities = { agentCapabilities: { promptCapabilities: { embeddedContext: true, image: true } } };
  const admitted = [];
  const recorder = { prepare: async (_session, _text, options) => { admitted.push(options.attachments); return admitted.length; }, flush: async () => {} };
  const prepare = (attachments, text = 'look') => hostPreparePrompt(async () => ({ session, resolved: { sessionId: 'A' } }), files, normalizeAttachments, async () => {}, recorder, error, BATCH_ATTACHMENT_LIMIT, randomUUID, { isSide: () => false }, createHash)({ id: 'test', text, attachments });
  return { root, remote, mirror, commands, files, session, admitted, prepare };
}

test('a path image and an inline image meet one contract of 50 MiB: what is within it goes whole into the prompt, and what is beyond it is refused by its size before a byte is read', async t => {
  const f = await fixture(t); const limit = IMAGE_ATTACHMENT_LIMIT;
  assert.equal(limit, 50 * MiB, 'the limit of an image sent to an Agent, inline or by its path');
  // Exactly the limit, by its path: read whole and admitted whole, and what the Agent is prompted with is the whole image.
  await writeFile(join(f.remote, 'shot.png'), png(limit));
  const taken = await f.prepare([{ path: 'shot.png' }]);
  assert.equal(taken.attachments.length, 1); const image = taken.attachments[0];
  assert.equal(image.type, 'image'); assert.equal(image.mimeType, 'image/png'); assert.equal(image.name, 'shot.png');
  assert.deepEqual(Buffer.from(image.data, 'base64'), png(limit), 'the whole image, not a part of it');
  assert.strictEqual(f.admitted[0], taken.attachments, 'what the recorder admits is what was normalized, not a copy');
  const prompt = f.session.preparePrompt('look', { attachments: taken.attachments }).prompt;
  assert.deepEqual(prompt.map(block => block.type), ['text', 'image'], 'the image reaches the prompt as a block of its own');
  assert.deepEqual(Buffer.from(prompt[1].data, 'base64'), png(limit));
  // One byte beyond, by its path: too large by the size the remote side stated, before anything opened it — a file
  // nobody may read is still said to be too large, not unreadable — and nothing of it reaches the prompt.
  const tooLarge = join(f.remote, 'too-large.png'); await writeFile(tooLarge, png(limit + 1)); await chmod(tooLarge, 0o000);
  const before = f.commands.length;
  await assert.rejects(f.prepare([{ path: 'too-large.png' }]), { code: 'attachment_too_large', message: 'Image path attachments are limited to 50 MiB' });
  assert.equal(f.commands.length, before + 1, 'one bounded read, which stated the size and read nothing');
  assert.equal(f.admitted.length, 1, 'nothing beyond the limit reached the prompt');
  // One byte beyond, inline: the same refusal, at the gate every image passes as it enters a prompt.
  const inline = size => [{ type: 'image', mimeType: 'image/png', name: 'inline.png', data: png(size).toString('base64') }];
  assert.throws(() => normalizeAttachments(inline(limit + 1)), { code: 'attachment_too_large', message: 'Image attachments exceed 50 MiB' });
  assert.equal(normalizeAttachments(inline(limit))[0].type, 'image');
  // The limit is one for a whole message: two path images each within it do not fit together.
  await writeFile(join(f.remote, 'half-a.png'), png(Math.floor(limit / 2) + 1)); await writeFile(join(f.remote, 'half-b.png'), png(Math.floor(limit / 2) + 1));
  await assert.rejects(f.prepare([{ path: 'half-a.png' }, { path: 'half-b.png' }]), { code: 'attachment_too_large', message: 'Image attachments exceed 50 MiB' });
  assert.equal(f.admitted.length, 1);
  // What a file holds decides, not its name: a .png that is no image is refused at that same gate.
  await writeFile(join(f.remote, 'fake.png'), Buffer.from('not an image at all'));
  await assert.rejects(f.prepare([{ path: 'fake.png' }]), { code: 'bad_attachment', message: 'Image MIME does not match its content' });
  // A text file named by its path goes whole into the prompt as well, as an embedded resource, under its own limit.
  await writeFile(join(f.remote, 'notes.txt'), 'read this, Agent');
  const text = await f.prepare([{ path: 'notes.txt' }]);
  assert.equal(text.attachments[0].text, 'read this, Agent'); assert.equal(text.attachments[0].mimeType, 'text/plain'); assert.equal(text.attachments[0].name, 'notes.txt');
  const resource = f.session.preparePrompt('look', { attachments: text.attachments }).prompt[1];
  assert.equal(resource.type, 'resource'); assert.equal(resource.resource.text, 'read this, Agent');
});

// On a real host, named with DSH_REAL_HOST (one SSH profile as JSON): what no stand-in can show — that a file far past
// what a Buffer is held for is streamed over real SSH to the remote staging file and verified there by its digest, and
// that an image of the workspace comes back as its raw bytes, once, through a permit of the scheduler's bulk lane.
const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
if (target) realHostTest(test)(`on ${target.host}: a 5 MiB attachment is streamed and verified, and a workspace image is read as raw bytes`, { timeout: 240000 }, async t => {
  const real = { id: target.id || 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos', remoteRoot: target.remoteRoot || '~' };
  const scheduler = createScheduler(), ssh = createSshExecutor();
  let created = '';
  t.after(async () => {
    // Everything this made on the host is in one directory of its own, named here; nothing else is touched.
    if (/^\/.*dsh-attachment-contract\.[A-Za-z0-9]+$/.test(created)) await ssh.run(real, 'rm -rf -- ' + quote(created));
    ssh.shutdown(); scheduler.shutdown();
  });
  let opens = 0;
  const counted = { ...ssh, async open(...args) { opens++; return ssh.open(...args); } };
  const run = async command => { const result = await ssh.run(real, command, { timeoutMs: 60000 }); assert.equal(result.ok, true, result.stderr || result.error || ('exit ' + result.exitCode)); return result.stdout.trim(); };
  // The remote root may be ~ or under it, which the remote shell expands.
  const base = real.remoteRoot === '~' ? '"$HOME"' : real.remoteRoot.startsWith('~/') ? '"$HOME/' + real.remoteRoot.slice(2) + '"' : quote(real.remoteRoot.replace(/\/+$/, ''));
  created = await run('mktemp -d ' + base + '/dsh-attachment-contract.XXXXXX');
  assert.match(created, /^\/.*dsh-attachment-contract\.[A-Za-z0-9]+$/);
  const parent = await realpath(tmpdir()); const mirror = await realpath(await mkdtemp(join(parent, 'dsh-attachment-contract-')));
  t.after(() => rm(mirror, { recursive: true, force: true }));
  const binding = { remote: true, cwd: mirror, workspace: { id: 'w', profileId: real.id, remotePath: created, mirrorPath: mirror } };
  // Every bulk operation asks the scheduler for its turn, with the bytes it will move; none starts without a permit.
  const acquire = (host, { bytes, signal }) => scheduler.acquire(host, 'bulk', { bytes, signal });
  const files = createFiles({ ssh: counted, configuration: { profile: () => real }, resolveSession: async () => binding, acquire });

  // An attachment for a message, 5 MiB, as the request sends it: in chunks, none of it whole in the Host.
  const big = Buffer.alloc(5 * MiB, 65), request = { sessionId: 'A', uploadId: randomUUID(), name: 'big-report.bin' };
  const uploaded = await files.uploadAttachment(request, (async function* () { for (let at = 0; at < big.length; at += MiB) yield big.subarray(at, at + MiB); })(), { size: big.length });
  assert.equal(uploaded.attachment.size, big.length); assert.equal(uploaded.attachment.version, digest(big), 'the digest the remote host computed over its staging file is the digest of what was sent');
  const canonical = await run('realpath ' + quote(created));
  assert.ok(uploaded.attachment.remotePath.startsWith(canonical + '/.dsh-attachments/'), uploaded.attachment.remotePath + ' under ' + canonical);
  const reference = await files.referenceAttachment({ ...uploaded.attachment, sessionId: 'A' });
  assert.equal(reference.type, 'text'); assert.ok(reference.text.includes(uploaded.attachment.remotePath), 'named again by a reference the remote host verified by its digest');

  // An image of the workspace, 3 MiB, put there by the streaming upload and read back through the output-image channel.
  const image = png(3 * MiB);
  await files.upload({ sessionId: 'A', path: 'shot.png', size: image.length }, (async function* () { yield image.subarray(0, MiB); yield image.subarray(MiB); })());
  const cache = createImageCache();
  const args = { id: 'acp', dshSessionId: 'dsh', turnId: 'turn-1', generation: 'gen-1', fromSeq: 1, throughSeq: 1, sourceSessionId: 'remote-session', href: 'shot.png' };
  const record = async () => ({ session: { id: 'acp' }, state: { sessionId: 'remote-session' }, resolved: { ...binding, binding: { id: 'acp', profileId: real.id }, canonicalRemotePath: canonical } });
  const runtime = { events: async () => ({ events: [{ seq: 1, type: 'text', text: '![x](shot.png)', generation: 'gen-1', sessionId: 'remote-session', turnId: 'turn-1', append: true, messageId: 'm1' }], reset: false }) };
  const images = createOutputImages({ record, runtime, configuration: { profile: () => real }, ssh: counted, cache, acquire });
  const first = await images.read(args, new AbortController().signal);
  assert.deepEqual(first.data, image); assert.equal(first.mimeType, 'image/png'); assert.equal(first.name, 'shot.png');
  assert.equal(first.data.buffer.byteLength, image.length, 'one Buffer of exactly the image');
  const connections = opens;
  assert.strictEqual(await images.read(args, new AbortController().signal), first, 'asked for again while fresh: the same Buffer, no connection');
  assert.equal(opens, connections);
  assert.deepEqual(cache.metrics(), { hits: 1, misses: 1, loads: 1, joined: 0, unchanged: 0, failures: 0, aborted: 0, evicted: 0, tooLarge: 0, invalidations: 0, entries: 1, bytes: image.length, inflight: 0 });
  const bulk = scheduler.metrics().lanes.bulk;
  assert.ok(bulk.admitted >= 2, 'the upload and the image read each took a turn of the bulk lane: ' + JSON.stringify(bulk));
  assert.equal(bulk.rejected, 0); assert.equal(bulk.inflight, 0);

  // The contract on the real host too: a path image within the limit goes whole into the prompt.
  const small = png(MiB);
  await files.upload({ sessionId: 'A', path: 'small.png', size: small.length }, (async function* () { yield small; })());
  const session = new AcpSession({ id: 'test', agent: 'claude', profile: real, remotePath: created });
  session.capabilities = { agentCapabilities: { promptCapabilities: { embeddedContext: true, image: true } } };
  const admitted = [];
  const prepare = hostPreparePrompt(async () => ({ session, resolved: { sessionId: 'A' } }), files, normalizeAttachments, async () => {}, { prepare: async (_s, _t, options) => { admitted.push(options.attachments); } }, error, BATCH_ATTACHMENT_LIMIT, randomUUID, { isSide: () => false }, createHash);
  const taken = await prepare({ id: 'test', text: 'look', attachments: [{ path: 'small.png' }] });
  assert.deepEqual(Buffer.from(taken.attachments[0].data, 'base64'), small); assert.strictEqual(admitted[0], taken.attachments);
  assert.deepEqual(Buffer.from(session.preparePrompt('look', { attachments: taken.attachments }).prompt[1].data, 'base64'), small);
});
