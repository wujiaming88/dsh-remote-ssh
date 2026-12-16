import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { AcpSession, createAcpRuntime } from '../lib/acp.js';

// Letting Sessions go together: the writing to disk of each one has a turn of the event loop of its own.
//
//   1. A Host stopping with several attached: every transport is told to end at once, and the journal entry and the record
//      of each Session are written one per turn of the event loop, never all of them in a row; the stop has written every
//      record, with its reason, when it returns.
//   2. Sessions released together, as the idle LRU and the owner governor release them: the same, through runtime.detach.
//   3. A record that cannot be written fails its own Session and holds no other back.
//   4. A Session made outside a runtime lets go in the turn of its caller.

const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
const ready = { sessionId: 'remote-1', sessionResponse: { sessionId: 'remote-1', modes: { currentModeId: 'default', availableModes: ['default', 'plan', 'acceptEdits'].map(id => ({ id })) }, configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1' }] }] }, initialize: {} };
const base = { profile, agent: 'claude', remotePath: '/remote', permission: 'acceptEdits', startTimeoutMs: 1000 };

function fixture(t, { createSession } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-turns-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  // Every transport ends as soon as it is asked, and counts it: the wait for a transport is not what takes a turn.
  const transports = [];
  const runtime = createAcpRuntime({ ...base, storePath: join(dir, 'sessions.json'), cwd: dir, ...(createSession ? { createSession } : {}),
    connectImpl: () => { const transport = { ready: Promise.resolve(ready), ended: 0, async setMode() { return {}; }, async dispose() { this.ended++; } }; transports.push(transport); return transport; } });
  // What the store wrote and after how many turns of the event loop. A turn is counted once per check phase, by a setImmediate
  // the test keeps re-arming while it watches.
  const writes = [], watch = { turns: 0, timer: null, count() { watch.turns++; watch.timer = setImmediate(watch.count); } };
  const upsert = runtime.store.upsert.bind(runtime.store);
  runtime.store.upsert = (record, options) => { writes.push({ id: record.id, detachedReason: record.detachedReason ?? null, turns: watch.turns, ended: transports.filter(transport => transport.ended).length }); return upsert(record, options); };
  return { runtime, transports, writes,
    watchTurns: work => { watch.turns = 0; watch.count(); return Promise.resolve().then(work).finally(() => { clearImmediate(watch.timer); watch.timer = null; }); } };
}

// Every write since `from` is in a turn of its own: there are `expected` of them, and no two in a row saw the same turn.
function oneWritePerTurn(writes, from, expected) {
  const seen = writes.slice(from);
  assert.equal(seen.length, expected, 'the records written: ' + JSON.stringify(seen.map(write => write.id + ' ' + write.detachedReason)));
  for (let n = 1; n < seen.length; n++) assert.ok(seen[n].turns > seen[n - 1].turns, 'write ' + n + ' followed write ' + (n - 1) + ' with no turn of the event loop between them: ' + JSON.stringify(seen));
}

test('a Host stopping with several Sessions attached ends every transport at once and writes each Session to disk in a turn of its own', async t => {
  const count = 6, f = fixture(t), sessions = [];
  for (let n = 0; n < count; n++) sessions.push(await f.runtime.create({ dshSessionId: 'dsh-' + n, workspaceId: 'w' }));
  assert.equal(f.transports.length, count);
  const before = f.writes.length;
  assert.deepEqual(await f.watchTurns(() => f.runtime.shutdown()), count);
  oneWritePerTurn(f.writes, before, count * 2);
  // Every transport had been told to end before the first write: the turns stagger the writing, not the wait for a transport.
  assert.equal(f.writes[before].ended, count, 'transports ended before the first write');
  assert.equal(f.runtime.sessions.size, 0);
  for (const session of sessions) {
    assert.equal(f.runtime.store.get(session.id).detachedReason, 'runtime_shutdown');
    assert.ok(f.runtime.store.readEvents(session.id).events.some(event => event.type === 'lifecycle' && event.status === 'detached'), 'the lifecycle entry of ' + session.id + ' is in its journal');
  }
});

test('Sessions released together through runtime.detach each have their record written in a turn of their own', async t => {
  const count = 5, f = fixture(t), sessions = [];
  for (let n = 0; n < count; n++) sessions.push(await f.runtime.create({ dshSessionId: 'dsh-' + n, workspaceId: 'w' }));
  const before = f.writes.length;
  const released = await f.watchTurns(() => Promise.all(sessions.map(session => f.runtime.detach(session.id, 'idle-lru'))));
  assert.deepEqual(released.map(result => result.detached), sessions.map(() => true));
  oneWritePerTurn(f.writes, before, count * 2);
  assert.deepEqual(sessions.map(session => f.runtime.store.get(session.id).detachedReason), sessions.map(() => 'idle-lru'));
  assert.equal(f.runtime.sessions.size, 0);
  await f.runtime.shutdown();
});

test('a record that cannot be written fails its own Session and holds no other back', async t => {
  const count = 4, f = fixture(t), sessions = [];
  for (let n = 0; n < count; n++) sessions.push(await f.runtime.create({ dshSessionId: 'dsh-' + n, workspaceId: 'w' }));
  const upsert = f.runtime.store.upsert;
  let refuse = true;
  f.runtime.store.upsert = (record, options) => { if (refuse && record.detachedReason === 'idle-lru') { refuse = false; throw new Error('disk full'); } return upsert(record, options); };
  const results = await Promise.allSettled(sessions.map(session => f.runtime.detach(session.id, 'idle-lru')));
  const failed = results.findIndex(result => result.status === 'rejected');
  assert.ok(failed >= 0, 'one release failed'); assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal(results[failed].reason.message, 'disk full');
  // The Session whose record could not be written stays attached, as before: nothing says it was let go.
  assert.deepEqual([...f.runtime.sessions.keys()], [sessions[failed].id]);
  assert.equal(f.runtime.store.get(sessions[failed].id).detachedReason ?? null, null);
  for (const [n, session] of sessions.entries()) if (n !== failed) assert.equal(f.runtime.store.get(session.id).detachedReason, 'idle-lru');
  f.runtime.store.upsert = upsert;
  assert.deepEqual(await f.runtime.shutdown(), 1);
  assert.equal(f.runtime.sessions.size, 0);
  // The one the stop let go says so; the others keep the reason they were released with.
  assert.equal(f.runtime.store.get(sessions[failed].id).detachedReason, 'runtime_shutdown');
  for (const [n, session] of sessions.entries()) if (n !== failed) assert.equal(f.runtime.store.get(session.id).detachedReason, 'idle-lru');
});

test('a Session made outside a runtime lets go in the turn of its caller', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-turns-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  const transport = { ready: Promise.resolve(ready), async setMode() { return {}; }, async dispose() {} };
  const session = new AcpSession({ ...base, cwd: dir, connectImpl: () => transport });
  await session.start();
  const entries = []; session.subscribe(event => entries.push(event.type));
  let turned = false; setImmediate(() => { turned = true; });
  await session.dispose();
  assert.equal(turned, false, 'nothing was waiting for a turn of the event loop');
  assert.equal(entries.filter(type => type === 'lifecycle').length, 1, 'one lifecycle entry: ' + entries.join(','));
  assert.equal(entries.at(-1), 'lifecycle');
  assert.equal(session.closed, true);
  assert.equal(session.subscribers.size, 0);
});
