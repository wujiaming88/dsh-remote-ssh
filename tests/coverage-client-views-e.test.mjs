import test from 'node:test';
import assert from 'node:assert/strict';
// The models behind the plugin's pages that need no React to load, asked directly: what they return for the data a Host
// or an Agent may send, including what is missing, empty or unlike what was expected. Nothing here is drawn; the pages
// that use these, and the models that import React, are in coverage-client-views-d.test.mjs.

// ---------------------------------------------------------------- presentation.js
import { acpBlockLabels, acpShortId, acpJsonText, acpNativeName, acpContentText, acpNormalizeExit, acpNativeState,
  acpIsSubagentTool, acpSubagentFromTool, acpSubagentKey, acpItemId, acpItemParent, acpChildrenFor, acpRootReply,
  acpBuildChildMap, acpCommandName, acpCommandSectioned, acpCommandIsSkill, acpCommandFace, ACP_COMMAND_SECTIONS,
  acpCommandSection, acpCommandGroups, acpQuestionField, acpQuestionAnswersValid } from '../src/client/presentation.js';

const tool = (sid, id, parent, extra = {}) => ({ type: 'tool', key: `event:${sid}:${id}`, tool: { sessionId: sid, toolCallId: id, parentToolCallId: parent, ...extra } });
const child = (type, key, sid, parent, extra = {}) => ({ type, key, sessionId: sid, parentToolCallId: parent, ...extra });

test('block labels carry every word a code, read, diff or terminal block shows, with its parameters', () => {
  const t = (key, params) => key + (params ? ':' + JSON.stringify(params) : '');
  const labels = acpBlockLabels(t);
  assert.deepEqual(labels.markdown.code, { copyLabel: 'acp.copy', copiedLabel: 'acp.copied', toolbarLabels: { codeLabel: 'acp.code', wrapLabel: 'acp.wrap', unwrapLabel: 'acp.unwrap' } });
  assert.equal(labels.markdown.footnotes, 'acp.footnotes');
  assert.equal(labels.diff.expand(12), 'acp.expand:{"count":12}'); assert.equal(labels.diff.collapseAria, 'acp.collapseAria');
  assert.equal(labels.read.window(5, 40), 'acp.readWindow:{"shown":5,"total":40}');
  assert.equal(labels.terminal.commandLine(2), 'acp.commandLine:{"n":2}'); assert.equal(labels.terminal.signal('SIGTERM'), 'acp.signal:{"signal":"SIGTERM"}');
  assert.equal(labels.terminal.exitCode(3), 'acp.exitCode:{"code":3}'); assert.equal(labels.terminal.noExitCode, 'acp.noExitCode');
  for (const key of ['running', 'failed', 'done', 'copy', 'copied', 'noOutput', 'collapseAria', 'collapse']) assert.equal(labels.terminal[key], 'acp.' + key, key);
  assert.equal(labels.terminal.expandAria(7), 'acp.expandAria:{"count":7}'); assert.equal(labels.terminal.expand(7), 'acp.expand:{"count":7}');
});

test('a short id keeps what fits and shortens only what is long; nothing is invented for nothing', () => {
  assert.equal(acpShortId(undefined), ''); assert.equal(acpShortId(null), ''); assert.equal(acpShortId(''), '');
  assert.equal(acpShortId('1234567890123456'), '1234567890123456', 'sixteen characters are shown as they are');
  assert.equal(acpShortId('12345678901234567'), '12345678…4567', 'seventeen keep head and tail');
  assert.equal(acpShortId(42), '42');
});

test('JSON text is pretty-printed and cut to its limit; what cannot be printed is still said as text', () => {
  assert.equal(acpJsonText(undefined), ''); assert.equal(acpJsonText(null), 'null'); assert.equal(acpJsonText(''), ''); assert.equal(acpJsonText(0), '0');
  assert.equal(acpJsonText({ a: [1, 2] }), '{\n  "a": [\n    1,\n    2\n  ]\n}');
  assert.equal(acpJsonText('abc', 2), 'ab…', 'a limit of two keeps two characters and says there was more');
  assert.equal(acpJsonText('x'.repeat(4001)).length, 4001); assert.equal(acpJsonText('x'.repeat(4001)).endsWith('…'), true, 'the default limit is 4000');
  assert.equal(acpJsonText({ a: 1 }, 0), '{\n  "a": 1\n}', 'a limit of none given means the default');
  const circular = {}; circular.self = circular;
  assert.equal(acpJsonText(circular), '[object Object]', 'what cannot be serialized is not lost');
  assert.equal(acpJsonText(10n), '10');
});

test('the name of a native event is the update it carries, else its type, else its name; other values give none', () => {
  assert.equal(acpNativeName('agent_message_chunk'), 'agent_message_chunk');
  assert.equal(acpNativeName({ sessionUpdate: 'agent_thought_chunk', type: 'other' }), 'agent_thought_chunk', 'the update comes first');
  assert.equal(acpNativeName({ sessionUpdateType: 'plan', type: 'other' }), 'plan');
  assert.equal(acpNativeName({ type: 'tool_call' }), 'tool_call'); assert.equal(acpNativeName({ name: 'custom' }), 'custom');
  assert.equal(acpNativeName({}), ''); assert.equal(acpNativeName(7), ''); assert.equal(acpNativeName(null), '');
});

test('content text reads text, nested content and messages, and prints the rest; parts are kept apart by a blank line', () => {
  assert.equal(acpContentText(undefined), ''); assert.equal(acpContentText(null), ''); assert.equal(acpContentText('plain'), 'plain');
  assert.equal(acpContentText([{ text: 'a' }, 'b', null, { text: '' }]), 'a\n\nb', 'empty parts add nothing');
  assert.equal(acpContentText({ text: 'given' }), 'given');
  assert.equal(acpContentText({ content: [{ type: 'text', text: 'one' }, { text: 'two' }] }), 'one\n\ntwo');
  assert.equal(acpContentText({ message: { content: 'deep' } }), 'deep');
  assert.equal(acpContentText({ kind: 'other', n: 1 }), '{\n  "kind": "other",\n  "n": 1\n}', 'a block with no text is shown as it came');
  assert.equal(acpContentText(12), '12'); assert.equal(acpContentText(true), 'true');
});

test('how a process ended: a number, a digit string or a code field is an exit code; a name is a signal; nothing means running', () => {
  for (const empty of [undefined, null, '']) assert.deepEqual(acpNormalizeExit(empty), { exitCode: undefined, signal: undefined, running: true });
  assert.deepEqual(acpNormalizeExit(0), { exitCode: 0, signal: undefined, running: false });
  assert.deepEqual(acpNormalizeExit('127'), { exitCode: 127, signal: undefined, running: false });
  assert.deepEqual(acpNormalizeExit('running'), { exitCode: undefined, signal: undefined, running: true });
  assert.deepEqual(acpNormalizeExit('SIGKILL'), { exitCode: undefined, signal: 'SIGKILL', running: false });
  assert.deepEqual(acpNormalizeExit({ exitCode: 3 }), { exitCode: 3, signal: undefined, running: false });
  assert.deepEqual(acpNormalizeExit({ exit_code: '4' }), { exitCode: 4, signal: undefined, running: false });
  assert.deepEqual(acpNormalizeExit({ code: 5 }), { exitCode: 5, signal: undefined, running: false });
  assert.deepEqual(acpNormalizeExit({ exitCode: null, signal: 9 }), { exitCode: undefined, signal: '9', running: false });
  assert.deepEqual(acpNormalizeExit({}), { exitCode: undefined, signal: undefined, running: false });
  assert.deepEqual(acpNormalizeExit({ running: true }), { exitCode: undefined, signal: undefined, running: true });
  assert.deepEqual(acpNormalizeExit(true), {}, 'what says nothing of how it ended is passed on as it is');
});

