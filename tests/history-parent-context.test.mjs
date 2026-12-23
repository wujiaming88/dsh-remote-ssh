import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { AcpStore, createAcpRuntime, missingParentToolCallIds, readParentContextEvents } from '../lib/acp.js';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-history-context-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const event = (seq, patch = {}) => ({ eventVersion: 1, generation: 'g', seq, ts: 1, type: 'text', ...patch });
const record = (patch = {}) => ({ recordVersion: 3, id: 's', profileId: 'p', workspaceId: '', agent: 'claude', cwd: '/w', remotePath: '/remote', configuredRemotePath: '/remote', remoteRuntimeDir: '~/.local/share/dsh-remote-acp/v1', agentPath: '', sessionId: 'remote-1', dshSessionId: 'dsh', permission: 'acceptEdits', requestedPermission: 'acceptEdits', generation: 'g', eventSeq: 0, createdAt: 1, updatedAt: 2, config: {}, commands: [], requests: [], ...patch });

test('missingParentToolCallIds names only parents the page itself does not open', () => {
  assert.deepEqual([...missingParentToolCallIds([
    event(1, { type: 'tool_call', toolCallId: 'present' }),
    event(2, { type: 'tool_call', toolCallId: 'child', parentToolCallId: 'present' }),
    event(3, { type: 'thought', parentToolCallId: 'earlier-task' }),
    event(4, { type: 'text', parentToolCallId: 'earlier-task' }),
  ])].sort(), ['earlier-task']);
  assert.equal(missingParentToolCallIds([{ type: 'text' }, { parentToolCallId: '' }, null]).size, 0);
  assert.equal(missingParentToolCallIds(null).size, 0);
});

test('readParentContextEvents reads the whole parent tool call only from this generation before the page', async () => {
  const calls = [];
  const store = { async *streamEvents(id, opts) {
    calls.push([id, opts]);
    yield { seq: 1, generation: 'old', toolCallId: 'p', type: 'tool_call' };
    yield { seq: 2, generation: 'g', toolCallId: 'p', type: 'tool_call' };
    yield { seq: 3, generation: 'g', toolCallId: 'other', type: 'tool_call' };
    yield { seq: 4, generation: 'g', toolCallId: 'p', type: 'tool_call_update' };
    yield { seq: 5, generation: 'g', toolCallId: 'p', type: 'tool_call_update' };
  } };
  const page = { events: [event(10, { type: 'tool_call', toolCallId: 'c', parentToolCallId: 'p' })], oldestSeq: 10, cursor: { generation: 'g', seq: 10 } };
  assert.deepEqual((await readParentContextEvents(store, 's', page)).map(e => e.seq), [2, 4, 5]);
  assert.deepEqual(calls, [['s', { beforeSeq: 10 }]]);
  assert.deepEqual(await readParentContextEvents(store, 's', { ...page, events: [] }), []);
  assert.deepEqual(await readParentContextEvents(store, 's', { ...page, oldestSeq: null }), []);
  assert.deepEqual(await readParentContextEvents(null, 's', page), []);
});

test('eventsWithContext appends only earlier tool calls as context and leaves the page boundary and cursor untouched', async t => {
  const store = new AcpStore({ storePath: join(tempDir(t), 'sessions.json') });
  await store.appendEvents('s', [
    event(1, { type: 'tool_call', toolCallId: 'task', title: 'Task' }),
    event(2, { type: 'tool_call_update', toolCallId: 'task', title: 'Scan raw sources h–z' }),
    event(3, { type: 'text', text: 'old' }),
    event(4, { type: 'tool_call', toolCallId: 'child', parentToolCallId: 'task', title: 'Read' }),
    event(5, { type: 'text', text: 'new' }),
  ]);
  store.upsert(record({ eventSeq: 5 }));
  const runtime = createAcpRuntime({ store, getProfile: () => null, connectImpl: () => { throw new Error('no connection in this test'); } });
  t.after(() => runtime.shutdown());
  const page = await runtime.eventsWithContext('s', null, { tail: true, limit: 2 });
  assert.deepEqual(page.events.map(e => e.seq), [4, 5]);
  assert.deepEqual(page.contextEvents.map(e => e.seq), [1, 2]);
  assert.equal(page.contextEvents[1].title, 'Scan raw sources h–z');
  assert.equal(page.oldestSeq, 4);
  assert.equal(page.hasEarlier, true);
  assert.equal(page.hasMore, false);
  assert.equal(page.cursor.seq, 5);
  const again = await runtime.eventsWithContext('s', null, { tail: true, limit: 2 });
  assert.deepEqual(again.contextEvents, page.contextEvents);
  assert.equal(again.oldestSeq, 4);
  const plain = runtime.events('s', null, { tail: true, limit: 2 });
  assert.equal(plain.contextEvents, undefined);
  assert.deepEqual(plain.events, page.events);
});

test('a truly unknown parent adds no context and the page still reports the missing reference', async t => {
  const store = new AcpStore({ storePath: join(tempDir(t), 'sessions.json') });
  await store.appendEvents('s', [event(1, { type: 'tool_call', toolCallId: 'child', parentToolCallId: 'ghost' })]);
  store.upsert(record({ eventSeq: 1 }));
  const runtime = createAcpRuntime({ store, getProfile: () => null, connectImpl: () => { throw new Error('no connection in this test'); } });
  t.after(() => runtime.shutdown());
  const page = await runtime.eventsWithContext('s', null, { tail: true, limit: 10 });
  assert.equal('contextEvents' in page, false);
  assert.equal(page.oldestSeq, 1);
});
