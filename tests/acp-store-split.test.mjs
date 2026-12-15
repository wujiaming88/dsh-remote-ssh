import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, fsyncSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { AcpStore } from '../lib/acp-store.js';
import { ACP_STORE_V4_SCHEMA, admissionsPath, decodeHex, forkOperationPath, indexPath, recordPath, v4Root } from '../lib/metadata-store.js';

const json = value => JSON.stringify(value);
const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async (predicate, what) => {
  for (let tries = 0; tries < 200 && !predicate(); tries++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), what);
};

// A stored record in the shape recordOf (lib/acp.js) writes, with only generated content.
function record(id, extra = {}, admissions) {
  return {
    id, profileId: 'profile', workspaceId: 'workspace', recordVersion: 3, agent: 'claude', cwd: '/work', remotePath: '/work', agentPath: '', remoteRuntimeDir: '/runtime', configuredRemotePath: '/work',
    sessionId: 'agent-' + id, dshSessionId: 'dsh-' + id, permission: 'default', requestedPermission: 'default', permissionStatus: { requested: 'default', supported: false, applied: false },
    config: { mode: 'default' }, commands: [], capabilities: null, title: null, titleStatus: { outcome: 'unchanged' }, forkOrigin: null, forkOperation: null, side: null,
    generation: 'generation-' + id, eventSeq: 3,
    remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'owner-' + id, token: 't'.repeat(64), binding: { profileId: 'profile', host: 'h', user: 'u', port: 22, proxyJump: '', workspaceId: 'workspace', dshSessionId: 'dsh-' + id, agent: 'claude', cwd: '/work', remotePath: '/work', configuredRemotePath: '/work', remoteRuntimeDir: '/runtime', agentPath: '', generation: 'generation-' + id }, epoch: 'epoch', nodePath: '/bin/node', lastRemoteSeq: 3, taskStatus: 'ready', busy: false, pendingTurns: 0 },
    queuedMessages: [],
    ...(admissions === undefined ? {} : { nativeAdmissions: admissions }),
    requests: [{ requestId: 'request-' + id, kind: 'prompt', turnId: 'turn-' + id, status: 'completed', result: { stopReason: 'end_turn', response: null } }],
    createdAt: 1700000000000, updatedAt: 1700000000001, ...extra,
  };
}
const admitted = (id, extra = {}) => record(id, extra, [{ requestId: 'request-' + id, content: [{ type: 'text', text: 'hello ' + id }], fingerprint: 'f'.repeat(63) + '1' }, { requestId: 'pending-' + id, content: [{ type: 'image', attachment: { kind: 'remote_file', path: '/a.png' } }] }]);
const snapshot = (sessions, forkOperations = []) => ({ schema: 'dsh-remote-acp/v3', version: 3, sessions, forkOperations });
const operation = (operationId, outcome = 'prepared') => ({ operationId, sourceId: 'acp_source', sourceSessionId: 'agent-source', childId: 'acp_child_' + operationId, dshSessionId: '', remotePath: '/work', cut: { generation: 'g', seq: 1 }, outcome, createdAt: 5 });

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-split-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// A v3 snapshot beside its journals, as a Host that never ran the split leaves it.
function legacy(t, sessions, forkOperations = []) {
  const dir = directory(t), storePath = join(dir, 'sessions.json');
  writeFileSync(storePath, JSON.stringify(snapshot(sessions, forkOperations), null, 2));
  return { dir, storePath, root: v4Root(storePath) };
}
const files = root => readdirSync(join(root, 'records')).map(name => readFileSync(join(root, 'records', name), 'utf8'));
const nameOf = (root, id) => recordPath(root, id).slice(join(root, 'records').length + 1);

