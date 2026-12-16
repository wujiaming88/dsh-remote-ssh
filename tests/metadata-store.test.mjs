import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, fstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { AcpError } from '../lib/acp-core.js';
import { ACP_ADMISSIONS_SCHEMA, ACP_STORE_V4_SCHEMA, admissionsPath, classifyCommit, createMetadataMetrics, criticalView, decodeHex, evictableAdmission,
  forkOperationPath, indexPath, isTemporaryFile, loadRecordSync, mergeAdmissions, planFlushBatch, planMigration, readJsonSync, recordPath, saveRecordSync,
  splittableAdmissions, v4Root, writeAtomicSync, writeJsonSync } from '../lib/metadata-store.js';

// A stored record in the order recordOf (acp.js) writes its keys, so that byte-for-byte comparisons mean something.
function storedRecord(overrides = {}, admissions) {
  const execution = { protocol: 'dsh-acp-broker/1', id: 'owner-1', token: 't'.repeat(64),
    binding: { profileId: 'dev', host: 'host', user: 'user', port: 22, proxyJump: '', workspaceId: 'ws1', dshSessionId: 'dsh-1', agent: 'claude', cwd: '/w', remotePath: '/w', configuredRemotePath: '/w', remoteRuntimeDir: '/tmp/rt', agentPath: '', generation: 'g1' },
    epoch: 'e1', nodePath: '/usr/bin/node', lastRemoteSeq: 10, taskStatus: 'ready', busy: false, pendingTurns: 0 };
  return {
    id: 'acp_r1', profileId: 'dev', workspaceId: 'ws1', recordVersion: 3, agent: 'claude', cwd: '/w', remotePath: '/w', agentPath: '', remoteRuntimeDir: '/tmp/rt', configuredRemotePath: '/w',
    sessionId: 'agent-session-1', dshSessionId: 'dsh-1', permission: 'default', requestedPermission: 'default', permissionStatus: { requested: 'default', supported: false, applied: false },
    config: { mode: 'default' }, commands: [], capabilities: null, title: null, titleStatus: { outcome: 'unchanged' }, forkOrigin: null, forkOperation: null, side: null,
    generation: 'g1', eventSeq: 10, remoteExecution: execution, queuedMessages: [],
    ...(admissions === undefined ? {} : { nativeAdmissions: admissions }),
    requests: [{ requestId: 'req-1', kind: 'prompt', turnId: 'g1:1:a', status: 'completed', result: { stopReason: 'end_turn', response: null } }, { requestId: 'req-2', kind: 'prompt', turnId: 'g1:2:b', status: 'pending' }],
    createdAt: 1700000000000, updatedAt: 1700000001000, ...overrides,
  };
}

function temporaryDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-metadata-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const json = value => JSON.stringify(value);

