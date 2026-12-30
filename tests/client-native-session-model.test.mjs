import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeRecordView} from '../src/client/native-session-model.js';

const frame = (sessionUpdate, extra = {}, sessionId = 's1') => ({sessionId, update: {sessionUpdate, ...extra}});
const text = value => ({type: 'text', text: value});
const zeroCounts = {messages: 0, thoughts: 0, tools: 0, plans: 0, usage: 0, system: 0, other: 0};

test('native records merge thoughts, streamed assistant messages and system markers into readable entries', () => {
  const frames = [
    frame('agent_thought', {messageId: 't1', content: []}),
    frame('agent_thought_chunk', {messageId: 't1', content: text('Thinking ')}),
    frame('agent_thought_chunk', {messageId: 't1', content: text('hard')}),
    frame('agent_message', {messageId: 'm1', content: []}),
    frame('agent_message_chunk', {messageId: 'm1', content: text('Hello')}),
    frame('agent_message_chunk', {messageId: 'm1', content: text(' world')}),
    frame('replay_complete'),
    frame('session_info_update', {title: 'Greeting'}),
  ];
  const view = nativeRecordView(frames);
  assert.equal(view.total, 8); assert.equal(view.shown, 8); assert.equal(view.truncated, false);
  assert.deepEqual(view.entries.map(entry => entry.kind), ['thought', 'message', 'system', 'system']);
  assert.deepEqual(view.entries.map(entry => entry.key), [0, 1, 2, 3]);
  const [thought, message, replay, info] = view.entries;
  assert.equal(thought.text, 'Thinking hard');
  assert.equal(thought.messageId, 't1');
  assert.deepEqual(thought.types, ['agent_thought', 'agent_thought_chunk']);
  assert.equal(thought.type, 'agent_thought_chunk');
  assert.equal(thought.frames.length, 3);
  assert.equal(message.role, 'assistant');
  assert.equal(message.text, 'Hello world');
  assert.deepEqual(message.types, ['agent_message', 'agent_message_chunk']);
  assert.equal(message.frames.length, 3);
  assert.equal(replay.systemType, 'replay_complete'); assert.equal(replay.summary, '');
  assert.equal(info.systemType, 'session_info_update'); assert.equal(info.summary, 'Greeting');
  assert.deepEqual(view.counts, {...zeroCounts, messages: 1, thoughts: 1, system: 2});
});

test('native records show session messages between a parent and its child and leave delivery receipts out', () => {
  const view = nativeRecordView([
    frame('session_message', {messageId: 'delegate-1', senderSessionId: 'root', recipientSessionId: 'child', content: [text('Reply with '), text('你好')]}),
    frame('session_message', {messageId: 'delegate-1', recipientMessageId: 'receipt-1'}),
    frame('session_message', {messageId: 'delegate-2', content: text('plain text update')}, 'child'),
    frame('session_message', {messageId: 'empty-1', content: []}),
  ]);
  assert.deepEqual(view.entries.map(entry => [entry.kind, entry.role, entry.text, entry.sessionId, entry.messageId, entry.frames.length]), [
    ['message', 'message', 'Reply with 你好', 's1', 'delegate-1', 1],
    ['message', 'message', 'plain text update', 'child', 'delegate-2', 1],
  ]);
  assert.deepEqual(view.counts, {...zeroCounts, messages: 2});
  assert.equal(view.total, 4, 'the raw frame count still includes the two contentless receipts');
});

