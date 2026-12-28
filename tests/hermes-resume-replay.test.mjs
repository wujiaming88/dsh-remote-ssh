// History an Agent replays after `session/resume` (lib/acp.js _replayedUpdate).
//
// Hermes answers `session/resume` by streaming the previous turn again — the person's message, its tool calls and
// its answer — before it answers anything new (notes/remote-architecture-impl/05-agent-resume-evidence.md §3: the
// tool calls carry the ids of the first run, the messages carry none). Written as new events, that would put the
// person's own message into the journal twice, repeat the tool call and the answer, and open a turn of the Agent's
// own that nothing ends. The evidence below is the shape of that stream, with the ids the first run left behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { AcpSession } from '../lib/acp.js';

const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const toolCall = { sessionUpdate: 'tool_call', toolCallId: 'call_9ckt45vbs0dwi1itu21fmtyl', title: 'memory: +memory: "User codeword', kind: 'other', content: [{ type: 'content', content: { type: 'text', text: 'Memory manage (memory)' } }], locations: [] };
const toolUpdate = { sessionUpdate: 'tool_call_update', toolCallId: 'call_9ckt45vbs0dwi1itu21fmtyl', kind: 'other', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '✅ Memory memory saved' } }] };
const chunk = (text, messageId) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...(messageId ? { messageId } : {}) });

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-replay-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
  const controllers = [];
  // `pending`: the controller's `ready` answers only when the test releases it, so updates can arrive while
  // `session/resume` is still being answered — the order Hermes uses.
  const create = pending => {
    const prompts = [], readyGate = defer();
    const controller = {
      prompt(value) { const gate = defer(); prompts.push({ value, gate }); return gate.promise; },
      async steer() { return { outcome: 'injected' }; },
      async cancel() { prompts.at(-1)?.gate.resolve({ stopReason: 'cancelled' }); return true; },
      async setMode() { return {}; },
      async dispose() { this.disposed = true; },
      async close() { this.closed = true; },
      ready: pending ? readyGate.promise : Promise.resolve(READY), readyGate,
    };
    controller.prompts = prompts;
    controllers.push(controller);
    return controller;
  };
  const base = { profile, agent: 'claude', cwd: dir, remotePath: '/remote', permission: 'default', startTimeoutMs: 1000 };
  return { base, create, controllers };
}
const types = session => session.events.map(event => event.type);
const READY = { sessionId: 'remote-1', sessionResponse: { sessionId: 'remote-1', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } }, initialize: {} };

