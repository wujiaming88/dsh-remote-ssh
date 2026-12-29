import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough, Readable, Writable} from 'node:stream';
import {agent as agentV2, methods as methodsV2, ndJsonStream as ndJsonStreamV2} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import {AcpSession} from '../lib/acp.js';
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
  assert.equal(normalizeV2Update({sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}, {announcedTools: tools}), null);
  assert.equal(normalizeV2Update({sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Bash', status: 'in_progress'}, {announcedTools: tools}).sessionUpdate, 'tool_call');
  assert.equal(normalizeV2Update({sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed'}, {announcedTools: tools}).sessionUpdate, 'tool_call_update');
  assert.equal(normalizeV2Update({sessionUpdate: 'config_option_update', configOptions: [{configId: 'model'}]}, {announcedTools: tools}).configOptions[0].id, 'model');
  assert.deepEqual(normalizeV2Update({sessionUpdate: 'available_commands_update', availableCommands: [{type: 'command', name: 'help'}]}, {announcedTools: tools}).availableCommands, [{name: 'help', description: undefined}]);
  assert.deepEqual(v2PermissionRequest({sessionId: 's1', title: 'Confirm', subject: {type: 'tool_call', toolCall: {toolCallId: 't1'}}, options: [{optionId: 'allow'}]}), {sessionId: 's1', toolCall: {toolCallId: 't1'}, options: [{optionId: 'allow'}], title: 'Confirm'});
  assert.deepEqual(v2ConfigValue(true), {type: 'boolean', value: true});
  assert.deepEqual(v2ConfigValue('m2'), {type: 'id', value: 'm2'});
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
