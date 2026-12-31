import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('modern-host.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, readFile, writeFile, mkdir, realpath, chmod, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { EventEmitter } from 'node:events';
import { createNativeSession } from './helpers/native-session.mjs';
import { HTTP_BASE } from '../lib/protocol.js';
import { IMAGE_ATTACHMENT_LIMIT } from '../lib/file-attachments.js';
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'),
  import('../lib/config.js'), import('../lib/index.js'), import('../lib/bindings.js'), import('../lib/workspace-backend.js'), import('../lib/files.js'), import('../lib/ssh.js')
]) : [];
const [cordis, sessionModule, fsModule, configModule, hostModule, bindingModule, backendModule, filesModule, sshModule] = modules;
const projectionModule = installed ? await import('@deepseek-ai/dsh-session-projection') : null;
const acpModule = installed ? await import('../lib/acp.js') : null;
const sideChatModule = installed ? await import('../lib/side-chats.js') : null;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;
const nativeListModule = installed ? await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href) : null;
async function nativeProjections(root) {
  await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
  // The app's session query, which registers the Session-list metadata projection the list and the Host read.
  await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
  const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
    agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5, 100);
  await list.initialize(); return list;
}
const local = async () => mkdtemp(join(tmpdir(), 'modern-remote-host-'));
const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };

function runtimeFixture({ storeList = false } = {}) {
  const live = new Map(), saved = new Map(), control = { options: [], list: [], delete: [], created: [], status: [], read: [], capabilities: null, failAgentStatus: false };
  const calls = { create: 0, resume: 0, shutdown: 0, probe: 0, prepare: 0, list: 0, sessionOptions: 0, sessionList: 0, sessionDelete: 0,
    sessionStatus: 0, providers: 0, authStatus: 0, quotaStatus: 0, agentCapabilities: 0, readSession: 0 };
  const capabilities = { agentCapabilities: { sessionCapabilities: { options: {}, additionalDirectories: {}, systemPrompt: { mode: { override: {} } },
      mcp: { http: {}, stdio: {}, acp: {} }, list: {}, resume: {}, delete: {}, status: {} }, providers: {}, auth: { status: {} }, quota: {} },
    meta: { sessionRead: { supported: true, subagents: {}, filters: { subagents: {} } } } };
  control.capabilities = capabilities;
  control.originalCapabilities = capabilities;
  const runtime = {
    store: { get: id => saved.get(id), upsert: value => saved.set(value.id, structuredClone(value)), readEvents: () => ({ events: [] }), ...(storeList ? { list: () => [...saved.values()] } : {}) }, get: id => live.get(id), findActive: sid => [...live.values()].find(s => s.dshSessionId === sid), forkOperation: () => null,
    detach: async id => { const session=live.get(id); if(session)await session.dispose(); live.delete(id); },
    list: args => { calls.list++; return [...saved.values()].filter(s => !args?.dshSessionId || s.dshSessionId === args.dshSessionId); },
    preparationPlan: () => ({ nodeRequirement: '>=22', packages: ['@agentclientprotocol/sdk@2.16.1'], payload: { runtimeDir: '~/.local/share/dsh-remote-acp/v1' } }),
    probeRemote: async () => { calls.probe++; return { cwd: '/remote/repo', ok: true }; },
    sessionOptions: async args => { calls.sessionOptions++; control.options.push(args); return { configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'm1' }] }, { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'low' }, { value: 'high', name: 'high' }] }], availableCommands: [], capabilities }; },
    sessionList: async args => { calls.sessionList++; control.list.push(args); return { sessions: [{ sessionId: 'remote-1', cwd: '/remote/repo', title: 'Existing', updatedAt: '2026-01-01T00:00:00.000Z' }], nextCursor: 'next-page', capabilities }; },
    sessionDelete: async args => { calls.sessionDelete++; control.delete.push(args.sessionId); return {}; },
    sessionStatus: async args => { calls.sessionStatus++; control.status.push(args.sessionId); return { status: 'saved', state: 'idle', capabilities }; },
    providers: async () => { calls.providers++; if (control.failAgentStatus) throw Object.assign(new Error('providers unavailable'), {code: 'providers_failed'}); return { providers: [{ providerId: 'main', supported: ['anthropic'], current: { apiType: 'anthropic', baseUrl: 'https://api.anthropic.com' } }] }; },
    authStatus: async () => { calls.authStatus++; return { state: 'authenticated', accounts: [{ label: 'Claude subscription', description: 'OAuth token', active: true }] }; },
    quotaStatus: async () => { calls.quotaStatus++; return { pools: [] }; },
    agentCapabilities: async () => { calls.agentCapabilities++; return { capabilities: control.capabilities }; },
    readSession: async args => { calls.readSession++; control.read.push(args); return { frames: [{ sessionId: 'remote-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'native hello' } } }, { sessionId: 'remote-1:subagent:child-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'child hello' } } }], capabilities }; },
    prepareRemote: async (_args, confirmation) => { assert.equal(confirmation.confirmed, true); calls.prepare++; return { ok: true }; },
    create: async options => {
      calls.create++;
      control.created.push(options);
      const controller = { ready: Promise.resolve({ sessionId: 'remote-' + calls.create, protocolCwd: '/remote/repo', initialize: { agentCapabilities: { sessionCapabilities: { delete: {}, list: {}, fork: {} }, providers: {}, auth: { status: {} }, quota: {} }, _meta: { sessionRead: { supported: true } } }, sessionResponse: { modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }, { id: 'auto' }] } } }), setMode: async () => ({}), prompt: async () => ({ stopReason: 'end_turn' }), cancel: async () => true, dispose: async () => {}, close: async () => {} };
      const session = new acpModule.AcpSession({ ...options, id: 'a' + calls.create, connectImpl: () => controller });
      await session.start(); live.set(session.id, session); saved.set(session.id, session.state()); return session;
    },
    resume: async id => {
      calls.resume++;
      const session = live.get(id);
      if (!session) throw Error('Fixture session is missing');
      session.status = 'ready';
      return session;
    },
    close: async (id, args = {}) => {
      const session = live.get(id); if (session) await session.close();
      const state = session?.state() || saved.get(id);
      assert.equal(args.preserveHistory, true);
      saved.set(id, { ...state, status: 'closed', closedAt: Date.now(), resumable: false }); live.delete(id);
      return { ok: true, closed: true, removed: false, historyPreserved: true, dshSessionId: state.dshSessionId };
    },
    shutdownSession: async id => { await live.get(id)?.dispose(); live.delete(id); }, shutdown: async () => { calls.shutdown++; for (const session of live.values()) await session.dispose(); live.clear(); },
    events: () => ({ events: [], cursor: { generation: 'g', seq: 0 }, reset: false, hasMore: false })
  };
  return { runtime, calls, saved, control };
}
async function fixture({ workspaceBackend = 'claude', blank = true, runtimeFactory, subagents, ownerSleep, sshFactory } = {}) {
  const directory = await local(); const mirror = join(directory, 'mirror'); await mkdir(mirror);
  const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
  const list = await nativeProjections(root);
  await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
  const registry = await mountNativeWorkspaces(root, directory);
  const shell = await registry.create(mirror, 'remote');
  const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'p1', title: 'remote', remotePath: '/remote/repo', mirrorPath: mirror, shellWorkspaceId: shell.id, backend: { type: workspaceBackend, permission: 'plan' } }], ...(ownerSleep ? { ownerSleep } : {}) };
  const config = configModule.Config(raw);
  let writes = 0;
  const { runtime, calls, saved, control } = runtimeFixture({ storeList: !!ownerSleep });
  root.provide('profileContext', { dir: directory });
  if (subagents) root.provide('subagents', subagents);
  root.provide('attachments', { admitPromptContent: async parts => parts });
  root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
  root.provide('configEditor', { edit: async (_entry, change) => {
    writes++; const next = change(raw); Object.assign(raw, next);
    const refs = configModule.Config(next); for (const key of Object.keys(refs)) config[key] = refs[key];
  } });
  const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'offline-entry' } }) });
  const sleepCalls = [], kerberosCalls = [];
  const sleepInhibitorFactory = () => ({ update: value => sleepCalls.push(value), dispose: () => sleepCalls.push('disposed'), get active() { return false; } });
  let kerberosState = { enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' };
  const kerberosManagerFactory = () => ({
    state: () => ({ ...kerberosState }),
    update: async value => { kerberosCalls.push(value); kerberosState = { ...kerberosState, ...value, phase: value.enabled ? 'idle' : 'disabled' }; },
    beforeSsh: async () => kerberosState, dispose: () => kerberosCalls.push('disposed')
  });
  let runtimeOptions;
  const host = await hostModule.createHost(pluginContext, config, { runtimeFactory: options => { runtimeOptions = options; return runtimeFactory ? runtimeFactory(options) : runtime; }, sshFactory: sshFactory || (() => ({ run: async () => { throw Error('Unexpected SSH'); }, shutdown() {} })), sleepInhibitorFactory, kerberosManagerFactory });
  return { shell, directory, mirror, root, list, raw, config, host, runtime, calls, saved, control, runtimeOptions, sleepCalls, kerberosCalls, writes: () => writes, async close() { await host.dispose(); await root.fiber.dispose(); } };
}

