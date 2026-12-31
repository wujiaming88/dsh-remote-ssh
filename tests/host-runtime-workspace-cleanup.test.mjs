import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaces } from '../lib/workspaces.js';

function run({ host, sibling, records = [] }) {
  const deleted = [];
  const workspaces = createWorkspaces({
    configuration: { snapshot: () => ({ workspaces: [{ id: 'w1', mode: 'host-runtime', mirrorPath: '/local', shellWorkspaceId: host.id, title: 'local · Host Runtime' }, ...records] }), update: async () => ({}) },
    registry: { get: id => id === host.id ? host : undefined, findByMainDirectory: async () => [host, sibling], delete: async id => { deleted.push(id); return true; } },
    runtime: {}, ssh: {}, stateDir: '/tmp', bindings: {}, store: {}
  });
  return workspaces.cleanupHostRuntimeSiblings().then(() => deleted);
}
const host = { id: 'host', title: 'local', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [] };
const sibling = { id: 'sib', title: 'local', createdAt: '2025-12-31T23:59:59.950Z', sessionIds: [] };

test('startup removes only the empty native sibling an older Host Runtime build created', async () => {
  assert.deepEqual(await run({ host, sibling }), ['sib']);
  assert.deepEqual(await run({ host, sibling: { ...sibling, createdAt: '2025-12-31T22:59:59.950Z' } }), [], 'a native workspace created earlier is kept');
  assert.deepEqual(await run({ host, sibling: { ...sibling, sessionIds: ['session-1'] } }), [], 'a native workspace with a session is kept');
  assert.deepEqual(await run({ host, sibling, records: [{ id: 'w2', mode: 'remote', mirrorPath: '/elsewhere', shellWorkspaceId: 'sib' }] }), [], 'a workspace another record owns is kept');
  assert.deepEqual(await run({ host: { ...host, title: 'local · Host Runtime' }, sibling }), [], 'a new Host Runtime workspace with the suffix is not migrated');
  assert.deepEqual(await run({ host, sibling: { ...sibling, title: 'other' } }), [], 'a different native workspace is kept');
});

test('startup gives a legacy Host Runtime workspace its Host Runtime title', async () => {
  const titles = [];
  const host = { id: 'host', title: 'local', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [], setTitle: async title => { titles.push(title); } };
  const workspaces = createWorkspaces({
    configuration: { snapshot: () => ({ workspaces: [{ id: 'w1', mode: 'host-runtime', mirrorPath: '/local', shellWorkspaceId: 'host', title: 'local · Host Runtime' }] }), update: async () => ({}) },
    registry: { get: id => id === 'host' ? host : undefined, findByMainDirectory: async () => [host], delete: async () => true },
    runtime: {}, ssh: {}, stateDir: '/tmp', bindings: {}, store: {}
  });
  await workspaces.cleanupHostRuntimeSiblings();
  assert.deepEqual(titles, ['local · Host Runtime']);
});
