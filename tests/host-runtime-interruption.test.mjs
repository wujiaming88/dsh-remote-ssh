import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpSession, AcpStore, createAcpRuntime, HOST_RUNTIME_CONTINUE_PROMPT, interruptedTurnInfo } from '../lib/acp.js';

const start = { type: 'turn_start', turnId: 't1', requestId: 'r1', submitted: true };
const turn = { id: 't1', requestId: 'r1', submitted: true };
test('interrupted turn analysis detects unknown tool side effects and pending interactions', () => {
  const clean = interruptedTurnInfo([start, { type: 'tool_call', toolCallId: 'c1', status: 'pending' }, { type: 'tool_call_update', toolCallId: 'c1', status: 'completed' }, { type: 'text', text: 'hi' }], turn);
  assert.equal(clean.unsafe, false); assert.equal(clean.unresolvedTools, 0); assert.equal(clean.submitted, true);
  const pendingTool = interruptedTurnInfo([start, { type: 'tool_call', toolCallId: 'c1', status: 'pending' }], turn);
  assert.equal(pendingTool.unsafe, true); assert.equal(pendingTool.unresolvedTools, 1);
  const pendingApproval = interruptedTurnInfo([start, { type: 'permission', requestId: 'p1' }], turn);
  assert.equal(pendingApproval.unsafe, true); assert.equal(pendingApproval.pendingApprovals, 1);
  const resolvedApproval = interruptedTurnInfo([start, { type: 'permission', requestId: 'p1' }, { type: 'permission_resolved', requestId: 'p1' }], turn);
  assert.equal(resolvedApproval.unsafe, false);
  const cancelled = interruptedTurnInfo([start, { type: 'permission', requestId: 'p1' }, { type: 'permission_cancelled', count: 1 }], turn);
  assert.equal(cancelled.unsafe, false);
  const elicitation = interruptedTurnInfo([start, { type: 'elicitation', requestId: 'e1' }], turn);
  assert.equal(elicitation.unsafe, true); assert.equal(elicitation.pendingElicitations, 1);
  assert.equal(interruptedTurnInfo([start, { type: 'elicitation', requestId: 'e1' }, { type: 'elicitation_resolved', requestId: 'e1' }], turn).unsafe, false);
  const agentTurn = interruptedTurnInfo([{ ...start, submitted: false }], { ...turn, submitted: false });
  assert.equal(agentTurn.unsafe, true);
  assert.equal(interruptedTurnInfo([{ type: 'text', text: 'no start' }], turn).unsafe, true, 'a truncated journal is not safe to continue');
  assert.equal(interruptedTurnInfo([start, { type: 'steering_result', outcome: 'unknown' }], turn).unsafe, true);
  assert.equal(interruptedTurnInfo([start, { type: 'stop', turnId: 't1' }, { type: 'tool_call', toolCallId: 'c2', status: 'pending' }], turn).unsafe, false, 'events after the turn end do not belong to it');
  assert.equal(interruptedTurnInfo([], null).unsafe, true);
});