if (!installed) {
  test('modern Host contracts execute against the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
test('Host activation and disposal expose current bounded-lifecycle timings', async () => {
  const f = await fixture();
  try {
    assert.ok(Number.isFinite(f.host.performanceTimings.totalMs)); assert.ok(Number.isFinite(f.host.performanceTimings.actionsMs));
    assert.notEqual(f.host.performanceTimings, f.host.performanceTimings);
    await f.host.dispose();
    const timings = f.host.performanceTimings;
    for (const key of ['stopActionsMs', 'shutdownRuntimeMs', 'flushRecorderMs', 'disposeMs']) assert.ok(Number.isFinite(timings[key]), key);
    await f.host.dispose();
  } finally { await f.close(); }
});
test('detached idle policy is off by default and follows the saved Agent allow-list', { skip: !installed }, async () => {
  const off = await fixture();
  try { assert.equal(off.runtimeOptions.resolveDetachedIdleMs('claude'), 0); } finally { await off.close(); }
  const on = await fixture({ ownerSleep: { enabled: true, autoAgents: ['claude'], detachedIdleMs: 60_000, idleMs: 0, sweepIntervalMs: 0, hibernateSpacingMs: 0, minPromptedTurns: 0, verifyPerSweepPerHost: 1 } });
  try {
    assert.equal(on.runtimeOptions.resolveDetachedIdleMs('claude'), 60_000);
    assert.equal(on.runtimeOptions.resolveDetachedIdleMs('codex'), 0);
  } finally { await on.close(); }
});
test('detached owner inspection reconciles a sleeping receipt and reports an unverifiable helper', { skip: !installed }, async t => {
  const f = await fixture({ ownerSleep: { enabled: true, autoAgents: ['claude'], detachedIdleMs: 60_000, idleMs: 0, sweepIntervalMs: 0, hibernateSpacingMs: 0, minPromptedTurns: 0, verifyPerSweepPerHost: 1 } });
  const bin = join(f.directory, 'bin'); await mkdir(bin);
  const ssh = join(bin, 'ssh');
  await writeFile(ssh, [
    '#!/usr/bin/env node',
    'let text = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", chunk => {',
    '  text += chunk;',
    '  const lines = text.split("\\n");',
    '  if (lines.length < 3) return;',
    '  if (process.env.FAKE_SSH_FAIL === "1") {',
    '    process.stdout.write(JSON.stringify({ v: 1, type: "fatal", error: { code: "fixture_error" } }) + "\\n");',
    '    return;',
    '  }',
    '  const bootstrap = JSON.parse(lines[0]); const attach = JSON.parse(lines[1]);',
    '  const binding = bootstrap.identity.binding;',
    '  process.stdout.write(JSON.stringify({ v: 1, type: "attached", id: attach.id, epoch: attach.epoch,',
    '    generation: binding.generation, binding, headSeq: attach.afterSeq, sleeping: true,',
    '    terminal: false, ownerAlive: false, state: { status: "detached" }, sleptAt: 123 }) + "\\n");',
    '});',
  ].join('\n'), { mode: 0o755 });
  await chmod(ssh, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = bin + ':' + originalPath;
  t.after(() => { process.env.PATH = originalPath; delete process.env.FAKE_SSH_FAIL; });
  const record = () => {
    const id = randomUUID();
    return { id, dshSessionId: 'session-' + randomUUID(), profileId: profile.id, agent: 'claude', status: 'ready', updatedAt: 0,
      remoteExecution: { protocol: 'dsh-acp-broker/1', id, epoch: randomUUID(), token: 'a'.repeat(64), lastRemoteSeq: 0,
        binding: { profileId: profile.id, host: profile.host, user: profile.user, port: 22, proxyJump: '', generation: randomUUID(), agent: 'claude', remotePath: '/remote/repo', remoteRuntimeDir: '~/.local/share/dsh-remote-acp/v1' } } };
  };
  try {
    const first = record(); f.runtime.store.upsert(first);
    const reconciled = [];
    f.runtime.reconcileDetachedSleep = async (seen, evidence) => { reconciled.push({ seen, evidence }); return true; };
    const observed = await f.host.ownerGovernor.sweep();
    assert.equal(observed.results.verified, 1, JSON.stringify(observed));
    assert.equal(reconciled.length, 1);
    assert.equal(reconciled[0].seen.id, first.id);
    assert.equal(reconciled[0].evidence.kind, 'sleeping');
    assert.equal(reconciled[0].evidence.id, first.remoteExecution.id);
    f.saved.delete(first.id);
    process.env.FAKE_SSH_FAIL = '1';
    f.runtime.store.upsert(record());
    const failed = await f.host.ownerGovernor.sweep();
    assert.equal(failed.results.verify_failed, 1);
    assert.equal(f.host.ownerGovernor.metrics().verifications.verifyFailed, 1);
  } finally { await f.close(); }
});
test('explicit close requires original identity and confirmation, retains history, and reopens without remote execution', async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'close-fixture', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    const args = { id: started.session.id, dshSessionId: native.id, confirm: true };
    await assert.rejects(f.host.api.acpClose({ ...args, confirm: false }), { code: 'confirmation_required' });
    await assert.rejects(f.host.api.acpClose({ ...args, dshSessionId: 'other' }), { code: 'binding_mismatch' });
    await assert.rejects(f.host.api.acpClose({ ...args, sessionId: 'other' }), { code: 'binding_mismatch' });
    const close = f.runtime.close;
    f.runtime.close = async () => { throw Object.assign(new Error('unconfirmed remote owner'), { code: 'remote_broker_lost' }); };
    await assert.rejects(f.host.api.acpClose(args), { code: 'remote_broker_lost' });
    assert.equal(f.runtime.get(args.id).alive, true); assert.ok(f.runtime.store.get(args.id));
    f.runtime.close = close;
    const ended = await f.host.api.acpClose(args);
    assert.equal(ended.session.status, 'closed'); assert.equal(ended.historyPreserved, true); assert.equal(f.writes(), 0);
    const before = { create: f.calls.create, probe: f.calls.probe };
    await f.root.workspaceRegistry.archiveSession(native.id);
    assert.equal((await f.host.api.acpResume(args)).session.status, 'closed');
    assert.equal((await f.host.api.acpStart({ dshSessionId: native.id })).session.status, 'closed');
    assert.equal((await f.host.api.acpEvents(args)).ok, true);
    assert.deepEqual({ create: f.calls.create, probe: f.calls.probe }, before);
    await assert.rejects(f.host.api.acpSetMode({ ...args, modeId: 'plan' }), { code: 'session_closed' });
    assert.equal((await f.host.api.sessionBackend({ sessionId: native.id })).backend.type, 'claude');
  } finally { await f.close(); }
});
test('cold starts single-flight and reuse exact successful preflights with explicit invalidation', { skip: !installed }, async () => {
  const f = await fixture();
  const start = async title => {
    const native = await createNativeSession(f.root, title, { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    return { native, started: await f.host.api.acpStart({ dshSessionId: native.id }) };
  };
  try {
    const [first, second] = await Promise.all([start('preflight-a'), start('preflight-b')]);
    assert.equal(f.calls.probe, 1); assert.equal(f.calls.create, 2);
    await start('preflight-cached'); assert.equal(f.calls.probe, 1); assert.equal(f.calls.create, 3);
    await f.host.api.acpPreflight({ sessionId: first.native.id }); assert.equal(f.calls.probe, 2);
    await f.host.api.acpPrepareRuntime({ sessionId: first.native.id, confirm: true });
    await start('preflight-after-prepare'); assert.equal(f.calls.probe, 3); assert.equal(f.calls.prepare, 1);
    await f.host.api.saveProfile({ ...profile, name: 'invalidates-runtime-cache' });
    await start('preflight-after-profile'); assert.equal(f.calls.probe, 4); assert.equal(f.calls.create, 5);
    assert.ok(second.started.session.id);
  } finally { await f.close(); }
});
test('failed preflight is not cached and start failures retain preparation guidance', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'preflight-failure', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const original = f.runtime.probeRemote;
    f.runtime.probeRemote = async options => { if (f.calls.probe === 0) { f.calls.probe++; throw Object.assign(new Error('prepare required'), { code: 'remote_prepare_required' }); } return original(options); };
    await assert.rejects(f.host.api.acpStart({ dshSessionId: native.id }), error => {
      assert.equal(error.code, 'remote_prepare_required'); assert.equal(error.details.needsPrepare, true); assert.ok(error.details.preparation); return true;
    });
    assert.equal(f.calls.create, 0); assert.equal(f.calls.probe, 1);
    await f.host.api.acpStart({ dshSessionId: native.id });
    assert.equal(f.calls.create, 1); assert.equal(f.calls.probe, 2);
    const resumed = await f.host.api.acpStart({ dshSessionId: native.id }); assert.ok(resumed.session.id); assert.equal(f.calls.probe, 2);
    const second = await createNativeSession(f.root, 'stale-cached-runtime', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: second.id, backend: { type: 'claude', permission: 'plan' } });
    const create = f.runtime.create; f.runtime.create = async () => { throw Object.assign(new Error('runtime changed'), { code: 'remote_prepare_required' }); };
    await assert.rejects(f.host.api.acpStart({ dshSessionId: second.id }), error => error.details?.needsPrepare === true);
    assert.equal(f.calls.probe, 2);
    f.runtime.create = create; await f.host.api.acpStart({ dshSessionId: second.id });
    assert.equal(f.calls.probe, 3); assert.equal(f.calls.create, 2);
  } finally { await f.close(); }
});
test('a failure the Host answers carries the Agent\'s reason as a field of its own, and nothing when the Agent gave none', { skip: !installed }, () => {
  // The answer to opening a side conversation beside a Hermes conversation that is in a turn.
  assert.deepEqual(hostModule.failure(Object.assign(new Error('Internal error · session_busy'), { code: -32603, reason: 'session_busy' })),
    { ok: false, error: { code: -32603, message: 'Internal error · session_busy', reason: 'session_busy' } });
  // An Agent that gave no reason: the answer is as it was.
  assert.deepEqual(hostModule.failure(Object.assign(new Error('Internal error'), { code: -32603 })), { ok: false, error: { code: -32603, message: 'Internal error' } });
  assert.deepEqual(hostModule.failure(new Error('Connection profile is unavailable')), { ok: false, error: { code: 'remote_ssh_error', message: 'Connection profile is unavailable' } });
  assert.deepEqual(hostModule.failure(Object.assign(new Error('Remote preparation is required'), { code: 'remote_prepare_required', reason: 42 })),
    { ok: false, error: { code: 'remote_prepare_required', message: 'Remote preparation is required', needsPrepare: true, nodeRequirement: '>=22' } });
});

