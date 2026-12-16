import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore } from '../lib/acp-store.js';
import { FLUSH_BUDGET, planFlushBatch, recordPath, saveRecordSync, splittableAdmissions, v4Root } from '../lib/metadata-store.js';

// What one frame costs under the two layouts, in bytes and files only. The records are synthetic and shaped like the
// production snapshot (commands and config are most of the bytes, a few command blobs shared by many Sessions, a
// median near 50 KB); nothing in them comes from a real Session.
const SESSIONS = 500;
const json = value => JSON.stringify(value);
const bytes = value => Buffer.byteLength(json(value));

function sharedParts() {
  const commandBlobs = Array.from({ length: 40 }, (_, index) => 'synthetic-command-' + index + '\n' + 'lorem ipsum dolor sit amet consectetur '.repeat(95));
  const optionText = Array.from({ length: 30 }, (_, index) => ({ id: 'option-' + index, label: ('Generated option label ' + index + ' ').repeat(8), description: 'A generated description of what this option selects. '.repeat(12) }));
  const promptText = Array.from({ length: 12 }, (_, index) => ('Synthetic prompt ' + index + ': rewrite the following generated paragraph. ').repeat(6));
  return { commandBlobs, optionText, promptText };
}

// Keys in the order recordOf (lib/acp.js) writes them.
function syntheticRecord(index, shared) {
  const generation = 'generation-' + index;
  const commands = Array.from({ length: 5 }, (_, position) => {
    const blob = shared.commandBlobs[(index * 7 + position * 13) % shared.commandBlobs.length];
    return { id: 'command-' + index + '-' + position, name: 'synthetic-' + position, source: 'user', prompt: blob, description: 'Generated command ' + position + ' for Session ' + index };
  });
  const requests = Array.from({ length: 40 }, (_, position) => {
    const kind = position % 5 === 0 ? 'queue' : 'prompt';
    return { requestId: 'request-' + index + '-' + position, kind, turnId: generation + ':' + position + ':turn', status: position % 4 === 0 ? 'pending' : 'completed',
      ...(kind === 'queue' ? { fingerprint: 'f'.repeat(64), receipt: { accepted: true, outcome: 'queued', delivery: 'queued' } } : {}),
      ...(position % 4 === 0 ? {} : { result: { turnId: generation + ':' + position + ':turn', stopReason: 'end_turn', response: null } }) };
  });
  const nativeAdmissions = Array.from({ length: 6 }, (_, position) => ({ requestId: 'request-' + index + '-' + position,
    content: [{ type: 'text', text: shared.promptText[position % shared.promptText.length] }, { type: 'image', attachment: { kind: 'remote_file', path: '/synthetic/' + index + '/' + position + '.png', size: 1000 + position, digest: 'd'.repeat(64) } }],
    fingerprint: 'a'.repeat(63) + position }));
  return {
    id: 'acp_synthetic_' + index, profileId: 'synthetic-profile', workspaceId: 'workspace-' + (index % 7), recordVersion: 3, agent: 'claude', cwd: '/synthetic/' + (index % 7),
    remotePath: '/synthetic/' + (index % 7), agentPath: '', remoteRuntimeDir: '/tmp/synthetic-runtime', configuredRemotePath: '/synthetic/' + (index % 7),
    sessionId: 'agent-session-' + index, dshSessionId: index % 3 === 0 ? '' : 'dsh-session-' + index, permission: 'default', requestedPermission: 'default', permissionStatus: { requested: 'default', supported: false, applied: false },
    config: { mode: 'default', model: 'synthetic-model-' + (index % 5), options: shared.optionText }, commands, capabilities: { steering: { supported: true, priorities: ['now', 'later'] } },
    title: 'Synthetic Session ' + index, titleStatus: { outcome: 'set' }, forkOrigin: null, forkOperation: null, side: null,
    generation, eventSeq: 200 + index % 50,
    remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'owner-' + index, token: String(index).padStart(4, '0').repeat(16), epoch: 'epoch-' + index,
      binding: { profileId: 'synthetic-profile', host: 'synthetic-host', user: 'synthetic-user', port: 22, proxyJump: '', workspaceId: 'workspace-' + (index % 7), dshSessionId: index % 3 === 0 ? '' : 'dsh-session-' + index, agent: 'claude', cwd: '/synthetic/' + (index % 7), remotePath: '/synthetic/' + (index % 7), configuredRemotePath: '/synthetic/' + (index % 7), remoteRuntimeDir: '/tmp/synthetic-runtime', agentPath: '', generation },
      nodePath: '/usr/local/bin/node', lastRemoteSeq: 200 + index % 50, taskStatus: 'ready', busy: false, pendingTurns: 0 },
    queuedMessages: [], nativeAdmissions, requests,
    createdAt: 1700000000000 + index, updatedAt: 1700000001000 + index,
  };
}

