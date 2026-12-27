import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
// The Host's side of the same question: what the plugin's HTTP routes answer, and what its event listeners do, when
// something fails under them — and that nothing is left as a rejection nobody handles. The routes and the listeners are
// the real ones of lib/index.js, registered the way the app registers them, on the installed DSH runtime; what is stood
// in for is what the Host owns: the Session runtime (through the replacement createHost takes for it) and the transport
// of every route (a request and a response of Node, as the other Host contract tests use).
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('error-capture-host.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {mkdtemp, mkdir, realpath} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {Readable} from 'node:stream';
import {HTTP_BASE} from '../lib/protocol.js';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const [cordis, sessionModule, fsModule, configModule, hostModule] = installed ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'), import('../lib/config.js'), import('../lib/index.js')
]) : [];
const projectionModule = installed ? await import('@deepseek-ai/dsh-session-projection') : null;
const installedRequire = installed ? (await import('node:module')).createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;
const nativeListModule = installed ? await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href) : null;
async function nativeProjections(root) {
  await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
  // The app's session query, which registers the Session-list metadata projection the list and the Host read.
  await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
  const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery, agents: { get: () => undefined },
    attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5, 100);
  await list.initialize(); return list;
}
const profile = { id: 'p1', name: 'box', host: '10.0.0.5', user: 'me', port: 22, authMethod: 'kerberos', remoteRoot: '~' };
// What a route is given: a POST of JSON, and a response that remembers what was answered.
function exchange(route, method, args) {
  const request = Readable.from([Buffer.from(JSON.stringify(args))]);
  Object.assign(request, { method: 'POST', url: HTTP_BASE + '/api/' + method, headers: { 'x-requested-with': 'XMLHttpRequest' } });
  let status, payload, ended = 0;
  const response = { headersSent: false, writeHead(code) { status = code; this.headersSent = true; }, end(value) { ended++; if (value) payload = JSON.parse(value); } };
  const handled = route.handler(request, response).then(() => 'answered', error => ({ escaped: error }));
  return { handled, answer: () => ({ status, payload, ended }) };
}

