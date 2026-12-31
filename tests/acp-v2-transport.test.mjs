import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough, Readable, Writable} from 'node:stream';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {agent as agentV2, methods as methodsV2, ndJsonStream as ndJsonStreamV2} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import * as sdkV1 from '@agentclientprotocol/sdk';
import * as unstableV1 from '@agentclientprotocol/sdk/unstable';
import {AcpSession, createAcpRuntime} from '../lib/acp.js';
import {requestRemoteAcp} from '../lib/acp-transport.js';
import {createHostMcp} from '../lib/host-mcp-provider.js';
import {normalizeV2Initialize, normalizeV2ConfigOptions, normalizeV2Commands, normalizeV2SessionResponse, normalizeV2Update, v2PermissionRequest, v2ConfigValue} from '../lib/acp-v2.js';

const profile = {id: 'remote', host: 'example.invalid', user: 'alice', authMethod: 'key', keyPath: '/tmp/key', proxyJump: '', port: 22};
const tick = () => new Promise(resolve => setImmediate(resolve));
function fakeProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.pid = 0; child.kill = () => true;
  return child;
}

test('normalizes ACP v2 initialize, session responses, updates and requests to v1 shapes', () => {
  const init = normalizeV2Initialize({protocolVersion: 2, info: {name: 'pi', version: '1'}, capabilities: {session: {prompt: {image: {}, embeddedContext: {}}, title: {}, fork: {}, delete: {}, options: {}}}, authMethods: [{id: 'x'}], _meta: {steering: {supported: true, priorities: ['later']}}});
  assert.equal(init.protocolVersion, 2);
  assert.deepEqual(init.agentInfo, {name: 'pi', version: '1'});
  assert.equal(init.agentCapabilities.loadSession, false);
  assert.deepEqual(init.agentCapabilities.promptCapabilities, {image: true, audio: false, embeddedContext: true});
  assert.deepEqual(init.agentCapabilities.sessionCapabilities, {resume: {}, close: {}, list: {}, title: {}, fork: {}, delete: {}, options: {}});
  assert.deepEqual(init._meta, {steering: {supported: true, priorities: ['later']}});
  assert.deepEqual(normalizeV2ConfigOptions([{configId: 'model', name: 'Model', type: 'select', currentValue: 'm1', options: [{value: 'm1', name: 'm1'}]}])[0].id, 'model');
  assert.deepEqual(normalizeV2Commands([{type: 'command', name: 'skill:test', description: 'test'}]), [{name: 'skill:test', description: 'test'}]);
  const response = normalizeV2SessionResponse({sessionId: 's1', configOptions: [{configId: 'model', name: 'Model', type: 'select', currentValue: 'm1', options: []}], availableCommands: [{type: 'command', name: 'help', description: 'Help'}]}, {sessionId: 's1', agent: 'pi'});
  assert.equal(response.configOptions[0].id, 'model');
  assert.deepEqual(response._meta.pi.commands, [{name: 'help', description: 'Help'}]);
  const tools = new Set();
  assert.equal(normalizeV2Update({sessionUpdate: 'user_message', messageId: 'u', content: []}, {announcedTools: tools}), null);
  assert.deepEqual(normalizeV2Update({sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}, {announcedTools: tools}), {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'});
  assert.equal(normalizeV2Update({sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Bash', status: 'in_progress'}, {announcedTools: tools}).sessionUpdate, 'tool_call');
  assert.equal(normalizeV2Update({sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed'}, {announcedTools: tools}).sessionUpdate, 'tool_call_update');
  assert.equal(normalizeV2Update({sessionUpdate: 'config_option_update', configOptions: [{configId: 'model'}]}, {announcedTools: tools}).configOptions[0].id, 'model');
  assert.deepEqual(normalizeV2Update({sessionUpdate: 'available_commands_update', availableCommands: [{type: 'command', name: 'help'}]}, {announcedTools: tools}).availableCommands, [{name: 'help', description: undefined}]);
  assert.deepEqual(v2PermissionRequest({sessionId: 's1', title: 'Confirm', subject: {type: 'tool_call', toolCall: {toolCallId: 't1'}}, options: [{optionId: 'allow'}]}), {sessionId: 's1', toolCall: {toolCallId: 't1', title: 'Confirm'}, options: [{optionId: 'allow'}], title: 'Confirm'});
  assert.deepEqual(v2ConfigValue(true), {type: 'boolean', value: true});
  assert.deepEqual(v2ConfigValue('m2'), {type: 'id', value: 'm2'});
  const claude = normalizeV2Initialize({protocolVersion: 2, info: {name: '@agentclientprotocol/claude-agent-acp', version: '0.120.1'}, capabilities: {session: {prompt: {image: {}, embeddedContext: {}}, title: {}, fork: {}, delete: {}, options: {}, additionalDirectories: {}, systemPrompt: {mode: {override: {}}}, mcp: {stdio: {}}, status: {}}, providers: {}, auth: {status: {}}, quota: {}}, _meta: {}});
  assert.deepEqual(claude._meta.steering, {supported: true, priorities: ['later'], protocol: 'session/prompt'});
  assert.deepEqual(claude.agentCapabilities.sessionCapabilities.additionalDirectories, {});
  assert.deepEqual(claude.agentCapabilities.sessionCapabilities.systemPrompt, {mode: {override: {}}});
  assert.deepEqual(claude.agentCapabilities.sessionCapabilities.mcp, {stdio: {}});
  assert.deepEqual(claude.agentCapabilities.sessionCapabilities.status, {});
  assert.deepEqual(claude.agentCapabilities.providers, {});
  assert.deepEqual(claude.agentCapabilities.auth, {status: {}});
  assert.deepEqual(claude.agentCapabilities.quota, {});
  assert.deepEqual(v2PermissionRequest({sessionId: 's1', title: 'Run command', description: 'Needs shell', subject: {type: 'command', command: 'rm -rf tmp', cwd: '/tmp', toolCallId: 'cmd-1', terminalId: 'term-1'}, options: [{optionId: 'allow', kind: 'allow_once'}]}), {
    sessionId: 's1', title: 'Run command', description: 'Needs shell', options: [{optionId: 'allow', kind: 'allow_once'}],
    toolCall: {toolCallId: 'cmd-1', title: 'Run command', kind: 'execute', status: 'pending', rawInput: {command: 'rm -rf tmp', cwd: '/tmp'}, terminalId: 'term-1'}
  });
});

test('connects a Pi session over ACP v2, normalizes events, and settles prompts on idle state', async t => {
  const child = fakeProcess();
  const prompts = [], titles = [], configs = [], steering = [], closes = [];
  const agent = agentV2({name: 'pi-v2-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'pi-agent-acp', version: '0.4.1'}, capabilities: {session: {prompt: {image: {}}, title: {}, fork: {}}}, _meta: {steering: {supported: true, priorities: ['later']}}}))
    .onRequest(methodsV2.agent.session.new, () => ({sessionId: 'v2-session', configOptions: [{configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{value: 'm1', name: 'm1'}, {value: 'm2', name: 'm2'}]}], availableCommands: [{type: 'command', name: 'skill:test', description: 'test'}]}))
    .onRequest(methodsV2.agent.session.setTitle, ({params}) => { titles.push(params.title); return {title: params.title}; })
    .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => { configs.push(params); return {configOptions: [{configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: params.value, options: [{value: 'm1', name: 'm1'}, {value: 'm2', name: 'm2'}]}]}; })
    .onRequest('_session/steering', params => params, ({params}) => { steering.push(params); return {outcome: 'injected'}; })
    .onRequest(methodsV2.agent.session.close, ({params}) => { closes.push(params.sessionId); return {}; })
    .onRequest(methodsV2.agent.session.prompt, async ({params, client}) => {
      prompts.push(params);
      await client.notify('session/update', {sessionId: 'v2-session', update: {sessionUpdate: 'user_message', messageId: 'user-1', content: params.prompt}});
      await client.notify('session/update', {sessionId: 'v2-session', update: {sessionUpdate: 'state_update', state: 'running'}});
      const permission = await client.request('session/request_permission', {sessionId: 'v2-session', title: 'Confirm', subject: {type: 'tool_call', toolCall: {toolCallId: 'tool', title: 'Edit', status: 'pending'}}, options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}]});
      assert.equal(permission.outcome.outcome, 'selected');
      const answer = await client.request('elicitation/create', {sessionId: 'v2-session', mode: 'form', message: 'Choose', requestedSchema: {type: 'object', properties: {answer: {type: 'string', enum: ['yes', 'no']}}, required: ['answer']}});
      assert.deepEqual(answer, {action: 'accept', content: {answer: 'yes'}});
      await client.notify('session/update', {sessionId: 'v2-session', update: {sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: {type: 'text', text: 'hello v2'}}});
      await client.notify('session/update', {sessionId: 'v2-session', update: {sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Bash', name: 'bash', kind: 'execute', status: 'in_progress'}});
      await client.notify('session/update', {sessionId: 'v2-session', update: {sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed'}});
      await client.notify('session/update', {sessionId: 'v2-session', update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}});
      return {messageId: 'user-1'};
    });
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const session = new AcpSession({profile, agent: 'pi', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'default'});
  await session.start();
  assert.equal(session.initialize.protocolVersion, 2);
  assert.equal(session.initialize.agentInfo.name, 'pi-agent-acp');
  assert.equal(session.capabilities.agentCapabilities.sessionCapabilities.fork !== undefined, true);
  assert.equal(session.capabilities.agentCapabilities.sessionCapabilities.title !== undefined, true);
  assert.equal(session.config.models.currentValue, 'm1');
  assert.deepEqual(session.commands, [{name: 'skill:test', description: 'test'}]);
  const events = [];
  session.subscribe(event => {
    events.push(event);
    if (event.type === 'permission') session.permission({requestId: event.requestId, optionId: 'allow'});
    if (event.type === 'elicitation') session.elicitation({requestId: event.requestId, action: 'accept', content: {answer: 'yes'}});
  }, {replay: false});
  const result = await session.prompt('hello');
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(prompts[0].prompt[0].text, 'hello');
  assert.ok(events.some(event => event.type === 'text' && event.text === 'hello v2'));
  assert.ok(events.some(event => event.type === 'tool_call' && event.toolCallId === 't1'));
  assert.ok(events.some(event => event.type === 'permission'));
  assert.ok(events.some(event => event.type === 'elicitation'));
  assert.equal((await session.setTitle('New title')).title, 'New title');
  assert.equal(titles[0], 'New title');
  const configured = await session.setConfig('model', 'm2');
  assert.equal(configured.config.models.currentValue, 'm2');
  assert.deepEqual(configs[0], {sessionId: 'v2-session', configId: 'model', type: 'id', value: 'm2'});
  assert.deepEqual(await session.controller.steer('more'), {outcome: 'injected'});
  assert.equal(steering[0].prompt[0].text, 'more');
  assert.equal(await session.controller.cancel(), true);
  await session.close();
  assert.deepEqual(closes, ['v2-session']);
});

test('handles v2 fork and resume responses, idle errors, pending-turn rejection and unsupported modes', async t => {
  const makeAgent = () => agentV2({name: 'pi-v2-fork-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'pi-agent-acp', version: '0.4.1'}, capabilities: {session: {prompt: {image: {}}, title: {}, fork: {}}}, _meta: {steering: {supported: true, priorities: ['later']}}}))
    .onRequest(methodsV2.agent.session.new, () => ({sessionId: 'v2-source', configOptions: [], availableCommands: []}))
    .onRequest(methodsV2.agent.session.fork, ({params}) => ({sessionId: 'v2-fork', configOptions: [], availableCommands: []}))
    .onRequest(methodsV2.agent.session.resume, async ({params, client}) => {
      await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'state_update', state: 'idle'}});
      return {configOptions: [], availableCommands: []};
    })
    .onRequest(methodsV2.agent.session.prompt, async ({params, client}) => {
      if (params.prompt[0].text === 'reject') throw new Error('prompt rejected');
      if (params.prompt[0].text === 'error') {
        await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'state_update', state: 'running'}});
        await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'error', error: {code: -32603, message: 'model failed'}}});
        return {messageId: 'user-error'};
      }
      if (params.prompt[0].text === 'after-error') {
        await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'state_update', state: 'running'}});
        await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}});
        return {messageId: 'user-next'};
      }
      return {messageId: 'user-never'};
    })
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const start = async (extra = {}) => {
    const child = fakeProcess();
    const connection = makeAgent().connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
    t.after(() => connection.close());
    queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
    const session = new AcpSession({profile, agent: 'pi', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'default', ...extra});
    await session.start();
    return session;
  };
  const forked = await start({forkSessionId: 'v2-source'});
  assert.equal(forked.sessionId, 'v2-fork');
  await forked.close();
  const resumed = await start({resumeSessionId: 'v2-session'});
  assert.equal(resumed.sessionId, 'v2-session');
  await resumed.close();
  const failing = await start();
  await assert.rejects(failing.prompt('error'), /model failed/);
  await tick();
  assert.equal(failing.status, 'ready', 'a model failure ends its Turn, not the Agent session');
  assert.equal((await failing.prompt('after-error')).stopReason, 'end_turn', 'the next prompt reaches the still-live Agent');
  assert.equal(failing.status, 'ready');
  await assert.rejects(failing.controller.setMode('plan'), {code: 'mode_unsupported'});
  await failing.close();
  const rejecting = await start();
  await assert.rejects(rejecting.prompt('reject'), /Internal error/);
  await rejecting.close();
  const pending = await start();
  const never = pending.controller.prompt('never');
  never.catch(() => {});
  await assert.rejects(pending.controller.prompt('again'), {code: 'session_busy'});
  await pending.close();
  await assert.rejects(never, {code: 'closed'});
});