test('modern Config consists only of current volatile fields', { skip: !installed }, () => {
  const value = configModule.Config({});
  assert.deepEqual(Object.keys(value).sort(), ['connectionReuse', 'hostRuntime', 'kerberosAutoRefresh', 'ownerSleep', 'preventHostSleep', 'profiles', 'remoteSubagents', 'schemaVersion', 'workspacesV3']);
  for (const reference of Object.values(value)) assert.equal(typeof reference.get, 'function');
  assert.equal(value.schemaVersion.get(), 3); assert.deepEqual(value.workspacesV3.get(), []); assert.equal(value.preventHostSleep.get(), true);
  assert.equal(value.kerberosAutoRefresh.get(), false);
  assert.deepEqual(value.remoteSubagents.get(), configModule.remoteSubagentDefaults());
});
test('Host preferences persist independently and synchronize the Kerberos manager', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const initial = await f.host.api.getHostPreferences({});
    assert.equal(initial.preventHostSleep, true); assert.equal(initial.kerberosAutoRefresh, false); assert.equal(initial.kerberos.phase, 'disabled');
    assert.deepEqual(initial.remoteSubagents, configModule.remoteSubagentDefaults());
    assert.deepEqual(initial.hostRuntime, configModule.hostRuntimeDefaults());
    assert.equal(f.sleepCalls[0], true);
    assert.equal((await f.host.api.saveHostPreferences({ preventHostSleep: false })).preventHostSleep, false);
    assert.equal(f.sleepCalls.at(-1), false); assert.equal(f.raw.preventHostSleep, false); assert.equal(f.raw.kerberosAutoRefresh, false);
    const enabled = await f.host.api.saveHostPreferences({ kerberosAutoRefresh: true });
    assert.equal(enabled.ok, true); assert.equal(enabled.preventHostSleep, false); assert.equal(enabled.kerberosAutoRefresh, true);
    assert.equal(enabled.kerberos.enabled, true); assert.equal(enabled.kerberos.managed, false);
    assert.equal(f.raw.preventHostSleep, false); assert.equal(f.raw.kerberosAutoRefresh, true);
    const sleep = await f.host.api.saveHostPreferences({ preventHostSleep: true });
    assert.equal(sleep.kerberosAutoRefresh, true); assert.equal(f.raw.kerberosAutoRefresh, true);
    const runtime = await f.host.api.saveHostPreferences({ hostRuntime: { defaultProfileId: 'p1', autoContinue: true, keepAwake: false } });
    assert.deepEqual(runtime.hostRuntime, { defaultProfileId: 'p1', autoContinue: true, keepAwake: false });
    assert.deepEqual(f.raw.hostRuntime, { defaultProfileId: 'p1', autoContinue: true, keepAwake: false });
    for (const hostRuntime of [null, 'x', { autoContinue: 'yes' }, { unknown: true }]) await assert.rejects(f.host.api.saveHostPreferences({ hostRuntime }), error => ['invalid_preference', 'invalid_host_runtime'].includes(error.code));
    for (const value of [{}, { unknown: true }, { preventHostSleep: 'no' }, { kerberosAutoRefresh: 1 }]) await assert.rejects(f.host.api.saveHostPreferences(value), { code: 'invalid_preference' });
    await f.host.api.saveProfile({ ...profile, authMethod: 'kerberos' });
    assert.deepEqual(f.kerberosCalls.at(-1), { enabled: true, managed: true });
    await f.host.api.saveHostPreferences({ kerberosAutoRefresh: false });
    await f.host.api.deleteProfile({ id: 'p1' }).catch(() => {});
  } finally { await f.close(); }
  assert.equal(f.kerberosCalls.at(-1), 'disposed');
});
test('existing connection targets are immutable and deleted ids cannot be reused', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    for (const patch of [{ host: 'other.invalid' }, { user: 'other-user' }, { port: 2222 }, { proxyJump: 'other-jump' }]) {
      await assert.rejects(f.host.api.saveProfile({ ...profile, ...patch }), { code: 'profile_target_immutable' });
    }
    await assert.rejects(f.host.api.saveProfile({ ...profile, id: 'unknown-id' }), { code: 'profile_not_found' });
    await assert.rejects(f.host.api.saveProfile({ ...profile, id: '' }), { code: 'profile_not_found' });
    assert.equal(f.writes(), 0); assert.equal(f.calls.probe, 0); assert.equal(f.calls.create, 0);
    await f.host.api.saveProfile({ id: 'p1', name: 'renamed', remoteRoot: '~/different', keyPath: '/fixture/key', authMethod: 'kerberos' });
    assert.equal(f.writes(), 1); assert.equal(f.raw.profiles[0].host, profile.host);
    const { id: _ignored, ...newInput } = profile;
    const created = await f.host.api.saveProfile(newInput); assert.notEqual(created.id, 'p1');
    await f.host.api.deleteProfile({ id: created.id }); const writes = f.writes();
    await assert.rejects(f.host.api.saveProfile({ ...profile, id: created.id }), { code: 'profile_not_found' });
    assert.equal(f.writes(), writes); assert.equal(f.calls.probe, 0); assert.equal(f.calls.create, 0);
  } finally { await f.close(); }
});
test('remote subagents register with the subagent runtime, follow saved switches, and unregister on disable and Host disposal', { skip: !installed }, async () => {
  const providers = new Map(), changes = [];
  const service = { registerProvider(provider) {
    assert.equal(providers.has(provider.name), false, 'a provider name is registered once');
    providers.set(provider.name, provider); changes.push('+' + provider.name);
    return () => { providers.delete(provider.name); changes.push('-' + provider.name); };
  } };
  const f = await fixture({ subagents: service });
  try {
    assert.deepEqual([...providers.keys()], ['remote-ssh-claude', 'remote-ssh-codex', 'remote-ssh-pi']);
    for (const provider of providers.values()) {
      assert.equal(provider.inheritsParentContext, false);
      assert.deepEqual(provider.capabilities, { agentOptions: false, agentPreset: false, depthLimit: false });
    }
    const initial = (await f.host.api.getHostPreferences({})).remoteSubagents;
    assert.equal(initial.claude.permission, 'bypass'); assert.equal(initial.startTimeoutSeconds, 90);
    const off = await f.host.api.saveRemoteSubagents({ ...initial, codex: { enabled: false, permission: 'bypass' } });
    assert.equal(off.ok, true); assert.equal(off.remoteSubagents.codex.enabled, false);
    assert.deepEqual([...providers.keys()], ['remote-ssh-claude', 'remote-ssh-pi']);
    const on = await f.host.api.saveRemoteSubagents({ ...off.remoteSubagents, codex: { enabled: true, permission: 'plan' } });
    assert.equal(providers.has('remote-ssh-codex'), true);
    // bypass confirmation is required when an Agent moves to bypass, and not otherwise
    const plans = await f.host.api.saveRemoteSubagents({ ...on.remoteSubagents, claude: { enabled: true, permission: 'plan' } });
    assert.equal(plans.remoteSubagents.claude.permission, 'plan'); assert.equal(f.raw.remoteSubagents.claude.permission, 'plan');
    await assert.rejects(f.host.api.saveRemoteSubagents({ ...plans.remoteSubagents, claude: { enabled: true, permission: 'bypass' }, confirmBypass: false }), { code: 'confirmation_required' });
    const bypassed = await f.host.api.saveRemoteSubagents({ ...plans.remoteSubagents, claude: { enabled: true, permission: 'bypass' }, confirmBypass: true });
    assert.equal(bypassed.remoteSubagents.claude.permission, 'bypass');
    await assert.rejects(f.host.api.saveRemoteSubagents({ ...bypassed.remoteSubagents, defaultWorkspaceId: 'missing' }), { code: 'workspace_not_found' });
    for (const bad of [[], { ...bypassed.remoteSubagents, confirmBypass: 'yes' }, { ...bypassed.remoteSubagents, maxConcurrent: -1 }, { ...bypassed.remoteSubagents, unknown: true }]) {
      await assert.rejects(f.host.api.saveRemoteSubagents(bad), { code: 'invalid_remote_subagents' });
    }
    const chosen = await f.host.api.saveRemoteSubagents({ ...bypassed.remoteSubagents, defaultWorkspaceId: 'w1' });
    assert.equal(chosen.remoteSubagents.defaultWorkspaceId, 'w1');
    await f.host.dispose();
    assert.deepEqual([...providers.keys()], []);
    assert.ok(changes.includes('-remote-ssh-claude'));
  } finally { await f.close(); }
});
test('remote workspaces omit backend and reject workspace-level selection without side effects', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    assert.equal(configModule.normalizeBackend().type, 'dsh');
    assert.equal(configModule.normalizeRemoteBackend().type, 'claude');
    assert.throws(() => configModule.Config({ ...f.raw, workspacesV3: [{ ...f.raw.workspacesV3[0], backend: { type: 'dsh' } }] }));
    await assert.rejects(f.host.api.createRemoteWorkspace({ profileId: 'p1', remotePath: '/remote/no-dsh', backend: { type: 'dsh' } }), { code: 'workspace_backend_unsupported' });
    await assert.rejects(f.host.api.updateWorkspace({ id: 'w1', backend: { type: 'dsh' } }), { code: 'workspace_backend_unsupported' });
    assert.equal(f.writes(), 0); assert.equal(f.calls.probe, 0); assert.equal(f.calls.create, 0);
    const created = await f.host.api.createRemoteWorkspace({ profileId: 'p1', remotePath: '/remote/default' });
    assert.equal(Object.hasOwn(created.workspace, 'backend'), false);
    assert.equal(f.root.workspaceRegistry.get(created.workspaceId).title, '↗ ' + created.workspace.title, 'the DSH workspace carries the remote mode icon');
    assert.doesNotMatch(f.root.workspaceRegistry.get(created.workspaceId).title, /Host Runtime/);
    assert.equal(Object.hasOwn(f.config.workspacesV3.get().find(w => w.id === created.workspace.id), 'backend'), false);
    const reused = await f.host.api.createRemoteWorkspace({ profileId: 'p1', remotePath: '/remote/repo' });
    assert.equal(reused.mirrorPath, await realpath(f.mirror));
    assert.equal(reused.workspace.mirrorPath, reused.mirrorPath);
  } finally { await f.close(); }
});
test('real native LocalFileSystem remains unchanged after Host construction and disposal', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const fs = f.root.fs; const names = ['resolve', 'readText', 'writeText', 'stat', 'lstat', 'editText'];
    for (const name of names) assert.equal(Object.hasOwn(fs, name), false);
    const target = await fs.resolve(join(f.directory, 'native.txt'));
    const result = await fs.writeText(target, 'native'); assert.equal(result.after, 'native');
    assert.equal(await fs.readText(target), 'native'); assert.equal((await fs.stat(target)).size, 6);
    await f.host.dispose();
    for (const name of names) assert.equal(Object.hasOwn(fs, name), false);
    await fs.writeText(target, 'after'); assert.equal(await fs.readText(target), 'after');
  } finally { await f.close(); }
});
test('local Session resolution never touches ACP store or unrelated broken roots', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const file = join(f.directory, 'not-directory'); await writeFile(file, 'fixture');
    f.config.workspacesV3 = { get: () => [{ mirrorPath: join(file, 'child') }] };
    const session = await createNativeSession(f.root, 'local-fixture', { meta: { cwd: f.directory } });
    f.runtime.list = () => { throw Error('ACP store must not be read'); };
    const value = await f.host.api.sessionBackend({ sessionId: session.id });
    assert.equal(value.remote, false); assert.equal(value.backend.type, 'dsh');
    assert.equal(value.capabilities.attachments.maxImageBytes, IMAGE_ATTACHMENT_LIMIT);
  } finally { await f.close(); }
});
test('blank Sessions require explicit selection and never inherit legacy workspace defaults', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const first = await createNativeSession(f.root, 'first', { workspace: f.shell, meta: { cwd: f.mirror } });
    for (const value of [await f.host.api.sessionBackend({ sessionId: first.id }), await f.host.sessionStatus(first.id)]) {
      assert.equal(value.remote, true); assert.equal(value.selectionRequired, true); assert.equal(value.backend, null); assert.equal(value.binding, null);
    }
    await assert.rejects(readFile(join(f.host.stateDir, 'bindings.json')), { code: 'ENOENT' });
    await assert.rejects(f.host.api.acpStart({ dshSessionId: first.id }), { code: 'backend_selection_required' });
    await assert.rejects(f.host.api.acpPreflight({ sessionId: first.id }), { code: 'backend_selection_required' });
    await assert.rejects(f.host.api.acpPrepareRuntime({ sessionId: first.id, confirm: true }), { code: 'backend_selection_required' });
    assert.deepEqual((await f.host.api.acpList({ dshSessionId: first.id })).sessions, []);
    const actions = await f.host.api.sessionActions({ sessionId: first.id });
    assert.equal(actions.remote, true); assert.equal(actions.selectionRequired, true); assert.equal(actions.canFork, false);
    await assert.rejects(f.host.api.sessionFork({ sessionId: first.id, operationId: 'unselected-fork' }), { code: 'backend_not_acp' });
    assert.equal(f.calls.create, 0); assert.equal(f.calls.probe, 0); assert.equal(f.calls.prepare, 0); assert.equal(f.calls.list, 0);
    const selected = await f.host.api.selectSessionBackend({ sessionId: first.id, backend: { type: 'codex', permission: 'plan' } });
    assert.equal(selected.selectionRequired, false); assert.equal(selected.backend.type, 'codex'); assert.equal(selected.binding, null);
    assert.equal(f.calls.create, 0); assert.equal(f.calls.probe, 0);
    const stored = new bindingModule.BackendBindings(join(f.host.stateDir, 'bindings.json'));
    assert.equal((await stored.get(first.id)).backend.type, 'codex');
    const started = await f.host.api.acpStart({ dshSessionId: first.id }); assert.equal(started.session.agent, 'codex');
    await f.host.api.updateWorkspace({ id: 'w1', title: 'renamed' });
    assert.equal(f.calls.shutdown, 0); assert.equal(f.calls.create, 1); assert.equal(f.writes(), 1);
    assert.equal((await f.host.api.sessionBackend({ sessionId: first.id })).backend.type, 'codex');
    const second = await createNativeSession(f.root, 'second', { workspace: f.shell, meta: { cwd: f.mirror } });
    assert.equal((await f.host.api.sessionBackend({ sessionId: second.id })).backend, null);
    assert.equal(await stored.get(second.id), null);
    const events = await f.host.api.acpEvents({ id: started.session.id }); assert.equal(events.session.id, started.session.id); assert.ok(events.cursor);
  } finally { await f.close(); }
});
test('cold blank Sessions classify through SessionQuery without binding or native runtime launch', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    // A stored, unattached Session with an explicitly accounted workspace, not a fabricated header.
    const data = await f.root.sessionData.create('cold-blank', { cwd: f.mirror });
    try { await f.root.sessionPersistence.flush(); } finally { await data.close(); }
    await f.shell.attachSession('cold-blank');
    let inspected = 0;
    const observe = f.root.sessionQuery.observeSession.bind(f.root.sessionQuery);
    f.root.sessionQuery.observeSession = (...args) => { inspected++; return observe(...args); };
    const status = await f.host.api.sessionBackend({ sessionId: 'cold-blank' });
    assert.equal(status.remote, true); assert.equal(status.selectionRequired, true); assert.equal(status.backend, null); assert.equal(status.binding, null); assert.equal(inspected, 1);
    await assert.rejects(readFile(join(f.host.stateDir, 'bindings.json')), { code: 'ENOENT' });
    assert.equal(f.calls.create, 0); assert.equal(f.calls.probe, 0); assert.equal(f.calls.list, 0);
    const selected = await f.host.api.selectSessionBackend({ sessionId: 'cold-blank', backend: { type: 'codex', permission: 'acceptEdits' } });
    assert.equal(selected.backend.type, 'codex'); assert.equal(f.root.sessions.get('cold-blank'), undefined); assert.equal(f.calls.create, 0);
  } finally { await f.close(); }
});
test('selection validates explicit fields, confirmation, Session state and racing immutable requests', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'selection-validation', { workspace: f.shell, meta: { cwd: f.mirror } });
    const choose = backend => f.host.api.selectSessionBackend({ sessionId: native.id, backend });
    for (const backend of [undefined, null, {}, { type: 'dsh', permission: 'plan' }, { type: 'claude' }, { permission: 'plan' }, { type: 'claude', permission: 'no' }, { type: 'claude', permission: 'default' }, { type: 'pi', permission: 'acceptEdits' }, { type: 'codex', permission: 'plan', unknown: 'injected' }]) {
      await assert.rejects(async () => choose(backend), { code: 'invalid_remote_backend' });
    }
    await assert.rejects(readFile(join(f.host.stateDir, 'bindings.json')), { code: 'ENOENT' });
    const pi = await createNativeSession(f.root, 'selection-pi-default', { workspace: f.shell, meta: { cwd: f.mirror } });
    const piSelected = await f.host.api.selectSessionBackend({ sessionId: pi.id, backend: { type: 'pi', permission: 'default' } });
    assert.equal(piSelected.backend.type, 'pi'); assert.equal(piSelected.backend.permission, 'default');
    await assert.rejects(async () => choose({ type: 'claude', permission: 'bypass' }), { code: 'confirmation_required' });
    await f.root.workspaceRegistry.archiveSession(native.id);
    await assert.rejects(choose({ type: 'claude', permission: 'plan' }), { code: 'session_archived' });
    await f.root.workspaceRegistry.unarchiveSession(native.id);
    const results = await Promise.allSettled([choose({ type: 'claude', permission: 'plan' }), choose({ type: 'codex', permission: 'plan' })]);
    assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].status, 'rejected'); assert.equal(results[1].reason.code, 'binding_conflict');
    assert.equal((await choose({ type: 'claude', permission: 'plan' })).backend.type, 'claude');
    await assert.rejects(choose({ type: 'claude', permission: 'acceptEdits' }), { code: 'binding_conflict' });
    const bypass = await createNativeSession(f.root, 'selection-bypass', { workspace: f.shell, meta: { cwd: f.mirror } });
    const selected = await f.host.api.selectSessionBackend({ sessionId: bypass.id, backend: { type: 'codex', permission: 'bypass' }, confirmBypass: true });
    assert.equal(selected.backend.permission, 'bypass'); assert.equal(selected.backend.type, 'codex');
    const local = await createNativeSession(f.root, 'selection-local', { meta: { cwd: f.directory } });
    await assert.rejects(f.host.api.selectSessionBackend({ sessionId: local.id, backend: { type: 'claude', permission: 'plan' } }), { code: 'not_remote_workspace' });
    const used = await createNativeSession(f.root, 'selection-used', { workspace: f.shell, meta: { cwd: f.mirror } }); used.append('turn/start', { turn: 1 });
    await assert.rejects(f.host.api.selectSessionBackend({ sessionId: used.id, backend: { type: 'claude', permission: 'plan' } }), { code: 'session_not_blank' });
    assert.equal(f.calls.create, 0); assert.equal(f.calls.probe, 0); assert.equal(f.calls.prepare, 0); assert.equal(f.writes(), 0);
  } finally { await f.close(); }
});
test('options preview, remote session lifecycle, Agent status and native reads stay metadata-only and v1 Agents degrade explicitly', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'options-preview', { workspace: f.shell, meta: { cwd: f.mirror } });
    await assert.rejects(f.host.api.acpSessionOptions({}), { code: 'session_required' });
    const options = await f.host.api.acpSessionOptions({ sessionId: native.id, agent: 'claude' });
    assert.equal(options.supported, true);
    assert.equal(options.configOptions[0].id, 'model');
    assert.deepEqual({ options: options.features.options, additionalDirectories: options.features.additionalDirectories, systemPromptOverride: options.features.systemPromptOverride,
      mcp: options.features.mcp, list: options.features.list, delete: options.features.delete, status: options.features.status,
      providers: options.features.providers, authStatus: options.features.authStatus, quota: options.features.quota, sessionRead: options.features.sessionRead, subagents: options.features.subagents },
    { options: true, additionalDirectories: true, systemPromptOverride: true, mcp: true, list: true, delete: true, status: true, providers: true, authStatus: true, quota: true, sessionRead: true, subagents: true });
    assert.equal(f.control.options[0].agent, 'claude');
    assert.equal(f.control.options[0].remotePath, '/remote/repo');
    const v1 = await f.host.api.acpSessionOptions({ sessionId: native.id, agent: 'traecli' });
    assert.deepEqual({ supported: v1.supported, reason: v1.reason, configOptions: v1.configOptions, availableCommands: v1.availableCommands }, { supported: false, reason: 'acp_v1', configOptions: [], availableCommands: [] });
    assert.deepEqual({ systemPrompt: v1.features.systemPrompt, additionalDirectories: v1.features.additionalDirectories, mcp: v1.features.mcp, mcpHttp: v1.features.mcpHttp,
      list: v1.features.list, resume: v1.features.resume, delete: v1.features.delete, status: v1.features.status, options: v1.features.options, providers: v1.features.providers },
    { systemPrompt: true, additionalDirectories: true, mcp: true, mcpHttp: true, list: true, resume: true, delete: false, status: false, options: false, providers: false });
    assert.equal(f.calls.sessionOptions, 1);
    await assert.rejects(f.host.api.acpRemoteSessions({}), { code: 'session_required' });
    const listed = await f.host.api.acpRemoteSessions({ sessionId: native.id, agent: 'codex' });
    assert.equal(listed.supported, true);
    assert.equal(listed.sessions[0].sessionId, 'remote-1');
    assert.equal(listed.nextCursor, 'next-page');
    assert.equal(listed.features.list, true);
    const v1List = await f.host.api.acpRemoteSessions({ sessionId: native.id, agent: 'hermes' });
    assert.equal(v1List.supported, true);
    assert.equal(v1List.sessions[0].sessionId, 'remote-1');
    assert.equal(v1List.features.list, true);
    assert.equal(v1List.features.delete, false);
    assert.equal(f.calls.sessionList, 2);
    await assert.rejects(f.host.api.acpSessionStatus({ sessionId: native.id }), { code: 'bad_request' });
    const status = await f.host.api.acpSessionStatus({ sessionId: native.id, agent: 'claude', remoteSessionId: 'remote-1' });
    assert.equal(status.status, 'saved');
    assert.equal(status.state, 'idle');
    assert.deepEqual(f.control.status, ['remote-1']);
    await assert.rejects(f.host.api.acpSessionStatus({ sessionId: native.id, agent: 'hermes', remoteSessionId: 'remote-1' }), { code: 'acp_v2_required' });
    const agentStatus = await f.host.api.acpAgentStatus({ sessionId: native.id, agent: 'claude' });
    assert.equal(agentStatus.supported, true);
    assert.equal(agentStatus.providers.providers[0].providerId, 'main');
    assert.equal(agentStatus.auth.state, 'authenticated');
    assert.deepEqual(agentStatus.quota.pools, []);
    assert.equal(f.calls.agentCapabilities, 1); assert.equal(f.calls.providers, 1); assert.equal(f.calls.authStatus, 1); assert.equal(f.calls.quotaStatus, 1);
    f.control.capabilities = { agentCapabilities: { sessionCapabilities: {} }, meta: {} };
    const unsupported = await f.host.api.acpAgentStatus({ sessionId: native.id, agent: 'pi' });
    assert.deepEqual({ supported: unsupported.supported, reason: unsupported.reason }, { supported: false, reason: 'unsupported' });
    f.control.capabilities = f.control.originalCapabilities;
    f.control.failAgentStatus = true;
    const partial = await f.host.api.acpAgentStatus({ sessionId: native.id, agent: 'claude' });
    assert.equal(partial.supported, true); assert.equal(partial.errors.providers, 'providers_failed'); assert.equal(partial.auth.state, 'authenticated'); assert.deepEqual(partial.quota.pools, []);
    f.control.failAgentStatus = false;
    const v1AgentStatus = await f.host.api.acpAgentStatus({ sessionId: native.id, agent: 'hermes' });
    assert.deepEqual({ supported: v1AgentStatus.supported, reason: v1AgentStatus.reason }, { supported: false, reason: 'acp_v1' });
    await assert.rejects(f.host.api.acpReadSession({ sessionId: native.id }), { code: 'bad_request' });
    const read = await f.host.api.acpReadSession({ sessionId: native.id, agent: 'claude', remoteSessionId: 'remote-1', filters: { subagents: 'full' }, subagentSessionId: 'child-1' });
    assert.equal(read.frames.length, 1, 'the Host returns only the requested child even if the Agent returned the root too');
    assert.equal(read.frames[0].sessionId, 'remote-1:subagent:child-1');
    assert.equal(read.frames[0].update.content.text, 'child hello');
    const rootRead = await f.host.api.acpReadSession({ sessionId: native.id, agent: 'claude', remoteSessionId: 'remote-1' });
    assert.equal(rootRead.frames.length, 2, 'a root read keeps every reported session frame');
    assert.deepEqual(f.control.read[0].filters, { subagents: 'full' });
    assert.equal(f.control.read[0].subagentSessionId, 'child-1');
    await assert.rejects(f.host.api.acpReadSession({ sessionId: native.id, agent: 'traecli', remoteSessionId: 'remote-1' }), { code: 'acp_v2_required' });
    await assert.rejects(f.host.api.acpDeleteRemoteSession({ sessionId: native.id }), { code: 'bad_request' });
    await f.host.api.acpDeleteRemoteSession({ sessionId: native.id, agent: 'pi', remoteSessionId: 'remote-1' });
    assert.deepEqual(f.control.delete, ['remote-1']);
    await assert.rejects(f.host.api.acpDeleteRemoteSession({ sessionId: native.id, agent: 'traecli', remoteSessionId: 'remote-1' }), { code: 'acp_v2_required' });
    const selected = await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan', model: 'm1', reasoningEffort: 'low', systemPrompt: 'Follow the rules.',
      modeId: 'auto', systemPromptMode: 'override', additionalDirectories: ['/extra'], mcpServers: [{ name: 'm', type: 'http', url: 'https://example.test' }] } });
    assert.equal(selected.backend.model, 'm1');
    assert.equal(selected.backend.reasoningEffort, 'low');
    assert.equal(selected.backend.systemPrompt, 'Follow the rules.');
    assert.equal(selected.backend.modeId, 'auto');
    assert.equal(selected.backend.systemPromptMode, 'override');
    assert.deepEqual(selected.backend.additionalDirectories, ['/extra']);
    assert.deepEqual(selected.backend.mcpServers, [{ name: 'm', type: 'http', url: 'https://example.test' }]);
    await f.host.api.acpStart({ dshSessionId: native.id });
    assert.equal(f.control.created.at(-1).model, 'm1');
    assert.equal(f.control.created.at(-1).reasoningEffort, 'low');
    assert.equal(f.control.created.at(-1).systemPrompt, 'Follow the rules.');
    assert.equal(f.control.created.at(-1).modeId, 'auto');
    assert.equal(f.control.created.at(-1).systemPromptMode, 'override');
    assert.deepEqual(f.control.created.at(-1).additionalDirectories, ['/extra']);
    assert.deepEqual(f.control.created.at(-1).mcpServers, [{ name: 'm', type: 'http', url: 'https://example.test' }]);
    const metadata = await f.host.api.sessionActions({ sessionId: native.id });
    assert.equal(metadata.remoteSessionId, 'remote-1');
    assert.equal(metadata.canDeleteRemote, true);
    assert.equal(metadata.canReadNative, true);
    assert.equal(metadata.canAgentStatus, true);
  } finally { await f.close(); }
});
test('recorded remote history missing immutable binding fails closed', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'orphan-remote', { workspace: f.shell, meta: { cwd: f.mirror } });
    native.append('turn/start', { turn: 1 });
    native.append('user/message', { id: 'remote-acp-turn:' + Buffer.from(JSON.stringify([native.id, 'acp-lost', 'turn-1', ''])).toString('base64url'), role: 'user', content: [{ type: 'text', text: 'remote prompt' }], source: { kind: 'user' } }, { surfaceOp: 'append' });
    native.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    await assert.rejects(f.host.api.sessionBackend({ sessionId: native.id }), { code: 'backend_binding_missing' });
    await assert.rejects(f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } }), { code: 'backend_binding_missing' });
    await assert.rejects(readFile(join(f.host.stateDir, 'bindings.json')), { code: 'ENOENT' });
    assert.equal(f.calls.create, 0); assert.equal(f.calls.probe, 0);
  } finally { await f.close(); }
});
test('real remote execution records paired native lifecycle and consumes blank exactly once', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'recorded-prompt', { workspace: f.shell, meta: { cwd: f.mirror } });
    assert.equal(f.list.summaryFor(native).blank, true);
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    await f.host.prompt({ id: started.session.id, dshSessionId: native.id, text: 'the actual user prompt', requestId: 'once' });
    assert.equal(f.list.summaryFor(native).blank, false);
    assert.deepEqual(native.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.equal(native.deriveMessages()[0].content[0].text, 'the actual user prompt');
    assert.equal(native.snapshotEvents()[0].data.turn, 1); assert.equal(native.snapshotEvents()[2].data.turn, 1);
    await f.host.prompt({ id: started.session.id, dshSessionId: native.id, text: 'the actual user prompt', requestId: 'once' });
    assert.equal(native.seq, 3);
  } finally { await f.close(); }
});
test('canonical ACP-only history never blocks Host startup with a native projection popup', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'canonical-only-history', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const create = f.runtime.create;
    f.runtime.create = async options => {
      const session = await create(options);
      session._emit({ type: 'turn_start', turnId: 'old-acp-only-turn', requestId: 'old-unadmitted-request', submitted: true });
      return session;
    };
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    assert.equal(started.session.nativeRecordingError, null);
    assert.equal(native.seq, 0, 'the derived native projection must not invent historical content');
    assert.equal(f.calls.create, 1, 'startup succeeds without a retry or a second remote execution');
  } finally { await f.close(); }
});
test('attach ensures the same durable owner after a post-resume disconnect', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'attach-after-disconnect', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    await f.host.api.acpResume({ id: started.session.id, dshSessionId: native.id });
    f.runtime.get(started.session.id).status = 'detached';
    const req = Object.assign(new EventEmitter(), { aborted: false }), frames = [];
    const res = Object.assign(new EventEmitter(), {
      destroyed: false, closed: false, writableEnded: false, writableFinished: false, writable: true, writableLength: 0, writableNeedDrain: false,
      writeHead() { this.headersSent = true; },
      write(line) { frames.push(JSON.parse(line)); return true; },
      end() { this.writableEnded = true; },
      destroy() { this.destroyed = true; },
    });
    const args = { id: started.session.id, dshSessionId: native.id, cursor: started.session.cursor };
    await assert.rejects(f.host.stream(args, req, res, false, () => false), { code: 'remote_access_denied' });
    assert.equal(f.calls.resume, 0, 'revocation is checked before recovery side effects');
    const close = await f.host.stream(args, req, res, false, () => true);
    close();
    assert.equal(f.calls.create, 1, 'attach must not create another remote execution');
    assert.equal(f.calls.resume, 1, 'attach reacquires the existing durable owner');
    assert.equal(f.runtime.get(started.session.id).status, 'ready');
    assert.ok(frames.some(frame => frame.type === 'replay'));
    await f.root.workspaceRegistry.archiveSession(native.id);
    await assert.rejects(f.host.api.acpResume(args), { code: 'session_archived' });
    await assert.rejects(f.host.stream(args, req, res, false, () => true), { code: 'session_archived' });
    assert.equal(f.calls.resume, 1, 'an archived live facade cannot bypass the existing archive guard');
  } finally { await f.close(); }
});
test('acpResume passes definitive terminal evidence into durable owner recovery', { skip: !installed }, async () => {
  const f=await fixture();
  try{
    const native= await createNativeSession(f.root, 'terminal-owner-recovery',{workspace:f.shell,meta:{cwd:f.mirror}});
    await f.host.api.selectSessionBackend({sessionId:native.id,backend:{type:'claude',permission:'plan'}});
    const started=await f.host.api.acpStart({dshSessionId:native.id}),session=f.runtime.get(started.session.id);
    session.status='error';session.lastError='API Error 429';session.eventSeq=2;session.remoteExecution={id:'owner',epoch:'epoch',taskStatus:'error',busy:false,pendingTurns:0};
    const durableState=session.state.bind(session);session.state=()=>({...durableState(),remoteExecution:session.remoteExecution});
    f.runtime.detach=async()=>{};const close=session.close.bind(session);let closeOptions;session.close=async options=>{closeOptions=options;return close(options)};
    const stop={seq:2,type:'stop',turnId:'turn',requestId:'failed',stopReason:'error',busy:false,pendingTurns:0,submitted:true};
    f.runtime.store.readEvents=()=>({events:[{seq:1,type:'error',turnId:'turn',requestId:'failed',code:-32603,fatal:false},stop]});
    const resume=f.runtime.resume;let options;
    f.runtime.resume=async(id,args)=>{options=args;return resume(id,args)};
    const result=await f.host.api.acpResume({id:started.session.id,dshSessionId:native.id});
    assert.equal(result.session.status,'ready');
    assert.deepEqual(options.recover,{seq:2,turnId:'turn',requestId:'failed',code:-32603,closeOpId:'terminal-recovery-close:owner:2'});
    assert.deepEqual(closeOptions,{opId:'terminal-recovery-close:owner:2',recover:options.recover});
    session.status='ready';session.eventSeq=3;closeOptions=undefined;
    f.runtime.get=()=>undefined;f.runtime.store.get=()=>({...session.state(),status:'error',cursor:{generation:'g',seq:2},remoteExecution:{...session.remoteExecution,taskStatus:'error'}});
    const attached=await f.host.api.acpResume({id:started.session.id,dshSessionId:native.id});
    assert.equal(attached.session.status,'ready');assert.equal(closeOptions,undefined,'a stale proof must not close the recovered healthy owner');
  }finally{await f.close();}
});
test('a resume refused because the original owner is gone is recorded, and only then is the rebuild allowed', { skip: !installed }, async () => {
  const f=await fixture();
  try{
    const native= await createNativeSession(f.root, 'owner-gone-without-a-record',{workspace:f.shell,meta:{cwd:f.mirror}});
    await f.host.api.selectSessionBackend({sessionId:native.id,backend:{type:'claude',permission:'plan'}});
    const started=await f.host.api.acpStart({dshSessionId:native.id}),session=f.runtime.get(started.session.id);
    session.remoteExecution={id:'owner',epoch:'epoch',taskStatus:'idle',busy:false,pendingTurns:0};
    const durableState=session.state.bind(session);session.state=()=>({...durableState(),remoteExecution:session.remoteExecution});
    f.runtime.detach=async()=>{};
    // No live facade, as after a Host restart: what the Host knows is the record.
    // The record is the real store's, and the listing is the runtime's own: it
    // shows the reader a projection that leaves out why an owner was lost.
    f.runtime.store.upsert({...session.state(),status:'detached',resumable:true,remoteExecution:{...session.remoteExecution}});
    const stored=()=>f.runtime.store.get(started.session.id);
    // As the runtime lists a stored Session for the reader (pinned with the real
    // runtime): how it stands, without why its owner was lost.
    f.runtime.list=()=>{const {outcome,persistenceError,...stood}=stored().remoteExecution;return [{...stored(),remoteExecution:stood}];};
    f.runtime.get=()=>undefined;
    // A healthy record is never rebuilt: that would discard an owner that can be attached.
    await assert.rejects(f.host.api.acpRecreate({id:started.session.id,dshSessionId:native.id,confirm:true}),{code:'recreate_not_needed'});
    // The remote host reports the original owner gone without a record of how it ended.
    f.runtime.resume=async()=>{throw Object.assign(new Error('The original remote owner is unavailable; its outcome is unknown and no prompt was resent'),{code:'remote_broker_lost'});};
    await assert.rejects(f.host.api.acpResume({id:started.session.id,dshSessionId:native.id}),{code:'remote_broker_lost'});
    assert.equal(stored().remoteExecution.outcome,'unknown','the refusal is kept in the record');
    assert.equal(f.runtime.list({dshSessionId:native.id}).find(s=>s.id===started.session.id).remoteExecution.outcome,undefined,'though the reader is not told it');
    // The record now allows the explicit rebuild, and it is sent as one.
    let rebuilt;f.runtime.resume=async(id,args)=>{rebuilt=args;return session;};
    const result=await f.host.api.acpRecreate({id:started.session.id,dshSessionId:native.id,confirm:true});
    assert.equal(result.recreated,true);assert.equal(rebuilt.recreate,true);
    assert.equal(rebuilt.resumeSession,undefined,'an explicit rebuild without the reboot intent starts fresh');
    // The automatic recovery of a rebooted host asks for the old Agent session; a persistence
    // failure never does, because the failure says nothing about whether that session is intact.
    await f.host.api.acpRecreate({id:started.session.id,dshSessionId:native.id,confirm:true,resumeSession:true});
    assert.equal(rebuilt.resumeSession,true);
    f.runtime.store.upsert({...stored(),remoteExecution:{...stored().remoteExecution,persistenceError:'disk_full'}});
    await f.host.api.acpRecreate({id:started.session.id,dshSessionId:native.id,confirm:true,resumeSession:true});
    assert.equal(rebuilt.resumeSession,undefined,'a persistence failure keeps the explicit fresh rebuild');
    // Another refusal leaves no live facade behind and changes nothing else in the record.
    assert.equal(stored().remoteExecution.id,'owner');assert.equal(stored().remoteExecution.epoch,'epoch');
  }finally{await f.close();}
});
test('the page of history is read without an owner: reading it resumes nothing, and the resume asked for alongside it needs no second read', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'history-without-owner', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    // A Host that has just started holds the journal and the record of this
    // Session, and nothing live.
    const record = f.runtime.store.get(started.session.id);
    f.runtime.get = () => undefined; f.runtime.findActive = () => undefined; f.runtime.store.get = () => record;
    let reads = 0;
    f.runtime.events = () => { reads++; return { events: [{ seq: 1, generation: 'g', type: 'user_message', requestId: 'saved', text: 'hello' }], cursor: { generation: 'g', seq: 1 }, reset: false, hasMore: false, hasEarlier: false, oldestSeq: 1 }; };
    // The resume is asked for first and is still on its way — the owner is slow —
    // when the page is asked for. Nothing about the one holds up the other.
    let release; const gate = new Promise(resolve => { release = resolve; });
    const resume = f.runtime.resume; f.runtime.resume = async id => { await gate; return resume(id); };
    const resuming = f.host.api.acpResume({ id: started.session.id, dshSessionId: native.id });
    const page = await f.host.api.acpEvents({ id: started.session.id, dshSessionId: native.id, tail: true, limit: 2000, turnWindow: { minTurns: 3 } });
    assert.equal(page.ok, true); assert.deepEqual(page.events.map(event => event.text), ['hello']); assert.equal(page.session.id, started.session.id);
    assert.equal(reads, 1);
    assert.equal(f.calls.resume, 0, 'reading the journal resumes nothing'); assert.equal(f.calls.create, 1, 'and creates nothing');
    assert.equal(f.runtime.get(started.session.id), undefined, 'the Session is still without a live owner');
    release(); const resumed = await resuming;
    assert.equal(resumed.ok, true); assert.equal(resumed.session.id, started.session.id);
    assert.equal(reads, 1, 'the resume does not read the page again'); assert.equal(f.calls.resume, 1);
  } finally { await f.close(); }
});
test('unknown existing nonblank native Session remains DSH', { skip: !installed }, async () => {
  const f = await fixture({ blank: false });
  try {
    // Delete only the test's creation listener via its own isolated store timing: use a cold header contract.
    const cold = { stat: async () => ({ header: { cwd: f.mirror } }) };
    const bindings = new bindingModule.BackendBindings(join(f.directory, 'separate-bindings.json'));
    const result = await backendModule.resolveSessionBackend({ sessionId: 'pre-existing', sessions: { get: () => undefined }, persistence: cold, workspaces: f.config.workspacesV3.get(), runtime: f.runtime, bindings, selectBackend: () => configModule.normalizeBackend() });
    assert.equal(result.backend.type, 'dsh'); assert.equal(f.calls.list, 0);
  } finally { await f.close(); }
});
test('read-only status does not bind or convert a Session that already ran natively', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const native = await createNativeSession(f.root, 'native-first', { workspace: f.shell, meta: { cwd: f.mirror } });
    native.append('turn/start', { turn: 1 });
    const status = await f.host.sessionStatus(native.id);
    assert.equal(status.backend.type, 'dsh'); assert.equal(status.binding, null); assert.equal(f.calls.list, 0);
    await assert.rejects(readFile(join(f.host.stateDir, 'bindings.json')), { code: 'ENOENT' });
    assert.equal(f.writes(), 0); assert.equal(f.calls.probe, 0);
  } finally { await f.close(); }
});
test('prepare plan performs no SSH/runtime prepare until explicit confirmation', { skip: !installed }, async () => {
  const f = await fixture();
  try {
    const session = await createNativeSession(f.root, 'prepare-fixture', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: session.id, backend: { type: 'claude', permission: 'plan' } });
    const plan = await f.host.api.acpPrepareRuntime({ sessionId: session.id });
    assert.equal(plan.confirmationRequired, true); assert.equal(f.calls.prepare, 0); assert.equal(f.calls.probe, 0);
    const result = await f.host.api.acpPrepareRuntime({ sessionId: session.id, confirm: true });
    assert.equal(result.prepared, true); assert.equal(f.calls.prepare, 1);
  } finally { await f.close(); }
});
test('new binding store is strict, preserves unknown data, and serializes concurrent snapshots', { skip: !installed }, async () => {
  const directory = await local(); const path = join(directory, 'bindings.json'); const old = '{"version":1,"sessions":[]}'; await writeFile(path, old);
  const invalid = new bindingModule.BackendBindings(path);
  await assert.rejects(invalid.get('s1'), { code: 'binding_schema_unsupported' }); assert.equal(await readFile(path, 'utf8'), old);
  const store = new bindingModule.BackendBindings(join(directory, 'new-bindings.json'));
  const value = { workspaceId: 'w', profileId: 'p', cwd: directory, configuredRemotePath: '/remote', backend: { type: 'dsh' } };
  await Promise.all([store.bind({ ...value, sessionId: 'one' }), store.bind({ ...value, sessionId: 'two' })]);
  assert.equal((await store.get('one')).backend.type, 'dsh'); assert.ok(await store.get('two'));
});
test('session path attachments send a bounded immutable snapshot, never a mutable URI', { skip: !installed }, async () => {
  const directory = await local(); const mirror = join(directory, 'mirror'); const remote = join(directory, 'remote'); await mkdir(mirror); await mkdir(remote);
  const content = 'exact snapshot'; await writeFile(join(remote, 'note.txt'), content);
  let reads = 0;
  const ssh = { run: async (_profile, command, options = {}) => { reads++; const r = spawnSync('bash', ['-c', command], { input: options.input, encoding: 'utf8' }); return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr }; } };
  const files = filesModule.createFiles({ ssh, configuration: { profile: () => profile }, resolveSession: async () => ({ remote: true, cwd: mirror, workspace: { id: 'w', profileId: 'p1', mirrorPath: mirror, remotePath: remote } }) });
  const attachment = await files.snapshotAttachment({ sessionId: 's', path: 'note.txt' });
  assert.equal(attachment.text, content); assert.equal(attachment.uri, undefined); assert.equal(reads, 1);
  await writeFile(join(remote, 'note.txt'), 'changed later'); assert.equal(attachment.text, content);
  await assert.rejects(files.snapshotAttachment({ sessionId: 's', path: '../escape' }), { code: 'path_outside_workspace' });
  assert.equal(reads, 1);
});
test('actual RemoteAccess policy denies authenticated non-owner file/prompt/approval calls', { skip: !installed }, async () => {
  const { RemoteAccessService } = await import('@deepseek-ai/dsh-api-remote-access');
  const root = new cordis.Context(); const directory = await local(); const routes = [];
  try {
    await root.plugin(sessionModule.SessionStore); await root.plugin(RemoteAccessService);
    root.provide('profileContext', { dir: directory });
    await nativeProjections(root);
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    // Admission must reject before any session-action dependency is used.
    const denied = () => { throw Error('Unauthorized request reached Session services'); };
    for (const service of ['sessionTitle', 'agents']) root.provide(service, { get: denied, rename: denied, create: denied });
    // The app's session query is the real one here: each way the Host reads a Session through it is refused.
    for (const method of ['observeSession', 'listSessions', 'readSurface', 'readTitle', 'readEvent']) root.sessionQuery[method] = denied;
    root.provide('workspaceRegistry', { archivedSessionIds: [] });
    root.provide('configEditor', { edit: async () => { throw Error('Unauthorized write reached config editor'); } });
    root.provide('tools', { register: () => () => {} });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'read-only-fixture' } } }) });
    // The Connection package provides this registry beside the service itself (dsh-client-connection: `connection:authentication`), and the plugin
    // declares it beside `connection`: its `admit` authenticates through it, on the context that called it.
    root.provide('connection:authentication', { register: () => () => {}, authenticate: () => undefined });
    root.provide('webServer', { register: route => { routes.push(route); return () => {}; } });
    await root.plugin(hostModule, {});
    const route = routes.find(route => route.path === HTTP_BASE + '/api'); assert.ok(route);
    for (const method of ['sessionBackend', 'selectSessionBackend', 'sessionFiles', 'acpPrompt', 'acpPermission', 'acpPrepareRuntime', 'acpClose']) {
      const request = Readable.from([Buffer.from(JSON.stringify({ sessionId: 'fixture', id: 'missing', action: 'write', path: 'file', content: 'no' }))]);
      request.method = 'POST'; request.url = HTTP_BASE + '/api/' + method; request.headers = { 'x-requested-with': 'XMLHttpRequest' };
      let status, payload;
      const response = { headersSent: false, writeHead(code) { status = code; this.headersSent = true; }, end(value) { payload = JSON.parse(value); } };
      await route.handler(request, response);
      assert.equal(status, 403, method); assert.equal(payload.error.code, 'remote_access_denied');
    }
    const attachmentRoute = routes.find(route => route.path === HTTP_BASE + '/session-attachment-upload'); assert.ok(attachmentRoute);
    let read = false, status, payload;
    const request = Readable.from((async function* () { read = true; yield Buffer.from('must not upload'); })());
    Object.assign(request, { method: 'POST', url: HTTP_BASE + '/session-attachment-upload?sessionId=fixture&uploadId=00000000-0000-4000-8000-000000000000&name=a.pdf', headers: {} });
    await attachmentRoute.handler(request, { headersSent: false, writeHead(code) { status = code; this.headersSent = true; }, end(value) { payload = JSON.parse(value); } });
    assert.equal(status, 403); assert.equal(payload.error.code, 'remote_access_denied'); assert.equal(read, false);
  } finally { await root.fiber.dispose(); }
});
test('the real Connection admits Node IncomingMessage headers and its RPC interceptor is single-owner', { skip: !installed }, async () => {
  const root = new cordis.Context(); const sockets = [];
  const message = (headers, method = 'POST', url = '/api/session/prompt') => {
    const socket = new Socket(); sockets.push(socket);
    const request = new IncomingMessage(socket); request.headers = headers; request.method = method; request.url = url;
    return request;
  };
  try {
    // Composed as the app composes a browser login on DSH 0.3.0: the Connection service, then the token provider that authenticates a
    // browser through it (`@deepseek-ai/dsh-host-authentication-token`), which answers the Web server's launch-URL event and serves
    // the launch path. The Web server itself is stood in by its two faces the provider uses.
    const ConnectionPlugin = await import('@deepseek-ai/dsh-client-connection'), TokenPlugin = await import('@deepseek-ai/dsh-host-authentication-token');
    const routes = [];
    root.provide('webServer', { protocol: 'http:', port: 45678, register: route => { routes.push(route); return () => {}; } });
    // A new memory-only credential provider creates only this fixture's secret. No user credentials are read.
    root.provide('credentials', { modifyRecord: async (_key, change) => change(undefined) });
    await root.plugin(ConnectionPlugin); await root.plugin(TokenPlugin, { cookieMaxAgeDays: 1 });
    assert.deepEqual(routes.map(route => route.kind + ' ' + route.path).sort(), ['exact /connect', 'prefix /api'], 'the provider serves the launch path and the API socket through the Web server');
    const host = '127.0.0.1:45678'; const origin = 'http://' + host;
    assert.deepEqual(root.connection.admit(message({ host, origin })), { rejection: 401 });
    // The address a browser is opened at is what the provider answers to the Web server's launch-URL event, and its token is exchanged
    // for the session cookie by the launch path, through the request event every route of the Web server passes.
    const entries = []; root.emit(root.webServer, 'webserver/entry-url', origin + '/', entries);
    assert.equal(entries.length, 1); assert.equal(entries[0].label, 'dsh web');
    const launch = new URL(entries[0].url); assert.equal(launch.origin, origin); let cookie;
    assert.ok(launch.searchParams.get('token'), 'the launch address carries the one-time token');
    const exchange = { headers: {}, writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers || {}); }, end() {}, setHeader(name, value) { this.headers[name] = value; } };
    await root.waterfall('webserver/request', message({ host }, 'GET', launch.pathname + launch.search), exchange, async () => { assert.fail('the launch path is served by the provider'); });
    assert.equal(exchange.status, 303); cookie = String(exchange.headers['set-cookie']).split(';')[0];
    const request = message({ host, origin, cookie });
    assert.ok(request instanceof IncomingMessage);
    const admitted = root.connection.admit(request);
    assert.equal(admitted.peer.principal.kind, 'owner');
    assert.deepEqual(root.connection.admit(message({ host: 'attacker.invalid', origin, cookie })), { rejection: 403 });
    assert.deepEqual(root.connection.admit(message({ host, origin: 'http://attacker.invalid', cookie })), { rejection: 403 });
    const release = root.connection.rpc.intercept('/api', () => true, async endpoint => ({ ok: true, value: { endpoint } }));
    assert.throws(() => root.connection.rpc.intercept('/api', endpoint => endpoint === 'session/prompt', async () => ({ ok: true, value: null })), /already has an interceptor/);
    const response = await root.connection.createSharedFetchHandler('/api').fetch(new Request(origin + '/api/session/prompt', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'fixture', method: 'session/prompt', payload: {} })
    }), admitted.peer);
    assert.equal((await response.json()).result.value.endpoint, 'session/prompt');
    await release();
  } finally { await root.fiber.dispose(); for (const socket of sockets) socket.destroy(); }
});
test('native directory picker is cancelled by Host lifetime disposal', { skip: !installed }, async () => {
  const f = await fixture(); let signal;
  try {
    f.root.provide('directoryPicker', { capability: () => ({ kind: 'native', pick: input => {
      signal = input; return new Promise(resolve => input.addEventListener('abort', () => resolve(null), { once: true }));
    } }) });
    const pending = f.host.api.directoryPicker({ action: 'pick' });
    assert.equal(signal.aborted, false);
    await f.host.dispose();
    assert.equal(signal.aborted, true); assert.equal((await pending).path, null);
  } finally { await f.close(); }
});
test('modern production entry contains no global monkeypatch, old schema migration or legacy execution', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /ctx\.fs|fileReferences|local-wrapper|tmux|syncDown|writeBack|sidebar\/api|legacyNative/);
  assert.match(source, /connection\.admit/); assert.match(source, /remoteAccess\.decide/);
  assert.doesNotMatch(source, /value: value|ok: true, value:/);
  assert.equal(HTTP_BASE, '/remote-ssh/v3');
  assert.doesNotMatch(source, /['"]\/remote-ssh\/(?:api|session-upload|session-download)/);
});

