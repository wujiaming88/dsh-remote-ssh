import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn as spawnProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  REMOTE_SUBAGENTS, REMOTE_SUBAGENT_AGENT_IDS, REMOTE_SUBAGENT_CLIENT_CAPABILITIES,
  remoteSubagentPromptBlocks, resolveRemoteSubagentTarget, createRemoteSubagentTextCollector,
  limitRemoteSubagentDiagnostic, truncateRemoteSubagentAnswer, createRemoteSubagents,
  createRemoteSubagentRegistrations,
} from '../lib/remote-subagent.js';
import {
  Config, createConfiguration, normalizeRemoteSubagents, remoteSubagentDefaults, REMOTE_SUBAGENT_PERMISSIONS,
} from '../lib/config.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const profile = { id: 'p1', name: 'Box', host: 'box.example', user: 'me', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };
const options = (over = {}) => normalizeRemoteSubagents({ ...remoteSubagentDefaults(), ...over });
function workspace(mirrorPath, remotePath = '/remote/repo', profileId = 'p1', id = 'w1') {
  return { id, profileId, title: 'Workspace', remotePath, mirrorPath, shellWorkspaceId: '' };
}
function configWith(current) {
  return { snapshot: () => ({ profiles: [profile], workspaces: [workspace('/local/mirror', '/remote/repo')], remoteSubagents: current }) };
}
function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
function fakeController(over = {}) {
  const calls = { modes: [], prompts: [], cancels: 0, closes: 0, disposes: 0 };
  const promptGate = deferred();
  const controller = {
    calls, promptGate,
    ready: Promise.resolve({ sessionId: 's1', sessionResponse: { modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }, { id: 'bypassPermissions' }, { id: 'workspace-write' }] } } }),
    setMode: async id => { calls.modes.push(id); return {}; },
    prompt: async blocks => { calls.prompts.push(blocks); return await promptGate.promise; },
    cancel: async () => { calls.cancels++; return true; },
    close: async () => { calls.closes++; },
    dispose: async () => { calls.disposes++; },
    ...over,
  };
  return controller;
}
function connected(over = {}, configure) {
  let seen = null;
  const connect = async opts => {
    seen = opts; configure?.(opts);
    return fakeController(over);
  };
  return { connect, options: () => seen };
}

test('the three remote providers are named and specified exactly once', () => {
  assert.deepEqual(REMOTE_SUBAGENT_AGENT_IDS, ['claude', 'codex', 'pi']);
  assert.deepEqual(REMOTE_SUBAGENTS, {
    claude: { provider: 'remote-ssh-claude', toolName: 'remote_claude' },
    codex: { provider: 'remote-ssh-codex', toolName: 'remote_codex' },
    pi: { provider: 'remote-ssh-pi', toolName: 'remote_pi' },
  });
  assert.equal(REMOTE_SUBAGENT_CLIENT_CAPABILITIES.elicitation, undefined, 'unattended work does not advertise elicitation');
  assert.deepEqual(REMOTE_SUBAGENT_PERMISSIONS, ['plan', 'acceptEdits', 'bypass']);
  const remote = createRemoteSubagents({ configuration: configWith(options()) });
  for (const [agent, info] of Object.entries(REMOTE_SUBAGENTS)) {
    const provider = remote.provider(agent);
    assert.equal(provider.name, info.provider);
    assert.deepEqual(provider.capabilities, { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false });
    assert.equal(provider.inheritsParentContext, false);
    assert.equal(provider.continuable, undefined);
    assert.equal(typeof provider.start, 'function');
  }
  assert.throws(() => remote.provider('other'), { code: 'unsupported_agent' });
});

test('the bundle patch mounts one tool row per provider with provider-managed depth', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  for (const [agent, info] of Object.entries(REMOTE_SUBAGENTS)) {
    const row = new RegExp(`- id: remote-subagent-tool-${agent}\\n\\s+name: '@deepseek-ai/dsh-tool-subagent'\\n\\s+config:\\n\\s+provider: ${info.provider}\\n\\s+toolName: ${info.toolName}\\n\\s+maxDepth: provider-managed`);
    assert.match(patch, row, agent);
  }
  assert.equal((patch.match(/name: '@deepseek-ai\/dsh-tool-subagent'/g) || []).length, 3);
  assert.equal((patch.match(/maxDepth: provider-managed/g) || []).length, 3);
});

test('a prompt is joined from non-empty text blocks only', () => {
  assert.deepEqual(remoteSubagentPromptBlocks([{ type: 'text', text: 'one ' }, { type: 'text', text: 'two' }]), [{ type: 'text', text: 'one two' }]);
  for (const bad of [undefined, null, [], 'text', [{ type: 'image', data: 'x' }], [{ type: 'text' }], [{ type: 'text', text: '' }, { type: 'text', text: '  ' }]]) {
    assert.throws(() => remoteSubagentPromptBlocks(bad), { code: 'invalid_prompt' });
  }
});