test('a v3 snapshot is migrated once, losslessly: every record as it was, admissions and fork operations in files of their own, the index last, the snapshot kept', async t => {
  const sessions = [admitted('one'), record('two', {}, []), record('three')], forkOperations = [operation('op-1', 'completed'), operation('op-2')];
  const { dir, storePath, root } = legacy(t, sessions, forkOperations);
  const bytes = readFileSync(storePath), syncs = [];
  const syncFile = fd => { syncs.push(fd); };
  const store = new AcpStore({ storePath, syncFile });
  assert.deepEqual(store.list().map(json), sessions.map(json), 'each record comes back as it was written, admissions included');
  assert.equal(json(store.get('two')), json(sessions[1]));
  assert.equal(json(store.get('three')), json(sessions[2]));
  assert.equal(store.getForkOperation('op-1').outcome, 'completed');
  assert.equal(store.getForkOperation('op-2').remotePath, '/work');
  assert.equal(existsSync(storePath), false, 'the snapshot moved aside');
  const backup = join(dir, '.backup-metadata-split-' + store.index.migratedAt, 'sessions.json');
  assert.equal(existsSync(backup), true, 'the snapshot is kept');
  assert.equal(readFileSync(backup).equals(bytes), true);
  const index = JSON.parse(readFileSync(indexPath(root), 'utf8'));
  assert.deepEqual(index, { schema: ACP_STORE_V4_SCHEMA, version: 4, migratedAt: store.index.migratedAt, legacy: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
    sessions: { one: { dshSessionId: 'dsh-one', profileId: 'profile', workspaceId: 'workspace', agent: 'claude', cwd: '/work', createdAt: 1700000000000 },
      two: { dshSessionId: 'dsh-two', profileId: 'profile', workspaceId: 'workspace', agent: 'claude', cwd: '/work', createdAt: 1700000000000 },
      three: { dshSessionId: 'dsh-three', profileId: 'profile', workspaceId: 'workspace', agent: 'claude', cwd: '/work', createdAt: 1700000000000 } } });
  assert.equal('nativeAdmissions' in JSON.parse(readFileSync(recordPath(root, 'one'), 'utf8')), false, 'the record file holds no admissions');
  assert.deepEqual(JSON.parse(readFileSync(admissionsPath(root, 'one'), 'utf8')).entries['request-one'], { content: [{ type: 'text', text: 'hello one' }], fingerprint: 'f'.repeat(63) + '1' });
  assert.deepEqual(JSON.parse(readFileSync(admissionsPath(root, 'two'), 'utf8')).entries, {});
  assert.equal(existsSync(admissionsPath(root, 'three')), false, 'a record that never had admissions gets no file');
  assert.deepEqual(readdirSync(join(root, 'operations', 'forks')).sort(), ['op-1', 'op-2'].map(id => createHash('sha256').update(id).digest('hex') + '.json').sort());
  assert.equal(JSON.parse(readFileSync(forkOperationPath(root, 'op-1'), 'utf8')).outcome, 'completed');
  assert.equal(syncs.length, 2 * (3 + 2 + 2 + 1), 'file and directory flushed for every file written: records, admissions, fork operations, index');
  assert.deepEqual(Object.keys(store.metrics).length > 0, true);
  assert.equal(store.metrics.records, 3);
  assert.equal(store.metrics.migrationMs >= 0, true);
  assert.equal(store.records.schema, ACP_STORE_V4_SCHEMA);
  assert.equal(store.records.sessions.length, 3);
  assert.equal(store.records.forkOperations.length, 2);
});