test('forwards v2 state updates, streams tool chunks, and applies initial session options and mode changes', async t => {
  const child = fakeProcess();
  const created = [], configs = [];
  const options = (model = 'm1', effort = 'high', mode = 'workspace-write') => [
    {configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{value: 'm1', name: 'm1'}, {value: 'm2', name: 'm2'}]},
    {configId: 'reasoning_effort', name: 'Reasoning', category: 'thought_level', type: 'select', currentValue: effort, options: [{value: 'low', name: 'low'}, {value: 'high', name: 'high'}]},
    {configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [{value: 'read-only', name: 'Read-only'}, {value: 'workspace-write', name: 'Workspace'}, {value: 'agent-full-access', name: 'Full'}]}
  ];
  let current = options();
  const promptParams = [];
  const agent = agentV2({name: 'codex-v2-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: '@agentclientprotocol/codex-acp', version: '2.18.0'}, capabilities: {session: {prompt: {embeddedContext: {}, image: {}}, mcp: {stdio: {}, http: {}}, delete: {}, fork: {}, options: {}, title: {}, additionalDirectories: {}, systemPrompt: {}}, providers: {}, auth: {status: {}}, quota: {}}}))
    .onRequest(methodsV2.agent.session.new, ({params}) => {
      created.push(params);
      const values = new Map((params.configOptions || []).map(option => [option.configId, option.value]));
      current = options(values.get('model') || 'm1', values.get('reasoning_effort') || 'high', values.get('mode') || 'workspace-write');
      return {sessionId: 'v2-codex', configOptions: current, availableCommands: [{type: 'command', name: 'review', description: 'Review'}]};
    })
    .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => {
      configs.push(params);
      const previous = id => current.find(option => option.configId === id).currentValue;
      current = options(params.configId === 'model' ? params.value : previous('model'), params.configId === 'reasoning_effort' ? params.value : previous('reasoning_effort'), params.configId === 'mode' ? params.value : previous('mode'));
      return {configOptions: current};
    })
    .onRequest(methodsV2.agent.session.prompt, async ({params, client}) => {
      promptParams.push(params);
      await client.notify('session/update', {sessionId: 'v2-codex', update: {sessionUpdate: 'state_update', state: 'running'}});
      await client.notify('session/update', {sessionId: 'v2-codex', update: {sessionUpdate: 'state_update', state: 'requires_action'}});
      await client.notify('session/update', {sessionId: 'v2-codex', update: {sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Bash', name: 'bash', kind: 'execute', status: 'in_progress'}});
      await client.notify('session/update', {sessionId: 'v2-codex', update: {sessionUpdate: 'tool_call_content_chunk', toolCallId: 't1', content: {type: 'content', content: {type: 'text', text: 'he'}}}});
      await client.notify('session/update', {sessionId: 'v2-codex', update: {sessionUpdate: 'tool_call_content_chunk', toolCallId: 't1', content: {type: 'content', content: {type: 'text', text: 'llo'}}}});
      await client.notify('session/update', {sessionId: 'v2-codex', update: {sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed'}});
      await client.notify('session/update', {sessionId: 'v2-codex', update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}});
      return {messageId: 'u1'};
    })
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const session = new AcpSession({profile, agent: 'codex', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'acceptEdits', model: 'm2', reasoningEffort: 'low', systemPrompt: 'Follow the rules.',
    additionalDirectories: ['/extra'], mcpServers: [{name: 'm', type: 'http', url: 'https://example.test'}]});
  await session.start();
  assert.deepEqual(created[0].configOptions, [
    {configId: 'model', type: 'id', value: 'm2'},
    {configId: 'reasoning_effort', type: 'id', value: 'low'},
    {configId: 'mode', type: 'id', value: 'workspace-write'}
  ]);
  assert.deepEqual(created[0].systemPrompt, {mode: 'append', content: [{type: 'text', text: 'Follow the rules.'}]});
  assert.deepEqual(created[0].additionalDirectories, ['/extra']);
  assert.deepEqual(created[0].mcpServers, [{name: 'm', type: 'http', url: 'https://example.test'}]);
  assert.equal(session.config.model, 'm2');
  assert.equal(session.config.reasoningEffort, 'low');
  assert.equal(session.config.mode, 'workspace-write');
  assert.deepEqual(session.commands, [{name: 'review', description: 'Review'}]);
  const modeResult = await session.setMode('agent-full-access');
  assert.equal(modeResult.modeId, 'agent-full-access');
  assert.equal(configs.at(-1).configId, 'mode');
  assert.equal(configs.at(-1).type, 'id');
  assert.equal(configs.at(-1).value, 'agent-full-access');
  const events = [];
  session.subscribe(event => events.push(event), {replay: false});
  const result = await session.prompt('hello');
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(typeof promptParams[0].idempotencyKey, 'string');
  assert.deepEqual(await session.cancelRequest(), {ok: true, sent: false});
  const states = events.filter(event => event.type === 'state').map(event => event.state);
  assert.ok(states.includes('running'));
  assert.ok(states.includes('requires_action'));
  const tool = events.filter(event => event.toolCallId === 't1' && (event.type === 'tool_call' || event.type === 'tool_call_update'));
  assert.ok(tool.some(event => event.type === 'tool_call'));
  const outputs = tool.filter(event => event.type === 'tool_call_update' && typeof event.output === 'string').map(event => event.output);
  assert.ok(outputs.includes('he'));
  assert.ok(outputs.includes('hello'));
  await session.close();
});

test('runs v2 session/options, list and delete control requests without creating a session', async t => {
  const seen = [];
  const spawn = () => {
    const child = fakeProcess();
    const agent = agentV2({name: 'control-test'})
      .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'x', version: '1'}, capabilities: {session: {list: {}, delete: {}, options: {}}}}))
      .onRequest(methodsV2.agent.session.options, ({params}) => { seen.push(['options', params]); return {configOptions: [{configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{value: 'm1', name: 'm1'}]}], availableCommands: [{type: 'command', name: 'help', description: 'Help'}]}; })
      .onRequest(methodsV2.agent.session.list, ({params}) => { seen.push(['list', params]); return {sessions: [{sessionId: 's1', cwd: '/canonical/remote', title: 'One'}]}; })
      .onRequest(methodsV2.agent.session.delete, ({params}) => { seen.push(['delete', params]); return {}; })
      .onRequest(methodsV2.agent.session.new, () => { throw new Error('must not create a session'); });
    const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
    t.after(() => connection.close());
    queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
    return child;
  };
  const options = await requestRemoteAcp({profile, agent: 'codex', remotePath: '~/project', spawn, env: {}}, {method: 'session/options', useCwd: true});
  assert.equal(options.configOptions[0].id, 'model');
  assert.deepEqual(options.availableCommands, [{name: 'help', description: 'Help'}]);
  assert.deepEqual(seen[0], ['options', {cwd: '/canonical/remote'}]);
  const list = await requestRemoteAcp({profile, agent: 'claude', remotePath: '~/project', spawn, env: {}}, {method: 'session/list', useCwd: true});
  assert.deepEqual(list.sessions, [{sessionId: 's1', cwd: '/canonical/remote', title: 'One'}]);
  const deleted = await requestRemoteAcp({profile, agent: 'codex', remotePath: '~/project', spawn, env: {}}, {method: 'session/delete', params: {sessionId: 's1'}});
  assert.equal(deleted.capabilities.protocolVersion, 2);
  assert.equal(deleted.initialize.protocolVersion, 2);
  await assert.rejects(requestRemoteAcp({profile, agent: 'traecli', remotePath: '~/project', spawn, env: {}}, {method: 'session/options', useCwd: true}), {code: 'acp_v2_required'});
});