test('the state of an activity is one of running, waiting, done, idle or failed, whatever way it is spelled or carried', () => {
  for (const value of ['running', 'In_Progress', 'WORKING', { type: 'running' }, { state: 'working' }, { status: 'in_progress' }]) assert.deepEqual(acpNativeState(value), { dot: 'ongoing', key: 'acp.stateRunning', tone: 'neutral' }, String(JSON.stringify(value)));
  for (const value of ['requires_action', 'requires-action', 'waiting', 'pending']) assert.deepEqual(acpNativeState(value), { dot: 'warning', key: 'acp.stateRequiresAction', tone: 'warning' }, value);
  assert.deepEqual(acpNativeState('idle'), { dot: 'idle', key: 'acp.stateIdle', tone: 'neutral' });
  for (const value of ['done', 'completed']) assert.deepEqual(acpNativeState(value), { dot: 'done', key: 'acp.stateIdle', tone: 'neutral' }, value);
  for (const value of ['failed', 'error']) assert.deepEqual(acpNativeState(value), { dot: 'warning', key: 'acp.toolFailed', tone: 'warning' }, value);
  for (const value of [undefined, null, '', 'paused', {}]) assert.deepEqual(acpNativeState(value), { dot: 'idle', key: 'acp.stateUnknown', tone: 'neutral' }, String(value));
});

test('a tool is a subagent only when it says so: a subagent record, an agent-like name or kind, or an untruncated input naming one', () => {
  assert.equal(acpIsSubagentTool(null), false); assert.equal(acpIsSubagentTool(undefined), false);
  assert.equal(acpIsSubagentTool({ subagent: { sessionId: 's' } }), true);
  for (const name of ['Agent', 'TASK', 'subagent', 'agent: explore', 'agent - explore']) assert.equal(acpIsSubagentTool({ name }), true, name);
  assert.equal(acpIsSubagentTool({ title: 'Task' }), true, 'a title names it as a name does');
  assert.equal(acpIsSubagentTool({ kind: 'subagent' }), true);
  for (const rawInput of [{ subagent_type: 'x' }, { subagentType: 'x' }, { agent_id: 'x' }, { agentId: 'x' }, { agent: 'x' }]) assert.equal(acpIsSubagentTool({ rawInput }), true, JSON.stringify(rawInput));
  assert.equal(acpIsSubagentTool({ rawInput: { subagent_type: 'x', truncated: true } }), false, 'a cut input may have lost what says otherwise');
  assert.equal(acpIsSubagentTool({ name: 'Read', kind: 'read', rawInput: { description: 'the agent task' } }), false, 'words in a description are not a declaration');
});

test('what a subagent is read from its tool: the record first, then what was asked, then what came back, then the tool', () => {
  assert.deepEqual(acpSubagentFromTool(null), { toolCallId: '', agentId: '', sessionId: '', title: '', description: '', background: false, outputFile: '', state: undefined, summary: '', native: undefined, nativeMeta: undefined });
  const full = acpSubagentFromTool({ toolCallId: 'c', title: 'Title', name: 'Name', status: 'completed', output: 'the summary', native: { a: 1 }, nativeMeta: { b: 2 },
    subagent: { agentId: 'sub-agent', sessionId: 'sub-session', title: 'Sub title', description: 'Sub description', background: true, outputFile: '/sub/out', state: 'failed', summary: 'Sub summary', native: 'from-sub' },
    rawInput: { subagent_type: 'raw-type', sessionId: 'raw-session', description: 'raw description', run_in_background: true, outputFile: '/raw/out' },
    rawOutput: { sessionId: 'out-session', outputFile: '/out/out', background: true } });
  assert.deepEqual(full, { toolCallId: 'c', agentId: 'sub-agent', sessionId: 'sub-session', title: 'Sub title', description: 'Sub description', background: true,
    outputFile: '/sub/out', state: 'failed', summary: 'Sub summary', native: 'from-sub', nativeMeta: { b: 2 } });
  // Without a record, the input names it, then the output, then the tool itself.
  const fromParts = acpSubagentFromTool({ toolCallId: 9, name: 'Explore', title: 'explore', rawInput: { agent_id: 'raw-agent', description: 'what was asked', background: true, output_file: '/raw/file' },
    rawOutput: { outputFile: '/out/file', background: true, sessionId: 'out' } });
  assert.deepEqual(fromParts, { toolCallId: '9', agentId: 'raw-agent', sessionId: 'out', title: 'explore', description: 'what was asked', background: true, outputFile: '/out/file', state: undefined, summary: '', native: undefined, nativeMeta: undefined });
  assert.equal(acpSubagentFromTool({ rawInput: { subagent_type: 'x', truncated: true }, rawOutput: { sessionId: 's', truncated: true }, subagent: {} }).agentId, '', 'a cut input or output says nothing');
  assert.equal(acpSubagentFromTool({ subagent: { sessionId: 's' }, rawInput: { agent: 'a' }, title: 't' }).agentId, 'a');
  assert.equal(acpSubagentFromTool({ output: { not: 'a string' }, subagent: {} }).summary, '', 'only a text output is a summary');
  assert.equal(acpSubagentFromTool({ subagent: { agent: 'named' } }).agentId, 'named');
  for (const [sub, expected] of [[{ agentId: 'a' }, 'a'], [{ sessionId: 's' }, 's'], [{ taskId: 't' }, 't'], [{ toolUseId: 'u' }, 'u'], [{ toolCallId: 'c' }, 'c'], [{ id: 'i' }, 'i'], [{}, '']]) assert.equal(acpSubagentKey(sub), expected, JSON.stringify(sub));
});

test('an item is known by its session and its own id, whichever of its fields carries it; a subagent row by its task key', () => {
  assert.equal(acpItemId(null), ''); assert.equal(acpItemId({ type: 'thought' }), '', 'an item with nothing to be known by is known as nothing');
  assert.equal(acpItemId(tool('root', 'call')), JSON.stringify(['root', 'call']));
  assert.equal(acpItemId({ type: 'tool', key: 'k', tool: {} }), JSON.stringify(['', 'k']), 'without a call id the row key names it');
  assert.equal(acpItemId({ type: 'subagent', key: 'row', _key: 'task', subagent: { taskId: 'later' } }), JSON.stringify(['', 'task']));
  assert.equal(acpItemId({ type: 'subagent', key: 'row', subagent: { _key: 'data-key' } }), JSON.stringify(['', 'data-key']));
  assert.equal(acpItemId({ type: 'subagent', key: 'row', subagent: { toolUseId: 'use' } }), JSON.stringify(['', 'use']));
  assert.equal(acpItemId({ type: 'subagent', key: 'row', subagent: { agentId: 'agent' } }), JSON.stringify(['', 'agent']));
  assert.equal(acpItemId({ type: 'subagent', key: 'row', subagent: {} }), JSON.stringify(['', 'row']));
  assert.equal(acpItemId({ type: 'assistant', id: 'm1' }), JSON.stringify(['', 'm1']));
  assert.equal(acpItemId({ type: 'assistant', messageId: 'm2' }), JSON.stringify(['', 'm2']));
  assert.equal(acpItemId({ type: 'assistant', key: '', id: 'm3' }), JSON.stringify(['', 'm3']));
  assert.equal(acpItemId({ type: 'tool', key: 'k', tool: { sessionId: 'inner' } }), JSON.stringify(['inner', 'k']), 'the tool\'s own session names it too');
  assert.equal(acpItemParent(null), ''); assert.equal(acpItemParent(tool('root', 'call')), '', 'a root call has no parent');
  assert.equal(acpItemParent({ type: 'tool', tool: { parentToolCallId: 'p', parentSessionId: 'root' } }), JSON.stringify(['root', 'p']));
  assert.equal(acpItemParent({ type: 'thought', sessionId: 'child', parentSessionId: 'root', parentToolCallId: 'p' }), JSON.stringify(['root', 'p']));
  assert.equal(acpItemParent({ type: 'thought', key: 'k', parentToolCallId: 'p' }), JSON.stringify(['', 'p']), 'the parent is looked for in the item\'s own session when none is named');
  assert.equal(acpRootReply({ type: 'user', rootSessionId: 'other' }), false);
  assert.equal(acpRootReply({ type: 'assistant', sessionId: 'root' }), true); assert.equal(acpRootReply({ type: 'assistant', sessionId: 'root', rootSessionId: 'root' }), true);
  assert.equal(acpRootReply({ type: 'assistant', sessionId: 'child', rootSessionId: 'root' }), false, 'a reply of a child session is not the root reply');
});