test('native records keep user and assistant messages apart, split new message ids and join text content arrays', () => {
  const view = nativeRecordView([
    frame('user_message_chunk', {content: text('Hi')}),
    frame('user_message_chunk', {content: [text(' there'), {type: 'image', data: 'x'}]}),
    frame('agent_message_chunk', {messageId: 'a1', content: text('One')}),
    frame('agent_message_chunk', {messageId: 'a2', content: text('Two')}),
    frame('agent_message', {messageId: 'a2', content: []}),
    frame('agent_message_chunk', {messageId: 'a3', text: 'fallback'}),
    frame('agent_message', {content: []}),
    frame('agent_message_chunk', {content: text('fresh')}),
  ]);
  assert.deepEqual(view.entries.map(entry => [entry.role, entry.text]), [
    ['user', 'Hi there'], ['assistant', 'One'], ['assistant', 'Two'], ['assistant', 'fallback'], ['assistant', 'fresh'],
  ]);
  assert.equal(view.entries[0].frames.length, 2);
  assert.equal(view.entries[2].frames.length, 2);
  assert.equal(view.entries[3].messageId, 'a3');
  assert.equal(view.entries[4].frames.length, 2);
  assert.equal(view.entries[4].messageId, '');
  assert.deepEqual(view.counts, {...zeroCounts, messages: 5});
});

test('native records merge tool calls by id, keep updates without an id with the previous tool, and retain the latest state', () => {
  const view = nativeRecordView([
    frame('tool_call', {toolCallId: 'call-1', title: 'Read file', kind: 'read', status: 'pending'}),
    frame('tool_call_update', {toolCallId: 'call-1', status: 'in_progress'}),
    frame('tool_call_update', {toolCallId: 'call-1', title: 'Read README', status: 'completed'}),
    frame('tool_call', {toolCallId: 'call-2', title: 'Run tests', kind: 'execute'}),
    frame('tool_call_update', {status: 'failed', title: 'No id update'}),
    frame('tool_call_update', {toolCallId: 'call-3', status: 'pending'}),
  ]);
  assert.equal(view.entries.length, 3);
  assert.deepEqual(view.entries.map(entry => entry.kind), ['tool', 'tool', 'tool']);
  assert.deepEqual(view.entries.map(entry => [entry.toolCallId, entry.title, entry.toolKind, entry.status, entry.frames.length]), [
    ['call-1', 'Read README', 'read', 'completed', 3],
    ['call-2', 'No id update', 'execute', 'failed', 2],
    ['call-3', '', '', 'pending', 1],
  ]);
  assert.deepEqual(view.entries[0].types, ['tool_call', 'tool_call_update']);
  assert.deepEqual(view.counts, {...zeroCounts, tools: 3});
});

test('native records fold consecutive plans, keep only described plan items and clear an empty plan', () => {
  const view = nativeRecordView([
    frame('plan', {entries: [{content: 'Step 1', status: 'pending', priority: 'high'}, {bad: true}, null]}),
    frame('plan', {entries: [{content: 'Step 1', status: 'completed'}]}),
    frame('plan', {entries: []}),
    frame('plan'),
  ]);
  assert.equal(view.entries.length, 1);
  assert.equal(view.entries[0].kind, 'plan');
  assert.deepEqual(view.entries[0].items, []);
  assert.equal(view.entries[0].frames.length, 4);
  const partial = nativeRecordView([frame('plan', {entries: [{content: 'One'}, {bad: true}, null]})]);
  assert.deepEqual(partial.entries[0].items, [{content: 'One'}]);
  const separate = nativeRecordView([frame('plan', {entries: [{content: 'One'}]}), frame('agent_message_chunk', {content: text('hi')}), frame('plan', {entries: [{content: 'Two'}]}, 's2')]);
  assert.equal(separate.entries.length, 3);
  assert.deepEqual(separate.counts, {...zeroCounts, messages: 1, plans: 2});
});