test('steers a busy Claude v2 turn through another session/prompt and reports promptRequired when idle', async t => {
  const child = fakeProcess();
  const prompts = [];
  let release;
  const agent = agentV2({name: 'claude-v2-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: '@agentclientprotocol/claude-agent-acp', version: '0.120.1'}, capabilities: {session: {prompt: {image: {}, embeddedContext: {}}, title: {}, fork: {}}}, _meta: {}}))
    .onRequest(methodsV2.agent.session.new, () => ({sessionId: 'v2-claude', configOptions: [{configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{value: 'm1', name: 'm1'}]}, {configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'plan', options: [{value: 'plan', name: 'Plan'}]}], availableCommands: []}))
    .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => ({configOptions: [{configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{value: 'm1', name: 'm1'}]}, {configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: params.configId === 'mode' ? params.value : 'plan', options: [{value: 'plan', name: 'Plan'}]}]}))
    .onRequest(methodsV2.agent.session.prompt, async ({params, client}) => {
      prompts.push(params);
      if (prompts.length === 1) { release = async () => client.notify('session/update', {sessionId: 'v2-claude', update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}}); return {messageId: 'u1'}; }
      await client.notify('session/update', {sessionId: 'v2-claude', update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}});
      return {messageId: 'u2'};
    })
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const session = new AcpSession({profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'plan'});
  await session.start();
  assert.equal(session.capabilities.steering.supported, true);
  assert.equal(session.capabilities.steering.protocol, 'session/prompt');
  assert.deepEqual(session.capabilities.steering.priorities, ['later']);
  assert.deepEqual(await session.controller.steer('idle', {priority: 'now'}), {outcome: 'promptRequired'});
  const turn = session.prompt('first');
  await tick();
  assert.deepEqual(await session.controller.steer('second', {priority: 'now'}), {outcome: 'injected'});
  assert.equal(prompts.length, 2);
  assert.equal(typeof prompts[0].idempotencyKey, 'string');
  assert.equal(typeof prompts[1].idempotencyKey, 'string');
  assert.notEqual(prompts[0].idempotencyKey, prompts[1].idempotencyKey);
  assert.equal(prompts[1].prompt[0].text, 'second');
  assert.equal((await turn).stopReason, 'end_turn');
  await session.close();
});