test('children are those placed under an item, minus itself and anything above it; nothing to place gives nothing', () => {
  const parent = tool('root', 'p'), own = child('assistant', 'a', 'root', 'p');
  const map = { [acpItemId(parent)]: [own, parent] };
  assert.deepEqual(acpChildrenFor(parent, map, []), [own], 'an item is never its own child');
  assert.deepEqual(acpChildrenFor(parent, map, [acpItemId(own)]), [], 'nor a child of what is above it');
  assert.deepEqual(acpChildrenFor(parent, map, [acpItemId('nowhere')]), [own], 'an unrelated ancestor changes nothing');
  assert.deepEqual(acpChildrenFor(parent, null), []); assert.deepEqual(acpChildrenFor(parent, {}), []); assert.deepEqual(acpChildrenFor({}, map), []);
});

test('the child map places what is under an item: by a parent that exists, by one owner, or by the root scope', () => {
  const parent = tool('root', 'p'), nested = tool('root', 'n', 'p'), text = child('assistant', 'a', 'root', 'n');
  const built = acpBuildChildMap([parent, nested, text]);
  assert.equal(built.parents[acpItemId(nested)], acpItemId(parent)); assert.equal(built.parents[acpItemId(text)], acpItemId(nested));
  assert.equal(built.known[acpItemId(parent)], true);
  assert.deepEqual(built.map[acpItemId(nested)], [text]); assert.deepEqual(built.map[acpItemId(parent)], [nested]);
  // A parent named in the root session resolves to the root's call with that id.
  const rootScoped = child('thought', 'r', 'child', 'p', { rootSessionId: 'root', parentToolCallId: 'p' });
  const explicit = acpBuildChildMap([parent, rootScoped]);
  assert.equal(explicit.parents[acpItemId(rootScoped)], acpItemId(parent));
  assert.equal(explicit.fallbacks[acpItemId(rootScoped)], undefined);
  // A parent named with a session of its own that holds no such call is missing, not borrowed from the root.
  const elsewhere = child('thought', 'e', 'child', 'p', { rootSessionId: 'root', parentSessionId: 'elsewhere' });
  const missing = acpBuildChildMap([parent, elsewhere]);
  assert.equal(missing.parents[acpItemId(elsewhere)], undefined);
  assert.deepEqual(missing.fallbacks[acpItemId(elsewhere)], { reason: 'missing-parent', sessionId: 'child', parentToolCallId: 'p', rootSessionId: 'root' });
  // An item with no id is passed over.
  const skipped = acpBuildChildMap([{ type: 'thought', text: 'no id' }, parent]);
  assert.deepEqual(Object.keys(skipped.known), [acpItemId(parent)]);
});

test('a session with one declared owner takes its events; two owners, or none with a root elsewhere, stay visible at the root', () => {
  const launch = tool('root', 'launch', null, { subagent: { sessionId: 'child', title: 'Explore' } });
  const reply = child('assistant', 'a', 'child', null, { rootSessionId: 'root' }), thought = child('thought', 'b', 'child');
  const one = acpBuildChildMap([launch, reply, thought]);
  assert.equal(one.parents[acpItemId(reply)], acpItemId(launch)); assert.equal(one.parents[acpItemId(thought)], acpItemId(launch));
  assert.deepEqual(one.map[acpItemId(launch)], [reply, thought]);
  const other = tool('root', 'other', null, { subagent: { sessionId: 'child' } });
  const two = acpBuildChildMap([launch, other, reply]);
  assert.equal(two.parents[acpItemId(reply)], undefined); assert.equal(two.fallbacks[acpItemId(reply)].reason, 'ambiguous');
  // A subagent row of a child session is that session's owner too: its own events are placed under it, not under the row itself.
  const row = { type: 'subagent', key: 'g:1', _key: 'task', subagent: { sessionId: 'child', rootSessionId: 'root' } };
  const owned = acpBuildChildMap([row, reply]);
  assert.equal(owned.parents[acpItemId(reply)], acpItemId(row)); assert.equal(owned.parents[acpItemId(row)], undefined, 'the row is not its own owner');
  assert.deepEqual(owned.map[acpItemId(row)], [reply]);
  const both = acpBuildChildMap([launch, row, reply]);
  assert.equal(both.parents[acpItemId(reply)], undefined, 'two declared owners leave the reply at the root'); assert.equal(both.fallbacks[acpItemId(reply)].reason, 'ambiguous');
  assert.equal(acpBuildChildMap([{ ...row, subagent: { sessionId: 'child' } }, reply]).parents[acpItemId(reply)], acpItemId(row), 'a row that does not name the root session still owns the session it declares');
  // A tool whose name or description merely sounds like a subagent owns nothing: the reply stays at the root, and says why.
  const orphan = acpBuildChildMap([tool('root', 'guess', null, { name: 'Task child agent', rawInput: { description: 'the child session' } }), reply]);
  assert.equal(orphan.parents[acpItemId(reply)], undefined); assert.equal(orphan.fallbacks[acpItemId(reply)].reason, 'unassigned-session');
  assert.deepEqual(orphan.fallbacks[acpItemId(reply)], { reason: 'unassigned-session', sessionId: 'child', parentToolCallId: '', rootSessionId: 'root' });
  // Nothing said of a root: no fallback is owed for it.
  const plain = acpBuildChildMap([child('assistant', 'p', 'root', null)]);
  assert.deepEqual(Object.keys(plain.fallbacks), [], 'a reply with no parent and no other root said owes no fallback');
});