test('what an Agent replays after session/resume is dropped by content, by echo and by id; its reports about itself still apply', async t => {
  const f = fixture(t);
  // The first run left a tool call id and a message id in the journal the waking Host retains.
  const first = f.create(), original = new AcpSession({ ...f.base, connectImpl: () => first });
  await original.start();
  original._emitUpdate(toolCall, {}); original._emitUpdate(toolUpdate, {}); original._emitUpdate(chunk('OK', 'ddc8f181'));
  const history = { events: original.events.slice(), lastSeq: original.eventSeq };
  await original.dispose();

  const replay = f.create(true), resumed = new AcpSession({ ...f.base, resumeSessionId: 'remote-1', history, connectImpl: () => replay });
  const starting = resumed.start();
  assert.equal(resumed.resumeSessionId, 'remote-1');
  const before = resumed.events.length;
  // The replay, in Hermes' order and at Hermes' time — while session/resume is being answered, so before this
  // owner has adopted the session's id: the person's message, the tool call and its result, the answer, then reports.
  resumed._emitUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Remember the word ONYX-INDIGO. Reply with only OK.' } }, { sessionId: 'remote-1' });
  resumed._emitUpdate(toolCall, { sessionId: 'remote-1' });
  resumed._emitUpdate(toolUpdate, { sessionId: 'remote-1' });
  resumed._emitUpdate(chunk('OK'), { sessionId: 'remote-1' });
  resumed._emitUpdate(chunk('a repeat under a known message id', 'ddc8f181'), { sessionId: 'remote-1' });
  resumed._emitUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The user is asking' }, messageId: '07f90f63' }, { sessionId: 'remote-1' });
  resumed._emitUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'help', description: 'List available commands' }] }, { sessionId: 'remote-1' });
  resumed._emitUpdate({ sessionUpdate: 'session_info_update', title: 'Codeword' }, { sessionId: 'remote-1' });
  // The same under another session's id is not this Session's history and is not judged here.
  resumed._emitUpdate(chunk('another session\'s text'), { sessionId: 'unrelated-session' });
  await tick();
  replay.readyGate.resolve(READY); await starting;
  const written = resumed.events.slice(before);
  assert.deepEqual(written.map(event => event.type), ['commands', 'session_info', 'text', 'mode', 'session'], 'only what the Agent reports about itself, and what is not this Session\'s, is written');
  assert.equal(written[2].text, 'another session\'s text');
  assert.deepEqual(resumed.commands.map(command => command.name), ['help']);
  assert.equal(resumed.agentTurn, null, 'no turn of the Agent\'s own is opened by the replay');
  // Once the owner is up, what the Agent reports about itself still applies, as on any owner.
  resumed._emitUpdate({ sessionUpdate: 'session_info_update', title: 'Codeword' }, { sessionId: 'remote-1' });
  await tick();
  assert.equal(resumed.title, 'Codeword');
  const own = written.filter(event => event.sessionId !== 'unrelated-session');
  assert.equal(own.some(event => event.type === 'user_message'), false, 'the person\'s message is not written twice');
  assert.equal(own.some(event => event.type === 'tool_call'), false); assert.equal(own.some(event => event.type === 'text'), false);

  // Once this owner has submitted a turn, what the Agent sends for it is new work and is written — except a late
  // repeat under an id the journal already holds, which is dropped by that id wherever it arrives.
  const prompt = resumed.prompt('What word did I ask you to remember?', { requestId: 'request-2' }); prompt.catch(() => {});
  await tick();
  resumed._emitUpdate(chunk('The word is ONYX-INDIGO.', '07f90f63-new'), { sessionId: 'remote-1' });
  resumed._emitUpdate({ ...toolCall, toolCallId: 'call_new' }, { sessionId: 'remote-1' });
  resumed._emitUpdate(toolCall, { sessionId: 'remote-1' });
  resumed._emitUpdate(chunk('late replay', 'ddc8f181'), { sessionId: 'remote-1' });
  await tick();
  const current = resumed.activeTurn;
  assert.ok(current, 'the person\'s turn is in flight');
  const turnEvents = resumed.events.filter(event => event.turnId === current.id).map(event => event.type);
  assert.deepEqual(turnEvents, ['user_message', 'queue_snapshot', 'turn_start', 'text', 'tool_call'], 'new content under new ids is written into the turn; repeats by id are not');
  replay.prompts[0].gate.resolve({ stopReason: 'end_turn' }); await prompt; await tick();
  assert.equal(types(resumed).filter(type => type === 'stop').length, 1);
  assert.equal(resumed.events.slice(before).filter(event => event.type === 'tool_call').map(event => event.toolCallId).join(), 'call_new', 'the replayed call is not in the journal a second time');

  // A fresh owner that never resumed is told the ids by its Host instead (a waking facade passes its journal's).
  const late = f.create(), told = new AcpSession({ ...f.base, connectImpl: () => late, replayedIds: { toolCalls: ['call_9ckt45vbs0dwi1itu21fmtyl'], messages: ['ddc8f181'] } });
  await told.start();
  told._emitUpdate(toolCall, { sessionId: 'remote-1' }); told._emitUpdate(chunk('repeat', 'ddc8f181'), { sessionId: 'remote-1' });
  told._emitUpdate({ ...toolCall, toolCallId: 'call_other' }, { sessionId: 'remote-1' });
  await tick();
  assert.deepEqual(told.events.filter(event => event.type === 'tool_call').map(event => event.toolCallId), ['call_other']);
  assert.equal(types(told).includes('text'), false);
  assert.ok(told.agentTurn, 'a tool call of the Agent\'s own on a fresh owner still opens its turn');
});