test('v2 systemPrompt override, additional directories and MCP transports follow advertised capabilities', async t => {
  async function start(capabilities, options) {
    const child = fakeProcess(), created = [];
    const agent = agentV2({name: 'caps-v2-test'})
      .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'caps-test', version: '1'}, capabilities}))
      .onRequest(methodsV2.agent.session.new, ({params}) => { created.push(params); return {sessionId: 'v2-caps', configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'plan', options: [{value: 'plan', name: 'Plan'}, {value: 'acceptEdits', name: 'Accept edits'}]}], availableCommands: []}; })
      .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => ({configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: params.value, options: [{value: 'plan', name: 'Plan'}, {value: 'acceptEdits', name: 'Accept edits'}]}]}))
      .onRequest(methodsV2.agent.session.close, () => ({}));
    const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
    t.after(() => connection.close());
    queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
    const session = new AcpSession({profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'plan', ...options});
    await session.start();
    return {session, created};
  }
  const ok = await start({session: {systemPrompt: {mode: {override: {}}}, additionalDirectories: {}, mcp: {http: {}, stdio: {}, acp: {}}}}, {
    systemPrompt: 'Only this', systemPromptMode: 'override', additionalDirectories: ['/extra'], mcpServers: [{name: 'm', type: 'http', url: 'https://example.test'}]});
  assert.deepEqual(ok.created[0].systemPrompt, {mode: 'override', content: [{type: 'text', text: 'Only this'}]});
  assert.deepEqual(ok.created[0].additionalDirectories, ['/extra']);
  assert.deepEqual(ok.created[0].mcpServers, [{name: 'm', type: 'http', url: 'https://example.test'}]);
  await ok.session.close();
  await assert.rejects(start({session: {systemPrompt: {}}}, {systemPrompt: 'Only', systemPromptMode: 'override'}), {code: 'system_prompt_override_unsupported'});
  await assert.rejects(start({session: {}}, {additionalDirectories: ['/x']}), {code: 'additional_directories_unsupported'});
  await assert.rejects(start({session: {}}, {mcpServers: [{name: 'm', type: 'http', url: 'https://e'}]}), {code: 'mcp_unsupported'});
  await assert.rejects(start({session: {mcp: {stdio: {}}}}, {mcpServers: [{name: 'm', type: 'http', url: 'https://e'}]}), {code: 'mcp_transport_unsupported'});
});