test('classifyCommit: a change the next attach rebuilds is derived; anything else is critical', () => {
  const prev = storedRecord();
  const derived = [
    { remoteExecution: { ...prev.remoteExecution, lastRemoteSeq: 11 } },
    { remoteExecution: { ...prev.remoteExecution, busy: true } },
    { remoteExecution: { ...prev.remoteExecution, pendingTurns: 2 } },
    { remoteExecution: { ...prev.remoteExecution, taskStatus: 'prompting' } },
    { eventSeq: 11, updatedAt: 1700000002000 },
    { status: 'prompting', title: 'A title', titleStatus: { outcome: 'set' }, lastError: 'boom', lastErrorCode: 'x' },
    { config: { mode: 'plan' }, commands: [{ name: 'x' }], capabilities: { steering: { supported: true } }, permissionStatus: { applied: true } },
    { queuedMessages: [{ text: 'queued' }], activeTurn: { id: 'g1:3:c' } },
  ];
  for (const change of derived) assert.equal(classifyCommit(prev, { ...prev, ...change }), 'derived', json(Object.keys(change)));

  const critical = [
    { requests: [...prev.requests, { requestId: 'req-3', kind: 'prompt', turnId: 'g1:3:c', status: 'pending' }] },
    { requests: [prev.requests[0], { ...prev.requests[1], status: 'completed' }] },
    { requests: [prev.requests[0]] },
    { requests: [] },
    { remoteExecution: { ...prev.remoteExecution, persistenceError: 'disk_full', outcome: 'unknown' } },
    { remoteExecution: { ...prev.remoteExecution, outcome: 'unknown' } },
    { remoteExecution: { ...prev.remoteExecution, taskStatus: 'closed' } },
    { remoteExecution: { ...prev.remoteExecution, taskStatus: 'error' } },
    { remoteExecution: { ...prev.remoteExecution, epoch: 'e2' } },
    { remoteExecution: { ...prev.remoteExecution, token: 'x'.repeat(64) } },
    { remoteExecution: { ...prev.remoteExecution, nodePath: '/opt/node' } },
    { remoteExecution: { ...prev.remoteExecution, binding: { ...prev.remoteExecution.binding, cwd: '/other' } } },
    { remoteExecution: null },
    { closedAt: 1700000003000 }, { closedAt: 0 }, { detachedReason: 'shutdown' }, { side: { sourceDshSessionId: 'dsh-1' } },
    { dshSessionId: 'dsh-2' }, { generation: 'g2' }, { sessionId: 'agent-session-2' },
  ];
  for (const change of critical) assert.equal(classifyCommit(prev, { ...prev, ...change }), 'critical', json(Object.keys(change)));
  assert.equal(classifyCommit(null, prev), 'critical');
  assert.equal(classifyCommit(prev, null), 'critical');
  // The same content in another key order is the same content.
  const reordered = { ...prev, remoteExecution: { taskStatus: 'ready', busy: false, lastRemoteSeq: 10, pendingTurns: 0, nodePath: '/usr/bin/node', epoch: 'e1', binding: prev.remoteExecution.binding, token: 't'.repeat(64), id: 'owner-1', protocol: 'dsh-acp-broker/1' },
    requests: [{ status: 'completed', turnId: 'g1:1:a', kind: 'prompt', requestId: 'req-1', result: { response: null, stopReason: 'end_turn' } }, prev.requests[1]] };
  assert.equal(classifyCommit(prev, reordered), 'derived');
});

test('criticalView: the critical projection of a record, and of none', () => {
  const prev = storedRecord({ closedAt: 0, side: { sourceDshSessionId: 'dsh-1' }, remoteExecution: { ...storedRecord().remoteExecution, taskStatus: 'error' } });
  assert.deepEqual(criticalView(prev), {
    requests: prev.requests, remoteExecution: { binding: prev.remoteExecution.binding, epoch: 'e1', id: 'owner-1', nodePath: '/usr/bin/node', protocol: 'dsh-acp-broker/1', token: 't'.repeat(64) },
    taskStatus: 'error', closedAt: 0, detachedReason: null, side: { sourceDshSessionId: 'dsh-1' }, dshSessionId: 'dsh-1', generation: 'g1', sessionId: 'agent-session-1',
  });
  assert.equal('busy' in criticalView(prev).remoteExecution, false);
  assert.equal(criticalView(storedRecord()).taskStatus, null);
  assert.deepEqual(criticalView(null), { requests: null, remoteExecution: null, taskStatus: null, closedAt: null, detachedReason: null, side: null, dshSessionId: '', generation: null, sessionId: '' });
  assert.deepEqual(criticalView({ requests: 'x', remoteExecution: 'x' }), { requests: null, remoteExecution: null, taskStatus: null, closedAt: null, detachedReason: null, side: null, dshSessionId: '', generation: null, sessionId: '' });
});