test('a target is the longest matching mirror prefix with its suffix, or the configured default workspace', async () => {
  const canonicalize = async path => path;
  const workspaces = [workspace('/m', '/remote/root', 'p1', 'outer'), workspace('/m/app', '/srv/app', 'p1', 'inner'), { id: 'bad', mirrorPath: 'relative' }];
  let target = await resolveRemoteSubagentTarget({ cwd: '/m/app/sub/dir', workspaces, profiles: [profile], canonicalize });
  assert.equal(target.workspace.id, 'inner'); assert.equal(target.remotePath, '/srv/app/sub/dir'); assert.equal(target.profile, profile);
  target = await resolveRemoteSubagentTarget({ cwd: '/m/app', workspaces, profiles: [profile], canonicalize });
  assert.equal(target.workspace.id, 'inner'); assert.equal(target.remotePath, '/srv/app');
  target = await resolveRemoteSubagentTarget({ cwd: '/m/other', workspaces: [workspaces[0]], profiles: [profile], canonicalize });
  assert.equal(target.workspace.id, 'outer'); assert.equal(target.remotePath, '/remote/root/other');
  target = await resolveRemoteSubagentTarget({ cwd: 'relative/path', workspaces, profiles: [profile], defaultWorkspaceId: 'outer', canonicalize });
  assert.equal(target.workspace.id, 'outer'); assert.equal(target.remotePath, '/remote/root');
  target = await resolveRemoteSubagentTarget({ cwd: '/elsewhere', workspaces, profiles: [profile], defaultWorkspaceId: 'inner', canonicalize });
  assert.equal(target.workspace.id, 'inner'); assert.equal(target.remotePath, '/srv/app');
  target = await resolveRemoteSubagentTarget({ cwd: '/elsewhere', workspaces: [{ ...workspaces[0], remotePath: '~' }], profiles: [profile], defaultWorkspaceId: 'outer', canonicalize });
  assert.equal(target.remotePath, '~');
  await assert.rejects(resolveRemoteSubagentTarget({ cwd: '/elsewhere', workspaces, profiles: [profile], canonicalize }), { code: 'remote_subagent_no_workspace' });
  await assert.rejects(resolveRemoteSubagentTarget({ cwd: '/elsewhere', workspaces, profiles: [profile], defaultWorkspaceId: 'gone', canonicalize }), { code: 'remote_subagent_default_workspace_missing' });
  await assert.rejects(resolveRemoteSubagentTarget({ cwd: '/elsewhere', workspaces, profiles: [], defaultWorkspaceId: 'outer', canonicalize }), { code: 'profile_not_found' });
  const duplicate = [workspace('/same', '/a', 'p1', 'a'), workspace('/same', '/b', 'p2', 'b')];
  await assert.rejects(resolveRemoteSubagentTarget({ cwd: '/same/x', workspaces: duplicate, profiles: [profile], canonicalize }), { code: 'workspace_ambiguous' });
  const sameProfile = [workspace('/same', '/a', 'p1', 'a'), workspace('/same', '/b', 'p1', 'b')];
  assert.equal((await resolveRemoteSubagentTarget({ cwd: '/same/x', workspaces: sameProfile, profiles: [profile], canonicalize })).workspace.id, 'a');
});

test('target canonicalisation resolves symlinks and tolerates paths that do not exist yet', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'remote-subagent-target-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const mirror = join(directory, 'mirror'); mkdirSync(join(mirror, 'sub'), { recursive: true });
  const target = await resolveRemoteSubagentTarget({ cwd: join(mirror, 'sub'), workspaces: [workspace(mirror, '/real')], profiles: [profile] });
  assert.equal(target.remotePath, '/real/sub');
  const missing = join(directory, 'missing', 'child');
  const absent = await resolveRemoteSubagentTarget({ cwd: missing, workspaces: [workspace(join(directory, 'missing'), '/gone')], profiles: [profile] });
  assert.equal(absent.remotePath, '/gone/child');
  await assert.rejects(resolveRemoteSubagentTarget({ cwd: join(directory, 'missing-cwd'), workspaces: [workspace(join(directory, 'nowhere'), '/x')], profiles: [profile] }), { code: 'remote_subagent_no_workspace' });
});

test('the collector groups text by message id, accepts full messages, and keeps the last non-empty answer', () => {
  const collector = createRemoteSubagentTextCollector();
  collector.update(null); collector.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } });
  collector.update({ sessionUpdate: 'agent_message_chunk', messageId: 'a', content: { type: 'text', text: 'first ' } });
  collector.update({ sessionUpdate: 'agent_message_chunk', messageId: 'a', content: { type: 'text', text: 'answer' } });
  collector.update({ sessionUpdate: 'agent_message_chunk', messageId: 'b', content: { type: 'image', data: 'x' } });
  collector.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'anonymous' } });
  assert.equal(collector.last(), 'anonymous');
  collector.update({ sessionUpdate: 'agent_message', messageId: 'c', content: [{ type: 'text', text: 'full ' }, { type: 'image' }, { type: 'text', text: 'message' }] });
  assert.equal(collector.last(), 'full message');
  collector.update({ sessionUpdate: 'agent_message', messageId: 7, content: { type: 'text', text: 'scalar block' } });
  assert.equal(collector.last(), 'scalar block');
  collector.update({ sessionUpdate: 'agent_message', messageId: 'empty', content: [] });
  assert.equal(collector.last(), 'scalar block');
  collector.update({ sessionUpdate: 'agent_message_chunk', messageId: 'a', content: { type: 'text', text: ' again' } });
  assert.equal(collector.last(), 'first answer again');
  collector.update({ sessionUpdate: 'agent_message_chunk', messageId: 9, content: { type: 'text', text: ' ' } });
  assert.equal(collector.last(), 'first answer again');
  collector.update({ sessionUpdate: 'tool_call', content: { type: 'text', text: 'ignored' } });
  assert.equal(collector.last(), 'first answer again');
  const empty = createRemoteSubagentTextCollector();
  empty.update({ sessionUpdate: 'agent_message', content: 'not a block' });
  assert.equal(empty.last(), '');
});

