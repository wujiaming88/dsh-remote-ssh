import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createResumeHandler } from '../lib/wake-tracing.js';
import { createAcpRuntime } from '../lib/acp.js';
import { createDurableSession, DURABLE_PROTOCOL } from '../lib/durable-session.js';
import { createDurableLink } from '../lib/durable-link.js';

const prefix = '[remote-wake] ';
const phases = lines => lines.map(line => JSON.parse(line.slice(prefix.length)).phase);
const identity = { id: randomUUID(), token: 'sensitive-owner-token', binding: { generation: 'g' } };
const profile = { id: 'fixture', host: 'example.invalid', user: 'tester', port: 22, authMethod: 'key' };

test('an absent or malformed UUID never enables tracing or affects the resume response', async () => {
  const logged = [], handle = createResumeHandler(async (args, options) => { assert.equal(options, undefined); return { state: args.id }; },
    { info: line => logged.push(line) }, line => logged.push(line));
  for (const wakeTraceId of [undefined, false, {}, '', 'x'.repeat(4000), randomUUID() + '\n', '00000000-0000-0000-0000-000000000000']) {
    assert.deepEqual(await handle({ id: 'same-state', wakeTraceId }), { ok: true, session: 'same-state' });
  }
  assert.deepEqual(logged, []);
});

test('the two sinks are independent; a thrown resume failure keeps its identity, never its text in logs', async () => {
  const logs = [], failure = new Error('private-error-message'), wakeTraceId = randomUUID();
  let late;
  const handle = createResumeHandler(async (_args, { observe }) => { late = observe; observe('private-input'); observe('record-ready'); throw failure; },
    { info() { throw Error('sink unavailable'); } }, line => logs.push(line));
  await assert.rejects(handle({ wakeTraceId }), e => e === failure);
  late('attached');
  assert.deepEqual(phases(logs), ['received', 'record-ready', 'failed']);
  assert.ok(logs.every(line => line.startsWith(prefix) && !line.includes('private') && Buffer.byteLength(line) < 2048));
  const entries = logs.map(line => JSON.parse(line.slice(prefix.length)));
  for (const [index, entry] of entries.entries()) {
    assert.deepEqual(Object.keys(entry).sort(), ['at', 'deltaMs', 'elapsedMs', 'phase', 'side', 'wakeTraceId']);
    assert.equal(entry.wakeTraceId, wakeTraceId); assert.equal(entry.side, 'host'); assert.ok(Number.isFinite(Date.parse(entry.at)));
    assert.ok(entry.deltaMs >= 0 && entry.elapsedMs >= (entries[index - 1]?.elapsedMs ?? 0));
  }
  const working = createResumeHandler(async () => ({ state: 'ready' }), { info: line => logs.push(line) }, () => { throw Error('no disk'); });
  assert.deepEqual(await working({ wakeTraceId }), { ok: true, session: 'ready' });
  assert.deepEqual(phases(logs.slice(-2)), ['received', 'completed']);
});

function childProcessFixture() {
  const child = new EventEmitter();
  for (const name of ['stdin','stdout','stderr']) child[name] = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit('close', null, 'SIGTERM')); };
  return child;
}

test('a real runtime wake observes only its own spawn, marker and accepted attached frame; its concurrent reuser sees none', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wake-trace-'));
  const wire = [], firstId = randomUUID(), secondId = randomUUID(), logs = [], files = [];
  let child;
  const runtime = createAcpRuntime({ storePath: join(dir, 'sessions.json'), createSession: createDurableSession, getProfile: () => profile,
    spawn() {
      child = childProcessFixture(); let bootstrap;
      child.stdin.on('data', chunk => {
        for (const line of String(chunk).trim().split('\n')) {
          const frame = JSON.parse(line); wire.push(frame);
          if (frame.type === 'bootstrap') bootstrap = frame;
          if (frame.type === 'attach') queueMicrotask(() => {
            child.emit('spawn'); child.stderr.write('noise\n[dsh-acp-'); child.stderr.write('launcher] /private/node\n');
            child.stdout.write(JSON.stringify({ type: 'attached', id: frame.id, binding: bootstrap.identity.binding, epoch: 'new-epoch', headSeq: 0, fence: 1, state: { status: 'ready' } }) + '\n');
          });
        }
      });
      return child;
    },
    workerSource: 'fake worker; no network or real process',
  });
  t.after(async () => { await runtime.shutdown(); await rm(dir, { recursive: true, force: true }); });
  const id = 'private-session';
  runtime.store.upsert({ id, recordVersion: 3, profileId: 'fixture', workspaceId: '', agent: 'claude', cwd: dir, remotePath: '/private', configuredRemotePath: '/private',
    remoteRuntimeDir: '/runtime', agentPath: '', sessionId: 'private-agent-id', dshSessionId: 'private-dsh-id', permission: 'plan', requestedPermission: 'plan', generation: 'g',
    eventSeq: 0, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [], remoteExecution: { ...identity, protocol: DURABLE_PROTOCOL, epoch: 'old-epoch', sleeping: true, sleepingEpoch: 'old-epoch', sleepHeadSeq: 0 } });
  const handle = createResumeHandler(async ({ id }, { observe }) => ({ state: (await runtime.resume(id, {}, observe)).state() }),
    { info: line => logs.push(line) }, line => files.push(line));
  const results = await Promise.all([handle({ id, wakeTraceId: firstId }), handle({ id, wakeTraceId: secondId })]);
  assert.ok(results.every(r => r.ok && r.session.status === 'ready'));
  assert.deepEqual(phases(logs.filter(l => l.includes(firstId))), ['received', 'ssh-spawn', 'launcher', 'attached', 'completed']);
  assert.deepEqual(phases(logs.filter(l => l.includes(secondId))), ['received', 'completed']);
  assert.deepEqual(logs, files); assert.ok(logs.every(line => !line.includes('private') && !line.includes('sensitive') && !line.includes(profile.host)));
  assert.equal(wire[0].wake.epoch, 'old-epoch'); assert.equal(wire[0].sessionOptions.resumeSessionId, 'private-agent-id');
  for (const secret of ['wakeTraceId', firstId, secondId]) assert.ok(!JSON.stringify(wire).includes(secret));
});

test('absent signals are not synthesized: a rejected attached frame and synchronous spawn failure produce no milestone', async t => {
  const child = childProcessFixture(), seen = [];
  const base = { identity, launchSpec: { command: 'fake', args: [], bootstrap: {} } };
  for (const [spawn, code] of [[() => child, 'remote_binding_mismatch'], [() => { throw Object.assign(Error('private'), { code: 'ENOENT' }); }, 'ENOENT']]) {
    const link = createDurableLink({ ...base, spawn }); t.after(() => link.close());
    const started = link.start(phase => seen.push(phase));
    if (code === 'remote_binding_mismatch') child.stdout.write(JSON.stringify({ type: 'attached', id: 'other' }) + '\n');
    await assert.rejects(started, { code });
  }
  assert.deepEqual(seen, []);
});