test('a commit rewrites one Session\'s record file only, with its admissions when they changed; get and list keep the v3 shape', async t => {
  const { storePath, root } = legacy(t, [admitted('one'), record('two')]);
  const store = new AcpStore({ storePath, syncFile: () => {} });
  store.read();
  const before = files(root), admissions = readFileSync(admissionsPath(root, 'one'), 'utf8');
  const committed = store.upsert({ id: 'one', title: 'renamed', status: 'ready' });
  assert.equal(committed.title, 'renamed');
  const after = files(root);
  assert.equal(after.length, 2);
  assert.equal(after.filter((content, index) => content !== before[index]).length, 1, 'one record file changed');
  assert.equal(JSON.parse(readFileSync(recordPath(root, 'one'), 'utf8')).title, 'renamed');
  assert.equal(readFileSync(admissionsPath(root, 'one'), 'utf8'), admissions, 'unchanged admissions are not rewritten');
  assert.equal(store.get('one').nativeAdmissions[0].requestId, 'request-one');
  assert.equal(Object.keys(store.get('one')).indexOf('nativeAdmissions') < Object.keys(store.get('one')).indexOf('requests'), true);
  assert.equal(store.metrics.commitWrites, 1);
  assert.equal(store.metrics.commitBytes, Buffer.byteLength(readFileSync(recordPath(root, 'one'), 'utf8')));
  store.upsert({ id: 'one', nativeAdmissions: [{ requestId: 'request-one', content: [{ type: 'text', text: 'hello one' }], fingerprint: 'f'.repeat(63) + '1' }, { requestId: 'new', content: [{ type: 'text', text: 'added' }], fingerprint: 'e'.repeat(64) }] });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(admissionsPath(root, 'one'), 'utf8')).entries), ['request-one', 'new']);
  assert.equal(store.metrics.commitWrites, 2);
  // A partial record merges over the stored one, as upsert always did.
  assert.equal(store.upsert({ id: 'two', title: 'also renamed' }).remoteExecution.id, 'owner-two');
  assert.throws(() => store.upsert({ id: '' }), { code: 'store_corrupt' });
  assert.throws(() => store.upsert({ id: 'two', agent: 'nope' }), { code: 'store_corrupt' });
  assert.equal(store.get('two').title, 'also renamed', 'a refused commit leaves the stored record');
});

test('checkpoints coalesce a burst into one write, at most the budget a tick, never twice within the interval for one Session; memory leads the file', async t => {
  const { storePath } = legacy(t, ['a', 'b', 'c', 'd', 'e'].map(id => record(id)));
  const store = new AcpStore({ storePath, syncFile: () => {}, flushBudget: 2, checkpointIntervalMs: 0 });
  for (let index = 0; index < 100; index++) store.checkpoint({ id: 'a', eventSeq: index + 1, updatedAt: index });
  assert.equal(store.get('a').eventSeq, 100, 'the latest frame is what readers see now');
  assert.equal(store.dirty.size, 1);
  assert.equal(store.metrics.coalescedFrames, 99);
  assert.equal(store.metrics.dirtyNow, 1);
  await tick();
  assert.equal(store.metrics.checkpointWrites, 1, 'one hundred frames, one write');
  assert.equal(store.dirty.size, 0);
  assert.equal(JSON.parse(readFileSync(recordPath(store.root, 'a'), 'utf8')).eventSeq, 100);
  assert.equal(store.metrics.checkpointBytes, Buffer.byteLength(readFileSync(recordPath(store.root, 'a'), 'utf8')));

  // Five Sessions in one tick: two files a tick, in the order marked, until all are written.
  for (const id of ['a', 'b', 'c', 'd', 'e']) store.checkpoint({ id, eventSeq: 7 });
  await tick();
  assert.equal(store.metrics.checkpointWrites, 3, 'the budget ended the first tick');
  assert.equal(store.dirty.size, 3);
  await tick();
  assert.equal(store.metrics.checkpointWrites, 5);
  assert.equal(store.dirty.size, 1);
  await tick();
  assert.equal(store.metrics.checkpointWrites, 6);
  assert.equal(store.dirty.size, 0);
  assert.deepEqual(readdirSync(join(store.root, 'records')).map(name => decodeHex(name.slice(0, -5))).sort(), ['a', 'b', 'c', 'd', 'e']);

  // The interval holds a Session back after one of its checkpoints; the last state still goes out.
  const paced = new AcpStore({ storePath: join(directory(t), 'sessions.json'), syncFile: () => {}, checkpointIntervalMs: 15 });
  paced.upsert(record('slow'));
  paced.checkpoint({ id: 'slow', eventSeq: 4 });
  await tick();
  assert.equal(paced.dirty.size, 0);
  paced.checkpoint({ id: 'slow', eventSeq: 5 });
  await tick();
  assert.equal(paced.dirty.size, 1, 'a second checkpoint within the interval waits');
  assert.equal(JSON.parse(readFileSync(recordPath(paced.root, 'slow'), 'utf8')).eventSeq, 4);
  await until(() => paced.dirty.size === 0, 'the interval passes and the waiting checkpoint is written');
  assert.equal(JSON.parse(readFileSync(recordPath(paced.root, 'slow'), 'utf8')).eventSeq, 5);
  assert.throws(() => paced.checkpoint({ id: '' }), { code: 'store_corrupt' });
});