test('diagnostics and answers are cut on UTF-8 boundaries with a visible notice', () => {
  assert.equal(limitRemoteSubagentDiagnostic(null), '');
  assert.equal(limitRemoteSubagentDiagnostic('short'), 'short');
  const huge = '错'.repeat(3000);
  const limited = limitRemoteSubagentDiagnostic(huge);
  assert.ok(Buffer.byteLength(limited) <= 4096);
  assert.ok(limited.endsWith('[diagnostic truncated]'));
  assert.ok(!limited.includes('\uFFFD'));
  const ascii = limitRemoteSubagentDiagnostic('a'.repeat(5000));
  assert.ok(Buffer.byteLength(ascii) <= 4096); assert.ok(ascii.endsWith('[diagnostic truncated]'));
  assert.equal(truncateRemoteSubagentAnswer(null, 0), '');
  assert.equal(truncateRemoteSubagentAnswer('short', 0), 'short');
  assert.equal(truncateRemoteSubagentAnswer('short', 1024), 'short');
  const answer = '答'.repeat(600);
  const cut = truncateRemoteSubagentAnswer(answer, 1024);
  assert.ok(cut.startsWith('答'.repeat(341)));
  assert.ok(cut.includes('Answer truncated: showing the first 1023 of 1800 bytes (limit 1024 bytes).'));
  assert.ok(!cut.includes('\uFFFD'));
  const tiny = truncateRemoteSubagentAnswer('答', 1);
  assert.equal(tiny.startsWith('\n\n[Answer truncated: showing the first 0 of 3 bytes (limit 1 bytes).]'), true);
});

test('remote subagent settings default, validate and persist on an old configuration', async () => {
  assert.deepEqual(normalizeRemoteSubagents(undefined), remoteSubagentDefaults());
  assert.deepEqual(normalizeRemoteSubagents({ claude: { enabled: false } }), { ...remoteSubagentDefaults(), claude: { enabled: false, permission: 'bypass' } });
  assert.deepEqual(normalizeRemoteSubagents({ codex: { permission: 'plan' }, pi: { enabled: false }, defaultWorkspaceId: 'w1', maxDurationMinutes: 5, maxResultKiB: 8, maxConcurrent: 2, startTimeoutSeconds: 30 }),
    { claude: { enabled: true, permission: 'bypass' }, codex: { enabled: true, permission: 'plan' }, pi: { enabled: false }, defaultWorkspaceId: 'w1', maxDurationMinutes: 5, maxResultKiB: 8, maxConcurrent: 2, maxConcurrentPerHost: 2, startTimeoutSeconds: 30 });
  // Unset takes the production default; an explicit 0 keeps unlimited, per host as well.
  assert.equal(normalizeRemoteSubagents({}).maxConcurrent, 4); assert.equal(normalizeRemoteSubagents({ maxConcurrent: 0 }).maxConcurrent, 0);
  assert.equal(normalizeRemoteSubagents({}).maxConcurrentPerHost, 2); assert.equal(normalizeRemoteSubagents({ maxConcurrentPerHost: 0 }).maxConcurrentPerHost, 0);
  for (const bad of ['x', [], { claude: 'x' }, { claude: [] }, { claude: { enabled: 'yes' } }, { claude: { permission: 'default' } }, { pi: { permission: 'plan' } }, { unknown: true }, { defaultWorkspaceId: 4 }, { defaultWorkspaceId: 'a\nb' }, { defaultWorkspaceId: 'a'.repeat(1025) },
    { maxDurationMinutes: -1 }, { maxDurationMinutes: 1.5 }, { maxResultKiB: '1' }, { maxConcurrent: NaN }, { startTimeoutSeconds: 0 }]) {
    assert.throws(() => normalizeRemoteSubagents(bad), { code: 'invalid_remote_subagents' }, JSON.stringify(bad));
  }
  const value = Config({});
  assert.deepEqual(value.remoteSubagents.get(), remoteSubagentDefaults());
  assert.deepEqual(Config({ remoteSubagents: { claude: { enabled: false } } }).remoteSubagents.get().claude, { enabled: false, permission: 'bypass' });

  const raw = { schemaVersion: 3, profiles: [], workspacesV3: [], preventHostSleep: true, kerberosAutoRefresh: false };
  const config = { schemaVersion: { get: () => raw.schemaVersion }, profiles: { get: () => raw.profiles }, workspacesV3: { get: () => raw.workspacesV3 }, preventHostSleep: { get: () => raw.preventHostSleep }, kerberosAutoRefresh: { get: () => raw.kerberosAutoRefresh }, remoteSubagents: { get: () => raw.remoteSubagents } };
  let edits = 0;
  const ctx = { fiber: { entry: { id: 'entry' } }, configEditor: { edit: async (_entry, change) => { edits++; Object.assign(raw, change(raw)); } } };
  const configuration = createConfiguration(ctx, config);
  assert.deepEqual(configuration.snapshot().remoteSubagents, remoteSubagentDefaults(), 'an older configuration without the field gets the defaults');
  const saved = await configuration.update(snapshot => ({ ...snapshot, remoteSubagents: { ...snapshot.remoteSubagents, maxConcurrent: 2 } }));
  assert.equal(saved.remoteSubagents.maxConcurrent, 2); assert.equal(raw.remoteSubagents.maxConcurrent, 2); assert.equal(raw.remoteSubagents.claude.permission, 'bypass'); assert.equal(edits, 1);
  await assert.rejects(configuration.update(snapshot => ({ ...snapshot, remoteSubagents: { ...snapshot.remoteSubagents, maxConcurrent: -1 } })), { code: 'invalid_remote_subagents' });
});

