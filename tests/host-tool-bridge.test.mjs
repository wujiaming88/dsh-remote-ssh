import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostToolBridge, hostToolDecision, isHostToolExposed, isReadOnlyHostTool, toolAnnotations } from '../lib/host-tool-bridge.js';

const definition = (name, extra = {}) => ({ name, description: name + ' description', parameters: { type: 'object', properties: { value: { type: 'string' } } }, ...extra });

test('Host tool policy classifies read-only, edit, execute, external and unknown tools per Agent and mode', () => {
  for (const name of ['run_code', 'remote_session_status', 'list_host', 'change_host', 'workflow', 'agent_team', 'agent-team', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']) assert.equal(isHostToolExposed(name), false, name);
  for (const name of ['read', 'write', 'bash', 'mcp__other__search', 'ask_user_question', 'present']) assert.equal(isHostToolExposed(name), true, name);
  assert.equal(isHostToolExposed(''), false); assert.equal(isHostToolExposed(null), false);
  assert.equal(isReadOnlyHostTool('read'), true); assert.equal(isReadOnlyHostTool('write'), false);
  assert.equal(isReadOnlyHostTool('mcp__other__search', { readOnlyHint: true }), true);
  assert.equal(isReadOnlyHostTool('mcp__other__search'), false);
  assert.deepEqual(toolAnnotations('read'), { readOnlyHint: true });
  assert.deepEqual(toolAnnotations('write'), { destructiveHint: true });
  assert.deepEqual(toolAnnotations('bash'), { destructiveHint: true });
  assert.deepEqual(toolAnnotations('web_search'), { readOnlyHint: true, openWorldHint: true });
  assert.equal(toolAnnotations('unknown'), undefined);
  const annotations = { readOnlyHint: true, title: 'custom' }; assert.deepEqual(toolAnnotations('write', annotations), annotations); assert.notEqual(toolAnnotations('write', annotations), annotations);
  const decision = (agent, permission, name, extra) => hostToolDecision({ agent, permission, name, annotations: extra });
  assert.equal(decision('claude', 'plan', 'read').allowed, true);
  assert.equal(decision('claude', 'plan', 'write').allowed, false);
  assert.equal(decision('claude', 'plan', 'bash').allowed, false);
  assert.equal(decision('claude', 'plan', 'web_search').allowed, true);
  assert.equal(decision('claude', 'plan', 'ask_user_question').allowed, true);
  assert.equal(decision('claude', 'plan', 'mcp__other__read', { readOnlyHint: true }).allowed, true);
  assert.equal(decision('claude', 'plan', 'mcp__other__write').allowed, false);
  assert.equal(decision('claude', 'acceptEdits', 'write').allowed, true);
  assert.equal(decision('claude', 'acceptEdits', 'bash').allowed, false);
  assert.equal(decision('claude', 'acceptEdits', 'web_fetch').allowed, false);
  assert.equal(decision('claude', 'acceptEdits', 'present').allowed, true);
  assert.equal(decision('codex', 'acceptEdits', 'write').allowed, true);
  assert.equal(decision('codex', 'acceptEdits', 'bash').allowed, true);
  assert.equal(decision('codex', 'acceptEdits', 'web_search').allowed, false);
  assert.equal(decision('codex', 'acceptEdits', 'unknown_tool').allowed, false);
  assert.equal(decision('claude', 'bypass', 'bash').allowed, true);
  assert.equal(decision('claude', 'bypass', 'unknown_tool').allowed, true);
  assert.equal(decision('claude', 'bypass', 'run_code').allowed, false);
  assert.equal(decision('claude', 'unexpected', 'write').allowed, false, 'unknown permission falls back to read-only');
  assert.match(decision('claude', 'acceptEdits', 'bash').reason, /bypass permission/);
});

function fixture({ definitions, execute, permission, agent = 'claude', readImage } = {}) {
  let current = definitions || [definition('read'), definition('write'), definition('bash'), definition('web_search'), definition('ask_user_question')];
  const calls = [], appends = [];
  const session = { append: (type, data) => { appends.push([type, data]); } };
  const liveAgent = { session };
  const tools = { getAll: () => current, execute: execute || (async input => { calls.push(input); return { results: [{ callId: input.calls[0].id, result: { content: [{ type: 'text', text: 'ok:' + input.calls[0].name }], isError: false } }] }; }) };
  const bridge = createHostToolBridge({ tools, resolveAgent: async () => ({ agent: liveAgent }), dshSessionId: 'dsh-session', agent, ...(permission ? { getPermissionMode: permission } : {}), ...(readImage ? { readImage } : {}) });
  return { bridge, calls, appends, session, liveAgent, tools, setDefinitions: next => { current = next; } };
}

test('Host tool discovery snapshots the tool list and keeps annotations', async () => {
  const f = fixture({ definitions: [definition('read'), definition('write'), definition('run_code'), definition('mcp__other__search', { annotations: { readOnlyHint: true } }), { name: 'bare' }] });
  const listed = await f.bridge.listTools();
  assert.deepEqual(listed.map(tool => tool.name), ['read', 'write', 'mcp__other__search', 'bare']);
  assert.deepEqual(listed.find(tool => tool.name === 'read').annotations, { readOnlyHint: true });
  assert.deepEqual(listed.find(tool => tool.name === 'write').annotations, { destructiveHint: true });
  assert.deepEqual(listed.find(tool => tool.name === 'mcp__other__search').annotations, { readOnlyHint: true });
  assert.deepEqual(listed.find(tool => tool.name === 'bare').parameters, { type: 'object', properties: {} });
  listed[0].parameters.properties.value.description = 'changed by caller';
  assert.equal((await f.bridge.listTools())[0].parameters.properties.value.description, undefined, 'callers cannot mutate the snapshot');
  f.setDefinitions([...f.tools.getAll(), definition('new_tool')]);
  assert.deepEqual((await f.bridge.listTools()).map(tool => tool.name), ['read', 'write', 'mcp__other__search', 'bare'], 'the declaration does not change after the first discovery');
  assert.equal((await f.bridge.callTool({ name: 'new_tool', arguments: {} })).isError, true);
});

test('a PTC-root Agent exposes its registered tools and executes them through the injected batch pipeline', async () => {
  const calls = [];
  const liveAgent = { session: { append() {} } };
  const definitions = [definition('read'), definition('write'), definition('bash'), definition('run_code')];
  const tools = {
    getAll: scope => scope === undefined ? definitions : [definition('run_code')],
    getRegistration: (name, scope) => scope === liveAgent ? definitions.find(def => def.name === name) : undefined,
    execute: async () => { throw new Error('the PTC root refuses direct tool calls'); }
  };
  const bridge = createHostToolBridge({ tools, resolveAgent: async () => ({ agent: liveAgent }), dshSessionId: 'dsh-session', agent: 'claude',
    executeBatch: async input => { calls.push(input); return { results: [{ callId: input.calls[0].id, result: { content: [{ type: 'text', text: 'via-pipeline' }], isError: false } }] }; } });
  assert.deepEqual((await bridge.listTools()).map(tool => tool.name), ['read', 'write', 'bash'], 'the PTC root lists run_code only; the Host exposes its registrations');
  assert.deepEqual(await bridge.callTool({ name: 'read', arguments: { path: 'x' }, permission: 'plan' }), { content: [{ type: 'text', text: 'via-pipeline' }], isError: false });
  assert.equal(calls.length, 1); assert.equal(calls[0].calls[0].name, 'read'); assert.equal(calls[0].agent, liveAgent);
});

test('a PTC-root Agent lists the registrations visible to its scope', async () => {
  const liveAgent = { session: { append() {} } };
  const read = definition('read'), write = definition('write');
  const tools = {
    visible: scope => { assert.equal(scope, liveAgent); return new Map([['read', read], ['write', write]]); },
    getAll: () => { throw new Error('the root listing must not be used'); },
    execute: async () => { throw new Error('the PTC root refuses direct tool calls'); }
  };
  const bridge = createHostToolBridge({ tools, resolveAgent: async () => ({ agent: liveAgent }), dshSessionId: 'dsh-session', agent: 'claude',
    executeBatch: async input => ({ results: [{ callId: input.calls[0].id, result: { content: [{ type: 'text', text: 'visible' }], isError: false } }] }) });
  assert.deepEqual((await bridge.listTools()).map(tool => tool.name), ['read', 'write']);
  assert.deepEqual(await bridge.callTool({ name: 'write', arguments: {}, permission: 'acceptEdits' }), { content: [{ type: 'text', text: 'visible' }], isError: false });
});

test('Host tool calls execute in the DSH Agent scope, enforce the current mode and map results', async () => {
  let executeResult = null; let executed; const abort = new AbortController();
  const f = fixture({ definitions: [definition('read'), definition('write'), definition('bash'), definition('mcp__other__read', { annotations: { readOnlyHint: true } })],
    execute: async input => { executed = input; return executeResult ?? { results: [{ callId: input.calls[0].id, result: { content: [{ type: 'text', text: 'read result' }, { type: 'reasoning', text: 'thought' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'image' }, { type: 'file' }, null, { type: 'text' }], isError: false } }] }; } });
  const read = await f.bridge.callTool({ name: 'read', arguments: { value: 'x' }, toolCallId: 'call-1', permission: 'plan', signal: abort.signal });
  assert.equal(read.isError, false);
  assert.deepEqual(read.content, [{ type: 'text', text: 'read result' }, { type: 'text', text: 'thought' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'text', text: '[image]' }, { type: 'text', text: '[file]' }, { type: 'text', text: '' }]);
  assert.equal(executed.calls.length, 1); assert.equal(executed.calls[0].type, 'tool-call'); assert.equal(executed.calls[0].id, 'call-1'); assert.equal(executed.calls[0].name, 'read'); assert.equal(executed.calls[0].arguments, '{"value":"x"}');
  assert.equal(executed.maxParallelToolCalls, 1); assert.equal(executed.agent, f.liveAgent); assert.equal(executed.signal instanceof AbortSignal, true);
  assert.deepEqual(f.appends, [['sandbox/mode', { mode: 'read-only' }], ['approval/policy', { policy: 'never' }]]);
  const denied = await f.bridge.callTool({ name: 'write', arguments: {}, permission: 'plan' });
  assert.equal(denied.isError, true); assert.match(denied.content[0].text, /not allowed in plan mode/);
  const mcpRead = await f.bridge.callTool({ name: 'mcp__other__read', arguments: {}, permission: 'acceptEdits' });
  assert.equal(mcpRead.isError, false);
  await f.bridge.callTool({ name: 'read', arguments: {}, permission: 'acceptEdits' });
  assert.equal(f.appends.length, 4, 'a new sandbox mode is applied once');
  const claudeBash = await f.bridge.callTool({ name: 'bash', arguments: { value: 'pwd' }, permission: 'acceptEdits' });
  assert.equal(claudeBash.isError, true);
  const codexBash = await f.bridge.callTool({ name: 'bash', arguments: { value: 'pwd' }, permission: { permission: 'acceptEdits', agent: 'codex' } });
  assert.equal(codexBash.isError, false);
  await f.bridge.callTool({ name: 'bash', arguments: { value: 'pwd' }, permission: 'bypass' });
  assert.deepEqual(f.appends.slice(-2), [['sandbox/mode', { mode: 'danger-full-access' }], ['approval/policy', { policy: 'never' }]]);
  executeResult = { results: [{ callId: 'x', result: { content: [], isError: true } }] };
  const failed = await f.bridge.callTool({ name: 'read', arguments: {}, permission: 'bypass' });
  assert.equal(failed.isError, true); assert.deepEqual(failed.content, [{ type: 'text', text: '' }]);
  executeResult = { results: [] };
  assert.match((await f.bridge.callTool({ name: 'read', arguments: {}, permission: 'bypass' })).content[0].text, /no result/);
  executeResult = null;
});

test('Host tool calls handle failures, cancellation, unknown tools and an unavailable Agent', async () => {
  const f = fixture({ execute: async () => { throw new Error('tool exploded'); } });
  assert.match((await f.bridge.callTool({ name: 'read', arguments: {}, permission: 'plan' })).content[0].text, /tool exploded/);
  assert.equal((await f.bridge.callTool({ name: 'run_code', arguments: {}, permission: 'bypass' })).isError, true);
  assert.equal((await f.bridge.callTool({ name: 'not_in_snapshot', arguments: {}, permission: 'bypass' })).isError, true);
  const aborted = new AbortController(); aborted.abort(new Error('cancel')); let seen;
  const g = fixture({ execute: async input => { seen = input.signal.aborted; return { results: [{ result: { content: [{ type: 'text', text: 'aborted' }], isError: true } }] }; } });
  await g.bridge.callTool({ name: 'read', arguments: {}, permission: 'plan', signal: aborted.signal });
  assert.equal(seen, true);
  const noAgent = createHostToolBridge({ tools: { getAll: () => [], execute: async () => ({}) }, resolveAgent: async () => null, dshSessionId: 'x', agent: 'claude' });
  await assert.rejects(noAgent.callTool({ name: 'read', arguments: {} }), { code: 'host_agent_unavailable' });
  assert.throws(() => createHostToolBridge({}), /requires the DSH tools service/);
  assert.throws(() => createHostToolBridge({ tools: { getAll: () => [], execute: async () => ({}) } }), /requires resolveAgent/);
  const mode = fixture({ permission: () => 'plan' });
  assert.equal((await mode.bridge.callTool({ name: 'write', arguments: {} })).isError, true);
  const stringPermission = fixture({ permission: () => ({ permission: 'bypass', agent: 'claude' }) });
  assert.equal((await stringPermission.bridge.callTool({ name: 'write', arguments: {} })).isError, false);
});

test('a user approval covers one Host tool call or the rest of the Session in the mode it was granted in', async () => {
  const f = fixture({ definitions: [definition('bash')] });
  const call = (extra = {}) => f.bridge.callTool({ name: 'bash', arguments: {}, permission: { permission: 'acceptEdits', agent: 'claude' }, ...extra });
  assert.equal((await call({ toolCallId: 'call-1' })).isError, true, 'acceptEdits refuses bash before any approval');
  f.bridge.noteApproval({ toolCallId: 'call-1', name: 'bash', kind: 'allow_once', mode: 'acceptEdits' });
  assert.equal((await call({ toolCallId: 'call-1' })).isError, false, 'the approved call runs');
  assert.equal((await call({ toolCallId: 'call-1' })).isError, true, 'allow once is consumed');
  f.bridge.noteApproval({ name: 'bash', kind: 'allow_once', mode: 'acceptEdits' });
  assert.equal((await call()).isError, false, 'an approval without a tool call id covers the next call');
  assert.equal((await call()).isError, true, 'and only that call');
  f.bridge.noteApproval({ name: 'bash', kind: 'allow_always', mode: 'acceptEdits' });
  assert.equal((await call({ toolCallId: 'call-2' })).isError, false, 'allow always covers later calls');
  assert.equal((await call({ toolCallId: 'call-3' })).isError, false);
  assert.equal((await f.bridge.callTool({ name: 'bash', arguments: {}, toolCallId: 'call-4', permission: { permission: 'plan', agent: 'claude' } })).isError, true, 'switching to plan revokes the standing approval');
});

test('an approved call in an extra mode runs with workspace-write instead of read-only', async () => {
  const f = fixture({ definitions: [definition('bash')] });
  f.bridge.noteApproval({ name: 'bash', kind: 'allow_once', mode: 'default' });
  assert.equal((await f.bridge.callTool({ name: 'bash', arguments: {}, permission: { permission: 'default', agent: 'claude' } })).isError, false);
  assert.deepEqual(f.appends, [['sandbox/mode', { mode: 'workspace-write' }], ['approval/policy', { policy: 'never' }]]);
  const g = fixture({ definitions: [definition('read'), definition('bash')] });
  assert.equal((await g.bridge.callTool({ name: 'read', arguments: {}, permission: { permission: 'default', agent: 'claude' } })).isError, false);
  assert.deepEqual(g.appends, [['sandbox/mode', { mode: 'read-only' }], ['approval/policy', { policy: 'never' }]], 'an unapproved read stays in the read-only sandbox');
});

test('Host tool results carry stored images as MCP image content and fall back to a placeholder', async () => {
  const image = { type: 'image', attachment: { attachmentId: 'a1', mediaType: 'image/png' } };
  const make = readImage => fixture({ definitions: [definition('read_image')], readImage, execute: async () => ({ results: [{ result: { content: [image], isError: false } }] }) });
  const ok = await make(async ref => { assert.equal(ref.attachmentId, 'a1'); return { ref: { mediaType: 'image/png' }, data: new Uint8Array([1, 2, 3]) }; }).bridge.callTool({ name: 'read_image', arguments: {}, permission: 'plan' });
  assert.deepEqual(ok.content, [{ type: 'image', data: 'AQID', mimeType: 'image/png' }]);
  const missing = await make(async () => undefined).bridge.callTool({ name: 'read_image', arguments: {}, permission: 'plan' });
  assert.deepEqual(missing.content, [{ type: 'text', text: '[image]' }]);
  const failed = await make(async () => { throw new Error('missing bytes'); }).bridge.callTool({ name: 'read_image', arguments: {}, permission: 'plan' });
  assert.deepEqual(failed.content, [{ type: 'text', text: '[image]' }]);
});