test('writeAtomicSync replaces a file whole and privately, flushing file and directory only when durable', t => {
  const dir = temporaryDirectory(t), path = join(dir, 'nested', 'file.json');
  const synced = [];
  const syncFile = fd => { synced.push(fstatSync(fd).isFile() ? 'file' : 'directory'); };
  assert.equal(writeAtomicSync(path, '{"a":1}', { syncFile }), 7);
  assert.deepEqual(synced, ['file', 'directory']);
  assert.equal(readFileSync(path, 'utf8'), '{"a":1}');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(dirname(path)), ['file.json']);

  synced.length = 0;
  assert.equal(writeAtomicSync(path, Buffer.from('[1,2]'), { durable: false, syncFile }), 5);
  assert.deepEqual(synced, []);
  assert.equal(readFileSync(path, 'utf8'), '[1,2]');
  assert.equal(writeAtomicSync(path, new Uint8Array([1, 2, 3])), 3);
  assert.deepEqual([...readFileSync(path)], [1, 2, 3]);
  // DSH_ACP_METADATA_FSYNC=0: the same write with nothing flushed.
  assert.equal(writeAtomicSync(path, 'x', { syncFile: () => {} }), 1);
  assert.throws(() => writeAtomicSync(path, 42), TypeError);
  assert.throws(() => writeAtomicSync(path, 'x', { syncFile: null }), TypeError);
});

test('writeAtomicSync failures leave the previous file and no temporary behind', t => {
  const dir = temporaryDirectory(t), path = join(dir, 'file.json');
  writeAtomicSync(path, 'old');
  assert.throws(() => writeAtomicSync(path, 'new', { syncFile: () => { throw new Error('flush failed'); } }), /flush failed/);
  assert.equal(readFileSync(path, 'utf8'), 'old');
  assert.deepEqual(readdirSync(dir), ['file.json']);
  // A flush that fails after doing its own damage: the cleanup's own failures never replace the original error.
  const sabotaging = fd => { closeSync(fd); for (const name of readdirSync(dir)) if (isTemporaryFile(name)) unlinkSync(join(dir, name)); throw new Error('flush failed twice'); };
  assert.throws(() => writeAtomicSync(path, 'newer', { syncFile: sabotaging }), /flush failed twice/);
  assert.equal(readFileSync(path, 'utf8'), 'old');
  assert.deepEqual(readdirSync(dir), ['file.json']);
  // The name is taken by a directory: the rename fails after the temporary was written.
  mkdirSync(join(dir, 'occupied'));
  writeFileSync(join(dir, 'occupied', 'keep'), '');
  assert.throws(() => writeAtomicSync(join(dir, 'occupied'), 'new', { durable: false }), error => error.code === 'EISDIR');
  assert.deepEqual(readdirSync(dir).sort(), ['file.json', 'occupied']);
  assert.deepEqual(readdirSync(join(dir, 'occupied')), ['keep']);
});