test('a commit writes the latest record with what waited for it and clears the wait; flush and save write everything', async t => {
  const { storePath } = legacy(t, [record('a'), record('b')]);
  const store = new AcpStore({ storePath, syncFile: () => {}, checkpointIntervalMs: 60_000 });
  store.checkpoint({ id: 'a', eventSeq: 10 });
  store.checkpoint({ id: 'b', eventSeq: 11 });
  assert.equal(store.dirty.size, 2);
  store.commit({ id: 'a', status: 'prompting' });
  assert.equal(store.dirty.size, 1, 'the commit wrote what waited for a');
  const stored = JSON.parse(readFileSync(recordPath(store.root, 'a'), 'utf8'));
  assert.equal(stored.eventSeq, 10);
  assert.equal(stored.status, 'prompting');
  assert.equal(store.get('a').status, 'prompting');
  const flushed = store.flush();
  assert.equal(flushed.written, 1);
  assert.equal(flushed.maxMs >= 0, true);
  assert.equal(JSON.parse(readFileSync(recordPath(store.root, 'b'), 'utf8')).eventSeq, 11);
  store.checkpoint({ id: 'b', eventSeq: 12 });
  const saved = store.save();
  assert.equal(saved.written, 1);
  assert.ok(saved.maxMs >= 0 && saved.maxMs <= store.metrics.flushMaxMs);
  assert.equal(store.dirty.size, 0);
  assert.equal(JSON.parse(readFileSync(indexPath(store.root), 'utf8')).sessions.b.dshSessionId, 'dsh-b');
});

test('remove deletes the record and its admissions, rewrites the index, then the journal; an unknown id does nothing', async t => {
  const { storePath, root } = legacy(t, [admitted('one'), record('two')]);
  const store = new AcpStore({ storePath, syncFile: () => {} });
  store.read();
  store.appendEvent('one', { eventVersion: 1, generation: 'generation-one', seq: 1, type: 'text', text: 'kept in journal' });
  assert.equal(store.remove('missing'), false);
  assert.equal(store.remove('one'), true);
  assert.equal(existsSync(recordPath(root, 'one')), false);
  assert.equal(existsSync(admissionsPath(root, 'one')), false);
  assert.equal(existsSync(join(storePath + '.events', Buffer.from('one').toString('hex') + '.ndjson')), false);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(indexPath(root), 'utf8')).sessions), ['two']);
  assert.deepEqual(store.list().map(item => item.id), ['two']);
  assert.equal(store.remove('one'), false);
});

test('fork operations are one file each, rewritten in place, and come back after a reload', async t => {
  const { storePath, root } = legacy(t, [record('a')]);
  const store = new AcpStore({ storePath, syncFile: () => {} });
  store.saveForkOperation(operation('op-9'));
  store.saveForkOperation({ ...operation('op-9'), outcome: 'remoteCreated' });
  store.saveForkOperation(operation('op-8'));
  assert.deepEqual(readdirSync(join(root, 'operations', 'forks')).length, 2);
  assert.equal(JSON.parse(readFileSync(forkOperationPath(root, 'op-9'), 'utf8')).outcome, 'remoteCreated');
  assert.equal(store.getForkOperation('op-9').outcome, 'remoteCreated');
  assert.equal(store.getForkOperation('none'), null);
  const reloaded = new AcpStore({ storePath, syncFile: () => {} });
  assert.equal(reloaded.getForkOperation('op-9').outcome, 'remoteCreated');
  assert.equal(reloaded.getForkOperation('op-8').outcome, 'prepared');
  assert.deepEqual(reloaded.records.forkOperations.map(op => op.operationId).sort(), ['op-8', 'op-9']);
});