if (!installed) {
  test('the Host answers a route whose work fails, and its listeners keep the app\u2019s flow, on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 120000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const unhandled = [];
  process.on('unhandledRejection', reason => unhandled.push(reason));

  async function fixture(replacements) {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-error-capture-')));
    const mirror = join(directory, 'workspaces', 'w1'); await mkdir(mirror, { recursive: true });
    const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
    await nativeProjections(root);
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const registry = await mountNativeWorkspaces(root, directory);
    const shell = await registry.create(mirror, 'remote');
    const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'p1', title: 'remote', remotePath: '~/proj', mirrorPath: mirror, shellWorkspaceId: shell.id, worktree: { owned: false } }] };
    const config = configModule.Config(raw);
    root.provide('profileContext', { dir: directory });
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async () => ({ agent: { session: null } }) });
    root.provide('configEditor', { edit: async (_entry, change) => { Object.assign(raw, change(raw)); } });
    root.provide('tools', { register: () => () => {} });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner-fixture' } } }) });
    // Every request is granted, so that each route is followed to its own work.
    root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
    const routes = []; root.provide('webServer', { register: route => { routes.push(route); return () => {}; } });
    // What the Host owns, stood in for: no SSH, no process, and a Session runtime that does only what each test says.
    const shutdowns = [];
    const runtime = {
      list: () => [], get: () => null,
      // The record of one Session cannot be read at all: not a failure the Host names, a fault under it.
      store: { get: id => { if (id === 'exploded') throw new TypeError('record lookup exploded'); return null; }, list: () => [] }, findActive: () => null,
      shutdownSession: async id => { shutdowns.push(id); }, detachTransports: async () => {}, shutdown: async () => {},
    };
    const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'error-capture-entry' } }) });
    await hostModule.apply(pluginContext, config, { runtimeFactory: () => runtime, sshFactory: () => ({ run: async () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'no ssh in this test' }), shutdown() {} }),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled' }), update: async () => {}, beforeSsh: async () => ({ enabled: false }), dispose() {} }),
      forwardSpawn: () => { throw new Error('no port forward is started in this test'); }, ...replacements });
    const route = routes.find(route => route.path === HTTP_BASE + '/api'); assert.ok(route, 'the API route is registered');
    return { route, runtime, shutdowns, pluginContext, async close() { await root.fiber.dispose(); } };
  }

  test('a route whose work throws — no code, no status — answers the failure in the Host\u2019s own form, and the next request is served', async () => {
    const f = await fixture();
    try {
      const coded = exchange(f.route, 'gitStatus', { sessionId: 'no-such-session', path: 'x' }); assert.equal(await coded.handled, 'answered');
      assert.equal(coded.answer().status, 400, 'a failure the Host names is answered as 400'); assert.equal(typeof coded.answer().payload.error.code, 'string'); assert.equal(coded.answer().payload.ok, false);
      const plain = exchange(f.route, 'acpState', { id: 'exploded' }); assert.equal(await plain.handled, 'answered');
      assert.deepEqual(plain.answer(), { status: 400, payload: { ok: false, error: { code: 'remote_ssh_error', message: 'record lookup exploded' } }, ended: 1 }, 'an exception the Host did not name is answered as one failure, once');
      const next = exchange(f.route, 'listProfiles', {}); assert.equal(await next.handled, 'answered');
      assert.equal(next.answer().status, 200, 'the route still serves after a failure'); assert.equal(next.answer().payload.ok, true);
      const stream = exchange(f.route, 'acpAttach', { sessionId: 'no-such-session' }); assert.equal(await stream.handled, 'answered');
      assert.equal(stream.answer().payload.ok, false, 'a stream that cannot be attached answers as a failure, in JSON'); assert.equal(typeof stream.answer().payload.error.code, 'string');
    } finally { await f.close(); }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled.map(String), [], 'no rejection is left unhandled');
  });

  test('batch stop reconnects to active durable work only, never to an idle or sleeping Session', async () => {
    const resumed = [], cancelled = [], released = [];
    const records = ['busy', 'idle', 'sleeping', 'closed'].map(id => ({ id, dshSessionId: id, remoteExecution: { taskStatus: id === 'closed' ? 'closed' : 'ready', busy: id !== 'idle', sleeping: id === 'sleeping' } }));
    const f = await fixture({ runtimeFactory: () => ({ list: ({ dshSessionId }) => records.filter(row => row.dshSessionId === dshSessionId),
      findActive: () => null, store: { list: () => [], get: () => null }, get: () => null,
      resume: async (id, options) => { resumed.push([id, options]); return { id, cancel: async () => { cancelled.push(id); } }; },
      shutdownSession: async id => { released.push(id); }, shutdown: async () => {}, detachTransports: async () => {}, sideChats: { endOfSource: async () => {} },
    }) });
    try {
      await f.pluginContext.parallel('workspace/session-stop', { sessionIds: records.map(row => row.id) });
      assert.deepEqual(resumed, [['busy', { wake: false }]]); assert.deepEqual(cancelled, ['busy']); assert.deepEqual(released, ['busy']);
    } finally { await f.close(); }
  });
  test('archiving a conversation still ends its remote session when ending its side conversation fails', async () => {
    let active = null; const shutdowns = [];
    const f = await fixture({ runtimeFactory: () => ({
      list: () => [{ id: 'a1', dshSessionId: 's1' }], get: () => null, store: { get: () => null, list: () => [] },
      findActive: id => id === 's1' ? active : null,
      shutdownSession: async id => { shutdowns.push(id); }, detachTransports: async () => {}, shutdown: async () => {},
      sideChats: { endOfSource: async () => { throw new Error('side conversation cleanup failed'); } },
    }) });
    try {
      // The session the runtime has live: starting a turn, and able to be told to stop it.
      const cancels = [];
      active = { alive: true, id: 'a1', dshSessionId: 's1', agent: 'claude', cancel: () => { cancels.push('a1'); return Promise.resolve(); }, state: () => ({ id: 'a1', status: 'starting', agent: 'claude', busy: false, pendingTurns: 0 }) };
      // What the app asks before it archives without stopping work: whether this conversation is busy.
      const activity = await f.pluginContext.waterfall('workspace/session-activity', { sessionId: 's1' }, () => Promise.resolve([]));
      assert.deepEqual(activity, [{ kind: 'remote-acp', items: [{ id: 'a1', label: 'claude' }] }], 'the conversation is reported as busy, so the app does not archive it as idle');
      // What the app asks once it has archived: the listeners are run as the app runs them, all of them, failures included.
      await f.pluginContext.parallel('workspace/session-archived', { sessionId: 's1' });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(shutdowns, ['a1'], 'the remote session is ended although the side conversation could not be');
      // What the app asks to stop a conversation's work: the remote turn is told to stop.
      await assert.rejects(f.pluginContext.parallel('workspace/session-stop', { sessionIds: ['unrelated', 's1'] }));
      assert.deepEqual(shutdowns, ['a1', 'a1'], 'a failing side cleanup does not prevent releasing the stopped Session');
      assert.deepEqual(cancels, ['a1'], 'the remote session is told to stop');
    } finally { await f.close(); }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled.map(String), [], 'no rejection is left unhandled');
  });
}