test('evictableAdmission: E1 and E2 truth table, with the counterexamples that must keep their content', () => {
  const mirrors = new Set(['base:g1:1:a', 'base:g1:9:z', 'steer:g1:1:a:req-s']);
  // A recorder that answers by kind: the base prompt of a turn, or this steer's own message.
  const recordedTurnIds = (turnId, requestId, kind) => kind === 'steer' ? mirrors.has(`steer:${turnId}:${requestId}`) : mirrors.has(`base:${turnId}`);
  const prompt = { requestId: 'req-1', kind: 'prompt', turnId: 'g1:1:a', status: 'completed' };
  // E1: no request record, or one the owner has not finished.
  assert.equal(evictableAdmission(null, recordedTurnIds), false);
  assert.equal(evictableAdmission(undefined, recordedTurnIds), false);
  assert.equal(evictableAdmission('req-1', recordedTurnIds), false);
  for (const status of ['pending', 'unknown', undefined, 'failed']) assert.equal(evictableAdmission({ ...prompt, status }, recordedTurnIds), false, String(status));
  assert.equal(evictableAdmission({ ...prompt, status: 'pending' }, () => true), false);
  // E2: the mirror is confirmed.
  assert.equal(evictableAdmission(prompt, recordedTurnIds), true);
  assert.equal(evictableAdmission({ ...prompt, turnId: 'g1:2:b' }, recordedTurnIds), false);
  assert.equal(evictableAdmission({ ...prompt, turnId: 'g1:2:b' }, () => true), true);
  assert.equal(evictableAdmission({ requestId: 'req-s', kind: 'steer', turnId: 'g1:1:a', status: 'completed' }, recordedTurnIds), true);
  assert.equal(evictableAdmission({ requestId: 'req-s', kind: 'steer', turnId: 'g1:2:b', status: 'completed' }, recordedTurnIds), false);
  assert.equal(evictableAdmission({ requestId: 'req-s', kind: 'steer', status: 'completed' }, () => true), false);
  // A queued message removed before it started has no turn: satisfied without asking.
  let asked = 0;
  const counting = () => { asked++; return true; };
  assert.equal(evictableAdmission({ requestId: 'q-r', kind: 'queue', turnId: 'g1:3:c', status: 'removed' }, counting), true);
  assert.equal(asked, 0);
  assert.equal(evictableAdmission({ requestId: 'q-r', kind: 'queue', turnId: 'g1:3:c', status: 'removed' }, undefined), false);
  // A queued message that completed: its own turn, or the turn it was injected into.
  assert.equal(evictableAdmission({ requestId: 'q-1', kind: 'queue', turnId: 'g1:9:z', status: 'completed' }, recordedTurnIds), true);
  assert.equal(evictableAdmission({ requestId: 'q-1', kind: 'queue', turnId: 'g1:4:d', status: 'completed' }, recordedTurnIds), false);
  assert.equal(evictableAdmission({ requestId: 'q-2', kind: 'queue', turnId: 'g1:4:d', status: 'completed', steeredResult: { turnId: 'g1:1:a' } }, recordedTurnIds), true);
  assert.equal(evictableAdmission({ requestId: 'q-2', kind: 'queue', turnId: 'g1:4:d', status: 'completed', promotionResult: { turnId: 'g1:1:a' } }, recordedTurnIds), true);
  assert.equal(evictableAdmission({ requestId: 'q-2', kind: 'queue', turnId: 'g1:4:d', status: 'completed', steeredResult: { turnId: 'g1:4:d' } }, recordedTurnIds), false);
  // No recorder, or one that does not confirm.
  assert.equal(evictableAdmission(prompt, undefined), false);
  assert.equal(evictableAdmission(prompt, () => undefined), false);
  assert.equal(evictableAdmission(prompt, () => 'yes'), false);
  // An unknown kind, a turn that cannot be named, a request without an identity.
  assert.equal(evictableAdmission({ ...prompt, kind: 'other' }, counting), false);
  assert.equal(evictableAdmission({ requestId: 'x', kind: 'queue', status: 'completed' }, counting), false);
  assert.equal(evictableAdmission({ kind: 'prompt', turnId: 'g1:1:a', status: 'completed' }, counting), false);
  assert.equal(evictableAdmission({ requestId: 7, kind: 'prompt', turnId: 'g1:1:a', status: 'completed' }, counting), false);
  // The recorder is asked per candidate turn, with the kind.
  const calls = [];
  evictableAdmission({ requestId: 'q-2', kind: 'queue', turnId: 'own', status: 'completed', promotionResult: { turnId: 'injected' } }, (...args) => { calls.push(args); return false; });
  assert.deepEqual(calls, [['own', 'q-2', 'queue'], ['injected', 'q-2', 'queue']]);
});