test('an Agent-reported user message outside any turn is kept as before on a fresh owner, and is replay only after a resume', async t => {
  const f = fixture(t), controller = f.create(), session = new AcpSession({ ...f.base, connectImpl: () => controller });
  await session.start();
  session._emitUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echoed between turns' } }, { sessionId: 'remote-1' });
  await tick();
  assert.deepEqual(session.events.filter(event => event.type === 'user_message').map(event => event.text), ['echoed between turns'], 'unchanged for an owner that did not resume');
  // A sub-agent's report is never this Session's own history.
  session._emitUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'child says' } }, { sessionId: 'child-session' });
  await tick();
  assert.equal(session.events.filter(event => event.text === 'child says').length, 1);
  // A task notification carried as a user message chunk is a sub-agent update, not a user message at all.
  session._emitUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '<task-notification><task-id>task-1</task-id><status>completed</status><summary>done</summary><tool-use-id>toolu_1</tool-use-id></task-notification>' } }, { sessionId: 'remote-1' });
  await tick();
  assert.equal(types(session).includes('subagent_update'), true);
  // After a resume the echo is replay until the first prompt; inside the turn it follows the Agent's own report as before.
  const resumed = f.create(), again = new AcpSession({ ...f.base, resumeSessionId: 'remote-1', connectImpl: () => resumed });
  await again.start();
  again._emitUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'the first question' } }, { sessionId: 'remote-1' });
  again._emitUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'child says' } }, { sessionId: 'child-session' });
  await tick();
  assert.equal(again.events.some(event => event.type === 'user_message' && event.sessionId !== 'child-session'), false, 'the replayed first question is not written');
  assert.equal(again.events.filter(event => event.text === 'child says').length, 1, 'a child Agent\'s report is still written');
  const prompt = again.prompt('hello', { requestId: 'request-1' }); prompt.catch(() => {}); await tick();
  again._emitUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } }, { sessionId: 'remote-1' });
  await tick();
  assert.deepEqual(again.events.filter(event => event.type === 'user_message' && event.sessionId !== 'child-session').map(event => [event.text, event.delivery]), [['hello', 'accepted'], ['hello', undefined]], 'the prompt this Host submitted, and the Agent\'s echo of it during the turn');
  resumed.prompts[0].gate.resolve({ stopReason: 'end_turn' }); await prompt;
  await again.dispose();
  controller.prompts.length = 0;
  await session.dispose();
});

test('TRAE message ids are per turn: a reused msg_0 after a new prompt is new work, not replay', async t => {
  const f = fixture(t), base = { ...f.base, agent: 'traecli' };
  const first = f.create(), original = new AcpSession({ ...base, connectImpl: () => first });
  await original.start();
  original._emitUpdate(chunk('old answer', 'msg_0'), { sessionId: 'remote-1' });
  const history = { events: original.events.slice(), lastSeq: original.eventSeq };
  await original.dispose();
  const replay = f.create(true), resumed = new AcpSession({ ...base, resumeSessionId: 'remote-1', history, connectImpl: () => replay });
  const starting = resumed.start();
  const before = resumed.events.length;
  resumed._emitUpdate(chunk('old answer', 'msg_0'), { sessionId: 'remote-1' });
  await tick(); replay.readyGate.resolve(READY); await starting;
  assert.equal(resumed.events.slice(before).filter(event => event.type === 'text').length, 0, 'the answer replayed during resume is not written');
  const prompt = resumed.prompt('What was the codeword?', { requestId: 'request-2' }); prompt.catch(() => {});
  await tick();
  resumed._emitUpdate(chunk('new answer', 'msg_0'), { sessionId: 'remote-1' });
  await tick();
  assert.equal(resumed.events.slice(before).filter(event => event.type === 'text').map(event => event.text).join(''), 'new answer',
    'new content under the reused per-turn id is kept');
  replay.prompts[0].gate.resolve({ stopReason: 'end_turn' }); await prompt;
});