test('a safe interrupted Host turn auto-continues once with a new prompt and the current permission mode', async () => {
  const info = { id: 't1', requestId: 'r1', submitted: true, unsafe: false };
  const session = new AcpSession({ id: 'auto', agent: 'claude', runtimeMode: 'host', autoContinue: true, interruptedTurn: info });
  session.status = 'ready'; const prompts = [];
  session.prompt = async (text, options) => { prompts.push([text, options]); return { stopReason: 'end_turn' }; };
  session._maybeAutoContinue(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(prompts, [[HOST_RUNTIME_CONTINUE_PROMPT, { requestId: 'host-auto-continue:t1' }]]);
  assert.equal(session.interruptedTurn, null); assert.equal(session.restoredInterruption, null);
  session._maybeAutoContinue(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts.length, 1, 'the same interruption is never continued twice');
});

test('auto-continue is off by default and refuses unsafe, closed or non-user turns', async () => {
  const make = (options = {}) => { const session = new AcpSession({ id: 'auto', agent: 'claude', runtimeMode: 'host', ...options }); session.status = 'ready'; const prompts = []; session.prompt = async text => { prompts.push(text); }; return { session, prompts }; };
  const off = make({ interruptedTurn: { id: 't1', submitted: true, unsafe: false } }); off.session._maybeAutoContinue(); await new Promise(resolve => setImmediate(resolve)); assert.equal(off.prompts.length, 0);
  assert.ok(off.session.interruptedTurn, 'the interruption remains visible for a manual continue');
  const unsafe = make({ autoContinue: true, interruptedTurn: { id: 't1', submitted: true, unsafe: true } }); unsafe.session._maybeAutoContinue(); await new Promise(resolve => setImmediate(resolve)); assert.equal(unsafe.prompts.length, 0);
  const agent = make({ autoContinue: true, interruptedTurn: { id: 't1', submitted: false, unsafe: false } }); agent.session._maybeAutoContinue(); await new Promise(resolve => setImmediate(resolve)); assert.equal(agent.prompts.length, 0);
  const closed = make({ autoContinue: true, interruptedTurn: { id: 't1', submitted: true, unsafe: false } }); closed.session.closed = true; closed.session._maybeAutoContinue(); await new Promise(resolve => setImmediate(resolve)); assert.equal(closed.prompts.length, 0);
  const error = make({ autoContinue: true, interruptedTurn: { id: 't1', submitted: true, unsafe: false } }); error.session.status = 'error'; error.session._maybeAutoContinue(); await new Promise(resolve => setImmediate(resolve)); assert.equal(error.prompts.length, 0);
});

test('markInterrupted closes the restored turn with a stop and exposes it in state', () => {
  const session = new AcpSession({ id: 'marked', agent: 'claude', runtimeMode: 'host' });
  const events = []; session.subscribe(event => events.push(event));
  const info = { id: 't1', requestId: 'r1', submitted: true, unsafe: true };
  session.interruptedTurn = info; session.activeTurn = { id: 't1', requestId: 'r1', submitted: true, reject() {}, resolve() {} };
  assert.equal(session.markInterrupted(), info);
  assert.equal(session.activeTurn, null);
  assert.equal(events.some(event => event.type === 'error' && event.code === 'host_interrupted'), true);
  assert.equal(events.some(event => event.type === 'stop' && event.turnId === 't1'), true);
  assert.deepEqual(session.state().interruptedTurn, info);
  assert.equal(session.markInterrupted(), null);
});

test('manual continuation queues one new prompt even when the interruption was unsafe', async () => {
  const session = new AcpSession({ id: 'manual', agent: 'claude', runtimeMode: 'host' });
  session.status = 'ready';
  const calls = []; session.queue = async (text, options) => { calls.push([text, options]); return { accepted: true, outcome: 'started' }; };
  session.interruptedTurn = { id: 't1', submitted: true, unsafe: true };
  assert.deepEqual(await session.continueInterrupted(), { continued: true, receipt: { accepted: true, outcome: 'started' } });
  assert.deepEqual(calls, [[HOST_RUNTIME_CONTINUE_PROMPT, { requestId: 'host-manual-continue:t1' }]]);
  assert.equal(session.interruptedTurn, null);
  assert.deepEqual(await session.continueInterrupted(), { continued: false });
  session.interruptedTurn = { id: 't2', submitted: true, unsafe: false };
  session.queue = async () => { throw new Error('queue refused'); };
  await assert.rejects(session.continueInterrupted(), /queue refused/);
  assert.equal(session.interruptedTurn.id, 't2', 'a refused continuation keeps the interruption for retry');
});

test('Host MCP permission requests are resolved by the Host mode, including Codex requests that only name the announced tool', async () => {
  const params = (tool, options) => ({ sessionId: 'remote', toolCall: tool, options });
  const options = [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'reject', kind: 'reject_once', name: 'No' }];
  const claude = new AcpSession({ id: 'perm-claude', agent: 'claude', runtimeMode: 'host', sessionId: 'remote' });
  claude.permissionMode = 'acceptEdits';
  const allowed = await claude.handlePermissionRequest(params({ toolCallId: 'c1', name: 'mcp__dsh__write', kind: 'execute' }, options), 'r1', new AbortController().signal);
  assert.deepEqual(allowed, { outcome: { outcome: 'selected', optionId: 'allow' } });
  claude.permissionMode = 'plan';
  const denied = await claude.handlePermissionRequest(params({ toolCallId: 'c2', name: 'mcp__dsh__write', kind: 'execute' }, options), 'r2', new AbortController().signal);
  assert.deepEqual(denied, { outcome: { outcome: 'selected', optionId: 'reject' } });
  const codex = new AcpSession({ id: 'perm-codex', agent: 'codex', runtimeMode: 'host', sessionId: 'remote' });
  codex.permissionMode = 'acceptEdits'; codex.events.push({ type: 'tool_call', toolCallId: 'c3', title: 'dsh: write', kind: 'execute' });
  const codexAllowed = await codex.handlePermissionRequest(params({ toolCallId: 'c3', title: 'Run MCP tool?', kind: 'execute' }, options), 'r3', new AbortController().signal);
  assert.deepEqual(codexAllowed, { outcome: { outcome: 'selected', optionId: 'allow' } });
  claude.permissionMode = 'plan';
  const planBash = await claude.handlePermissionRequest(params({ toolCallId: 'c2b', name: 'mcp__dsh__bash', kind: 'execute' }, options), 'r2b', new AbortController().signal);
  assert.deepEqual(planBash, { outcome: { outcome: 'selected', optionId: 'reject' } }, 'plan mode refuses bash without asking');
  assert.equal(claude.broker.list().length, 0);
  const approvals = [];
  const asking = new AcpSession({ id: 'perm-ask', agent: 'claude', runtimeMode: 'host', sessionId: 'remote', hostMcp: { bridge: { noteApproval: value => approvals.push(value) } } });
  const askingEvents = []; asking.subscribe(event => askingEvents.push(event));
  asking.permissionMode = 'acceptEdits';
  const askOptions = [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'always', kind: 'allow_always', name: 'Always' }, { optionId: 'reject', kind: 'reject_once', name: 'No' }];
  const waiting = asking.handlePermissionRequest(params({ toolCallId: 'c5', name: 'mcp__dsh__bash', kind: 'execute' }, askOptions), 'r5', new AbortController().signal);
  assert.equal(asking.broker.list().length, 1, 'Claude acceptEdits asks the person for a non-edit Host tool');
  assert.equal(asking.broker.list()[0].tool?.toolCallId, 'c5');
  assert.equal(askingEvents.find(event => event.type === 'permission' && event.requestId === 'r5')?.hostTool, 'bash', 'the permission event names the local Host tool the card describes');
  assert.equal(asking.broker.respond('r5', 'allow'), true);
  assert.deepEqual(await waiting, { outcome: { outcome: 'selected', optionId: 'allow' } });
  assert.deepEqual(approvals, [{ toolCallId: 'c5', name: 'bash', kind: 'allow_once', mode: 'acceptEdits' }]);
  const alwaysWaiting = asking.handlePermissionRequest(params({ toolCallId: 'c6', name: 'mcp__dsh__bash', kind: 'execute' }, askOptions), 'r6', new AbortController().signal);
  assert.equal(asking.broker.respond('r6', 'always'), true);
  assert.deepEqual(await alwaysWaiting, { outcome: { outcome: 'selected', optionId: 'always' } });
  assert.deepEqual(approvals.at(-1), { toolCallId: 'c6', name: 'bash', kind: 'allow_always', mode: 'acceptEdits' });
  const native = new AcpSession({ id: 'perm-native', agent: 'claude', runtimeMode: 'host', sessionId: 'remote' });
  native.permissionMode = 'acceptEdits';
  const pending = native.handlePermissionRequest(params({ toolCallId: 'c4', name: 'Read', kind: 'read' }, options), 'r4', new AbortController().signal);
  assert.equal(native.broker.list().length, 1, 'a remote-native tool still asks through the normal broker');
  assert.equal(native.broker.respond('r4', 'allow'), true);
  await pending;
});