test('a side conversation is opened through its main conversation, reached by the ordinary routes under that conversation, and takes one text message at a time', async () => {
  // The Session runtime is the real one with a stood-in Agent: every connection is new, and one asked to fork or to resume says so.
  const calls = [];
  const sideResponse = sessionId => ({ sessionId, modes: { currentModeId: 'plan', availableModes: ['default', 'plan', 'acceptEdits', 'bypassPermissions'].map(id => ({ id, name: id })) }, configOptions: [] });
  const sideInitialize = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {}, resume: {} } } };
  const connectImpl = opts => {
    const n = calls.filter(call => call[0] === 'open').length; calls.push(['open', n]);
    const controller = { async prompt(blocks) { calls.push(['prompt', n, blocks]); return { stopReason: 'end_turn' }; }, async setMode() { return {}; },
      async setConfig() { return {}; }, async cancel() { return true; }, async close() {}, async dispose() { calls.push(['dispose', n]); } };
    controller.ready = Promise.resolve().then(() => {
      if (opts.forkSessionId) { calls.push(['fork', n, opts.forkSessionId]); const result = sideResponse('remote-side'); opts.onForkSubmitted?.(); opts.onForkResponse?.(result); return { sessionId: result.sessionId, sessionResponse: result, initialize: sideInitialize, protocolCwd: '/remote/repo' }; }
      if (opts.resumeSessionId) { calls.push(['resume', n, opts.resumeSessionId]); return { sessionId: opts.resumeSessionId, sessionResponse: sideResponse(opts.resumeSessionId), initialize: sideInitialize, protocolCwd: '/remote/repo' }; }
      const result = sideResponse('remote-main'); return { sessionId: result.sessionId, sessionResponse: result, initialize: sideInitialize, protocolCwd: '/remote/repo' };
    });
    return controller;
  };
  const directory = await local();
  const real = acpModule.createAcpRuntime({ store: new acpModule.AcpStore({ storePath: join(directory, 'sessions.json') }), connectImpl, startTimeoutMs: 1000, getProfile: async () => profile });
  // Nothing leaves this machine: the main conversation's start-up check is answered as the other fixture answers it.
  real.probeRemote = async () => ({ cwd: '/remote/repo', ok: true }); real.prepareRemote = async () => ({ ok: true });
  const f = await fixture({ runtimeFactory: () => real });
  try {
    const native = await createNativeSession(f.root, 'side-fixture', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    // Looked for, it is not started. Beside a main conversation that has no message yet, none is opened, and the reason is that.
    // There is none, and nothing was started to find that out; the answer also says what one would start with.
    const before = await f.host.api.sideChatLookup({ dshSessionId: native.id });
    assert.deepEqual({ ok: before.ok, sideChat: before.sideChat }, { ok: true, sideChat: null });
    assert.deepEqual(before.inherited.modes.availableModes.map(mode => mode.id), ['default', 'plan', 'acceptEdits', 'bypassPermissions'], 'the modes reported by the Agent of the main conversation');
    assert.equal(before.inherited.modes.currentModeId, 'plan', 'with the mode that conversation is in chosen');
    await assert.rejects(f.host.api.sideChatOpen({ dshSessionId: native.id }), { code: 'side_chat_unstarted', message: 'The main conversation has not started' });
    await real.get(started.session.id).prompt('what was done before');
    // Opened, it is forked from the main conversation by identifier.
    const side = (await f.host.api.sideChatOpen({ dshSessionId: native.id })).session;
    assert.equal(side.side.sourceId, started.session.id); assert.equal(side.side.sourceDshSessionId, native.id);
    assert.deepEqual(calls.find(call => call[0] === 'fork'), ['fork', 1, 'remote-main']);
    assert.equal((await f.host.api.sideChatLookup({ dshSessionId: native.id })).sideChat.id, side.id);
    assert.equal((await f.host.api.acpList({ dshSessionId: native.id })).sessions.length, 1, "the side conversation is not listed among the Session's conversations");
    // The ordinary routes address it by its identifier, and refuse a caller that names another Session.
    assert.equal((await f.host.api.acpState({ id: side.id, dshSessionId: native.id })).session.id, side.id);
    assert.equal((await f.host.api.acpEvents({ id: side.id, dshSessionId: native.id, tail: true })).session.id, side.id);
    await assert.rejects(f.host.api.acpState({ id: side.id, dshSessionId: 'another-session' }), { code: 'binding_mismatch' });
    await assert.rejects(f.host.api.acpQueue({ id: side.id, dshSessionId: native.id, text: 'queued' }), { code: 'bad_request' });
    // Its first message carries the standing instructions ahead of the user's words.
    const req = Object.assign(new EventEmitter(), { aborted: false }), frames = [];
    const res = Object.assign(new EventEmitter(), { destroyed: false, closed: false, writableEnded: false, writableFinished: false, writable: true, writableLength: 0, writableNeedDrain: false,
      writeHead() { this.headersSent = true; }, write(line) { frames.push(JSON.parse(line)); return true; }, end() { this.writableEnded = true; }, destroy() { this.destroyed = true; } });
    const close = await f.host.stream({ id: side.id, dshSessionId: native.id, text: 'what is this?', requestId: 'side-request-1', cursor: side.cursor }, req, res, true, () => true);
    for (let i = 0; i < 200 && !calls.some(call => call[0] === 'prompt'); i++) await new Promise(resolve => setImmediate(resolve));
    for (let i = 0; i < 200 && !res.writableEnded; i++) { await new Promise(resolve => setImmediate(resolve)); }
    close();
    // The side conversation's connection is the second one; the first prompt went to the main conversation.
    assert.deepEqual(calls.find(call => call[0] === 'prompt' && call[1] === 1)[2], [{ type: 'text', text: sideChatModule.SIDE_CHAT_RULES }, { type: 'text', text: 'what is this?' }]);
    assert.ok(frames.some(frame => frame.type === 'user_message' && frame.text === 'what is this?'), 'the user is shown as having written only the question');
    // Its panel left the screen: no process is held, what was said stays, and its panel coming back resumes it.
    assert.deepEqual(await f.host.api.sideChatRelease({ dshSessionId: native.id, id: side.id }), { ok: true });
    assert.equal(real.get(side.id), null); assert.equal(real.store.get(side.id).sessionId, 'remote-side');
    assert.deepEqual((await f.host.api.sideChatLookup({ dshSessionId: native.id })).sideChat, { id: side.id, running: false, sourceId: side.side.sourceId });
    const resumed = await f.host.api.acpResume({ id: side.id, dshSessionId: native.id });
    assert.equal(resumed.session.id, side.id);
    assert.deepEqual(calls.find(call => call[0] === 'resume'), ['resume', 2, 'remote-side']);
    assert.equal(calls.filter(call => call[0] === 'fork').length, 1, 'resumed, not forked again');
    // Asked for by another conversation's panel, a release is not that panel's to make.
    await f.host.api.sideChatRelease({ dshSessionId: 'someone-else', id: side.id });
    assert.equal(real.get(side.id)?.alive, true, 'still running');
    // Ended — its tab was closed — no process is held and nothing of it is kept; the next side chat is a new one.
    const lookup = await f.host.api.sideChatLookup({ dshSessionId: native.id });
    assert.equal(lookup.sideChat.id, side.id);
    assert.equal(calls.filter(call => call[0] === 'fork').length, 1, 'looking starts nothing');
    assert.deepEqual(await f.host.api.sideChatEnd({ dshSessionId: native.id, id: side.id }), { ok: true, sideChat: null });
    assert.equal(real.get(side.id), null); assert.equal(real.store.get(side.id), null);
    assert.equal((await f.host.api.sideChatLookup({ dshSessionId: native.id })).sideChat, null);
    await assert.rejects(f.host.api.acpState({ id: side.id, dshSessionId: native.id }), { code: 'acp_not_found' });
    const next = (await f.host.api.sideChatOpen({ dshSessionId: native.id })).session;
    assert.notEqual(next.id, side.id);
    assert.equal(calls.filter(call => call[0] === 'fork').length, 2, 'the next one is forked anew from the main conversation');
    assert.equal(calls.filter(call => call[0] === 'resume').length, 1, 'the next one is forked, not resumed: there is nothing left to resume');
  } finally { await f.close(); }
});