test('the same id twice is ambiguous for both, a parent of a parent it becomes is cut, and every member of a cycle stays visible', () => {
  const first = tool('root', 'dup'), second = { ...first, key: 'different' }, text = child('assistant', 't', 'root', 'dup');
  const duplicate = acpBuildChildMap([first, second, text]);
  assert.equal(duplicate.known[acpItemId(first)], false);
  assert.equal(duplicate.fallbacks[acpItemId(first)].reason, 'ambiguous'); assert.equal(duplicate.fallbacks[acpItemId(second)].reason, 'ambiguous');
  assert.equal(duplicate.parents[acpItemId(text)], undefined); assert.equal(duplicate.fallbacks[acpItemId(text)].reason, 'ambiguous');
  // a -> b -> c -> b: the cycle is b and c; a stays under b, which is now at the root.
  const a = tool('root', 'a', 'b'), b = tool('root', 'b', 'c'), c = tool('root', 'c', 'b');
  const ring = acpBuildChildMap([a, b, c]);
  assert.equal(ring.parents[acpItemId(b)], undefined); assert.equal(ring.parents[acpItemId(c)], undefined);
  assert.equal(ring.parents[acpItemId(a)], acpItemId(b));
  assert.equal(ring.fallbacks[acpItemId(b)].reason, 'cycle'); assert.equal(ring.fallbacks[acpItemId(c)].reason, 'cycle');
  assert.equal(ring.fallbacks[acpItemId(a)], undefined, 'what leads into a cycle is not itself in it');
  assert.deepEqual(ring.map[acpItemId(b)], [a]);
  const self = acpBuildChildMap([tool('root', 'self', 'self')]);
  assert.equal(self.fallbacks[acpItemId(tool('root', 'self', 'self'))].reason, 'cycle');
  assert.deepEqual(Object.keys(acpBuildChildMap([])), ['map', 'known', 'parents', 'fallbacks']);
  assert.deepEqual(Object.fromEntries(Object.entries(acpBuildChildMap([])).map(([name, value]) => [name, Object.keys(value)])), { map: [], known: [], parents: [], fallbacks: [] });
});

test('a command is named without its slashes, and only codex and pi divide commands into built-ins and skills', () => {
  assert.equal(acpCommandName(null), ''); assert.equal(acpCommandName({}), ''); assert.equal(acpCommandName({ name: 'plan' }), 'plan');
  assert.equal(acpCommandName({ name: '///$review' }), '$review');
  assert.deepEqual(ACP_COMMAND_SECTIONS, { codex: ['builtin', 'skill'], pi: ['builtin', 'skill'] });
  for (const agent of ['codex', 'pi']) assert.equal(acpCommandSectioned(agent), true, agent);
  for (const agent of ['claude', 'constructor', 'toString', undefined]) assert.equal(acpCommandSectioned(agent), false, String(agent));
  assert.equal(acpCommandIsSkill({ name: '$review' }, 'codex'), true); assert.equal(acpCommandIsSkill({ name: 'skill:review' }, 'pi'), true);
  assert.equal(acpCommandIsSkill({ name: 'review' }, 'codex'), false); assert.equal(acpCommandIsSkill({ name: '$review' }, 'claude'), false, 'Claude\'s list is not divided');
  assert.equal(acpCommandSection({ name: '$x' }, 'codex'), 'skill'); assert.equal(acpCommandSection({ name: 'x' }, 'codex'), 'builtin'); assert.equal(acpCommandSection({ name: '$x' }, 'claude'), 'builtin');
});

test('a command row shows its short name, the full name it is typed as when that differs, and its description', () => {
  assert.deepEqual(acpCommandFace({ name: '$review', description: 'Review the change' }, 'codex'), { skill: true, name: 'review', alias: '$review', description: 'Review the change' });
  assert.deepEqual(acpCommandFace({ name: 'skill:review' }, 'pi'), { skill: true, name: 'review', alias: 'skill:review', description: '' });
  assert.deepEqual(acpCommandFace({ name: 'plan', description: 'Plan first' }, 'codex'), { skill: false, name: 'plan', alias: null, description: 'Plan first' });
  assert.deepEqual(acpCommandFace({ name: 'Plan' }, 'codex'), { skill: false, name: 'Plan', alias: null, description: '' }, 'a difference of case alone is not shown as an alias');
  assert.deepEqual(acpCommandFace({ name: '$' }, 'codex'), { skill: true, name: '$', alias: null, description: '' }, 'a bare prefix is shown whole');
  assert.deepEqual(acpCommandFace({}, 'claude'), { skill: false, name: '', alias: null, description: '' });
  assert.deepEqual(acpCommandFace(null, 'claude'), { skill: false, name: '', alias: null, description: '' });
});

test('command groups keep the agent\'s order, drop rows without a name, and search what the reader sees plus the hint', () => {
  const commands = [{ name: '$review', description: 'Review changes', input: { hint: 'scope' } }, { name: 'plan', description: 'Plan the work' }, { name: '  ', description: 'no name' },
    { name: 'skill:lint' }, { description: 'no name at all' }, null, { name: 'deploy', input: { hint: 'target env' } }];
  assert.deepEqual(acpCommandGroups(commands, '', 'codex'), [
    { kind: 'builtin', items: [commands[1], commands[3], commands[6]] }, { kind: 'skill', items: [commands[0]] }], 'for codex only "$" names a skill');
  assert.deepEqual(acpCommandGroups(commands, '', 'pi'), [
    { kind: 'builtin', items: [commands[0], commands[1], commands[6]] }, { kind: 'skill', items: [commands[3]] }], 'for pi only "skill:" does');
  assert.deepEqual(acpCommandGroups(commands, '', 'claude'), [{ kind: 'all', items: [commands[0], commands[1], commands[3], commands[6]] }], 'one list for Claude, in its order');
  assert.deepEqual(acpCommandGroups(commands, '  REVIEW  ', 'claude'), [{ kind: 'all', items: [commands[0]] }]);
  assert.deepEqual(acpCommandGroups(commands, 'scope', 'pi'), [{ kind: 'builtin', items: [commands[0]] }], 'the hint is searched too');
  assert.deepEqual(acpCommandGroups(commands, 'lint', 'pi'), [{ kind: 'skill', items: [commands[3]] }], 'and so is the short name');
  assert.deepEqual(acpCommandGroups(commands, 'nothing like this', 'codex'), []);
  assert.deepEqual(acpCommandGroups([], '', 'codex'), []);
});

test('a question\'s field is completed from its choices, and an answer is checked against the field it answers', () => {
  const choice = { oneOf: [{ const: 'a', title: 'First', description: 'the first' }, { const: 'b', title: 'Second' }] };
  assert.deepEqual(acpQuestionField(choice), { ...choice, enum: ['a', 'b'], enumNames: ['First', 'Second'], enumDescriptions: ['the first', ''], type: 'string' }, 'the type follows the constants');
  assert.equal(acpQuestionField({ anyOf: [{ const: 'a' }, { type: 'string' }] }).enum, undefined, 'choices that are not all constants are left as they are');
  assert.deepEqual(acpQuestionField({ enum: [1, 2, 3] }).type, 'number', 'the type follows what the values are');
  assert.equal(acpQuestionField({ enum: [1, 'two'] }).type, undefined, 'mixed values give no type');
  assert.equal(acpQuestionField({ enum: [] }).type, undefined);
  assert.deepEqual(acpQuestionField({ type: 'array', items: { anyOf: [{ const: 'x' }] } }), { type: 'array', items: { anyOf: [{ const: 'x' }], enum: ['x'], enumNames: ['x'], enumDescriptions: [''], type: 'string' } }, 'the items of an array are completed too');
  assert.deepEqual(acpQuestionField(null), {}); assert.deepEqual(acpQuestionField({ type: 'string' }), { type: 'string' });
  assert.deepEqual(acpQuestionField({ const: 'fixed' }), { const: 'fixed' });
});