test('records = null reloads from disk; a snapshot assigned is installed and written by the next flush', async t => {
  const { storePath, root } = legacy(t, [record('a')]);
  const store = new AcpStore({ storePath, syncFile: () => {} });
  store.read();
  assert.equal(store.records.sessions.length, 1);
  // A file changed underneath, as on a Host that starts on what another process wrote.
  writeFileSync(recordPath(root, 'a'), json({ ...record('a'), title: 'from disk' }));
  store.records = null;
  assert.equal(store.records, null);
  assert.equal(store.get('a').title, 'from disk');
  store.records = snapshot([record('b'), admitted('c')], [operation('op-1')]);
  assert.deepEqual(store.list().map(item => item.id).sort(), ['b', 'c']);
  assert.equal(store.getForkOperation('op-1').outcome, 'prepared');
  assert.equal(store.dirty.size, 2);
  assert.equal(store.flush().written, 2);
  assert.deepEqual(readdirSync(join(root, 'records')).map(name => decodeHex(name.slice(0, -5))).sort(), ['b', 'c']);
  assert.equal(JSON.parse(readFileSync(indexPath(root), 'utf8')).sessions.b.dshSessionId, 'dsh-b');
  assert.throws(() => { store.records = snapshot([{ ...record('x'), id: '' }]); }, { code: 'store_corrupt' });
  assert.equal(store.records, null, 'a refused snapshot leaves nothing loaded');
});

test('a Host that dies around the migration: no index migrates again over what exists; a stale snapshot beside an index moves aside; temporaries go', async t => {
  const sessions = [admitted('one'), record('two')], forkOperations = [operation('op-1')];
  const { dir, storePath, root } = legacy(t, sessions, forkOperations);
  const first = new AcpStore({ storePath, syncFile: () => {} });
  first.read();
  const backup = join(dir, '.backup-metadata-split-' + first.index.migratedAt, 'sessions.json');
  // The index never made it: the snapshot is still there and half the files exist.
  rmSync(indexPath(root));
  writeFileSync(storePath, readFileSync(backup));
  writeFileSync(recordPath(root, 'two'), '{');
  const again = new AcpStore({ storePath, syncFile: () => {} });
  assert.deepEqual(again.list().map(json), sessions.map(json));
  assert.equal(existsSync(storePath), false);
  assert.equal(again.getForkOperation('op-1').outcome, 'prepared');
  assert.equal(readdirSync(dir).filter(name => name.startsWith('.backup-metadata-split-')).length, 2, 'the second backup is kept too');
  assert.equal(readdirSync(join(root, 'records')).length, 2, 'the half-written file was written over');
  // The index was written and the Host died before the snapshot moved: the snapshot is stale by definition.
  writeFileSync(storePath, json(snapshot([record('other')])));
  writeFileSync(join(root, 'records', nameOf(root, 'one') + '.tmp-4321-0e1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d'), 'half');
  writeFileSync(join(root, 'admissions', 'stale.json.tmp-1-0e1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d'), 'half');
  const third = new AcpStore({ storePath, syncFile: () => {} });
  assert.deepEqual(third.list().map(item => item.id), ['one', 'two']);
  assert.equal(existsSync(storePath), false);
  const backups = readdirSync(dir).filter(name => name.startsWith('.backup-metadata-split-'));
  assert.equal(backups.length, 3, 'the stale snapshot is kept beside the others');
  assert.ok(backups.some(name => readFileSync(join(dir, name, 'sessions.json'), 'utf8').includes('"other"')));
  assert.equal(readdirSync(join(root, 'records')).some(name => name.includes('.tmp-')), false);
  assert.equal(readdirSync(join(root, 'admissions')).some(name => name.includes('.tmp-')), false);
});

test('the index adopts a record file it did not know and drops an entry without a file, saying so', async t => {
  const { storePath, root } = legacy(t, [record('a'), record('b')]);
  new AcpStore({ storePath, syncFile: () => {} }).read();
  writeFileSync(recordPath(root, 'c'), json(record('c')));
  const store = new AcpStore({ storePath, syncFile: () => {} });
  assert.deepEqual(store.list().map(item => item.id), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(indexPath(root), 'utf8')).sessions), ['a', 'b', 'c']);
  rmSync(recordPath(root, 'a'));
  store.records = null;
  assert.deepEqual(store.list().map(item => item.id), ['b', 'c']);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(indexPath(root), 'utf8')).sessions), ['b', 'c']);
  assert.match(store.warnings.at(-1), /ACP record file missing for a/);
});