function withRemote(over = {}, connectOver = {}, configure) {
  const settings = options(over);
  const workspaces = [workspace('/local/mirror', '/remote/repo')];
  const connection = connected(connectOver, configure);
  const logger = { warnings: [], warn: (...args) => logger.warnings.push(args) };
  const remote = createRemoteSubagents({ configuration: { snapshot: () => ({ profiles: [profile], workspaces, remoteSubagents: settings }), subscribe: () => () => {} }, connectAcp: connection.connect, canonicalize: async path => path, logger, cancelWaitMs: 20 });
  return { remote, connection, settings, workspaces, logger };
}
const goodPrompt = [{ type: 'text', text: 'do the thing' }];

test('a successful delegation applies the configured mode, streams text and closes the transport', async () => {
  let controller, seen;
  const remote = createRemoteSubagents({ configuration: configWith(options({ claude: { enabled: true, permission: 'acceptEdits' } })), connectAcp: async opts => { seen = opts; controller = fakeController(); return controller; }, canonicalize: async p => p, cancelWaitMs: 20 });
  const started = await remote.provider('claude').start({ cwd: '/local/mirror/sub', prompt: [{ type: 'text', text: 'one ' }, { type: 'text', text: 'task' }], signal: new AbortController().signal });
  assert.match(started.id, /^[0-9a-f-]{36}$/);
  assert.equal(remote.activeCount, 1);
  assert.equal(seen.launchSpec.payload.agent, 'claude'); assert.equal(seen.launchSpec.payload.remotePath, '/remote/repo/sub');
  assert.equal(seen.profile, profile); assert.equal(seen.clientCapabilities.elicitation, undefined);
  assert.equal(seen.spawn, spawnProcess);
  assert.deepEqual(controller.calls.modes, ['acceptEdits']);
  await tick();
  assert.deepEqual(controller.calls.prompts, [[{ type: 'text', text: 'one task' }]]);
  seen.onUpdate({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'working' } });
  seen.onUpdate({ sessionUpdate: 'agent_message', messageId: 'm2', content: [{ type: 'text', text: 'final ' }, { type: 'text', text: 'answer' }] });
  controller.promptGate.resolve({ stopReason: 'end_turn' });
  assert.deepEqual(await started.result, { output: [{ type: 'text', text: 'final answer' }], stopReason: 'completed' });
  await tick();
  assert.equal(controller.calls.closes, 1, 'a completed run closes its session');
  await started.dispose(); await started.dispose();
  assert.equal(controller.calls.closes, 1, 'dispose is idempotent');
  assert.equal(remote.activeCount, 0);
});

function timerFactory() {
  const timers = [];
  const setTimer = (fn, ms) => { const timer = { fn, ms, unref() {}, cleared: false }; timers.push(timer); return timer; };
  const clearTimer = timer => { timer.cleared = true; };
  return { timers, setTimer, clearTimer };
}

test('an end_turn without text is an error; stop reasons map to DSH reasons', async () => {
  for (const [wire, expected] of [['end_turn', 'error'], ['cancelled', 'aborted'], ['canceled', 'aborted'], ['refusal', 'refusal'], ['max_tokens', 'max-tokens'], ['maxTokens', 'max-tokens'], ['error', 'error'], ['weird', 'error']]) {
    let controller;
    const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (controller = fakeController()), canonicalize: async p => p });
    const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
    await tick();
    controller.promptGate.resolve({ stopReason: wire });
    const result = await run.result;
    assert.equal(result.stopReason, expected, wire);
    assert.deepEqual(result.output, []);
    if (wire === 'end_turn') assert.equal(result.diagnostic, 'The remote Agent finished without returning a text answer.');
    if (wire === 'error' || wire === 'weird') assert.equal(result.diagnostic, 'The remote Agent ended with an error.');
    await run.dispose();
  }
});