test('answers are valid only where every required field is filled and each value is of its field\'s kind and range', () => {
  const schema = { required: ['who'], properties: { who: { type: 'string', minLength: 2, maxLength: 4 }, flag: { type: 'boolean' }, count: { type: 'integer', minimum: 1, maximum: 5 },
    ratio: { type: 'number' }, pick: { enum: ['a', 'b'] }, list: { type: 'array', minItems: 1, maxItems: 2, uniqueItems: true, items: { enum: ['x', 'y'] } } } };
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', flag: true, count: 3, ratio: 1.5, pick: 'b', list: ['x', 'y'] }), true);
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', flag: undefined }), true, 'a field left out is fine once the required ones are there');
  assert.equal(acpQuestionAnswersValid(schema, { who: 'a' }), false, 'too short'); assert.equal(acpQuestionAnswersValid(schema, { who: 'amelia' }), false, 'too long');
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', flag: 'yes' }), false); assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', count: 2.5 }), false, 'an integer is not a fraction');
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', count: 0 }), false); assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', count: 6 }), false);
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', count: '3' }), false); assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', ratio: NaN }), false);
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', pick: 'c' }), false); assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', pick: 'a' }), true);
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', list: [] }), false); assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', list: ['x', 'x'] }), false, 'not unique');
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', list: ['x', 'z'] }), false); assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', list: ['x', 'y', 'x'] }), false, 'too many');
  assert.equal(acpQuestionAnswersValid(schema, { who: 'amy', extra: 1 }), false, 'an answer to a field that was not asked is not valid');
  assert.equal(acpQuestionAnswersValid({ properties: { free: { type: 'object' } } }, { free: {} }), false, 'a kind that is not checked cannot be said valid');
  for (const missing of [{}, { who: undefined }, { who: '' }]) assert.equal(acpQuestionAnswersValid(schema, missing), false, JSON.stringify(missing));
  assert.equal(acpQuestionAnswersValid({ properties: {}, required: [] }, {}), true);
  const kinds = { properties: { many: { type: 'array', items: { enum: ['x'] } }, manyAny: { type: 'array' }, words: { type: 'string' }, whole: { type: 'integer' } } };
  assert.equal(acpQuestionAnswersValid(kinds, { many: ['x', 'x'] }), true, 'without uniqueItems a repeat is allowed');
  assert.equal(acpQuestionAnswersValid(kinds, { manyAny: ['anything'] }), false, 'a list whose items are not choices cannot be checked');
  assert.equal(acpQuestionAnswersValid(kinds, { words: '', whole: 0 }), true, 'a string of any length and zero are values');
});

// ---------------------------------------------------------------- syntax-highlight.js
import { languageForFile, tokenize, highlightLines, HIGHLIGHT_LIMIT } from '../src/client/syntax-highlight.js';

const kinds = (source, language) => tokenize(source, language).map(token => token.type + ':' + token.text);
const words = (source, language) => tokenize(source, language).filter(token => token.type !== 'plain' && token.type !== 'punctuation').map(token => token.type + ':' + token.text);

test('the language of a file follows its name, including the two files named without an extension', () => {
  assert.equal(languageForFile('Dockerfile'), 'docker'); assert.equal(languageForFile('web.Dockerfile'), 'docker'); assert.equal(languageForFile('Dockerfile.dev'), 'plain', 'only a name ending in Dockerfile is one');
  assert.equal(languageForFile('Makefile'), 'make'); assert.equal(languageForFile('C:\\work\\Makefile'), 'make');
  for (const [name, language] of [['a.ts', 'typescript'], ['a.tsx', 'typescript'], ['a.jsx', 'javascript'], ['a.mjs', 'javascript'], ['a.py', 'python'], ['a.java', 'java'], ['a.kt', 'kotlin'], ['a.go', 'go'],
    ['a.rs', 'rust'], ['a.c', 'c'], ['a.hpp', 'cpp'], ['a.cs', 'csharp'], ['a.rb', 'ruby'], ['a.php', 'php'], ['a.swift', 'swift'], ['a.sh', 'shell'], ['a.ps1', 'powershell'], ['a.yml', 'yaml'],
    ['a.toml', 'toml'], ['a.svg', 'xml'], ['a.html', 'html'], ['a.scss', 'css'], ['a.sql', 'sql'], ['.env', 'ini'], ['deploy.env', 'plain'], ['a.cfg', 'ini'], ['.gitignore', 'ini'], ['a.gitignore', 'plain'], ['tsconfig.json', 'json'],
    ['README.md', 'markdown'], ['notes.txt', 'plain'], ['image.png', 'plain'], ['noextension', 'plain']]) assert.equal(languageForFile(name), language, name);
  assert.equal(languageForFile(''), 'plain'); assert.equal(languageForFile(null), 'plain');
});

test('code is marked as comments, strings, numbers, keywords and literals, and an unfinished comment or string is still marked as one', () => {
  assert.deepEqual(words('/* head */ const x = "a\\"b"; // tail\nreturn 0xFF;', 'javascript'), ['comment:/* head */', 'keyword:const', 'string:"a\\"b"', 'comment:// tail', 'keyword:return', 'number:0xFF'],
    'a block comment, a line comment, a string with an escaped quote, a keyword and a hexadecimal number');
  assert.deepEqual(tokenize('/* never closed', 'css'), [{ type: 'comment', text: '/* never closed' }]);
  assert.deepEqual(tokenize('"unterminated', 'javascript'), [{ type: 'string', text: '"unterminated' }]);
  assert.deepEqual(words("'it\\'s' `raw`", 'typescript'), ["string:'it\\'s'", 'string:`raw`'], 'a template literal of one line is a string');
  assert.deepEqual(words('let go = 42 3.14 1e5 2E-3 0b101', 'go'), ['keyword:go', 'number:42', 'number:3.14', 'number:1e5', 'number:2E-3', 'number:0b101'], 'a word that is a keyword in one language is not one in another');
  assert.deepEqual(words('true nil None', 'rust'), ['literal:true', 'literal:nil', 'literal:None'], 'a literal is known in any case');
  assert.deepEqual(words('x = a.b[0] ? -1 : ~2', 'plain'), ['number:0', 'number:1', 'number:2'], 'a file of no known language still marks numbers');
  assert.deepEqual(words('SELECT * FROM t -- note\n/* block */', 'sql'), ['keyword:SELECT', 'keyword:FROM', 'comment:-- note', 'comment:/* block */'], 'SQL ignores case and marks both kinds of comment');
  assert.deepEqual(words('# comment\nFROM node:20\nRUN npm $HOME', 'docker'), ['comment:# comment', 'keyword:FROM', 'number:20', 'keyword:RUN'], 'a Dockerfile names its instructions whatever their case');
  assert.deepEqual(words('if [ -n "$HOME" ]; then echo $HOME ${X} $1 $@ $? $-; fi', 'shell'), ['keyword:if', 'string:"$HOME"', 'keyword:then',
    'variable:$HOME', 'variable:${X}', 'variable:$1', 'variable:$@', 'variable:$?', 'variable:$-', 'keyword:fi'], 'a shell variable is marked outside a string, and not inside it');
  assert.deepEqual(words('param($x) Write-Host', 'powershell'), ['keyword:param', 'variable:$x']);
  assert.deepEqual(kinds('$ alone', 'shell'), ['plain:$', 'plain: ', 'plain:alone'], 'a dollar with nothing after it is plain text');
  assert.deepEqual(tokenize('', 'js'), []); assert.deepEqual(tokenize(null, 'js'), []); assert.deepEqual(tokenize(undefined, 'plain'), []);
});

test('configuration marks its keys and comments, and JSON its keys apart from its string values', () => {
  assert.deepEqual(words('name: dsh\nlist:\n  - "one" # note', 'yaml'), ['key:name', 'key:list', 'string:"one"', 'comment:# note']);
  assert.deepEqual(words('[tool]\nkey = "v" # c', 'toml'), ['key:key', 'string:"v"', 'comment:# c'], 'a section in brackets is not a key');
  assert.deepEqual(words('; a\n# b\nx=1', 'ini'), ['comment:; a', 'comment:# b', 'key:x', 'number:1'], 'either mark begins a comment');
  assert.deepEqual(words('{"a": 1, "b c": "v:1", "s":"t"}', 'json'), ['key:"a"', 'number:1', 'key:"b c"', 'string:"v:1"', 'key:"s"', 'string:"t"']);
  assert.deepEqual(words('{"not a key" , "n":1}', 'json'), ['string:"not a key"', 'key:"n"', 'number:1'], 'a string followed by a comma is a value');
  assert.deepEqual(words('{ "k" : 1 }', 'json'), ['key:"k"', 'number:1'], 'spaces before the colon still make a key');
  assert.deepEqual(words('.a { color: red; /* c */ }', 'css'), ['key:color', 'comment:/* c */']);
  assert.deepEqual(words('ifeq (a,b)\ninclude x\nendif', 'make'), ['keyword:ifeq', 'keyword:include', 'keyword:endif']);
});