test('native records expose context usage, cost and token_usage fields without inventing missing numbers', () => {
  const view = nativeRecordView([
    frame('usage_update', {used: 12, size: 100, cost: {amount: 0.5, currency: 'USD'}}),
    frame('usage_update', {used: '20', size: 200}),
    frame('usage_update', {used: 30}),
    frame('token_usage', {model: 'gpt-x', usage: {input_tokens: 10, output_tokens: 5}}),
    frame('token_usage', {model: 7, usage: null}),
  ]);
  assert.equal(view.entries.length, 5);
  assert.deepEqual(view.entries.map(entry => entry.kind), ['usage', 'usage', 'usage', 'usage', 'usage']);
  assert.deepEqual(view.entries.map(entry => [entry.usageType, entry.used, entry.size, entry.model, entry.tokens]), [
    ['usage_update', 12, 100, '', null],
    ['usage_update', null, 200, '', null],
    ['usage_update', 30, null, '', null],
    ['token_usage', null, null, 'gpt-x', {input_tokens: 10, output_tokens: 5}],
    ['token_usage', null, null, '', null],
  ]);
  assert.deepEqual(view.entries[0].cost, {amount: 0.5, currency: 'USD'});
  assert.deepEqual(view.counts, {...zeroCounts, usage: 5});
});

test('native records label known system updates and preserve unknown frames as raw entries', () => {
  const view = nativeRecordView([
    frame('cursor_update', {cursorId: 'c1'}),
    frame('session_rewound', {cursorId: 'c2'}),
    frame('current_mode_update', {currentModeId: 'plan'}),
    frame('session_info_update', {title: 42}),
    frame('config_option_update', {configOptions: []}),
    frame('available_commands_update', {availableCommands: []}),
    frame('replay_complete'),
    {sessionId: 's1', update: {sessionUpdate: 'mystery', value: 1}},
    {sessionId: 's1', update: null},
  ]);
  assert.deepEqual(view.entries.slice(0, 7).map(entry => [entry.systemType, entry.summary]), [
    ['cursor_update', 'c1'], ['session_rewound', 'c2'], ['current_mode_update', 'plan'],
    ['session_info_update', ''], ['config_option_update', ''], ['available_commands_update', ''], ['replay_complete', ''],
  ]);
  assert.deepEqual(view.entries.slice(7).map(entry => [entry.kind, entry.type]), [['other', 'mystery'], ['other', '']]);
  assert.deepEqual(view.counts, {...zeroCounts, system: 7, other: 2});
});

test('native records merge thoughts without ids, support content strings and tolerate missing frames', () => {
  const view = nativeRecordView([
    frame('agent_thought', {content: []}),
    frame('agent_thought_chunk', {content: 'A'}),
    frame('agent_thought', {content: []}),
    frame('agent_thought_chunk', {messageId: 't2', content: {type: 'image'}}),
    frame('agent_thought_chunk', {messageId: 't2', content: [{type: 'text', text: 'B'}, {type: 'audio'}]}),
  ]);
  assert.equal(view.entries.length, 2);
  assert.deepEqual(view.entries.map(entry => [entry.kind, entry.text, entry.messageId, entry.frames.length]), [
    ['thought', 'A', '', 2], ['thought', 'B', 't2', 3],
  ]);
  assert.deepEqual(nativeRecordView(null), {entries: [], total: 0, shown: 0, truncated: false, counts: zeroCounts});
  assert.deepEqual(nativeRecordView([null, 'frame', 5]).entries, []);
  assert.equal(nativeRecordView([{}]).entries[0].type, '');
  assert.equal(nativeRecordView([{update: 'bad'}]).entries[0].kind, 'other');
});

test('native records cap the visible frames and report the full count', () => {
  const frames = [frame('agent_message_chunk', {messageId: 'm1', content: text('a')}), frame('agent_message_chunk', {messageId: 'm1', content: text('b')}), frame('agent_message_chunk', {messageId: 'm1', content: text('c')})];
  const limited = nativeRecordView(frames, 2);
  assert.equal(limited.total, 3); assert.equal(limited.shown, 2); assert.equal(limited.truncated, true);
  assert.equal(limited.entries[0].text, 'ab');
  assert.equal(limited.entries[0].frames.length, 2);
  assert.equal(nativeRecordView(frames, 0).entries.length, 0);
  assert.equal(nativeRecordView(frames, -1).entries.length, 0);
  assert.equal(nativeRecordView(frames, 'bad').shown, 3);
  assert.equal(nativeRecordView(frames, Infinity).shown, 3);
  assert.equal(nativeRecordView(frames, 3).truncated, false);
});