test('splittableAdmissions and mergeAdmissions bring a stored record back byte for byte', () => {
  const admitted = [{ requestId: 'req-1', content: [{ type: 'text', text: 'hello' }], fingerprint: 'f'.repeat(64) }, { requestId: 'req-2', content: [{ type: 'image', attachment: { kind: 'remote_file', path: '/a.png' } }] }];
  const v3 = storedRecord({}, admitted);
  const split = splittableAdmissions(v3);
  assert.equal('nativeAdmissions' in split.record, false);
  assert.deepEqual(split.admissions, { schema: ACP_ADMISSIONS_SCHEMA, id: 'acp_r1', entries: {
    'req-1': { content: admitted[0].content, fingerprint: 'f'.repeat(64) }, 'req-2': { content: admitted[1].content } } });
  assert.equal(json(mergeAdmissions(split.record, split.admissions)), json(v3));
  assert.deepEqual(v3, storedRecord({}, admitted));

  // A settled admission is a tombstone without content, and comes back as one entry.
  const settled = [...admitted, { requestId: 'req-0', fingerprint: 'e'.repeat(64), turnId: 'g1:0:z', settledAt: 5 }];
  const splitSettled = splittableAdmissions(storedRecord({}, settled));
  assert.deepEqual(splitSettled.admissions.entries['req-0'], { fingerprint: 'e'.repeat(64), turnId: 'g1:0:z', settledAt: 5 });
  assert.equal(json(mergeAdmissions(splitSettled.record, splitSettled.admissions)), json(storedRecord({}, settled)));

  // A record that never had admissions, and one that had none yet.
  const never = splittableAdmissions(storedRecord());
  assert.equal(never.admissions, null);
  assert.equal(json(mergeAdmissions(never.record, null)), json(storedRecord()));
  assert.equal(json(mergeAdmissions(never.record, undefined)), json(storedRecord()));
  assert.deepEqual(splittableAdmissions({ id: 'a', nativeAdmissions: null }), { record: { id: 'a' }, admissions: null });
  const empty = splittableAdmissions(storedRecord({}, []));
  assert.deepEqual(empty.admissions, { schema: ACP_ADMISSIONS_SCHEMA, id: 'acp_r1', entries: {} });
  assert.equal(json(mergeAdmissions(empty.record, empty.admissions)), json(storedRecord({}, [])));

  // Entries without an identity are not admissions; an identity is never a prototype.
  const odd = splittableAdmissions(storedRecord({}, [{ requestId: '' }, null, { content: [1] }, { requestId: '__proto__', content: [1] }]));
  assert.deepEqual(Object.keys(odd.admissions.entries), ['__proto__']);
  assert.equal(Object.getPrototypeOf(odd.admissions.entries), Object.prototype);
  // Merging replaces whatever admissions a record already lists, appends them when there is no `requests` to precede, and tolerates a damaged document.
  assert.deepEqual(mergeAdmissions({ id: 'a', nativeAdmissions: [1], requests: [] }, { entries: { r: { content: 7 } } }), { id: 'a', nativeAdmissions: [{ requestId: 'r', content: 7 }], requests: [] });
  assert.deepEqual(mergeAdmissions({ id: 'a' }, { entries: {} }), { id: 'a', nativeAdmissions: [] });
  assert.deepEqual(mergeAdmissions({ id: 'a' }, { entries: { r: { fingerprint: 'f', turnId: 't', settledAt: 1 } } }), { id: 'a', nativeAdmissions: [{ requestId: 'r', fingerprint: 'f', turnId: 't', settledAt: 1 }] });
  assert.deepEqual(mergeAdmissions({ id: 'a' }, { entries: { r: null, s: {} } }), { id: 'a', nativeAdmissions: [{ requestId: 'r' }, { requestId: 's' }] });
  assert.deepEqual(mergeAdmissions({ id: 'a' }, { entries: null }), { id: 'a' });
  assert.deepEqual(mergeAdmissions(null, null), {});
  assert.deepEqual(mergeAdmissions(null, { entries: { r: { content: 1 } } }), { nativeAdmissions: [{ requestId: 'r', content: 1 }] });
  assert.deepEqual(splittableAdmissions(null), { record: {}, admissions: null });
});