test('Agent metadata streams validate topics and admission, forward events, and release their watch when the page leaves', async () => {
  const { createAcpControlEventStream } = hostModule;
  const activeStreams = new Set();
  const req = new EventEmitter();
  const res = Object.assign(new EventEmitter(), { headersSent: false, writableEnded: false, frames: [],
    writeHead() { this.headersSent = true; }, flushHeaders() {},
    write(line) { this.frames.push(JSON.parse(line)); return true; }, end() { this.writableEnded = true; } });
  let seenSignal;
  const stream = createAcpControlEventStream({
    resolve: async () => ({ sessionId: 'remote-1', options: { agent: 'claude' } }),
    watch: async (args, write) => {
      seenSignal = args.signal;
      write({ type: 'status', supported: true, auth: { state: 'authenticated', accounts: [] } });
      await new Promise(resolve => args.signal.addEventListener('abort', resolve, { once: true }));
    },
    activeStreams
  });
  const pending = stream(req, res, () => true, { topics: ['status'] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(res.headersSent, true);
  assert.deepEqual(res.frames, [{ type: 'status', supported: true, auth: { state: 'authenticated', accounts: [] } }]);
  assert.equal(activeStreams.size, 1);
  res.emit('close');
  assert.equal(activeStreams.size, 0);
  assert.equal(seenSignal.aborted, true);
  assert.equal(res.writableEnded, true);
  await pending;
  await assert.rejects(stream(req, res, () => true, { topics: ['bogus'] }), { code: 'bad_request' });
  await assert.rejects(stream(req, res, () => false, { topics: ['status'] }), { code: 'remote_access_denied' });
  const stopped = createAcpControlEventStream({ resolve: async () => ({}), watch: async () => {}, activeStreams, isDisposed: () => true });
  await assert.rejects(stopped(req, res, () => true, { topics: ['status'] }), { code: 'host_stopped' });
  const failed = createAcpControlEventStream({ resolve: async () => ({ sessionId: 'remote-1', options: {} }), watch: async () => { throw Object.assign(new Error('watch failed'), { code: 'watch_failed' }); }, activeStreams });
  const req2 = new EventEmitter();
  const res2 = Object.assign(new EventEmitter(), { headersSent: false, writableEnded: false, frames: [],
    writeHead() { this.headersSent = true; }, flushHeaders() {}, write(line) { this.frames.push(JSON.parse(line)); return true; }, end() { this.writableEnded = true; } });
  await failed(req2, res2, () => true, { topics: ['status'] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(res2.frames[0].type, 'error'); assert.equal(res2.frames[0].code, 'watch_failed');
});

test('a Host Runtime workspace is one local DSH workspace, and sits beside a native workspace that already exists', async () => {
  const f = await fixture();
  const target = await local();
  const existing = await local();
  try {
    await assert.rejects(f.host.api.createHostRuntimeWorkspace({ path: target, defaults: { permission: 'bypass' } }), { code: 'invalid_workspace' });
    await assert.rejects(f.host.api.createHostRuntimeWorkspace({ path: target, defaults: { profileId: 'missing' } }), { code: 'profile_not_found' });
    assert.equal(f.raw.workspacesV3.some(workspace => workspace.mode === 'host-runtime'), false, 'a refused default leaves nothing registered');
    const created = await f.host.api.createHostRuntimeWorkspace({ path: target, defaults: { agent: 'codex', permission: 'plan', profileId: 'p1' } });
    assert.equal(created.ok, true);
    assert.equal(created.workspace.mode, 'host-runtime');
    assert.equal(created.workspace.mirrorPath, await realpath(target));
    assert.equal(created.workspace.profileId, '');
    assert.deepEqual(created.workspace.defaults, { agent: 'codex', permission: 'plan', profileId: 'p1' });
    assert.deepEqual(f.raw.workspacesV3.find(workspace => workspace.mode === 'host-runtime').defaults, { agent: 'codex', permission: 'plan', profileId: 'p1' }, 'the chosen defaults are stored with the workspace');
    await f.host.api.saveHostPreferences({ preventHostSleep: false, hostRuntime: { keepAwake: true } });
    assert.equal(f.sleepCalls.at(-1), true, 'keepAwake holds the assertion for a Host Runtime workspace even when the global switch is off');
    await f.host.api.saveHostPreferences({ hostRuntime: { keepAwake: false } });
    assert.equal(f.sleepCalls.at(-1), false, 'turning keepAwake off releases it when the global switch is off');
    const atTarget = await f.root.workspaceRegistry.findByMainDirectory(target);
    assert.deepEqual(atTarget.map(workspace => workspace.id), [created.workspaceId], 'a fresh directory gets only the Host Runtime workspace, with no auto-created native sibling');
    assert.equal(atTarget[0].title, '✦ ' + created.workspace.title, 'the DSH workspace carries the Host Runtime mode icon');
    assert.doesNotMatch(atTarget[0].title, /Host Runtime/);
    assert.equal(await f.root.workspaceRegistry.environments.mainDirectory(f.root.workspaceRegistry.get(created.workspaceId).defaultEnvironmentId), await realpath(target));
    assert.equal(f.raw.workspacesV3.filter(workspace => workspace.mode === 'host-runtime').length, 1);
    const again = await f.host.api.createHostRuntimeWorkspace({ path: target });
    assert.equal(again.reused, true);
    assert.equal(again.workspace.id, created.workspace.id);
    assert.deepEqual(again.workspace.defaults, created.workspace.defaults, 'reusing the workspace keeps its stored defaults');
    // A directory that already has a native workspace keeps it first and gains a separate Host Runtime workspace.
    const nativeFirst = await f.root.workspaceRegistry.create(existing, 'existing native');
    const beside = await f.host.api.createHostRuntimeWorkspace({ path: existing });
    assert.equal(beside.ok, true);
    const both = await f.root.workspaceRegistry.findByMainDirectory(existing);
    assert.deepEqual(both.map(workspace => workspace.id), [nativeFirst.id, beside.workspaceId], 'the existing native workspace stays first beside the Host Runtime one');
    assert.equal(nativeFirst.title, 'existing native', 'the native workspace keeps its plain title');
    assert.equal(f.root.workspaceRegistry.get(beside.workspaceId).title, '✦ ' + beside.workspace.title, 'the Host Runtime workspace has its own icon');
    assert.equal((await f.root.workspaceRegistry.create(existing, 'another native')).id, nativeFirst.id, 'DSH create(path) still returns the native workspace');
  } finally { await rm(target, { recursive: true, force: true }); await rm(existing, { recursive: true, force: true }); await f.close(); }
});

test('a Host Runtime Session chooses its Agent and remote Runtime host, and no remote durable owner is created', async () => {
  const f = await fixture();
  const target = await local();
  try {
    const created = await f.host.api.createHostRuntimeWorkspace({ path: target });
    const workspace = f.root.workspaceRegistry.get(created.workspaceId);
    const native = await createNativeSession(f.root, 'host-runtime-selection', { workspace, meta: { cwd: target } });
    const before = await f.host.api.sessionBackend({ sessionId: native.id });
    assert.equal(before.remote, true); assert.equal(before.hostRuntime, true); assert.equal(before.selectionRequired, true);
    await assert.rejects(f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } }), { code: 'runtime_profile_required' });
    await assert.rejects(f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'pi', permission: 'default', runtimeProfileId: 'p1' } }), { code: 'invalid_remote_backend' });
    const selected = await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan', runtimeProfileId: 'p1' } });
    assert.equal(selected.hostRuntime, true); assert.equal(selected.selectionRequired, false); assert.equal(selected.workspace.profileId, 'p1'); assert.equal(selected.backend.type, 'claude');
    assert.equal(selected.binding.runtimeMode, 'host'); assert.equal(selected.binding.workspaceId, created.workspace.id); assert.equal(selected.binding.profileId, 'p1');
    assert.equal(selected.binding.remoteExecution, undefined);
    await assert.rejects(f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'codex', permission: 'plan', runtimeProfileId: 'p1' } }), { code: 'binding_conflict' });
    await assert.rejects(f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan', runtimeProfileId: 'missing' } }), { code: 'profile_not_found' });
  } finally { await rm(target, { recursive: true, force: true }); await f.close(); }
});