test('cancelRequest sends $/cancel_request for the in-flight prompt and settles it as cancelled', async t => {
  const child = fakeProcess();
  let releaseHeld;
  const agent = agentV2({name: 'cancel-request-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'cancel-test', version: '1'}, capabilities: {session: {}}}))
    .onRequest(methodsV2.agent.session.new, () => ({sessionId: 'v2-cancel', configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'plan', options: [{value: 'plan', name: 'Plan'}, {value: 'acceptEdits', name: 'Accept edits'}]}], availableCommands: []}))
    .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => ({configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: params.value, options: [{value: 'plan', name: 'Plan'}, {value: 'acceptEdits', name: 'Accept edits'}]}]}))
    .onRequest(methodsV2.agent.session.prompt, () => new Promise(resolve => { releaseHeld = resolve; }))
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => { releaseHeld?.({messageId: 'late'}); connection.close(); });
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const session = new AcpSession({profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'plan'});
  await session.start();
  assert.deepEqual(await session.cancelRequest(), {ok: true, sent: false});
  const turn = session.prompt('held prompt');
  await tick();
  assert.deepEqual(await session.cancelRequest(), {ok: true, sent: true});
  assert.equal((await turn).stopReason, 'cancelled');
  assert.equal(session.status, 'ready');
  await session.close();
});

