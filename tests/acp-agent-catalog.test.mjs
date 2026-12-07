// The catalog is the one place an agent is named. Everything that used to
// carry its own list now follows it, so a new agent is known everywhere at
// once and only by what it can really do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACP_AGENTS, ACP_AGENT_IDS, isAcpAgent, normalizeAgent } from '../lib/acp-core.js';
import { normalizeRemoteBackend, validateSessionBackendSelection } from '../lib/config.js';
import { resolvePermissionMode } from '../lib/acp-config.js';
import { prepareSteeringPrompt } from '../lib/acp-steering.js';
import { AcpSession, AcpStore, createAcpRuntime, mapSessionUpdate } from '../lib/acp.js';

const traecliModes = { currentModeId: 'default', availableModes: ['default', 'plan', 'auto', 'bypass_permissions'].map(id => ({ id, name: id })) };
const claudeModes = { currentModeId: 'default', availableModes: ['default', 'acceptEdits', 'plan', 'bypassPermissions'].map(id => ({ id, name: id })) };
const code = expected => error => error?.code === expected;

test('every agent is defined once, with how it starts and what it can honour', () => {
  assert.deepEqual(ACP_AGENT_IDS, ['claude', 'codex', 'pi', 'traecli']);
  for (const id of ACP_AGENT_IDS) {
    const def = ACP_AGENTS[id];
    assert.equal(def.id, id); assert.ok(def.label); assert.ok(def.cmd);
    assert.ok(def.permissions.length >= 1, id); assert.ok(def.permissions.includes(def.defaultPermission), id);
    // Started either through an adapter package or by its own executable, never both or neither.
    assert.equal(Number(!!def.adapterPackage) + Number(!!def.server), 1, id);
  }
  assert.equal(isAcpAgent('traecli'), true); assert.equal(isAcpAgent('nope'), false); assert.equal(isAcpAgent(undefined), false);
  assert.equal(normalizeAgent('TRAECLI'), 'traecli'); assert.equal(normalizeAgent('Claude'), 'claude');
});

test('configuration accepts an agent only with the permissions it can honour', () => {
  assert.deepEqual(normalizeRemoteBackend({ type: 'traecli', permission: 'default' }), { type: 'traecli', permission: 'default', model: '', modeId: '', remoteRuntimeDir: '' });
  for (const permission of ['default', 'plan', 'bypass']) assert.doesNotThrow(() => validateSessionBackendSelection({ type: 'traecli', permission }), permission);
  // Workspace Edit without approval and review by a reviewer are not offered under another name.
  assert.throws(() => validateSessionBackendSelection({ type: 'traecli', permission: 'acceptEdits' }), code('invalid_remote_backend'));
  assert.throws(() => validateSessionBackendSelection({ type: 'nope', permission: 'plan' }), code('invalid_remote_backend'));
  assert.throws(() => normalizeRemoteBackend({ type: 'dsh' }), error => /Claude Code, Codex, Pi, TRAE(?! CLI)/.test(error.message));
  // What the other agents accept is unchanged.
  assert.doesNotThrow(() => validateSessionBackendSelection({ type: 'claude', permission: 'acceptEdits' }));
  assert.doesNotThrow(() => validateSessionBackendSelection({ type: 'pi', permission: 'default' }));
  assert.throws(() => validateSessionBackendSelection({ type: 'pi', permission: 'plan' }), code('invalid_remote_backend'));
  assert.throws(() => validateSessionBackendSelection({ type: 'claude', permission: 'default' }), code('invalid_remote_backend'));
});

test('a permission resolves to the agent\'s own name for it, or to nothing', () => {
  assert.equal(resolvePermissionMode('default', traecliModes), 'default');
  assert.equal(resolvePermissionMode('plan', traecliModes), 'plan');
  assert.equal(resolvePermissionMode('bypass', traecliModes), 'bypass_permissions');
  assert.equal(resolvePermissionMode('acceptEdits', traecliModes), null);
  // The established names keep their precedence.
  assert.equal(resolvePermissionMode('bypass', claudeModes), 'bypassPermissions');
  assert.equal(resolvePermissionMode('acceptEdits', claudeModes), 'acceptEdits');
  assert.equal(resolvePermissionMode('bypass', { availableModes: [{ id: 'agent-full-access' }] }), 'agent-full-access');
  // An agent offering both spellings gets the name that came first.
  assert.equal(resolvePermissionMode('bypass', { availableModes: [{ id: 'bypass_permissions' }, { id: 'bypassPermissions' }] }), 'bypassPermissions');
});