test('stop reasons with text keep their mapped reason and partial or full output', async () => {
  for (const [wire, expected] of [['max_tokens', 'max-tokens'], ['refusal', 'refusal'], ['cancelled', 'aborted']]) {
    let controller, seen;
    const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => { seen = opts; controller = fakeController(); return controller; }, canonicalize: async p => p });
    const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
    await tick();
    seen.onUpdate({ sessionUpdate: 'agent_message', content: [{ type: 'text', text: 'partial' }] });
    controller.promptGate.resolve({ stopReason: wire });
    const result = await run.result;
    assert.equal(result.stopReason, expected);
    assert.deepEqual(result.output, [{ type: 'text', text: 'partial' }]);
  }
});

test('the total-duration timer cancels the remote, records a timeout and still disposes', async () => {
  const timers = timerFactory();
  let controller;
  const remote = createRemoteSubagents({ configuration: configWith(options({ maxDurationMinutes: 3 })), connectAcp: async () => (controller = fakeController()), canonicalize: async p => p, setTimer: timers.setTimer, clearTimer: timers.clearTimer, cancelWaitMs: 20 });
  const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  assert.equal(timers.timers.length, 1); assert.equal(timers.timers[0].ms, 180000);
  timers.timers[0].fn();
  const result = await run.result;
  assert.equal(result.stopReason, 'error');
  assert.match(result.diagnostic, /maximum wait \(3 min\)/);
  assert.equal(controller.calls.cancels, 1);
  assert.equal(controller.calls.disposes, 1);
  assert.equal(timers.timers[0].cleared, true);
  timers.timers[0].fn(); // a late timer callback after settlement does nothing
  await run.dispose();
});

test('permission requests are allowed automatically with the first allow option, and cancelled without one', async () => {
  let controller;
  const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => { controller = fakeController(); remoteOpts = opts; return controller; }, canonicalize: async p => p });
  let remoteOpts;
  const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  assert.deepEqual(await remoteOpts.onPermission({ options: [{ kind: 'allow_always', optionId: 'b' }, { kind: 'allow_once', optionId: 'a' }] }), { outcome: { outcome: 'selected', optionId: 'a' } });
  assert.deepEqual(await remoteOpts.onPermission({ options: [{ kind: 'allow_always', optionId: 'b' }] }), { outcome: { outcome: 'selected', optionId: 'b' } });
  assert.deepEqual(await remoteOpts.onPermission({ options: [{ kind: 'reject_once', optionId: 'r' }] }), { outcome: { outcome: 'cancelled' } });
  const result = await run.result;
  assert.equal(result.stopReason, 'error');
  assert.match(result.diagnostic, /permission/);
  assert.equal(controller.calls.cancels, 1);
  assert.equal(controller.calls.disposes, 1);
  await run.dispose();
  // A second request after settlement does not change the result.
  assert.deepEqual(await remoteOpts.onPermission({ options: [] }), { outcome: { outcome: 'cancelled' } });
});

test('an elicitation cancels the delegation and explains why', async () => {
  let controller, seen;
  const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => { controller = fakeController(); seen = opts; return controller; }, canonicalize: async p => p });
  const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  assert.deepEqual(await seen.onElicitation({ message: 'which?' }), { action: 'cancel' });
  const result = await run.result;
  assert.equal(result.stopReason, 'error'); assert.match(result.diagnostic, /asked for user input/);
  assert.equal(controller.calls.cancels, 1); assert.equal(controller.calls.disposes, 1);
  await run.dispose();
});

test('a rejected prompt becomes an error diagnostic with a safe failure category', async () => {
  let controller, seen;
  const gate = deferred();
  const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => { controller = fakeController({ prompt: async () => await gate.promise }); seen = opts; return controller; }, canonicalize: async p => p });
  let run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  seen.onFatal({ code: 'adapter_exit' });
  gate.reject(Object.assign(new Error('raw secret'), { code: 'adapter_exit' }));
  let result = await run.result;
  assert.equal(result.stopReason, 'error'); assert.match(result.diagnostic, /connection to the remote host ended/); assert.ok(result.diagnostic.includes('adapter_exit')); assert.ok(!result.diagnostic.includes('raw secret'));
  await run.dispose();
  // a rejected prompt without a reported fatal code
  let second;
  const remote2 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => { second = fakeController({ prompt: async () => { throw Object.assign(new Error('lost'), { code: 'closed' }); } }); seen = opts; return second; }, canonicalize: async p => p });
  run = await remote2.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  result = await run.result;
  assert.equal(result.diagnostic, 'The connection to the remote host ended while waiting for the answer.');
  await run.dispose();
  // a cancelled rejection and a remote_cancelled rejection become aborted
  for (const code of ['cancelled', 'remote_cancelled']) {
    let third;
    const remote3 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (third = fakeController({ prompt: async () => { throw Object.assign(new Error('cancelled'), { code }); } })), canonicalize: async p => p });
    const r3 = await remote3.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
    await tick();
    assert.equal((await r3.result).stopReason, 'aborted'); await r3.dispose();
  }
});