test('v1 TRAE forwards its advertised systemPrompt, additionalDirectories, HTTP MCP and list control', async t => {
  const created = [], listed = [];
  const spawn = () => {
    const child = fakeProcess();
    const agent = unstableV1.agent()
      .onRequest('initialize', () => ({protocolVersion: 1, agentCapabilities: {sessionCapabilities: {additionalDirectories: {}, systemPrompt: {}, list: {}, resume: {}, close: {}}, mcpCapabilities: {http: true}}}))
      .onRequest('session/new', ({params}) => { created.push(params); return {sessionId: 'v1-trae', modes: {currentModeId: 'default', availableModes: [{id: 'default'}]}}; })
      .onRequest('session/list', ({params}) => { listed.push(params); return {sessions: [{sessionId: 'older', cwd: '/canonical/remote', title: 'Older'}]}; })
      .onRequest('session/set_mode', () => ({}))
      .onRequest('session/close', () => ({}));
    const connection = agent.connect(sdkV1.ndJsonStream(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
    t.after(() => connection.close());
    queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
    return child;
  };
  const session = new AcpSession({profile, agent: 'traecli', remotePath: '~/project', cwd: '/does-not-exist', spawn, startTimeoutMs: 1000, permission: 'default',
    systemPrompt: 'Rules', additionalDirectories: ['/extra'], mcpServers: [{name: 'm', type: 'http', url: 'https://example.test'}]});
  await session.start();
  assert.deepEqual(created[0].systemPrompt, {mode: 'append', content: [{type: 'text', text: 'Rules'}]});
  assert.deepEqual(created[0].additionalDirectories, ['/extra']);
  assert.deepEqual(created[0].mcpServers, [{name: 'm', type: 'http', url: 'https://example.test', headers: []}]);
  await session.close();
  const list = await requestRemoteAcp({profile, agent: 'traecli', remotePath: '~/project', spawn, env: {}}, {method: 'session/list', useCwd: true});
  assert.equal(list.sessions[0].sessionId, 'older');
  assert.equal(list.capabilities.protocolVersion, 1);
  assert.deepEqual(listed[0], {cwd: '/canonical/remote'});
  await assert.rejects(requestRemoteAcp({profile, agent: 'traecli', remotePath: '~/project', spawn, env: {}}, {method: 'session/delete', params: {sessionId: 'older'}}), {code: 'acp_v2_required'});
  await assert.rejects(new AcpSession({profile, agent: 'traecli', remotePath: '~/project', cwd: '/does-not-exist', spawn, startTimeoutMs: 1000, permission: 'default',
    mcpServers: [{name: 's', type: 'stdio', command: '/bin/echo'}]}).start(), {code: 'mcp_transport_unsupported'});
});

test('a Host MCP bridge is declared on session/new and mcp/message is routed to its provider', async t => {
  const child = fakeProcess();
  const created = [], requests = [];
  const options = [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'plan', options: [{value: 'plan', name: 'Plan'}]}];
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
  const agent = agentV2({name: 'host-mcp-v2-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'claude-agent-acp', version: '0.120.1'}, capabilities: {session: {prompt: {}, mcp: {acp: {}}, options: {}}}, providers: {}, auth: {status: {}}, quota: {}}))
    .onRequest(methodsV2.agent.session.new, async ({params, client}) => {
      created.push(params);
      const listed = await client.request(methodsV2.client.mcp.message, { serverId: 'dsh-host-tools', requestId: '1', method: 'tools/list', params: { _meta: meta }, sessionId: 'v2-host' });
      const called = await client.request(methodsV2.client.mcp.message, { serverId: 'dsh-host-tools', requestId: '2', method: 'tools/call', params: { _meta: meta, name: 'echo', arguments: { message: 'hi' } }, sessionId: 'v2-host', toolCallId: 'call-1' });
      requests.push(listed, called);
      return {sessionId: 'v2-host', configOptions: options};
    })
    .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => ({configOptions: options.map(option => option.configId === params.configId ? { ...option, currentValue: params.value } : option) }))
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const calls = [];
  const bridge = { listTools: async () => [{ name: 'echo', description: 'Echo', parameters: { type: 'object', properties: { message: { type: 'string' } } } }], callTool: async args => { calls.push(args); return { content: [{ type: 'text', text: 'ECHO:' + args.arguments.message }], isError: false }; } };
  const session = new AcpSession({ profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 2000, permission: 'plan', hostMcp: { bridge, createHostMcp } });
  await session.start();
  assert.deepEqual(created[0].mcpServers, [{ type: 'acp', name: 'dsh', serverId: 'dsh-host-tools' }], 'the Host MCP server declaration travels with the session');
  assert.equal(requests[0].result.tools[0].name, 'echo');
  assert.equal(requests[1].result.content[0].text, 'ECHO:hi');
  assert.equal(calls[0].sessionId, 'v2-host'); assert.equal(calls[0].toolCallId, 'call-1');
  await session.close();
});

test('runtime exposes session status, providers/auth/quota, capabilities and sessionRead controls', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-control-')), connections = [], seen = {list: [], read: []};
  const spawn = () => {
    const child = fakeProcess();
    const agent = agentV2({name: 'runtime-control-test'})
      .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'x', version: '1'}, capabilities: {session: {list: {}, status: {}, delete: {}}, providers: {}, auth: {status: {}}, quota: {}}, _meta: {sessionRead: {supported: true, subagents: {}}}}))
      .onRequest(methodsV2.agent.session.list, ({params}) => { seen.list.push(params); return {sessions: [{sessionId: 's1', cwd: '/canonical/remote', title: 'One'}]}; })
      .onRequest(methodsV2.agent.session.status, ({params}) => ({status: 'saved', state: 'idle', sessionId: params.sessionId}))
      .onRequest(methodsV2.agent.providers.list, () => ({providers: [{providerId: 'main', supported: ['anthropic'], required: false, current: {apiType: 'anthropic', baseUrl: 'https://api.anthropic.com'}}]}))
      .onRequest(methodsV2.agent.auth.status, () => ({state: 'authenticated', accounts: [{label: 'Claude subscription', description: 'OAuth token', active: true}]}))
      .onRequest(methodsV2.agent.quota.status, () => ({pools: []}))
      .onRequest('_session/read', params => params, async ({params, client}) => { seen.read.push(params); await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: {type: 'text', text: 'native hello'}}}); await new Promise(resolve => setImmediate(resolve)); return {cursor: null}; })
      .onRequest(methodsV2.agent.session.delete, () => ({}));
    connections.push(agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin))));
    queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
    return child;
  };
  const runtime = createAcpRuntime({storePath: join(dir, 'sessions.json'), startTimeoutMs: 1000});
  t.after(async () => { await runtime.shutdown(); for (const connection of connections) connection.close(); rmSync(dir, {recursive: true, force: true}); });
  const base = {profile, agent: 'claude', remotePath: '~/project', remoteRuntimeDir: '~/.local/share/dsh-remote-acp/v1', spawn, env: {}};
  const list = await runtime.sessionList({...base, cursor: 'c2'});
  assert.equal(list.sessions[0].sessionId, 's1');
  assert.deepEqual(seen.list[0], {cwd: '/canonical/remote', cursor: 'c2'});
  assert.equal((await runtime.sessionStatus({...base, sessionId: 's1'})).status, 'saved');
  assert.equal((await runtime.providers(base)).providers[0].providerId, 'main');
  assert.equal((await runtime.authStatus(base)).state, 'authenticated');
  assert.deepEqual((await runtime.quotaStatus(base)).pools, []);
  assert.equal((await runtime.agentCapabilities(base)).capabilities.protocolVersion, 2);
  const read = await runtime.readSession({...base, sessionId: 's1', filters: {subagents: 'full'}, subagentSessionId: 'child-1'});
  assert.equal(read.frames[0].update.sessionUpdate, 'agent_message_chunk');
  assert.deepEqual(seen.read[0], {sessionId: 's1', filters: {subagents: 'full'}, subagentSessionId: 'child-1'});
  await runtime.sessionDelete({...base, sessionId: 's1'});
});