test('a settled admission outlives any record that does not list it', async t => {
  const { storePath, root } = legacy(t, [admitted('one')]);
  const store = new AcpStore({ storePath, syncFile: () => {} });
  store.read();
  const settled = { requestId: 'old-one', fingerprint: 'e'.repeat(64), turnId: 'turn-old', settledAt: 9 };
  store.upsert({ id: 'one', nativeAdmissions: [...admitted('one').nativeAdmissions, settled] });
  assert.deepEqual(JSON.parse(readFileSync(admissionsPath(root, 'one'), 'utf8')).entries['old-one'], { fingerprint: 'e'.repeat(64), turnId: 'turn-old', settledAt: 9 });
  // recordOf lists the admissions still holding content; the tombstone is kept regardless.
  const live = admitted('one').nativeAdmissions;
  const committed = store.commit({ id: 'one', nativeAdmissions: live });
  assert.deepEqual(committed.nativeAdmissions.at(-1), settled);
  assert.equal(readFileSync(admissionsPath(root, 'one'), 'utf8').includes('"settledAt":9'), true);
  assert.equal(readFileSync(admissionsPath(root, 'one'), 'utf8').includes('"old-one"'), true);
  store.checkpoint({ id: 'one', nativeAdmissions: live, eventSeq: 4 });
  assert.deepEqual(store.get('one').nativeAdmissions.at(-1), settled);
  // An explicit empty list does clear what was never settled.
  store.upsert({ id: 'one', nativeAdmissions: [] });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(admissionsPath(root, 'one'), 'utf8')).entries), ['old-one'], 'the live ones go; the settled one stays');
  assert.equal(store.remove('one'), true);
  assert.equal(existsSync(admissionsPath(root, 'one')), false, 'only removing the Session gives up its tombstones');
});

test('nothing that is not a v3 snapshot or a v4 directory is touched: the Host refuses to start', async t => {
  const dir = directory(t), storePath = join(dir, 'sessions.json');
  writeFileSync(storePath, json({ version: 1, sessions: [{ id: 'old' }] }));
  assert.throws(() => new AcpStore({ storePath }).read(), { code: 'store_schema_unsupported' });
  assert.equal(existsSync(v4Root(storePath)), false, 'nothing was written');
  writeFileSync(storePath, '{');
  assert.throws(() => new AcpStore({ storePath }).read(), { code: 'store_corrupt' });
  writeFileSync(storePath, json(snapshot([record('a'), { id: 'a' }])));
  assert.throws(() => new AcpStore({ storePath }).read(), { code: 'store_corrupt' });
  assert.equal(existsSync(v4Root(storePath)), false);
  writeFileSync(storePath, json(snapshot([record('a'), record('b', { agent: 'nope' })])));
  assert.throws(() => new AcpStore({ storePath }).read(), { code: 'store_corrupt' });
  assert.equal(existsSync(v4Root(storePath)), false, 'a bad record is found before any file is written');
  writeFileSync(storePath, json(snapshot([record('a', { recordVersion: 2 })])));
  assert.throws(() => new AcpStore({ storePath }).read(), { code: 'store_schema_unsupported' });

  const { storePath: good, root } = legacy(t, [record('a')]);
  new AcpStore({ storePath: good, syncFile: () => {} }).read();
  writeFileSync(recordPath(root, 'a'), '{');
  assert.throws(() => new AcpStore({ storePath: good }).read(), { code: 'store_corrupt' });
  writeFileSync(recordPath(root, 'a'), json(record('a', { requests: 'x' })));
  assert.throws(() => new AcpStore({ storePath: good }).read(), { code: 'store_corrupt' });
  writeFileSync(recordPath(root, 'a'), json(record('a')));
  writeFileSync(indexPath(root), json({ schema: 'dsh-remote-acp/v5', version: 5, sessions: {} }));
  assert.throws(() => new AcpStore({ storePath: good }).read(), { code: 'store_schema_unsupported' });
  writeFileSync(indexPath(root), 'nope');
  assert.throws(() => new AcpStore({ storePath: good }).read(), { code: 'store_corrupt' });
  writeFileSync(indexPath(root), json({ schema: ACP_STORE_V4_SCHEMA, version: 4, sessions: [] }));
  assert.throws(() => new AcpStore({ storePath: good }).read(), { code: 'store_schema_unsupported' });
  writeFileSync(indexPath(root), json({ schema: ACP_STORE_V4_SCHEMA, version: 4, migratedAt: 1, legacy: null, sessions: {} }));
  mkdirSync(join(root, 'operations', 'forks'), { recursive: true });
  writeFileSync(forkOperationPath(root, 'bad'), json({ operationId: 'bad' }));
  assert.throws(() => new AcpStore({ storePath: good }).read(), { code: 'store_corrupt' });
});