test('a Host Runtime Session starts with Host MCP tools, a remote scratch cwd and no durable owner', async () => {
  const f = await fixture({ sshFactory: () => ({ run: async () => ({ ok: true }), shutdown() {} }), ownerSleep: { enabled: true, autoAgents: ['codex'], minPromptedTurns: 0, idleMs: 0, detachedIdleMs: 0, sweepIntervalMs: 0, hibernateSpacingMs: 0, verifyPerSweepPerHost: 0 } });
  const target = await local();
  try {
    const created = await f.host.api.createHostRuntimeWorkspace({ path: target });
    const workspace = f.root.workspaceRegistry.get(created.workspaceId);
    const native = await createNativeSession(f.root, 'host-runtime-start', { workspace, meta: { cwd: target } });
    f.root.provide('tools', { getAll: () => [], getRegistration: () => undefined, execute: async () => ({ results: [] }) });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'codex', permission: 'acceptEdits', runtimeProfileId: 'p1' } });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    assert.equal(started.ok, true); assert.equal(started.session.runtimeMode, 'host');
    assert.equal(f.calls.create, 1);
    const options = f.control.created[0];
    const localTarget = await realpath(target);
    assert.equal(options.runtimeMode, 'host'); assert.equal(options.profileId, 'p1'); assert.equal(options.cwd, localTarget); assert.equal(options.configuredRemotePath, localTarget);
    assert.equal(options.remotePath, '~/.local/share/dsh-remote-acp/v1/host-runtime/' + native.id);
    assert.equal(options.dshSessionId, native.id); assert.equal(options.agent, 'codex');
    assert.equal(options.hostMcp.dshSessionId, native.id); assert.equal(typeof options.hostMcp.createHostMcp, 'function');
    assert.equal(typeof options.hostMcp.bridge.listTools, 'function'); assert.match(options.hostInstruction, /dsh.*MCP tools/i);
    assert.equal(options.systemPrompt, ''); assert.equal(options.additionalDirectories.length, 0); assert.equal(options.mcpServers.length, 0);
    const record = f.runtime.store.get(started.session.id);
    assert.equal(record.runtimeMode, 'host'); assert.equal(record.remoteExecution, undefined); assert.equal(record.dshSessionId, native.id);
    const swept = await f.host.ownerGovernor.sweep();
    assert.equal(swept.hibernated.includes(started.session.id), false, 'the durable owner sleep policy never hibernates a Host Runtime Session');
    assert.equal(f.runtime.get(started.session.id)?.alive, true, 'the Session remains running for a later message');
  } finally { await rm(target, { recursive: true, force: true }); await f.close(); }
});

