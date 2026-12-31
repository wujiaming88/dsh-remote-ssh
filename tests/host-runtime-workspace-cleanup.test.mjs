import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaces } from '../lib/workspaces.js';
import { workspaceBaseTitle, workspaceModeTitle } from '../lib/workspace-mode.js';

function run({ host, sibling, records = [], workspaces }) {
  const deleted = [], configs = [];
  const snapshot = { workspaces: workspaces ?? [{ id: 'w1', mode: 'host-runtime', mirrorPath: '/local', shellWorkspaceId: host.id, title: 'local · Host Runtime' }, ...records] };
  const workspacesApi = createWorkspaces({
    configuration: { snapshot: () => snapshot, update: async update => { const next = update(snapshot); snapshot.workspaces = next.workspaces; configs.push(next.workspaces.map(w => [w.id, w.title])); return next; } },
    registry: { get: id => id === host.id ? host : undefined, findByMainDirectory: async () => [host, ...(sibling ? [sibling] : [])], delete: async id => { deleted.push(id); return true; } },
    runtime: {}, ssh: {}, stateDir: '/tmp', bindings: {}, store: {}
  });
  return workspacesApi.normalizeWorkspaceTitles().then(() => ({ deleted, configs }));
}
const host = { id: 'host', title: 'local', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [], setTitle: async title => { titles.push(title); } };
const sibling = { id: 'sib', title: 'local', createdAt: '2025-12-31T23:59:59.950Z', sessionIds: [] };
let titles = [];

test('workspace titles strip old suffixes and mode glyphs, and add the glyph for their mode', () => {
  assert.equal(workspaceBaseTitle('github · Host Runtime'), 'github');
  assert.equal(workspaceBaseTitle('✦ github'), 'github');
  assert.equal(workspaceBaseTitle('↗ devbox2'), 'devbox2');
  assert.equal(workspaceBaseTitle('  ✦  github  '), 'github');
  assert.equal(workspaceModeTitle('host-runtime', 'github'), '✦ github');
  assert.equal(workspaceModeTitle('remote', 'devbox2'), '↗ devbox2');
  assert.equal(workspaceModeTitle('native', '✦ native'), 'native');
  assert.equal(workspaceModeTitle('remote', ''), '');
});

test('startup removes only the empty native sibling an older Host Runtime build created', async () => {
  assert.deepEqual((await run({ host, sibling })).deleted, ['sib']);
  assert.deepEqual((await run({ host, sibling: { ...sibling, createdAt: '2025-12-31T22:59:59.950Z' } })).deleted, [], 'a native workspace created earlier is kept');
  assert.deepEqual((await run({ host, sibling: { ...sibling, sessionIds: ['session-1'] } })).deleted, [], 'a native workspace with a session is kept');
  assert.deepEqual((await run({ host, sibling, records: [{ id: 'w2', mode: 'remote', mirrorPath: '/elsewhere', shellWorkspaceId: 'sib' }] })).deleted, [], 'a workspace another record owns is kept');
  assert.deepEqual((await run({ host: { ...host, title: 'local · Host Runtime' }, sibling })).deleted, ['sib'], 'an old suffix title is migrated and its sibling cleaned');
  assert.deepEqual((await run({ host: { ...host, title: '✦ local' }, sibling })).deleted, [], 'a new icon title is not migrated');
  assert.deepEqual((await run({ host, sibling: { ...sibling, title: 'other' } })).deleted, [], 'a different native workspace is kept');
});

test('startup gives plugin workspaces their mode glyph and removes the old Host Runtime suffix', async () => {
  titles = [];
  const legacy = await run({ host: { ...host, title: 'local' }, sibling: null });
  assert.deepEqual(titles, ['✦ local']);
  assert.deepEqual(legacy.configs, [[['w1', 'local']]], 'the stored title loses the old suffix');
  titles = [];
  const oldSuffix = await run({ host: { ...host, title: 'local · Host Runtime' }, sibling: null });
  assert.deepEqual(titles, ['✦ local']);
  assert.deepEqual(oldSuffix.configs, [[['w1', 'local']]]);
  titles = [];
  const newIcon = await run({ host: { ...host, title: '✦ local' }, sibling: null, workspaces: [{ id: 'w1', mode: 'host-runtime', mirrorPath: '/local', shellWorkspaceId: 'host', title: 'local' }] });
  assert.deepEqual(titles, []);
  assert.deepEqual(newIcon.configs, []);
});

test('startup gives remote workspaces their own mode glyph and keeps a custom name', async () => {
  const titles = [], configs = [];
  const remote = { id: 'remote-host', title: 'devbox2', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [], setTitle: async title => { titles.push(title); } };
  const snapshot = { workspaces: [{ id: 'w2', profileId: 'p1', title: '~', mirrorPath: '/mirror', remotePath: '/remote', shellWorkspaceId: 'remote-host' }] };
  const api = createWorkspaces({
    configuration: { snapshot: () => snapshot, update: async update => { const next = update(snapshot); snapshot.workspaces = next.workspaces; configs.push(next.workspaces.map(w => [w.id, w.title])); return next; } },
    registry: { get: id => id === remote.id ? remote : undefined, findByMainDirectory: async () => [remote], delete: async () => true },
    runtime: {}, ssh: {}, stateDir: '/tmp', bindings: {}, store: {}
  });
  await api.normalizeWorkspaceTitles();
  assert.deepEqual(titles, ['↗ devbox2']);
  assert.deepEqual(configs, [[['w2', 'devbox2']]], 'the generic stored title follows the name the workspace already had');
  titles.length = 0;
  remote.title = 'my remote';
  snapshot.workspaces = [{ ...snapshot.workspaces[0], title: 'my remote' }];
  await api.normalizeWorkspaceTitles();
  assert.deepEqual(titles, ['↗ my remote'], 'a name changed in DSH is kept under the remote icon');
  assert.deepEqual(configs, [[['w2', 'devbox2']]], 'and the stored title is not rewritten again');
});