test('markup marks tags, attributes, their values and comments, and what is not a tag is plain', () => {
  assert.deepEqual(kinds('<a href="x" data-n=1 disabled>text<!-- c --></a>', 'xml'), ['punctuation:<', 'tag:a', 'plain: ', 'attr:href', 'operator:=', 'string:"x"', 'plain: ',
    'attr:data-n', 'operator:=', 'string:1', 'plain: ', 'attr:disabled', 'punctuation:>', 'plain:text', 'comment:<!-- c -->', 'punctuation:<', 'plain:/', 'tag:a', 'punctuation:>'],
    'a quoted value, a value without quotes and an attribute without one');
  assert.deepEqual(kinds('<ns:tag a_b="v"/>', 'xml'), ['punctuation:<', 'tag:ns:tag', 'plain: ', 'attr:a_b', 'operator:=', 'string:"v"', 'plain:/', 'punctuation:>'], 'a name with a namespace is one tag');
  assert.deepEqual(kinds('<input value= >', 'html'), ['punctuation:<', 'tag:input', 'plain: ', 'attr:value', 'operator:= ', 'punctuation:>'], 'an equals sign with no value adds nothing');
  assert.deepEqual(kinds('<!DOCTYPE html> x', 'html'), ['punctuation:<', 'plain:!DOCTYPE html', 'punctuation:>', 'plain: x'], 'a doctype is not a tag');
  assert.deepEqual(kinds('<b>bold', 'html'), ['punctuation:<', 'tag:b', 'punctuation:>', 'plain:bold']);
  assert.deepEqual(kinds('a < b and <unclosed attr="1', 'html'), ['plain:a ', 'punctuation:<', 'plain: ', 'tag:b', 'plain: ', 'attr:and', 'plain: <unclosed attr="1'],
    'a mark that opens nothing is a tag of one letter, and what follows an unclosed one is its body to the end');
  assert.deepEqual(kinds('<!-- only -->', 'xml'), ['comment:<!-- only -->']);
});

test('lines of a file are highlighted one by one, and a file too large to highlight quickly is left plain', () => {
  assert.deepEqual(highlightLines('const a = 1;\n// c\n', 'javascript'), [
    { tokens: [{ type: 'keyword', text: 'const' }, { type: 'plain', text: ' ' }, { type: 'plain', text: 'a' }, { type: 'plain', text: ' ' }, { type: 'punctuation', text: '=' }, { type: 'plain', text: ' ' }, { type: 'number', text: '1' }, { type: 'punctuation', text: ';' }] },
    { tokens: [{ type: 'comment', text: '// c' }] }, { tokens: [] }]);
  // A comment across lines is one token, split over the lines it spans.
  assert.deepEqual(highlightLines('/* a\nb */', 'css'), [{ tokens: [{ type: 'comment', text: '/* a' }] }, { tokens: [{ type: 'comment', text: 'b */' }] }]);
  assert.deepEqual(highlightLines('', 'js'), [{ tokens: [] }]); assert.deepEqual(highlightLines(null, 'js'), [{ tokens: [] }]);
  const huge = highlightLines('x\n'.repeat(HIGHLIGHT_LIMIT / 2 + 1), 'javascript');
  assert.equal(huge.length, HIGHLIGHT_LIMIT / 2 + 2); assert.ok(huge.every(line => line.tokens.length === 1 && line.tokens[0].type === 'plain'), 'past the size limit every line is plain');
  const many = 'a '.repeat(30001).trim();
  assert.deepEqual(highlightLines(many, 'javascript'), [{ tokens: [{ type: 'plain', text: many }] }], 'and past sixty thousand tokens');
  assert.deepEqual(highlightLines('a '.repeat(29999).trim(), 'javascript').length, 1, 'just under that many are still marked');
});

// ---------------------------------------------------------------- session-pool.js
import { SessionClientPool, sessionClientKey } from '../src/client/session-pool.js';

// A client of the pool as the pool sees it: what it is bound to, what it holds, what it is told, and what it may tell the pool.
function fakeClient(backend, deps) {
  return { backend, composer: deps.composer, deps, disposed: false, suspended: false, told: [], state: { items: [], binding: backend.binding },
    suspend() { this.suspended = true; this.told.push('suspend'); }, resume() { this.suspended = false; this.told.push('resume'); },
    dispose() { this.disposed = true; this.told.push('dispose'); }, invalidate(error) { this.told.push('invalidate:' + error.code); },
    markClosed(snapshot) { this.told.push('closed:' + snapshot.status); }, onVisible() { this.told.push('visible'); } };
}
const backend = (id, extra = {}) => ({ sessionId: id, workspace: { id: 'w', profileId: 'p', mirrorPath: '/local', remotePath: '/remote' }, cwd: '/local', remoteCwd: '/remote', backend: { type: 'claude' }, binding: null, ...extra });
// A pool with timers a test fires itself, let go when the test ends — a client left warm would otherwise wait out its idle time.
function pool(t, options = {}) {
  const timers = new Map(); let next = 0; const made = []; const started = [];
  const instance = new SessionClientPool({ maxClients: 2, idleMs: 1000, onTurnStart: id => started.push(id),
    setTimeout: (fn, ms) => { timers.set(++next, { fn, ms }); return next; }, clearTimeout: id => timers.delete(id),
    createClient: (b, deps) => { const client = fakeClient(b, deps); made.push(client); return client; }, ...options });
  t.after(() => instance.dispose());
  const fire = () => { for (const [id, timer] of [...timers]) { timers.delete(id); timer.fn(); } };
  // Every client is let go when the test ends, as the page lets them go when it closes.
  return { instance, made, started, timers, fire };
}
const releaseAll = leases => leases.forEach(lease => lease.release());

test('a session is known by the facts the Host gives it, not by the object they arrive in', t => {
  const a = backend('a');
  assert.equal(sessionClientKey(a), sessionClientKey({ ...a }), 'the same facts give the same key');
  assert.notEqual(sessionClientKey(a), sessionClientKey(backend('b')), 'another session is another key');
  for (const changed of [{ remoteCwd: '/other' }, { cwd: '/other' }, { canonicalRemotePath: undefined, workspace: { ...a.workspace, mirrorPath: '/m' } }, { backend: { type: 'codex' } }])
    assert.notEqual(sessionClientKey(a), sessionClientKey(backend('a', changed)), JSON.stringify(changed));
});