test('a long answer is truncated on a UTF-8 boundary only when a result limit is configured', async () => {
  let controller, seen;
  const remote = createRemoteSubagents({ configuration: configWith(options({ maxResultKiB: 1 })), connectAcp: async opts => { controller = fakeController(); seen = opts; return controller; }, canonicalize: async p => p });
  const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  seen.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(2000) } });
  controller.promptGate.resolve({ stopReason: 'end_turn' });
  const result = await run.result;
  assert.equal(result.stopReason, 'completed'); assert.match(result.output[0].text, /Answer truncated/); assert.ok(result.output[0].text.startsWith('x'.repeat(1024)));
  await run.dispose();
});

test('startup failures are mapped to safe errors and clean up their half-open transport', async () => {
  const cases = [
    ['remote_prepare_required', 'remote_subagent_not_ready'], ['remote_agent_missing', 'remote_subagent_not_ready'], ['remote_node_missing', 'remote_subagent_not_ready'],
    ['remote_cwd_missing', 'remote_subagent_not_ready'], [null, 'remote_subagent_start_failed'],
  ];
  for (const [code, expected] of cases) {
    let controller;
    const warnings = [];
    const remote = createRemoteSubagents({ configuration: configWith(options()), logger: { warn: (...args) => warnings.push(args) }, connectAcp: async () => (controller = fakeController({ ready: Promise.reject(Object.assign(new Error('raw stderr'), code ? { code } : {})) })), canonicalize: async p => p });
    await assert.rejects(remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), error => error.code === expected && !String(error.message).includes('raw stderr'));
    assert.equal(controller.calls.closes, 1); assert.equal(remote.activeCount, 0); assert.equal(warnings.length > 0, true);
  }
  // prepareRequired without a known code
  const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => fakeController({ ready: Promise.reject(Object.assign(new Error('x'), { prepareRequired: true })) }), canonicalize: async p => p });
  await assert.rejects(remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_not_ready' });
  // a close failure still rejects with the mapped error
  const remoteClose = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => fakeController({ ready: Promise.reject(Object.assign(new Error('x'), { code: 'remote_prepare_required' })), close: async () => { throw new Error('close failed'); } }), canonicalize: async p => p });
  await assert.rejects(remoteClose.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_not_ready' });
});