test('resuming a Host Runtime record whose journal ends inside a user turn restores the interruption', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-resume-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storePath = join(dir, 'sessions.json');
  const store = new AcpStore({ storePath });
  store.upsert({ id: 'h1', profileId: 'p1', workspaceId: 'w1', runtimeMode: 'host', recordVersion: 3, agent: 'claude', cwd: '/local', remotePath: '/remote', configuredRemotePath: '/local',
    remoteRuntimeDir: '', agentPath: '', sessionId: 'remote-1', dshSessionId: 'd1', requestedPermission: 'acceptEdits', permission: 'acceptEdits', permissionStatus: null,
    generation: 'g1', eventSeq: 1, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [], capabilities: {}, protocol: null, title: '', titleStatus: null });
  store.appendEvent('h1', { eventVersion: 1, seq: 1, generation: 'g1', type: 'turn_start', turnId: 't1', requestId: 'r1', submitted: true });
  const profile = { id: 'p1', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
  const connectImpl = () => ({ async setMode() { return {}; }, async setConfig() { return {}; }, async close() {}, async dispose() {},
    ready: Promise.resolve({ sessionId: 'remote-1', protocolCwd: '/remote', initialize: { protocolVersion: 1, agentCapabilities: {} },
      sessionResponse: { sessionId: 'remote-1', modes: { currentModeId: 'acceptEdits', availableModes: [{ id: 'acceptEdits' }] }, configOptions: [] } }) });
  const runtime = createAcpRuntime({ storePath, connectImpl, getProfile: async () => profile, startTimeoutMs: 1000 });
  t.after(() => runtime.shutdown());
  const session = await runtime.resume('h1');
  assert.equal(session.runtimeMode, 'host');
  assert.equal(session.activeTurn, null, 'the old turn is closed, not left runnable');
  assert.equal(session.interruptedTurn.id, 't1'); assert.equal(session.interruptedTurn.unsafe, false); assert.equal(session.interruptedTurn.reason, 'host_interrupted');
  assert.equal(session.restoredInterruption, null, 'the start consumed the restored interruption once');
  assert.equal(session.state().interruptedTurn.id, 't1');
  assert.equal(store.readEvents('h1', { tail: true, limit: 5 }).events.some(event => event.type === 'stop' && event.turnId === 't1'), true, 'the interruption is written to the journal');
});