test('a session taken again keeps its client; it is set aside only when its last view lets it go and its idle time has passed', t => {
  const p = pool(t), a = p.instance.acquire(backend('a'));
  assert.equal(a.client.composer.getSnapshot().draft, '', 'a new client starts with an empty draft');
  a.client.composer.setDraft('half written');
  const again = p.instance.acquire(backend('a'));
  assert.equal(again.client, a.client, 'the same session is the same client'); assert.equal(p.made.length, 1);
  assert.equal(again.client.composer.getSnapshot().draft, 'half written', 'and keeps what was typed in it');
  assert.equal(p.instance.entries.get('a').leases, 2);
  a.release(); a.release();
  assert.equal(p.timers.size, 0, 'while a view still holds it, nothing is set aside'); assert.equal(a.client.suspended, false);
  again.release();
  assert.deepEqual([...p.timers.values()].map(timer => timer.ms), [1000], 'the last view letting go starts the idle time');
  const back = p.instance.acquire(backend('a'));
  assert.equal(p.timers.size, 0, 'and taking it again stops that'); assert.equal(back.client, a.client);
  back.release(); p.fire();
  assert.equal(a.client.suspended, true); assert.equal(p.instance.entries.has('a'), false); assert.equal(p.instance.suspended.get('a').client, a.client);
  assert.equal(a.client.composer.getSnapshot().draft, 'half written', 'what was typed waits with it');
  const resumed = p.instance.acquire(backend('a'));
  assert.equal(resumed.client, a.client); assert.equal(a.client.suspended, false); assert.equal(p.instance.suspended.size, 0);
  assert.equal(a.client.backend.canonicalRemotePath, a.client.backend.canonicalRemotePath, 'the backend it is given is the one asked for');
  resumed.release(); p.instance.dispose();
});

test('a client disposed behind the pool is never handed out again, and a set-aside call for a client that was replaced does nothing', t => {
  const p = pool(t), a = p.instance.acquire(backend('a'));
  const entry = p.instance.entries.get('a');
  a.client.dispose();
  assert.equal(p.instance.peek(backend('a')), null, 'what was let go is not given again');
  // The entry is still the pool's; a stale request to set it aside names the entry, and is honoured only for the current one.
  p.instance.evict('a', { ...entry });
  assert.equal(p.instance.entries.get('a'), entry, 'a call naming another entry is ignored');
  p.instance.suspend('a', { ...entry });
  assert.equal(p.instance.entries.get('a'), entry, 'the same for setting aside');
  p.instance.suspend('a', entry);
  assert.equal(p.instance.suspended.get('a'), entry, 'the current entry is set aside');
  p.instance.dispose();
});

test('a session whose identity changed while no view held it gets a new client, and the draft of the earlier identity is not carried over', t => {
  const p = pool(t), first = p.instance.acquire(backend('a', { binding: { id: 'acp:1' } }));
  first.client.composer.setDraft('for the first binding'); first.release();
  const second = p.instance.acquire(backend('a', { binding: { id: 'acp:2' } }));
  assert.notEqual(second.client, first.client, 'another remote session is another client');
  assert.equal(first.client.disposed, true, 'the earlier client is let go');
  assert.equal(first.client.composer.getSnapshot().draft, '', 'its draft is emptied with it');
  assert.equal(second.client.composer.getSnapshot().draft, '', 'and the new client does not start with it');
  assert.equal(p.instance.peek(backend('a', { binding: { id: 'acp:1' } })), null); assert.equal(p.instance.peek(backend('a', { binding: { id: 'acp:2' } })), second.client);
  second.release(); p.instance.dispose();
  // The same for a client that was set aside: it is let go rather than resumed for a session it is not.
  const q = pool(t), setAside = q.instance.acquire(backend('b')); setAside.release();
  q.instance.acquire(backend('c')); q.instance.acquire(backend('d')); releaseAll([q.instance.acquire(backend('c')), q.instance.acquire(backend('d'))]);
  assert.equal(setAside.client.suspended, true);
  const moved = q.instance.acquire(backend('b', { remoteCwd: '/moved' }));
  assert.notEqual(moved.client, setAside.client); assert.equal(setAside.client.disposed, true); assert.equal(q.instance.suspended.has('b'), false);
  moved.release(); q.instance.dispose();
});

test('while a view holds a session, its identity cannot change: the view is told to reopen the conversation instead', t => {
  const p = pool(t), held = p.instance.acquire(backend('a', { binding: { id: 'acp:1' } }));
  assert.throws(() => p.instance.acquire(backend('a', { binding: { id: 'acp:other' } })), error => error.code === 'binding_mismatch' && /Reopen the conversation/.test(error.message));
  assert.equal(p.instance.entries.get('a').leases, 1, 'the refused request leaves the held one as it was'); assert.equal(p.made.length, 1);
  held.release(); p.instance.dispose();
});

test('a client bound to an established remote id is the same session across refinements of its paths, but never across ids', t => {
  const p = pool(t);
  const bound = backend('a', { binding: { id: 'acp:1', remotePath: '/r' }, canonicalRemotePath: '/real/r' });
  const first = p.instance.acquire(bound);
  assert.equal(first.client.backend.canonicalRemotePath, '/real/r');
  assert.equal(p.instance.peek(backend('a', { binding: { id: 'acp:1', remotePath: '/r/now' }, canonicalRemotePath: '/real/r/now' })), first.client, 'a path made canonical is not a new session');
  assert.equal(p.instance.peek(backend('a', { binding: { id: 'acp:2', remotePath: '/r' }, canonicalRemotePath: '/real/r' })), null, 'another remote id is another session');
  assert.equal(p.instance.peek(backend('b', { binding: { id: 'acp:1' } })), null, 'the same id under another session is another session');
  // Without an established id, a canonical path or remote path that differs on either side is another session.
  const loose = p.instance.acquire(backend('l', { binding: { remotePath: '/r' }, canonicalRemotePath: '/real/r' }));
  assert.equal(p.instance.peek(backend('l', { binding: { remotePath: '/r' }, canonicalRemotePath: '/real/r' })), loose.client);
  assert.equal(p.instance.peek(backend('l', { binding: { remotePath: '/r' } })), loose.client, 'a canonical path missing on one side is no change');
  assert.equal(p.instance.peek(backend('l', { binding: { remotePath: '/r2' }, canonicalRemotePath: '/real/r' })), null, 'and so is another remote path');
  releaseAll([first, loose]); p.instance.dispose();
});

test('what the client reports to the pool: a binding that became another identity empties the draft, a denial is kept for the next client, and a turn start names its session', t => {
  const p = pool(t), lease = p.instance.acquire(backend('a'));
  const { onBinding, onAccessDenied, onAuthorized, onTurnStart } = lease.client.deps;
  lease.client.composer.setDraft('typed before the Host said which session');
  onBinding({ id: 'acp:1', remotePath: '/r' });
  assert.equal(lease.client.composer.getSnapshot().draft, 'typed before the Host said which session', 'the first binding of a session changes nothing that was typed');
  onBinding({ id: 'acp:1', remotePath: '/r', extra: 'ignored' });
  assert.equal(lease.client.composer.getSnapshot().draft, 'typed before the Host said which session', 'nor does anything else the binding carries');
  assert.deepEqual(p.instance.identities.get('a'), { key: sessionClientKey(backend('a')), id: 'acp:1', remotePath: '/r' }, 'what the Host said is remembered for the session');
  onBinding({ id: 'acp:1', remotePath: '/elsewhere' });
  assert.equal(lease.client.composer.getSnapshot().draft, '', 'a binding on another remote directory is another session, and its draft is emptied');
  lease.client.composer.setDraft('typed again');
  onBinding({ id: 'acp:2', remotePath: '/r' });
  assert.equal(lease.client.composer.getSnapshot().draft, '', 'a binding that is another remote session empties the draft: it was for the other one');
  onTurnStart();
  assert.deepEqual(p.started, ['a'], 'the pool is told which session began a turn');
  onAccessDenied({ code: 'access_denied' });
  assert.deepEqual(lease.client.told, ['invalidate:access_denied'], 'every client is told the access was denied'); assert.equal(p.instance.denied.code, 'access_denied');
  const next = p.instance.acquire(backend('b'));
  assert.deepEqual(next.client.told, ['invalidate:access_denied'], 'a client made while access is denied is told at once');
  next.client.deps.onAuthorized();
  assert.equal(p.instance.denied, null, 'once access is granted the denial is forgotten');
  const after = p.instance.acquire(backend('c'));
  assert.deepEqual(after.client.told, [], 'and a client made after that is not told of it');
  releaseAll([lease, next, after]); p.instance.dispose();
});