test('steering follows what is recorded for the agent and what it reports', () => {
  const session = agent => Object.assign(Object.create(AcpSession.prototype), { agent, def: ACP_AGENTS[agent], capabilities: { steering: { supported: true } } });
  assert.equal(session('traecli')._autoQueueSteeringSupported(), true);
  assert.equal(session('claude')._autoQueueSteeringSupported(), true);
  assert.equal(session('pi')._autoQueueSteeringSupported(), true);
  assert.equal(session('codex')._autoQueueSteeringSupported(), false);
  assert.doesNotThrow(() => prepareSteeringPrompt([{ type: 'text', text: 'also check the tests' }], { steering: { supported: true } }, 'traecli'));
  assert.throws(() => prepareSteeringPrompt([{ type: 'text', text: 'x' }], { steering: { supported: true } }, 'nope'), code('steering_unsupported'));
});

async function startSession(t, agent, permission) {
  const dir = mkdtempSync(join(tmpdir(), 'acp-agent-catalog-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
  const initialize = { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} } }, _meta: { steering: { supported: true } } };
  const modes = { currentModeId: 'default', availableModes: (agent === 'traecli' ? ['default', 'plan', 'auto', 'bypass_permissions'] : ['default', 'plan', 'acceptEdits', 'bypassPermissions']).map(id => ({ id, name: id })) };
  const setModes = [];
  const connectImpl = () => ({ async setMode(modeId) { setModes.push(modeId); return {}; }, async setConfig() { return {}; }, async close() {}, async dispose() {},
    ready: Promise.resolve({ sessionId: 'remote-1', sessionResponse: { sessionId: 'remote-1', modes, configOptions: [] }, initialize, protocolCwd: '/remote' }) });
  const storePath = join(dir, 'sessions.json');
  const runtime = createAcpRuntime({ store: new AcpStore({ storePath }), connectImpl, startTimeoutMs: 1000 });
  t.after(() => runtime.shutdown());
  const session = await runtime.create({ id: 's1', profile, remotePath: '/remote', dshSessionId: 'd1', agent, permission });
  return { session, setModes, storePath };
}

test('a session of the new agent is stored and reloaded under its own agent name', async t => {
  const { session, storePath } = await startSession(t, 'traecli', 'default');
  assert.equal(session.agent, 'traecli');
  assert.equal(new AcpStore({ storePath }).get('s1').agent, 'traecli');
  // A record naming an agent this build does not know is refused, not guessed at.
  const file = JSON.parse(readFileSync(storePath, 'utf8'));
  writeFileSync(storePath, JSON.stringify({ ...file, sessions: file.sessions.map(record => ({ ...record, agent: 'nope' })) }));
  assert.throws(() => new AcpStore({ storePath }).get('s1'), code('store_corrupt'));
});

test('an agent keeps its own approval policy where the catalog says so, and no mode is set for it', async t => {
  // TRAE CLI asks before a change only while no client has selected one of its modes.
  const own = await startSession(t, 'traecli', 'default');
  assert.deepEqual(own.setModes, []);
  assert.deepEqual(own.session.permissionStatus, { requested: 'default', supported: false, applied: false, effective: 'default' });
  // Its other permissions are real modes and are applied.
  const plan = await startSession(t, 'traecli', 'plan');
  assert.deepEqual(plan.setModes, ['plan']); assert.equal(plan.session.permissionStatus.applied, true);
  const full = await startSession(t, 'traecli', 'bypass');
  assert.deepEqual(full.setModes, ['bypass_permissions']); assert.equal(full.session.permissionStatus.effective, 'bypass');
  // Pi never has a mode set, and the other agents are addressed exactly as before.
  assert.deepEqual((await startSession(t, 'pi', 'default')).setModes, []);
  assert.deepEqual((await startSession(t, 'claude', 'acceptEdits')).setModes, ['acceptEdits']);
  // A Claude permission recorded as `default` still selects Claude's own default mode.
  const legacy = await startSession(t, 'claude', 'default');
  assert.deepEqual(legacy.setModes, ['default']); assert.equal(legacy.session.permissionStatus.applied, true);
});

test('an update is recorded only for a tool call the agent announced', () => {
  const recorded = [];
  const session = Object.assign(Object.create(AcpSession.prototype), { closed: false, announcedToolCalls: new Set(), _emit: event => recorded.push(event) });
  const send = update => session._emitUpdate(update, { sessionId: 's' });
  // The outcome of an internal plan step: never announced, so never shown.
  send({ sessionUpdate: 'tool_call_update', toolCallId: 'plan-implementation-1', status: 'completed', rawOutput: { approved: true } });
  assert.equal(recorded.length, 0);
  send({ sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'edit', title: 'Editing files', status: 'in_progress', rawInput: { file_path: '/remote/repo/app.py' } });
  send({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' });
  send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
  assert.deepEqual(recorded.map(event => event.type), ['tool_call', 'tool_call_update', 'text']);
});