test('Host Runtime control requests carry its local workspace and acpContinue only continues a Host Session', async () => {
  const f = await fixture({ sshFactory: () => ({ run: async () => ({ ok: true }), shutdown() {} }) });
  const target = await local();
  try {
    const created = await f.host.api.createHostRuntimeWorkspace({ path: target });
    const workspace = f.root.workspaceRegistry.get(created.workspaceId);
    const native = await createNativeSession(f.root, 'host-runtime-control', { workspace, meta: { cwd: target } });
    f.root.provide('tools', { getAll: () => [], getRegistration: () => undefined, execute: async () => ({ results: [] }) });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'codex', permission: 'acceptEdits', runtimeProfileId: 'p1' } });
    const localTarget = await realpath(target);
    const options = await f.host.api.acpSessionOptions({ sessionId: native.id });
    assert.equal(options.ok, true);
    const control = f.control.options.at(-1);
    assert.equal(control.runtimeMode, 'host'); assert.equal(control.profileId, 'p1'); assert.equal(control.workspaceId, created.workspace.id);
    assert.equal(control.dshSessionId, native.id); assert.equal(control.configuredRemotePath, localTarget); assert.equal(control.cwd, localTarget);
    assert.equal(control.remotePath, '~', 'control requests use the Runtime host root, not a scratch directory');
    await assert.rejects(f.host.api.acpContinue({ id: 'x' }), { code: 'session_required' });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    const continued = await f.host.api.acpContinue({ id: started.session.id, dshSessionId: native.id });
    assert.equal(continued.ok, true); assert.equal(continued.continued, false, 'nothing is queued when no turn was interrupted');
    const remote = await createNativeSession(f.root, 'remote-control', { workspace: f.shell, meta: { cwd: f.mirror } });
    await f.host.api.selectSessionBackend({ sessionId: remote.id, backend: { type: 'claude', permission: 'plan' } });
    const remoteStarted = await f.host.api.acpStart({ dshSessionId: remote.id });
    await assert.rejects(f.host.api.acpContinue({ id: remoteStarted.session.id, dshSessionId: remote.id }), { code: 'not_host_runtime' });
    const bare = await f.host.api.createHostRuntimeWorkspace({ path: target });
    const bareSession = await createNativeSession(f.root, 'host-runtime-bare', { workspace: f.root.workspaceRegistry.get(bare.workspaceId), meta: { cwd: target } });
    await f.host.api.deleteProfile({ id: 'p1' });
    await assert.rejects(f.host.api.acpSessionOptions({ sessionId: bareSession.id, agent: 'codex' }), { code: 'runtime_profile_required' });
  } finally { await rm(target, { recursive: true, force: true }); await f.close(); }
});