test('start timeout maps to its own error and closes the transport', { timeout: 5000 }, async () => {
  let controller;
  const remote = createRemoteSubagents({ configuration: configWith(options({ startTimeoutSeconds: 1 })), connectAcp: async () => (controller = fakeController({ ready: new Promise(() => {}) })), canonicalize: async p => p });
  await assert.rejects(remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_start_timeout', message: /within 1 seconds/ });
  assert.equal(controller.calls.closes, 1); assert.equal(remote.activeCount, 0);
});

test('an unsupported or rejected permission mode is a startup error, never a silent fallback', async () => {
  let controller;
  const remote = createRemoteSubagents({ configuration: configWith(options({ codex: { enabled: true, permission: 'acceptEdits' } })), connectAcp: async () => (controller = fakeController({ ready: Promise.resolve({ sessionResponse: { modes: { currentModeId: 'read-only', availableModes: [{ id: 'read-only' }] } } }) })), canonicalize: async p => p });
  await assert.rejects(remote.start('codex', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_mode_unsupported', message: /Codex/ });
  assert.equal(controller.calls.closes, 1); assert.equal(controller.calls.modes.length, 0);
  let rejected;
  const remote2 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (rejected = fakeController({ setMode: async () => { throw new Error('nope'); } })), canonicalize: async p => p });
  await assert.rejects(remote2.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_mode_unsupported', message: /rejected/ });
  assert.equal(rejected.calls.closes, 1);
});

test('Pi keeps its own policy and never sets an ACP mode', async () => {
  let controller;
  const remote = createRemoteSubagents({ configuration: configWith(options({ pi: { enabled: true } })), connectAcp: async () => (controller = fakeController({ ready: Promise.resolve({ sessionResponse: { configOptions: [] } }) })), canonicalize: async p => p });
  const run = await remote.start('pi', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  assert.deepEqual(controller.calls.modes, []);
  controller.promptGate.resolve({ stopReason: 'end_turn' });
  await run.result; await run.dispose();
});

test('the runner validates its agent, enabled switch, prompt and concurrency limit', async () => {
  const base = withRemote({ claude: { enabled: false, permission: 'plan' }, maxConcurrent: 2 });
  await assert.rejects(base.remote.start('nope', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'unsupported_agent' });
  await assert.rejects(base.remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_disabled' });
  await assert.rejects(base.remote.start('codex', { cwd: '/local/mirror', prompt: [], signal: new AbortController().signal }), { code: 'invalid_prompt' });
  const preAborted = new AbortController(); preAborted.abort();
  await assert.rejects(base.remote.start('codex', { cwd: '/local/mirror', prompt: goodPrompt, signal: preAborted.signal }), { code: 'cancelled' });

  // second start over the limit; first one releases its slot when it settles
  const controllers = [];
  const remote = createRemoteSubagents({ configuration: configWith(options({ maxConcurrent: 1 })), connectAcp: async () => { const c = fakeController(); controllers.push(c); return c; }, canonicalize: async p => p });
  const first = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await assert.rejects(remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_concurrency_limit', message: /concurrency limit \(1\)/ });
  await tick(); controllers[0].promptGate.resolve({ stopReason: 'end_turn' });
  await first.result; await first.dispose();
  assert.equal(remote.activeCount, 0);

  // The per-host bound is separate from the global one: one host cannot take every slot.
  const hostControllers = [];
  const perHost = createRemoteSubagents({ configuration: configWith(options({ maxConcurrentPerHost: 1 })), connectAcp: async () => { const c = fakeController(); hostControllers.push(c); return c; }, canonicalize: async p => p });
  const firstOnHost = await perHost.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await assert.rejects(perHost.start('codex', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_concurrency_limit', message: /limit for this host \(1\)/ });
  await tick(); hostControllers[0].promptGate.resolve({ stopReason: 'end_turn' });
  await firstOnHost.result; await firstOnHost.dispose();
  assert.equal(perHost.activeCount, 0);
  const second = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick(); controllers[1].promptGate.resolve({ stopReason: 'end_turn' }); await second.result; await second.dispose();

  // a failed startup releases its slot too
  const failing = createRemoteSubagents({ configuration: configWith(options({ maxConcurrent: 1 })), connectAcp: async () => fakeController({ ready: Promise.reject(Object.assign(new Error('x'), { code: 'remote_prepare_required' })) }), canonicalize: async p => p });
  await assert.rejects(failing.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'remote_subagent_not_ready' });
  assert.equal(failing.activeCount, 0);
});

test('an abort before publication closes the transport and rejects; an abort after publication cancels the run', async () => {
  // abort while ready is pending
  let controller, seen;
  const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => { controller = fakeController({ ready: new Promise(() => {}) }); seen = opts; return controller; }, canonicalize: async p => p });
  const abort = new AbortController();
  const promise = remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: abort.signal });
  await tick(); abort.abort();
  await assert.rejects(promise, { code: 'cancelled' });
  assert.equal(controller.calls.closes, 1); assert.equal(remote.activeCount, 0);

  // abort between connect returning and ready; the already-cancelled lifecycle is observed after connect resolves
  let second;
  const remote2 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => { const gate = deferred(); const c = fakeController(); second = c; setTimeout(() => { opts.signal.addEventListener('abort', () => gate.resolve(c)); }, 0); return await gate.promise; }, canonicalize: async p => p });
  const abort2 = new AbortController();
  setTimeout(() => abort2.abort(), 5);
  await assert.rejects(remote2.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: abort2.signal }), { code: 'cancelled' });
  assert.equal(second.calls.closes, 1);

  // abort while target resolution is in flight
  let third;
  const remote3 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (third = fakeController()), canonicalize: async p => { abort3.abort(); return p; } });
  const abort3 = new AbortController();
  await assert.rejects(remote3.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: abort3.signal }), { code: 'cancelled' });
  assert.equal(third, undefined);

  // abort after publication drives dispose: session/cancel, then a bounded wait, then an aborted result
  let fourth;
  const remote4 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (fourth = fakeController({ prompt: () => new Promise(() => {}) })), canonicalize: async p => p, cancelWaitMs: 20 });
  const abort4 = new AbortController();
  const run = await remote4.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: abort4.signal });
  await tick(); abort4.abort();
  assert.equal((await run.result).stopReason, 'aborted');
  assert.equal(fourth.calls.cancels, 1); assert.equal(fourth.calls.disposes, 1);
  await run.dispose();
});

test('dispose waits a bounded time for a running prompt, is idempotent, and closes both graceful and forced runs', async () => {
  // running prompt never settles: cancel is sent, the wait expires, result is aborted, transport is disposed
  let controller;
  const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (controller = fakeController({ prompt: () => new Promise(() => {}) })), canonicalize: async p => p, cancelWaitMs: 20 });
  const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  const disposing = run.dispose(); assert.equal(run.dispose(), disposing);
  assert.equal((await run.result).stopReason, 'aborted');
  await disposing; await run.dispose();
  assert.equal(controller.calls.cancels, 1); assert.equal(controller.calls.disposes, 1); assert.equal(controller.calls.closes, 0);

  // prompt answers while cancellation is being waited for: the result is still aborted and the transport is closed
  let answer;
  const remote2 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (answer = fakeController()), canonicalize: async p => p, cancelWaitMs: 100 });
  const run2 = await remote2.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  const dispose2 = run2.dispose();
  await delay(5); answer.promptGate.resolve({ stopReason: 'end_turn' });
  assert.equal((await run2.result).stopReason, 'aborted'); await dispose2;
  assert.equal(answer.calls.closes, 1); assert.equal(answer.calls.disposes, 0);

  // dispose before the prompt microtask starts: no prompt is sent
  let early;
  const remote3 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => (early = fakeController()), canonicalize: async p => p });
  const run3 = await remote3.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await run3.dispose(); await tick();
  assert.equal((await run3.result).stopReason, 'aborted'); assert.equal(early.calls.prompts.length, 0); assert.equal(early.calls.disposes, 1);

  // a throwing close never prevents settlement
  const remote4 = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => fakeController({ close: async () => { throw new Error('already gone'); } }), canonicalize: async p => p, cancelWaitMs: 20 });
  const run4 = await remote4.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick(); await run4.dispose(); await run4.dispose();
  assert.equal((await run4.result).stopReason, 'aborted');
});