test('v4 layout: paths, one record file saved and loaded, the index and temporaries', t => {
  const dir = temporaryDirectory(t), storePath = join(dir, 'sessions.json'), root = v4Root(storePath);
  assert.equal(root, join(dir, 'sessions'));
  assert.equal(v4Root(join(dir, 'store')), join(dir, 'store.v4'));
  assert.throws(() => v4Root(''), TypeError);
  assert.equal(indexPath(root), join(root, 'index.json'));
  assert.equal(recordPath(root, 'acp_é'), join(root, 'records', Buffer.from('acp_é').toString('hex') + '.json'));
  assert.equal(recordPath(root, 7), join(root, 'records', '37.json'));
  assert.equal(decodeHex('6163705f78'), 'acp_x');
  assert.equal(admissionsPath(root, 'a'), join(root, 'admissions', '61.json'));
  assert.equal(forkOperationPath(root, 'op/1'), join(root, 'operations', 'forks', createHash('sha256').update('op/1').digest('hex') + '.json'));
  assert.equal(isTemporaryFile('records/61.json.tmp-4321-0e1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d'), true);
  assert.equal(isTemporaryFile('records/61.json'), false);
  assert.equal(isTemporaryFile('records/61.json.tmp-4321-0e1b2c3d-4e5f-6a7b-8c9d'), false);

  const v3 = storedRecord({}, [{ requestId: 'r', content: [1], fingerprint: 'f' }]);
  const saved = saveRecordSync(root, v3, { durable: false });
  assert.deepEqual(Object.keys(saved).sort(), ['admissions', 'bytes', 'plain']);
  assert.equal(saved.bytes, Buffer.byteLength(json(saved.plain)));
  assert.deepEqual(saved.admissions, { schema: ACP_ADMISSIONS_SCHEMA, id: 'acp_r1', entries: { r: { content: [1], fingerprint: 'f' } } });
  assert.deepEqual(JSON.parse(readFileSync(recordPath(root, v3.id), 'utf8')), saved.plain);
  assert.equal('nativeAdmissions' in saved.plain, false);
  writeJsonSync(admissionsPath(root, v3.id), saved.admissions, { durable: false });
  assert.equal(json(loadRecordSync(root, v3.id)), json(v3));
  // A record without an admissions file loads as it is.
  saveRecordSync(root, storedRecord({ id: 'acp_plain' }), { durable: false });
  assert.equal(json(loadRecordSync(root, 'acp_plain')), json(storedRecord({ id: 'acp_plain' })));
  assert.equal(loadRecordSync(root, 'acp_missing'), null);
  assert.throws(() => saveRecordSync(root, { id: '' }), error => error instanceof AcpError && error.code === 'store_corrupt');
  writeFileSync(recordPath(root, 'bad'), '{');
  assert.throws(() => loadRecordSync(root, 'bad'), SyntaxError);
  assert.equal(readJsonSync(join(dir, 'absent')), undefined);
  assert.throws(() => readJsonSync(dir), error => error.code === 'EISDIR');
});