test('a migration that cannot write its files stops with the snapshot untouched', async t => {
  const dir = directory(t), storePath = join(dir, 'sessions.json');
  writeFileSync(storePath, json(snapshot([record('a')])));
  writeFileSync(v4Root(storePath), 'in the way');
  assert.throws(() => new AcpStore({ storePath, syncFile: () => {} }).read(), error => error.code === 'store_corrupt' && /migration failed/.test(error.message));
  assert.equal(json(JSON.parse(readFileSync(storePath, 'utf8'))), json(snapshot([record('a')])), 'the snapshot is as it was');
  assert.deepEqual(readdirSync(dir), ['sessions', 'sessions.json']);
});

test('critical commits flush file and directory unless DSH_ACP_METADATA_FSYNC=0; checkpoints never do', async t => {
  const { storePath } = legacy(t, [record('a')]);
  assert.equal(new AcpStore({ storePath }).syncFile, fsyncSync, 'fsync by default');
  const previous = process.env.DSH_ACP_METADATA_FSYNC;
  process.env.DSH_ACP_METADATA_FSYNC = '0';
  t.after(() => { if (previous === undefined) delete process.env.DSH_ACP_METADATA_FSYNC; else process.env.DSH_ACP_METADATA_FSYNC = previous; });
  assert.notEqual(new AcpStore({ storePath }).syncFile, fsyncSync);
  const syncs = [];
  const store = new AcpStore({ storePath, syncFile: fd => { syncs.push(fd); }, checkpointIntervalMs: 0 });
  store.read();
  syncs.length = 0;
  store.upsert({ id: 'a', title: 'committed' });
  assert.equal(syncs.length, 2, 'file and directory');
  store.checkpoint({ id: 'a', title: 'checked' });
  await tick();
  assert.equal(syncs.length, 2, 'a checkpoint flushes nothing');
  assert.equal(JSON.parse(readFileSync(recordPath(store.root, 'a'), 'utf8')).title, 'checked');
  assert.equal(statSync(recordPath(store.root, 'a')).mode & 0o777, 0o600);
  assert.equal(statSync(store.root).mode & 0o777, 0o700);
});

test('a checkpoint that cannot be written stays waiting and is reported; a forced flush says so; commit and checkpoint write nothing else', async t => {
  const { storePath, root } = legacy(t, [record('a'), record('b')]);
  const store = new AcpStore({ storePath, syncFile: () => {}, checkpointIntervalMs: 0 });
  store.read();
  rmSync(recordPath(root, 'a'));
  mkdirSync(recordPath(root, 'a'));
  store.checkpoint({ id: 'a', eventSeq: 9 });
  store.checkpoint({ id: 'b', eventSeq: 9 });
  await tick();
  assert.equal(store.dirty.size, 1, 'a is still waiting; b was written');
  assert.match(store.warnings.at(-1), /Checkpoint of a failed/);
  assert.throws(() => store.flush(), { code: 'EISDIR' });
  assert.equal(store.dirty.size, 1);
  rmSync(recordPath(root, 'a'), { recursive: true });
  assert.equal(store.flush().written, 1);
  assert.equal(store.dirty.size, 0);
  assert.equal(JSON.parse(readFileSync(recordPath(root, 'a'), 'utf8')).eventSeq, 9);
});