test('deleting a Host Runtime workspace releases its live remote Runtime and keeps history', async () => {
  const f = await fixture({ sshFactory: () => ({ run: async () => ({ ok: true }), shutdown() {} }) });
  const target = await local();
  try {
    const created = await f.host.api.createHostRuntimeWorkspace({ path: target });
    const workspace = f.root.workspaceRegistry.get(created.workspaceId);
    const native = await createNativeSession(f.root, 'host-runtime-delete', { workspace, meta: { cwd: target } });
    f.root.provide('tools', { getAll: () => [], getRegistration: () => undefined, execute: async () => ({ results: [] }) });
    await f.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'codex', permission: 'acceptEdits', runtimeProfileId: 'p1' } });
    const started = await f.host.api.acpStart({ dshSessionId: native.id });
    const removed = await f.host.api.deleteWorkspace({ id: created.workspace.id });
    assert.equal(removed.ok, true);
    assert.equal(f.runtime.get(started.session.id), undefined, 'the live remote owner is let go');
    assert.equal(f.saved.get(started.session.id).status, 'closed', 'the remote Runtime is closed with its history kept');
    assert.equal(f.raw.workspacesV3.some(w => w.id === created.workspace.id), false, 'the Host Runtime workspace is no longer registered');
  } finally { await rm(target, { recursive: true, force: true }); await f.close(); }
});

test('a Host Runtime workspace creation that fails after making its DSH workspace cleans up what it made', async () => {
  const f = await fixture();
  const target = await local();
  try {
    const setResources = f.root.workspaceRegistry.environments.setResources;
    f.root.workspaceRegistry.environments.setResources = async () => { throw new Error('setResources failed'); };
    await assert.rejects(f.host.api.createHostRuntimeWorkspace({ path: target }), /setResources failed/);
    f.root.workspaceRegistry.environments.setResources = setResources;
    assert.equal(f.raw.workspacesV3.some(w => w.mode === 'host-runtime'), false, 'nothing is registered');
    assert.equal((await f.root.workspaceRegistry.findByMainDirectory(target)).length, 0, 'the DSH workspaces created for the attempt are removed');
    await assert.rejects(f.host.api.createHostRuntimeWorkspace({ path: join(target, 'missing') }), { code: 'invalid_workspace', message: 'The local directory does not exist or cannot be accessed' });
    const file = join(target, 'file.txt'); await writeFile(file, 'x');
    await assert.rejects(f.host.api.createHostRuntimeWorkspace({ path: file }), { code: 'invalid_workspace', message: 'The local path is not a directory' });
    assert.equal((await f.root.workspaceRegistry.findByMainDirectory(target)).length, 0, 'a path that is not a directory registers nothing');
  } finally { await rm(target, { recursive: true, force: true }); await f.close(); }
});
test('a Host Runtime workspace whose config write fails removes the DSH workspace it made', async () => {
  const f = await fixture();
  const target = await local();
  try {
    const editor = f.root.configEditor;
    const edit = editor.edit;
    editor.edit = async () => { throw new Error('config write failed'); };
    await assert.rejects(f.host.api.createHostRuntimeWorkspace({ path: target }), /config write failed/);
    editor.edit = edit;
    assert.equal(f.raw.workspacesV3.some(w => w.mode === 'host-runtime'), false, 'the plugin config is unchanged');
    assert.equal((await f.root.workspaceRegistry.findByMainDirectory(target)).length, 0, 'the DSH workspace made for the attempt is removed');
  } finally { await rm(target, { recursive: true, force: true }); await f.close(); }
});
}