test('planMigration plans the v4 layout from a v3 snapshot without touching anything', () => {
  const admissions = [{ requestId: 'req-1', content: [{ type: 'text', text: 'hello' }], fingerprint: 'f'.repeat(64) }];
  const v3 = { schema: 'dsh-remote-acp/v3', version: 3, sessions: [storedRecord({}, admissions), storedRecord({ id: 'acp_r2', dshSessionId: 'dsh-2', createdAt: 1700000000001 })],
    forkOperations: [{ operationId: 'op-1', outcome: 'completed', childId: 'acp_r2' }] };
  const plan = planMigration(json(v3), { legacy: { bytes: 1234, sha256: 'ab'.repeat(32) }, migratedAt: 9 });
  assert.deepEqual(plan.index, { schema: ACP_STORE_V4_SCHEMA, version: 4, migratedAt: 9, legacy: { bytes: 1234, sha256: 'ab'.repeat(32) }, sessions: {
    acp_r1: { dshSessionId: 'dsh-1', profileId: 'dev', workspaceId: 'ws1', agent: 'claude', cwd: '/w', createdAt: 1700000000000 },
    acp_r2: { dshSessionId: 'dsh-2', profileId: 'dev', workspaceId: 'ws1', agent: 'claude', cwd: '/w', createdAt: 1700000000001 } } });
  assert.deepEqual(plan.records.map(item => item.id), ['acp_r1', 'acp_r2']);
  assert.deepEqual(plan.admissions.map(item => item.id), ['acp_r1']);
  assert.deepEqual(plan.admissions[0].admissions, splittableAdmissions(v3.sessions[0]).admissions);
  assert.equal(json(mergeAdmissions(plan.records[0].record, plan.admissions[0].admissions)), json(v3.sessions[0]));
  assert.equal(json(mergeAdmissions(plan.records[1].record, null)), json(v3.sessions[1]));
  assert.deepEqual(plan.forkOps, [{ operationId: 'op-1', op: v3.forkOperations[0] }]);
  assert.equal(planMigration(v3).index.legacy, null);
  assert.equal(planMigration(v3).index.migratedAt, null);
  assert.deepEqual(planMigration({ ...v3, forkOperations: undefined }).forkOps, []);
  // A record with nothing but an identity still gets an index entry.
  assert.deepEqual(planMigration({ ...v3, sessions: [{ id: 'acp_min' }] }).index.sessions, { acp_min: { dshSessionId: '', profileId: '', workspaceId: '', agent: '', cwd: '', createdAt: null } });
  const refused = (input, code) => assert.throws(() => planMigration(input), error => error instanceof AcpError && error.code === code);
  refused(null, 'store_schema_unsupported');
  refused({ ...v3, schema: 'dsh-remote-acp/v2' }, 'store_schema_unsupported');
  refused({ ...v3, version: 4 }, 'store_schema_unsupported');
  refused({ ...v3, sessions: {} }, 'store_schema_unsupported');
  refused({ ...v3, forkOperations: 'x' }, 'store_corrupt');
  refused({ ...v3, sessions: [storedRecord(), { id: 'acp_r1' }] }, 'store_corrupt');
  refused({ ...v3, sessions: [{ id: '' }] }, 'store_corrupt');
  assert.throws(() => planMigration('{'), SyntaxError);
});

test('createMetadataMetrics are zeroed counters; planFlushBatch keeps to the budget and the per-Session interval', () => {
  const metrics = createMetadataMetrics();
  assert.deepEqual(Object.keys(metrics), ['commitWrites', 'commitBytes', 'commitMaxMs', 'checkpointWrites', 'checkpointBytes', 'coalescedFrames', 'flushMaxMs', 'admissionTombstones', 'journalFlushes', 'loadMs', 'migrationMs', 'records', 'dirtyNow']);
  assert.ok(Object.values(metrics).every(value => value === 0));
  metrics.commitWrites++;
  assert.equal(createMetadataMetrics().commitWrites, 0);

  const keys = ['a', 'b', 'c', 'd'];
  assert.deepEqual(planFlushBatch(keys, { budget: 2, now: 100 }), { write: ['a', 'b'], deferred: ['c', 'd'] });
  assert.deepEqual(planFlushBatch(keys, { now: 100 }), { write: keys, deferred: [] });
  assert.deepEqual(planFlushBatch(keys, { now: 100, lastWrittenAt: new Map([['a', 90], ['b', 50]]) }), { write: ['b', 'c', 'd'], deferred: ['a'] });
  assert.deepEqual(planFlushBatch(new Map([['a', 1]]).keys(), { now: 100, minIntervalMs: 0, lastWrittenAt: new Map([['a', 100]]) }), { write: ['a'], deferred: [] });
  assert.deepEqual(planFlushBatch([], { now: 100 }), { write: [], deferred: [] });
  assert.throws(() => planFlushBatch(keys, { budget: 0, now: 1 }), TypeError);
  assert.throws(() => planFlushBatch(keys, { now: NaN }), TypeError);
});