test('the identity a let-go client had is remembered for its session: a draft kept for it is dropped when the session comes back as another one', t => {
  const p = pool(t), first = p.instance.acquire(backend('a', { binding: { id: 'acp:1' } }));
  first.client.composer.setDraft('unsent for acp:1');
  // Let go while it holds a draft: the draft is kept, for the session it was typed in.
  p.instance.evict('a', p.instance.entries.get('a'));
  assert.equal(first.client.disposed, true); assert.equal(p.instance.drafts.size, 1, 'what was typed is kept'); assert.deepEqual(p.instance.identities.get('a'), { key: sessionClientKey(backend('a', { binding: { id: 'acp:1' } })), id: 'acp:1' }, 'what was known of its identity is kept');
  const same = p.instance.acquire(backend('a', { binding: { id: 'acp:1' } }));
  assert.equal(same.client.composer.getSnapshot().draft, 'unsent for acp:1', 'the session come back as itself finds what it typed');
  same.release(); p.instance.evict('a', p.instance.entries.get('a'));
  const other = p.instance.acquire(backend('a', { binding: { id: 'acp:2' } }));
  assert.equal(other.client.composer.getSnapshot().draft, '', 'the session come back as another one does not');
  assert.equal([...p.instance.drafts.values()].some(draft => draft.getSnapshot().draft === 'unsent for acp:1'), false, 'the earlier draft is emptied, not left aside');
  other.release(); p.instance.dispose();
});

test('a client let go with nothing typed leaves no draft behind', t => {
  const p = pool(t), lease = p.instance.acquire(backend('a'));
  assert.equal(p.instance.drafts.size, 1);
  p.instance.evict('a', p.instance.entries.get('a'));
  assert.equal(p.instance.drafts.size, 0, 'an empty draft is not kept'); assert.equal(p.instance.identities.size, 0);
  p.instance.dispose();
});

test('the newest clients stay warm, a session set aside is bounded in count and in what it holds, and one a view still holds is never let go', t => {
  const p = pool(t), a = p.instance.acquire(backend('a')), b = p.instance.acquire(backend('b'));
  const third = p.instance.acquire(backend('c'));
  assert.equal(p.instance.entries.size, 3, 'a view holding a session is never set aside, whatever the number kept warm'); assert.equal(a.client.suspended, false);
  a.release(); b.release(); third.release();
  const c = p.instance.acquire(backend('c'));
  assert.equal(p.instance.entries.size, 2, 'two stay warm'); assert.equal(a.client.suspended, true, 'the one used longest ago gives way');
  releaseAll([b, c]);
  assert.equal(a.client.disposed, false, 'set aside is not let go: it can be taken up again');
  // More set-aside sessions than are kept: the one used longest ago is let go.
  const many = pool(t, { maxClients: 1, maxSuspended: 2 }).instance;
  const leases = ['d', 'e', 'f', 'g'].map(id => many.acquire(backend(id)));
  releaseAll(leases);
  assert.deepEqual(leases.slice(0, 3).map(lease => lease.client.suspended), [true, true, true], 'the three let go were set aside one after another');
  assert.equal(leases[0].client.disposed, true, 'and past the number kept, the earliest is let go at once'); assert.deepEqual([...many.suspended.keys()], ['e', 'f']);
  many.dispose();
  // Past what they hold in all, the one holding the most is let go, as that frees the most.
  const sized = pool(t, { maxClients: 0, maxSuspendedItems: 5 }).instance;
  const held = ['h', 'i', 'j'].map(id => sized.acquire(backend(id)));
  held.forEach((lease, index) => { lease.client.state.items = Array.from({ length: [1, 4, 2][index] }, () => ({})); });
  releaseAll(held.slice(0, 2));
  assert.deepEqual([...sized.suspended.keys()], ['h', 'i'], 'five items in all are within what is kept');
  held[2].release();
  assert.deepEqual([...sized.suspended.keys()], ['h', 'j'], 'the seventh item is past it, and the one holding four gives way, not the one holding one');
  assert.equal(held[1].client.disposed, true); assert.equal(held[0].client.disposed, false);
  // Under the ceiling a larger one may stay: the ceiling is on the whole, not on any one.
  const two = pool(t, { maxClients: 0, maxSuspendedItems: 4 }).instance;
  const pair = ['k', 'l'].map(id => two.acquire(backend(id)));
  pair.forEach((lease, index) => { lease.client.state.items = Array.from({ length: [1, 4][index] }, () => ({})); });
  releaseAll(pair);
  assert.deepEqual([...two.suspended.keys()], ['k'], 'five items would be past four, so the larger is let go and the smaller kept');
  assert.equal(pair[1].client.disposed, true);
  // With every warm place held by a view, nothing gives way until one is let go.
  const warm = pool(t, { maxClients: 1 }).instance;
  const one = warm.acquire(backend('o')), two2 = warm.acquire(backend('p'));
  assert.equal(warm.entries.size, 2, 'a held view is never set aside'); assert.equal(one.client.suspended, false);
  one.release();
  assert.equal(one.client.suspended, true, 'it is set aside once its view lets go');
  two2.release(); warm.dispose(); p.instance.dispose();
});

test('a closed session is marked closed wherever the pool keeps it, an access denial empties every draft, and a return to the page reaches the warm clients', t => {
  const p = pool(t), a = p.instance.acquire(backend('a')), b = p.instance.acquire(backend('b'));
  a.release(); p.instance.acquire(backend('c')).release();
  assert.equal(a.client.suspended, true, 'a is set aside');
  p.instance.markClosed('a', { status: 'closed' }); p.instance.markClosed('b', { status: 'closed' }); p.instance.markClosed('nowhere', { status: 'closed' });
  assert.deepEqual(a.client.told, ['suspend', 'closed:closed'], 'the one set aside is told too'); assert.deepEqual(b.client.told, ['closed:closed']);
  a.client.composer.setDraft('kept until denied'); b.client.composer.setDraft('also kept');
  p.instance.invalidate({ code: 'access_denied' });
  assert.equal(b.client.told.at(-1), 'invalidate:access_denied'); assert.equal(a.client.told.at(-1), 'invalidate:access_denied');
  assert.equal(b.client.composer.getSnapshot().draft, '', 'a denial empties what was typed'); assert.equal(a.client.composer.getSnapshot().draft, '');
  p.instance.onVisible();
  assert.equal(b.client.told.at(-1), 'visible', 'a warm client is told the page is back'); assert.equal(a.client.told.includes('visible'), false, 'one set aside has no stream to probe');
  b.release(); p.instance.onVisible();
  assert.deepEqual(p.made.filter(client => !client.suspended).map(client => client.backend.sessionId).sort(), ['b', 'c'], 'the two newest stay warm until their idle time passes');
  p.fire();
  assert.equal(p.made.every(client => client.suspended), true, 'then every one is set aside');
  p.instance.dispose(); p.instance.dispose();
  assert.equal(p.made.every(client => client.disposed), true, 'every client is let go, once');
  assert.throws(() => p.instance.acquire(backend('a')), /disposed/, 'a closed pool hands out nothing');
  p.instance.onVisible();
});