test('the runtime cancels active and pending runs on dispose and refuses new starts', async () => {
  // active run is disposed by the runtime
  let controllers = [];
  const remote = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async () => { const c = fakeController({ prompt: () => new Promise(() => {}) }); controllers.push(c); return c; }, canonicalize: async p => p, cancelWaitMs: 20 });
  const run = await remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  const stop = remote.dispose(); assert.equal(remote.dispose(), stop);
  await stop;
  assert.equal((await run.result).stopReason, 'aborted'); assert.equal(controllers[0].calls.cancels, 1);
  await assert.rejects(remote.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal }), { code: 'host_stopped' });

  // pending start is aborted by the runtime
  const pending = createRemoteSubagents({ configuration: configWith(options()), connectAcp: async opts => await new Promise((resolve, reject) => {
    opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'remote_cancelled' })));
    fakeController();
  }), canonicalize: async p => p });
  const starting = pending.start('claude', { cwd: '/local/mirror', prompt: goodPrompt, signal: new AbortController().signal });
  await tick();
  await pending.dispose();
  await assert.rejects(starting, { code: 'cancelled' });
});

test('provider registration follows the switches, tolerates a refused mount, and unregisters on dispose', async () => {
  const state = { settings: options() };
  const listeners = new Set();
  const configuration = { snapshot: () => ({ profiles: [profile], workspaces: [], remoteSubagents: state.settings }), subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  const changed = () => { for (const fn of [...listeners]) fn(); };
  const live = new Map(); const registered = []; const removed = [];
  let refuse = null;
  const service = { registerProvider(provider) { if (refuse && refuse === provider.name) throw Object.assign(new Error('mount refused'), { code: 'bad_mount' }); assert.equal(live.has(provider.name), false, 'no duplicate provider'); live.set(provider.name, provider); registered.push(provider); return () => { live.delete(provider.name); removed.push(provider.name); }; } };
  const warnings = [];
  const remote = { provider: agent => ({ name: REMOTE_SUBAGENTS[agent].provider, agent }) };
  const registrations = createRemoteSubagentRegistrations({ service, remote, configuration, logger: { warn: (...args) => warnings.push(args) } });
  assert.deepEqual([...live.keys()], ['remote-ssh-claude', 'remote-ssh-codex', 'remote-ssh-pi']);
  assert.equal(registrations.registered.size, 3);
  state.settings = options({ claude: { enabled: false, permission: 'bypass' } }); changed();
  assert.equal(live.has('remote-ssh-claude'), false); assert.deepEqual(removed, ['remote-ssh-claude']);
  state.settings = options({ claude: { enabled: false, permission: 'bypass' }, codex: { enabled: false, permission: 'plan' } }); changed();
  assert.equal(live.has('remote-ssh-codex'), false);
  // turning claude back on registers it again; a refused mount is warned about and retried on the next sync
  refuse = 'remote-ssh-claude';
  state.settings = options({ codex: { enabled: false, permission: 'plan' } }); changed();
  assert.equal(live.has('remote-ssh-claude'), false); assert.ok(warnings.some(args => String(args[1]).includes('remote-ssh-claude')));
  refuse = null; changed();
  assert.equal(live.has('remote-ssh-claude'), true);
  // a refusal without a code or message says unknown
  refuse = 'remote-ssh-pi'; state.settings = options({ codex: { enabled: false, permission: 'plan' }, pi: { enabled: false } }); changed();
  state.settings = options({ codex: { enabled: false, permission: 'plan' } }); changed(); // pi refused
  assert.ok(warnings.some(args => String(args[2]) === 'bad_mount'));
  refuse = null;
  const malformed = createRemoteSubagentRegistrations({ service: { registerProvider() { throw {}; } }, remote, configuration: { snapshot: () => ({ remoteSubagents: options() }), subscribe: () => () => {} }, logger: { warn: (...args) => warnings.push(args) } });
  malformed.dispose();
  assert.ok(warnings.some(args => String(args[2]) === 'unknown'));
  registrations.dispose(); registrations.dispose();
  assert.equal(live.size, 0); assert.equal(listeners.size, 0);
  assert.equal(registrations.sync(), undefined);
});