// One state frame: the cursor and the time moved, nothing that matters to the store did.
function frameOf(record) {
  return { ...record, eventSeq: record.eventSeq + 1, updatedAt: record.updatedAt + 25, remoteExecution: { ...record.remoteExecution, lastRemoteSeq: record.eventSeq + 1 } };
}

function fileContents(root) {
  const out = new Map();
  for (const name of readdirSync(join(root, 'records'))) out.set(join(root, 'records', name), readFileSync(join(root, 'records', name)));
  return out;
}

test('one Session\'s frame writes that Session\'s record and nothing else', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-metadata-amplification-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = v4Root(join(dir, 'sessions.json'));
  const shared = sharedParts();
  const records = Array.from({ length: SESSIONS }, (_, index) => syntheticRecord(index, shared));
  const sizes = records.map(record => bytes(splittableAdmissions(record).record)).sort((a, b) => a - b);
  const median = sizes[sizes.length >> 1];
  t.diagnostic(`synthetic records: median ${median} B, smallest ${sizes[0]} B, largest ${sizes.at(-1)} B`);
  assert.ok(median > 30 * 1024 && median < 80 * 1024, 'the synthetic median should sit near the production 42 KB');

  for (const record of records) saveRecordSync(root, record, { durable: false });
  const before = fileContents(root);
  assert.equal(before.size, SESSIONS);

  const target = records[SESSIONS >> 1], frame = frameOf(target);
  const { bytes: written } = saveRecordSync(root, frame, { durable: false });
  const recordBytes = bytes(splittableAdmissions(frame).record);
  assert.equal(written, recordBytes);
  assert.ok(Math.abs(written - median) < 1024, `one frame should cost about one record (${written} B vs median ${median} B)`);
  assert.ok(written < 150 * 1024);
  const changed = [...fileContents(root)].filter(([path, content]) => !before.get(path).equals(content)).map(([path]) => path);
  assert.deepEqual(changed, [recordPath(root, target.id)]);
});

test('500 Sessions, one frame each: bytes grow with the changed records and a tick writes at most the budget', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-metadata-amplification-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = v4Root(join(dir, 'sessions.json'));
  const shared = sharedParts();
  const records = Array.from({ length: SESSIONS }, (_, index) => syntheticRecord(index, shared));
  const frames = new Map(records.map(record => [record.id, frameOf(record)]));
  let pending = [...frames.keys()], ticks = 0, files = 0, total = 0;
  while (pending.length) {
    const plan = planFlushBatch(pending, { budget: FLUSH_BUDGET, now: ticks * 1000 });
    assert.ok(plan.write.length <= FLUSH_BUDGET && plan.write.length > 0, 'a tick writes between one and the budget');
    assert.deepEqual([...plan.write, ...plan.deferred], pending);
    for (const id of plan.write) { total += saveRecordSync(root, frames.get(id), { durable: false }).bytes; files++; }
    pending = plan.deferred;
    ticks++;
  }
  assert.equal(files, SESSIONS);
  assert.equal(ticks, Math.ceil(SESSIONS / FLUSH_BUDGET));
  const sum = [...frames.values()].reduce((total, frame) => total + bytes(splittableAdmissions(frame).record), 0);
  assert.equal(total, sum);
  t.diagnostic(`500 frames: ${files} files over ${ticks} ticks (${FLUSH_BUDGET} per tick at most), ${(total / 1e6).toFixed(2)} MB`);
});

test('the v3 snapshot rewrote every Session for each frame: far more than 50 times the bytes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-metadata-amplification-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shared = sharedParts();
  const records = Array.from({ length: SESSIONS }, (_, index) => syntheticRecord(index, shared));
  // What the v3 store wrote for every frame (lib/acp-store.js save() before the split): the whole snapshot, pretty-printed.
  const storePath = join(dir, 'sessions.json');
  writeFileSync(storePath, JSON.stringify({ schema: 'dsh-remote-acp/v3', version: 3, sessions: records, forkOperations: [] }, null, 2));
  const snapshotBytes = statSync(storePath).size;
  // A Host that starts on it migrates it once, losslessly, and keeps the file beside the new directory.
  const store = new AcpStore({ storePath, syncFile: () => {} });
  assert.deepEqual(store.list().map(record => json(record)), records.map(record => json(record)));
  assert.equal(existsSync(storePath), false);
  assert.equal(existsSync(join(dir, '.backup-metadata-split-' + store.index.migratedAt, 'sessions.json')), true);
  const oneRecord = bytes(splittableAdmissions(frameOf(records[SESSIONS >> 1])).record);
  const perFrame = snapshotBytes / oneRecord;
  t.diagnostic(`v3 save() per frame ${(snapshotBytes / 1e6).toFixed(2)} MB vs one record ${(oneRecord / 1e3).toFixed(1)} kB: ${perFrame.toFixed(0)}x; 500 frames ${(SESSIONS * snapshotBytes / 1e9).toFixed(2)} GB vs ${(SESSIONS * oneRecord / 1e6).toFixed(1)} MB`);
  assert.ok(perFrame > 50, `expected more than 50x, measured ${perFrame.toFixed(1)}x`);
});
