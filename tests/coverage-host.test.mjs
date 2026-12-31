// Host line coverage, part A: pure ACP projections, permission gates, durable
// content conversion, output images, the rolling journal and the SSH stdio
// transport. Everything runs offline through small stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, chmodSync, symlinkSync, readFileSync, existsSync, statSync, readdirSync, linkSync, openSync, writeSync, closeSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable, Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { Script, constants as vmConstants } from 'node:vm';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

import { flattenSelectOptions, findConfigOption, normalizeSessionConfig, mergeConfigOptions, resolvePermissionMode, resolveAdvertisedModel, emptyConfig, PERMISSION_MODES } from '../lib/acp-config.js';
import { summarizeRaw, summarizeContentBlock, mapToolCall, mapAvailableCommands, mapSessionUpdate, mapPermissionRequest, parseTaskNotification } from '../lib/acp-events.js';
import { PermissionBroker, pickAutoPermissionOption, selectedOutcome, cancelledOutcome, elicitationSchemaSupport, validateElicitationContent } from '../lib/acp-requests.js';
import { nativeContentConverter } from '../lib/native-content.js';
import { createOutputImages, outputImageHandler, createToolImages, toolImageHandler, proveToolRead, OUTPUT_IMAGE_LIMIT } from '../lib/output-images.js';
import { RollingNdjsonJournal, DEFAULT_ROLLING_BLOCK_BYTES } from '../lib/rolling-ndjson.js';
import { patchClaudeSteeringSource, buildRemoteAcpLaunchSpec, remoteAcpPreparationPlan, probeRemoteAcp, prepareRemoteAcp, supportsSessionAction, normalizeCapabilities, connectAcp, REMOTE_ACP_PACKAGES } from '../lib/acp-transport.js';

const nodeRequire = createRequire(import.meta.url);
const tick = () => new Promise(resolve => setImmediate(resolve));
function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const code = expected => error => error && error.code === expected;

/* ------------------------------------------------------------------ *
 * lib/acp-config.js
 * ------------------------------------------------------------------ */

test('flattenSelectOptions flattens named groups and skips entries without a value', () => {
  const out = flattenSelectOptions([
    { name: 'Models', options: [{ value: 'a', name: 'A', description: 'first' }, null, { value: undefined }, { value: 1 }] },
    { value: 'solo', description: 'd' },
    { group: 'G', value: 'g' },
    null, 'text', { value: undefined }, { options: 'not-a-list' },
  ]);
  assert.deepEqual(out, [
    { value: 'a', name: 'A', description: 'first', group: 'Models' },
    { value: '1', name: '1', description: '', group: 'Models' },
    { value: 'solo', name: 'solo', description: 'd', group: '' },
    { value: 'g', name: 'g', description: '', group: '' },
  ]);
  // A group may be named by `group` when it has no `name`.
  assert.deepEqual(flattenSelectOptions([{ group: 'Reasoning', options: [{ value: 'low', name: 'Low' }] }]),
    [{ value: 'low', name: 'Low', description: '', group: 'Reasoning' }]);
  assert.deepEqual(flattenSelectOptions('nope'), []);
});

test('findConfigOption prefers the category and falls back to well-known ids', () => {
  const options = [{ id: 'mode', category: 'mode', currentValue: 'plan' }, { id: 'effort', category: 'thought_level' }, { id: 'x' }];
  assert.equal(findConfigOption(options, 'mode', ['mode']), options[0]);
  assert.equal(findConfigOption(options, null, ['effort']), options[1]);
  assert.equal(findConfigOption(options, 'missing', ['nope']), null);
  assert.equal(findConfigOption(null, 'mode', ['mode']), null);
  assert.equal(findConfigOption([{ id: 'permission_mode' }], 'mode', ['mode', 'permission_mode'])?.id, 'permission_mode');
});

test('normalizeSessionConfig reports only what the adapter advertised', () => {
  const config = normalizeSessionConfig({
    sessionId: 's1',
    modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }, 'bad', { id: 'bypass' }] },
    configOptions: [
      { id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'm2', description: 'desc',
        options: [{ name: 'G', options: [{ value: 'm1', name: 'M1' }, { value: 'm2' }] }] },
      { id: 'effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'high' }, { value: 'low' }] },
    ],
    _meta: { x: 1 },
  });
  assert.equal(config.sessionId, 's1');
  assert.equal(config.model, 'm2');
  assert.equal(config.mode, 'plan');
  assert.equal(config.reasoningEffort, 'high');
  assert.deepEqual(config.models, { configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm2', description: 'desc',
    options: [{ value: 'm1', name: 'M1', description: '', group: 'G' }, { value: 'm2', name: 'm2', description: '', group: 'G' }] });
  assert.deepEqual(config.reasoning.options, [{ value: 'high', name: 'high', description: '', group: '' }, { value: 'low', name: 'low', description: '', group: '' }]);
  assert.deepEqual(config.modes, { currentModeId: 'plan', availableModes: [
    { id: 'plan', name: 'Plan', description: '' }, { id: '', name: '', description: '' }, { id: 'bypass', name: 'bypass', description: '' }] });
  assert.deepEqual(config.meta, { x: 1 });
  // Modes the adapter did not report are derived from a mode option, never invented.
  const derived = normalizeSessionConfig({ configOptions: [{ id: 'permission_mode', category: 'mode', currentValue: 'bypass', options: [{ value: 'bypass', name: 'Bypass', description: 'd' }] }] });
  assert.equal(derived.mode, 'bypass');
  assert.deepEqual(derived.modes, { currentModeId: 'bypass', availableModes: [{ id: 'bypass', name: 'Bypass', description: 'd' }] });
  assert.equal(derived.models, null);
  const partial = normalizeSessionConfig({ sessionId: 5, modes: 'invalid', configOptions: 'invalid' });
  assert.equal(partial.sessionId, '5');
  assert.equal(partial.modes, null);
  assert.deepEqual(partial.configOptions, []);
  assert.deepEqual(normalizeSessionConfig(null), emptyConfig(''));
  // A select option without a description omits the field.
  assert.equal(Object.hasOwn(normalizeSessionConfig({ configOptions: [{ id: 'model', category: 'model', currentValue: 'm', options: [] }] }).models, 'description'), false);
});

test('mergeConfigOptions keeps the available mode list while adopting new options', () => {
  const previous = { sessionId: 's1', modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] }, configOptions: [{ id: 'model', category: 'model', currentValue: 'm1' }], model: 'm1' };
  const next = mergeConfigOptions(previous, [{ id: 'model', category: 'model', type: 'select', currentValue: 'm2', options: [{ value: 'm1' }, { value: 'm2' }] }], 's2');
  assert.equal(next.sessionId, 's2');
  assert.equal(next.model, 'm2');
  assert.deepEqual(next.modes, { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'plan', description: '' }, { id: 'acceptEdits', name: 'acceptEdits', description: '' }] });
  // Without new options the previous list is retained; without a session id the previous one is kept.
  assert.equal(mergeConfigOptions(previous, 'not-a-list').configOptions, previous.configOptions);
  assert.equal(mergeConfigOptions(previous, []).sessionId, 's1');
  assert.deepEqual(mergeConfigOptions(null, []), emptyConfig(''));
});

test('resolvePermissionMode maps Host permissions onto advertised agent mode ids', () => {
  assert.deepEqual(PERMISSION_MODES.bypass, ['bypassPermissions', 'bypass_permissions', 'agent-full-access', 'dont_ask']);
  assert.deepEqual(PERMISSION_MODES.acceptEdits, ['acceptEdits', 'workspace-write', 'accept_edits']);
  const modes = availableModes => ({ availableModes: availableModes.map(id => ({ id })) });
  assert.equal(resolvePermissionMode('bypass', modes(['bypassPermissions'])), 'bypassPermissions');
  assert.equal(resolvePermissionMode('bypass', modes(['agent-full-access'])), 'agent-full-access');
  assert.equal(resolvePermissionMode('plan', modes(['read-only'])), 'read-only');
  assert.equal(resolvePermissionMode('acceptEdits', modes(['workspace-write'])), 'workspace-write');
  assert.equal(resolvePermissionMode('acceptEdits', modes(['accept_edits'])), 'accept_edits');
  assert.equal(resolvePermissionMode('bypass', modes(['dont_ask'])), 'dont_ask');
  assert.equal(resolvePermissionMode('custom', modes(['custom'])), 'custom');
  assert.equal(resolvePermissionMode('bypass', modes(['plan'])), null);
  assert.equal(resolvePermissionMode('bypass', null), null);
});

test('resolveAdvertisedModel matches saved model ids by value or name and reports a current-model match', () => {
  const models = options => ({ currentValue: 'm1', options });
  assert.deepEqual(resolveAdvertisedModel('m2', models([{ value: 'm1' }, { value: 'm2' }])), { value: 'm2', set: true });
  assert.deepEqual(resolveAdvertisedModel('GLM-5.4', models([{ value: 'glm-5.4' }])), { value: 'glm-5.4', set: true }, 'a case-only change in the advertised id keeps the saved model');
  assert.deepEqual(resolveAdvertisedModel('glm-5.4', models([{ value: 'GLM-5.4' }])), { value: 'GLM-5.4', set: true }, 'the saved lowercase id resolves to the advertised uppercase id');
  assert.deepEqual(resolveAdvertisedModel('Model Two', models([{ value: 'v2', name: 'Model Two' }])), { value: 'v2', set: true }, 'a unique name resolves to the advertised value');
  assert.deepEqual(resolveAdvertisedModel('GLM-5.4', { currentValue: 'glm-5.4', options: [] }), { value: 'glm-5.4', set: false }, 'an Agent already on that model needs no set call');
  assert.equal(resolveAdvertisedModel('m9', models([{ value: 'm1' }, { value: 'm2' }])), null);
  assert.equal(resolveAdvertisedModel('Glm-5.4', models([{ value: 'GLM-5.4' }, { value: 'glm-5.4' }])), null, 'an ambiguous case match is not guessed');
  assert.equal(resolveAdvertisedModel('', models([{ value: 'm1' }])), null);
  assert.equal(resolveAdvertisedModel('m1', null), null);
});

/* ------------------------------------------------------------------ *
 * lib/acp-events.js
 * ------------------------------------------------------------------ */

test('summarizeRaw bounds JSON and falls back to text for unserializable values', () => {
  assert.equal(summarizeRaw(undefined), undefined);
  assert.equal(summarizeRaw(null), null);
  const small = { a: 1 };
  assert.equal(summarizeRaw(small), small);
  const truncated = summarizeRaw({ text: 'x'.repeat(50) }, 10);
  assert.deepEqual(truncated, { truncated: true, preview: JSON.stringify({ text: 'x'.repeat(50) }).slice(0, 10) });
  assert.equal(summarizeRaw(() => 1), '() => 1');
  const circular = {}; circular.self = circular;
  assert.equal(summarizeRaw(circular, 5), '[obje\n…（已截断 10 字符）');
  assert.equal(summarizeRaw(10n), '10');
});

test('summarizeContentBlock keeps renderable facts and never inlines binary data', () => {
  assert.equal(summarizeContentBlock('text'), null);
  assert.equal(summarizeContentBlock(null), null);
  assert.deepEqual(summarizeContentBlock({ type: 'text', text: 'a'.repeat(20) }), { type: 'text', text: 'a'.repeat(20) });
  assert.match(summarizeContentBlock({ type: 'text', text: 'b'.repeat(16001) }).text, /已截断 1 字符/);
  assert.deepEqual(summarizeContentBlock({ type: 'image', mimeType: 'image/png', data: 'AAAA', uri: 'u' }), { type: 'image', mimeType: 'image/png', uri: 'u', dataLength: 4 });
  assert.deepEqual(summarizeContentBlock({ type: 'audio', data: 'AA' }), { type: 'audio', mimeType: '', dataLength: 2 });
  assert.deepEqual(summarizeContentBlock({ type: 'resource_link', uri: 'u', name: 'n', title: 't', mimeType: 'm', size: 3 }), { type: 'resource_link', uri: 'u', name: 'n', title: 't', mimeType: 'm', size: 3 });
  assert.deepEqual(summarizeContentBlock({ type: 'resource', resource: { uri: 'u', mimeType: 'text/plain', text: 'body' } }), { type: 'resource', uri: 'u', mimeType: 'text/plain', text: 'body' });
  assert.deepEqual(summarizeContentBlock({ type: 'resource', resource: { blob: 'AAAA' } }), { type: 'resource', uri: '', mimeType: '', dataLength: 4 });
  assert.deepEqual(summarizeContentBlock({ type: 'custom' }), { type: 'custom' });
  assert.deepEqual(summarizeContentBlock({}), { type: 'unknown' });
});

test('parseTaskNotification requires both a task id and a status', () => {
  const text = 'before<task-notification><task-id>t1</task-id><tool-use-id>u1</tool-use-id><status> completed </status><summary>s</summary><output-file>/o.png</output-file><result>ignored</result></task-notification>after';
  assert.deepEqual(parseTaskNotification(text), { taskId: 't1', toolUseId: 'u1', status: 'completed', summary: 's', outputFile: '/o.png', text });
  assert.equal(parseTaskNotification('<task-notification><task-id>t</task-id></task-notification>'), null, 'no status means still running');
  assert.equal(parseTaskNotification('<task-notification><status>done</status></task-notification>'), null);
  assert.equal(parseTaskNotification('<task-notification><task-id>t</task-id><status>done</status>'), null, 'an unclosed notification is not a notification');
  assert.equal(parseTaskNotification('plain'), null);
  assert.equal(parseTaskNotification(null), null);
});

test('mapToolCall projects every content item kind and the subagent metadata', () => {
  const call = mapToolCall({
    toolCallId: 'c1', title: 'T', name: 'Read', kind: 'read', status: 'completed',
    locations: [{ path: '/a', line: '3' }, { path: '/b' }, null, { line: 1 }],
    content: [
      { type: 'content', content: { type: 'text', text: 'out' } },
      { type: 'diff', path: '/f', oldText: 'old', newText: 'new' },
      { type: 'diff', path: '/g', newText: 'n'.repeat(40001) },
      { type: 'terminal', terminalId: 't1' }, { type: 'session', sessionId: 's1' }, { type: 'other' }, null, { type: 'content', content: null },
    ],
    rawInput: { a: 1 }, rawOutput: { output: 'from output' },
    _meta: { claudeCode: { parentToolUseId: 'parent' } },
  }, 'tool_call');
  assert.equal(call.toolCallId, 'c1');
  assert.equal(call.sessionUpdate, 'tool_call');
  assert.equal(call.title, 'T');
  assert.equal(call.kind, 'read');
  assert.equal(call.status, 'completed');
  assert.deepEqual(call.locations, [{ path: '/a', line: 3 }, { path: '/b', line: null }]);
  assert.deepEqual(call.content.slice(0, 2), [{ type: 'text', text: 'out' }, { type: 'diff', path: '/f', newText: 'new', oldText: 'old' }]);
  assert.equal(call.content[2].truncated, true);
  assert.deepEqual(call.content.slice(3), [{ type: 'terminal', terminalId: 't1' }, { type: 'session', sessionId: 's1' }, { type: 'other' }, { type: 'unknown' }, { type: 'unknown' }]);
  assert.equal(call.diffs.length, 2);
  assert.equal(call.terminals.length, 1);
  assert.equal(call.output, 'from output');
  assert.deepEqual(call.rawInput, { a: 1 });
  assert.equal(call.parentToolCallId, 'parent');
  assert.equal(call.subagent, undefined);

  const plain = mapToolCall({ toolCallId: 'c2', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], rawOutput: 'direct' });
  assert.equal(plain.output, 'direct');
  assert.equal(plain.sessionUpdate, undefined);
  assert.equal(mapToolCall(null).toolCallId, '');

  const subagent = mapToolCall({ toolCallId: 'c3', name: 'Agent', rawInput: { agent_id: 'id-1', subagent_type: 'explorer', task_id: 'task-9', description: 'look around', run_in_background: 'true', output_file: '/o' } });
  assert.deepEqual(subagent.subagent, { agentId: 'id-1', agentType: 'explorer', taskId: 'task-9', description: 'look around', background: true, outputFile: '/o', toolName: 'Agent' });
  const fromResponse = mapToolCall({ toolCallId: 'c4', title: 'agent: worker', rawInput: { prompt: 'see <task-id>t-77</task-id>' },
    _meta: { claudeCode: { toolResponse: { agentId: 'r-1', taskId: 'r-2', outputFile: '/r', description: 'd'.repeat(2001) }, backgrounded: true } } });
  assert.equal(fromResponse.subagent.agentId, 'r-1');
  assert.equal(fromResponse.subagent.taskId, 'r-2');
  assert.equal(fromResponse.subagent.outputFile, '/r');
  assert.equal(fromResponse.subagent.background, true);
  assert.equal(fromResponse.subagent.description, 'see <task-id>t-77</task-id>', 'the raw prompt is preferred over the response description');
  assert.equal(mapToolCall({ toolCallId: 'c5', name: 'Bash', rawInput: { agentId: 'x' } }).subagent, undefined);
  const longDescription = mapToolCall({ toolCallId: 'c8', name: 'Agent', rawInput: { description: 'd'.repeat(2001), prompt: 'short' } }).subagent;
  assert.ok(longDescription.description.length > 2000 && longDescription.description.length < 2020, String(longDescription.description.length));
  assert.match(longDescription.description, /已截断/);
  // Other accepted spellings of the same metadata.
  const spelled = mapToolCall({ toolCallId: 'c6', title: 'Task', rawInput: { agentId: 'a', taskId: 't', prompt: 'p', background: true, output_file: 'f', agentType: 'type' } });
  assert.deepEqual([spelled.subagent.agentId, spelled.subagent.taskId, spelled.subagent.description, spelled.subagent.background, spelled.subagent.outputFile, spelled.subagent.agentType], ['a', 't', 'p', true, 'f', 'type']);
  const viaMeta = mapToolCall({ toolCallId: 'c7', name: 'agent: x', _meta: { claudeCode: { toolResponse: { agent_id: 'm', task_id: 'mt', description: 'md', output_file: 'mf' }, outputFile: 'co', background: true } } });
  assert.deepEqual([viaMeta.subagent.agentId, viaMeta.subagent.taskId, viaMeta.subagent.description, viaMeta.subagent.outputFile, viaMeta.subagent.background], ['m', 'mt', 'md', 'co', true]);
});

test('MCP tool calls expose their nested arguments and text result without changing the raw payload', () => {
  const rawInput = { server: 'dsh', tool: 'bash', arguments: { command: 'pwd && ls -la', description: 'List workspace directory contents' } };
  const rawOutput = { result: { content: [{ type: 'text', text: 'line one' }, { type: 'text', text: 'line two' }], structuredContent: null, _meta: {} }, error: null };
  const call = mapToolCall({ toolCallId: 'm1', title: 'dsh: bash', kind: 'execute', status: 'completed', rawInput, rawOutput }, 'tool_call_update');
  assert.equal(call.command, 'pwd && ls -la');
  assert.equal(call.description, 'List workspace directory contents');
  assert.equal(call.output, 'line one\n\nline two');
  assert.deepEqual(call.rawInput, rawInput, 'the wrapper stays for raw details');
  assert.deepEqual(call.rawOutput, rawOutput);
  const workdir = mapToolCall({ toolCallId: 'm2', rawInput: { server: 'bytedcli', tool: 'run_command', arguments: { command: 'git status', workdir: '/repo' } } });
  assert.equal(workdir.cwd, '/repo');
  assert.equal(mapToolCall({ toolCallId: 'm3', rawInput: { server: 'dsh', tool: 'bash', arguments: 'not an object' } }).command, undefined);
  assert.equal(mapToolCall({ toolCallId: 'm4', rawInput: { arguments: { command: 'not mcp' } } }).command, undefined);
  // The raw copy is bounded; the visible output survives a large MCP result.
  const large = mapToolCall({ toolCallId: 'm5', rawInput: { server: 'dsh', tool: 'bash', arguments: { command: 'yes' } }, rawOutput: { result: { content: [{ type: 'text', text: 'x'.repeat(20000) }] } } });
  assert.equal(large.rawOutput.truncated, true);
  assert.ok(large.output.startsWith('x'.repeat(12000)));
  assert.match(large.output, /已截断 8000 字符/);
  // A direct result (not the MCP wrapper) is not guessed as MCP output.
  assert.equal(mapToolCall({ toolCallId: 'm6', rawInput: { server: 'dsh', tool: 'bash', arguments: {} }, rawOutput: { content: [{ type: 'text', text: 'direct' }] } }).output, undefined);
  assert.equal(mapToolCall({ toolCallId: 'm7', rawInput: { server: 'dsh', tool: 'bash', arguments: {} }, rawOutput: { result: { content: [null, { type: 'image' }] } } }).output, undefined);
});

test('a command\u2019s exit status is carried from the number the Agent reported and from nothing else', () => {
  // Recorded from Pi\u2019s adapter on the real host (pi-agent-acp 0.2.0): the final tool_call_update carries the bash tool\u2019s result, unchanged, as rawOutput.
  const final = mapToolCall({ toolCallId: 'p1', name: 'bash', kind: 'execute', status: 'failed', rawOutput: { content: [{ type: 'text', text: 'probe\n\nCommand exited with code 3' }],
    structuredContent: { output: 'probe\n', truncated: false, exit_code: 3, wall_time_seconds: 0 }, isError: true } }, 'tool_call_update');
  assert.deepEqual(final.exitStatus, { exitCode: 3 });
  assert.equal(final.status, 'failed');
  assert.equal(final.output, undefined, 'the result\u2019s words are not read for a code');
  assert.deepEqual(mapToolCall({ toolCallId: 'p2', rawOutput: { structuredContent: { exit_code: 0 } } }).exitStatus, { exitCode: 0 });
  assert.deepEqual(mapToolCall({ toolCallId: 'p3', rawOutput: { structuredContent: { exit_code: 143 } } }).exitStatus, { exitCode: 143 }, 'a command a signal ended, as the shell reports it');
  // A code that is only in the output\u2019s words, a code spelled as text or absent, a NaN, and a field no adapter has been seen to report: none is carried.
  for (const rawOutput of ['Command exited with code 3', { output: 'exit code 3' }, { structuredContent: { exit_code: '3' } }, { structuredContent: { exit_code: null } },
    { structuredContent: { exit_code: NaN } }, { structuredContent: { exit_code: Infinity } }, { structuredContent: {} }, { metadata: { exit_code: 3 } }, null, { structuredContent: null }]) {
    assert.equal(mapToolCall({ toolCallId: 'p', rawOutput }).exitStatus, undefined, JSON.stringify(rawOutput));
  }
  assert.equal(mapToolCall({ toolCallId: 'p' }).exitStatus, undefined);
  // A large result is still read for its code, though its raw copy is cut.
  const large = mapToolCall({ toolCallId: 'p4', rawOutput: { structuredContent: { exit_code: 7 }, pad: 'x'.repeat(200000) } });
  assert.deepEqual(large.exitStatus, { exitCode: 7 });
  assert.equal(large.rawOutput.truncated, true);
});

test('mapSessionUpdate normalizes every session/update kind', () => {
  assert.equal(mapSessionUpdate(null), null);
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'he' }, messageId: 'm1', turnId: 't1' }, { sessionId: 'root' }),
    { type: 'text', text: 'he', messageId: 'm1', turnId: 't1', append: true, native: 'agent_message_chunk', sessionId: 'root' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', mimeType: 'image/png', data: 'AA' } }),
    { type: 'text', text: '', content: { type: 'image', mimeType: 'image/png', uri: '', dataLength: 2 }, messageId: null, append: true, native: 'agent_message_chunk' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } }),
    { type: 'thought', text: 'thinking', content: { type: 'text', text: 'thinking' }, messageId: null, append: true, native: 'agent_thought_chunk' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hi' } }),
    { type: 'user_message', text: 'hi', content: { type: 'text', text: 'hi' }, messageId: null, native: 'user_message_chunk' });
  const notification = '<task-notification><task-id>t1</task-id><status>completed</status><summary>done</summary></task-notification>';
  const subagentUpdate = mapSessionUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: notification } });
  assert.deepEqual(subagentUpdate, { type: 'subagent_update', taskId: 't1', toolUseId: null, agentId: 't1', status: 'completed', summary: 'done', outputFile: null, description: 'done', text: notification, native: 'user_message_chunk' });
  const withTool = mapSessionUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '<task-notification><task-id>t</task-id><tool-use-id>u</tool-use-id><status>failed</status></task-notification>' } });
  assert.equal(withTool.parentToolCallId, 'u');
  const blocks = [{ type: 'text', text: 'a' }, { type: 'image', mimeType: 'image/png', data: 'AA' }, null];
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'agent_message', content: blocks, messageId: 'm' }),
    { type: 'text', text: 'a', content: [{ type: 'text', text: 'a' }, { type: 'image', mimeType: 'image/png', uri: '', dataLength: 2 }], messageId: 'm', full: true, append: false, native: 'agent_message' });
  assert.equal(mapSessionUpdate({ sessionUpdate: 'agent_message', content: { type: 'text', text: 'single' } }).text, 'single');
  assert.equal(mapSessionUpdate({ sessionUpdate: 'agent_thought', content: blocks }).type, 'thought');
  assert.equal(mapSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 'c', name: 'Bash' }).sessionUpdate, 'tool_call');
  assert.equal(mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' }).type, 'tool_call_update');
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'plan', entries: [{ content: 'x', priority: 'high', status: 'done' }, null, 'bad'] }).entries,
    [{ content: 'x', priority: 'high', status: 'done' }, { content: '', priority: 'medium', status: 'pending' }, { content: '', priority: 'medium', status: 'pending' }]);
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'plan', entries: 'nope' }).entries, []);
  const planUpdate = mapSessionUpdate({ sessionUpdate: 'plan_update', plan: { planId: 'p', type: 'note', entries: [{ content: 'e' }], content: 'c', path: '/plan.md' } });
  assert.deepEqual(planUpdate, { type: 'plan', planId: 'p', planType: 'note', entries: [{ content: 'e', priority: 'medium', status: 'pending' }], content: 'c', path: '/plan.md', native: 'plan_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'plan_update', plan: 'bad' }), { type: 'plan', planId: '', planType: 'items', native: 'plan_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'plan_removed' }), { type: 'plan_removed', planId: '', native: 'plan_removed' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'plan_update', plan: { planId: 'm', type: 'markdown', content: '# Plan\nBody', path: '/home/u/PLAN.md' } }),
    { type: 'plan', planId: 'm', planType: 'markdown', content: '# Plan\nBody', path: '/home/u/PLAN.md', native: 'plan_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'plan_removed', planId: 'm' }), { type: 'plan_removed', planId: 'm', native: 'plan_removed' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: '/init', description: 'd', input: { hint: 'h' } }, { name: '/x', input: 'bad' }, null] }),
    { type: 'commands', commands: [{ name: '/init', description: 'd', input: { hint: 'h' } }, { name: '/x', description: '', input: null }, { name: '', description: '', input: null }], native: 'available_commands_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }), { type: 'mode', currentModeId: 'plan', native: 'current_mode_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'config_option_update', configOptions: [{ id: 'model' }] }), { type: 'config', configOptions: [{ id: 'model' }], native: 'config_option_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'config_option_update' }), { type: 'config', configOptions: [], native: 'config_option_update' });
  const info = mapSessionUpdate({ sessionUpdate: 'session_info_update', title: 'T', updatedAt: 12, _meta: { codex: { threadStatus: { type: 'active' } } } });
  assert.deepEqual(info, { type: 'session_info', title: 'T', updatedAt: '12', meta: { codex: { threadStatus: { type: 'active' } } }, threadStatus: 'active', native: 'session_info_update', nativeMeta: { codex: { threadStatus: { type: 'active' } } } });
  const failure = mapSessionUpdate({ sessionUpdate: 'session_info_update', title: null, updatedAt: null, _meta: { codex: { error: { message: 'reconnecting', willRetry: true } } } });
  assert.equal(failure.type, 'error');
  assert.equal(failure.code, 'agent_error');
  assert.equal(failure.message, 'reconnecting');
  assert.equal(failure.retryable, true);
  assert.equal(failure.sessionUpdate, 'session_info_update');
  assert.deepEqual(failure.details, { message: 'reconnecting', willRetry: true });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'session_info_update', _meta: { codex: { threadStatus: 'bad', error: 'bad' } } }), { type: 'session_info', meta: { codex: { threadStatus: 'bad', error: 'bad' } }, native: 'session_info_update', nativeMeta: { codex: { threadStatus: 'bad', error: 'bad' } } });
  assert.equal(mapSessionUpdate({ sessionUpdate: 'session_info_update', _meta: { codex: { error: { willRetry: false } } } }).message, 'agent error');
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'usage_update', used: 5, size: -1, cost: { amount: 0.5, currency: 'USD' } }),
    { type: 'usage', used: 5, size: null, cost: { amount: 0.5, currency: 'USD' }, native: 'usage_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'usage_update', cost: { amount: 'x' }, used: 'x' }), { type: 'usage', used: null, size: null, cost: null, native: 'usage_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'notice', severity: 'warning', title: 't', description: null }),
    { type: 'notice', severity: 'warning', title: 't', description: '', native: 'notice' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'notice' }), { type: 'notice', severity: 'info', title: '', description: '', native: 'notice' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'compaction_update', compactionId: 'c', status: 'done', summary: [{ type: 'text', text: 's' }, null], error: null }),
    { type: 'compaction', compactionId: 'c', status: 'done', summary: [{ type: 'text', text: 's' }], error: '', native: 'compaction_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'compaction_update', error: 'disk' }), { type: 'compaction', compactionId: '', status: '', summary: null, error: 'disk', native: 'compaction_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'compaction_summary_chunk', content: { type: 'text', text: 's' } }),
    { type: 'compaction_chunk', compactionId: '', content: { type: 'text', text: 's' }, native: 'compaction_summary_chunk' });
  const child = mapSessionUpdate({ sessionUpdate: 'subagent', sessionId: 'child', title: 'T', description: null, state: { state: 'running', stopReason: null, error: { message: 'boom' } }, capabilities: { tools: true }, cwd: '/w',
    additionalDirectories: ['/x'], _meta: { claudeCode: { parentToolUseId: 'p' } } });
  assert.deepEqual(child, { type: 'subagent', sessionId: 'child', title: 'T', description: null, state: { state: 'running', stopReason: null, error: { message: 'boom' }, errorMessage: 'boom' },
    capabilities: { tools: true }, cwd: '/w', parentToolCallId: 'p', additionalDirectories: ['/x'], nativeMeta: { claudeCode: { parentToolUseId: 'p' } }, native: 'subagent' });
  const bare = mapSessionUpdate({ sessionUpdate: 'subagent_update', state: 'idle' });
  assert.equal(bare.type, 'subagent_update');
  assert.equal(bare.sessionId, null);
  assert.equal(bare.state, 'idle');
  assert.equal(bare.parentToolCallId, undefined);
  assert.equal(bare.nativeMeta, undefined);
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'state_update', state: 'idle' }), { type: 'state', state: 'idle', native: 'state_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'state_update', state: 'text' }), { type: 'state', state: 'text', native: 'state_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'state_update' }), { type: 'state', state: null, native: 'state_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'state_update', state: 'running', background: [{ type: 'terminal', terminalId: 't1', status: 'running' }, { type: 'tool_call', toolCallId: 'c1', title: 'Build' }] }),
    { type: 'state', state: 'running', background: [{ type: 'terminal', terminalId: 't1', status: 'running' }, { type: 'tool_call', toolCallId: 'c1', title: 'Build' }], native: 'state_update' });
  const base64 = Buffer.from('hello').toString('base64');
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'terminal_update', terminalId: 't', command: 'ls', cwd: null, output: { data: base64 }, exitStatus: { exitCode: '0', signal: null }, size: { cols: 80, rows: 24 } }),
    { type: 'terminal', terminalId: 't', command: 'ls', cwd: null, output: 'hello', outputBase64: base64, exitStatus: { exitCode: 0, signal: null }, size: { cols: 80, rows: 24 }, chunk: false, native: 'terminal_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'terminal_update' }),
    { type: 'terminal', terminalId: '', command: null, cwd: null, output: '', outputBase64: null, exitStatus: null, size: null, chunk: false, native: 'terminal_update' });
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'terminal_output_chunk', data: 5 }), { type: 'terminal', terminalId: '', output: '', outputBase64: null, exitStatus: null, chunk: true, native: 'terminal_output_chunk' });
  const message = mapSessionUpdate({ sessionUpdate: 'session_message', messageId: 'm', senderSessionId: 'a', recipientSessionId: 'b', senderMessageId: 'sm', recipientMessageId: 'rm', content: [{ type: 'text', text: 'to b' }] });
  assert.deepEqual(message, { type: 'session_message', messageId: 'm', senderSessionId: 'a', recipientSessionId: 'b', senderMessageId: 'sm', recipientMessageId: 'rm', sender: 'a', recipient: 'b',
    content: [{ type: 'text', text: 'to b' }], text: 'to b', chunk: false, native: 'session_message' });
  assert.equal(mapSessionUpdate({ sessionUpdate: 'session_message_chunk', content: { type: 'text', text: 'x' } }).chunk, true);
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [{ type: 'text', text: 'one' }] }, { prompt: { type: 'text', text: 'two' } }, null, 'bad'] }).suggestions,
    [{ text: 'one', content: [{ type: 'text', text: 'one' }] }, { text: 'two', content: [{ type: 'text', text: 'two' }] }, { text: '', content: [] }, { text: '', content: [] }]);
  assert.deepEqual(mapSessionUpdate({ sessionUpdate: 'future_update', a: 1 }), { type: 'update', sessionUpdate: 'future_update', update: { sessionUpdate: 'future_update', a: 1 }, native: 'future_update' });
  assert.equal(mapSessionUpdate({ sessionUpdate: 'future_update', big: 'x'.repeat(12001) }).update.truncated, true);
  assert.equal(mapSessionUpdate({ sessionUpdate: 'x', _meta: { z: 1 } }).nativeMeta.z, 1);
  assert.equal(mapSessionUpdate({ sessionUpdate: 'plan', parentToolCallId: 'p1' }).parentToolCallId, 'p1');
  assert.equal(mapSessionUpdate({ sessionUpdate: 'plan', _meta: { parentToolUseId: 'p2' } }).parentToolCallId, 'p2');
  // A sub-session update keeps its own sessionId; the outer context only fills an absent one.
  assert.equal(mapSessionUpdate({ sessionUpdate: 'subagent', sessionId: 'child' }, { sessionId: 'root' }).sessionId, 'child');
  assert.equal(mapSessionUpdate({ sessionUpdate: 'subagent', sessionId: '' }, { sessionId: 'root' }).sessionId, 'root');
  assert.deepEqual(mapAvailableCommands('nope'), []);
});

test('mapPermissionRequest keeps option kinds and the request identity', () => {
  const event = mapPermissionRequest({ options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, null], toolCall: { toolCallId: 'c' }, _meta: { m: 1 } }, 7);
  assert.deepEqual(event, { type: 'permission', requestId: '7', tool: { toolCallId: 'c' }, options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, { optionId: '', name: '', kind: '' }], native: 'session/request_permission', nativeMeta: { m: 1 } });
  assert.equal(mapPermissionRequest(null, null).requestId, '');
  assert.equal(mapPermissionRequest({}, 'r').nativeMeta, undefined);
});

/* ------------------------------------------------------------------ *
 * lib/acp-requests.js
 * ------------------------------------------------------------------ */

test('PermissionBroker suspends until an advertised option, a cancel or a timeout', async () => {
  const broker = new PermissionBroker({ timeoutMs: 40 });
  const first = broker.enqueue({ sessionId: 's', options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, null, {}] }, 'req-1');
  assert.equal(first.id, 'req-1');
  assert.deepEqual(broker.get('req-1').options, [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, { optionId: '', name: '', kind: '' }, { optionId: '', name: '', kind: '' }]);
  const listed = broker.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].requestId, 'req-1');
  assert.equal(listed[0].sessionId, 's');
  assert.equal(listed[0].tool.toolCallId, '');
  const generated = broker.enqueue({}, undefined), blank = broker.enqueue({}, '');
  assert.equal(generated.id, 'perm1');
  assert.equal(blank.id, 'perm2');
  assert.equal(broker.respond('req-1', null), false, 'an answer needs an option');
  assert.equal(broker.respond('req-1', 'not-advertised'), false, 'only advertised options are accepted');
  assert.equal(broker.respond('missing', 'a'), false);
  assert.equal(broker.get('missing'), null);
  assert.equal(broker.respond('req-1', 'a'), true);
  assert.deepEqual(await first.promise, { outcome: { outcome: 'selected', optionId: 'a' } });
  assert.equal(broker.respond('req-1', 'a'), false, 'a settled request cannot be answered twice');
  assert.equal(broker.cancel('missing'), false);
  assert.equal(broker.cancel('perm1'), true);
  assert.deepEqual(await generated.promise, { outcome: { outcome: 'cancelled' } });
  assert.deepEqual(await blank.promise, { outcome: { outcome: 'cancelled' } }, 'an unanswered request is cancelled when it times out');
  assert.equal(broker.get('perm2'), null);
  assert.equal(broker.respond('perm2', 'a'), false);
  // A request answered before its timer keeps its answer: the timer finds nothing pending.
  const early = broker.enqueue({ options: [{ optionId: 'x', kind: 'allow_once' }] }, 'early');
  broker.respond('early', 'x');
  await delay(60);
  assert.deepEqual(await early.promise, { outcome: { outcome: 'selected', optionId: 'x' } });
  const d = broker.enqueue({}, 'd'), e = broker.enqueue({}, 'e');
  assert.equal(broker.cancelAll(), 2);
  assert.deepEqual([await d.promise, await e.promise], [cancelledOutcome(), cancelledOutcome()]);
  assert.equal(broker.pending.size, 0);
  assert.equal(broker.cancelAll(), 0);
  assert.equal(new PermissionBroker({ timeoutMs: 'x' }).timeoutMs, 0);
});

test('auto permission only picks explicit allow options', () => {
  const once = { kind: 'allow_once', optionId: 'once' }, always = { kind: 'allow_always', optionId: 'always' };
  assert.equal(pickAutoPermissionOption([always, once]), once, 'allow_once is preferred over a standing grant');
  assert.equal(pickAutoPermissionOption([{ kind: 'reject' }, always]), always);
  assert.equal(pickAutoPermissionOption([{ kind: 'reject' }]), null);
  assert.equal(pickAutoPermissionOption('nope'), null);
  assert.deepEqual(selectedOutcome('x'), { outcome: { outcome: 'selected', optionId: 'x' } });
  assert.deepEqual(cancelledOutcome(), { outcome: { outcome: 'cancelled' } });
});

test('elicitationSchemaSupport declines every shape outside the conservative form subset', () => {
  const unsupported = elicitationSchemaSupport;
  assert.equal(unsupported(null), 'Schema must be an object');
  assert.equal(unsupported([]), 'Schema must be an object');
  assert.equal(unsupported('x'), 'Schema must be an object');
  assert.equal(unsupported({ type: 'object', description: 'x'.repeat(65536) }), 'Schema exceeds size limit');
  assert.equal(unsupported({ type: 'object', patternProperties: {} }), 'Unsupported object schema');
  assert.equal(unsupported({ type: 'string' }), 'Unsupported object schema');
  assert.equal(unsupported({ type: 'object', properties: [] }), 'Unsupported properties');
  assert.equal(unsupported({ type: 'object', properties: 'x' }), 'Unsupported properties');
  assert.equal(unsupported({ type: 'object', properties: Object.fromEntries(Array.from({ length: 101 }, (_, i) => ['p' + i, { type: 'string' }])) }), 'Unsupported properties');
  assert.equal(unsupported({ type: 'object', required: 'name', properties: { name: { type: 'string' } } }), 'Invalid required fields');
  assert.equal(unsupported({ type: 'object', required: [1], properties: { name: { type: 'string' } } }), 'Invalid required fields');
  assert.equal(unsupported({ type: 'object', required: ['other'], properties: { name: { type: 'string' } } }), 'Invalid required fields');
  assert.equal(unsupported({ type: 'object', properties: { constructor: { type: 'string' } } }), 'Unsafe property name');
  assert.equal(unsupported({ type: 'object', properties: { prototype: { type: 'string' } } }), 'Unsafe property name');
  assert.equal(unsupported(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}')), 'Unsafe property name');
  assert.equal(unsupported({ type: 'object', properties: { when: {} } }), 'Unsupported property type: when');
  assert.equal(unsupported({ type: 'object', properties: { when: { type: 'object' } } }), 'Unsupported property type: when');
  assert.equal(unsupported({ type: 'object', properties: { when: null } }), 'Unsupported property type: when');
  assert.equal(unsupported({ type: 'object', properties: { n: { type: 'number', pattern: 'x' } } }), 'Unsupported schema keyword: n');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', items: [] } } }), 'Unsupported schema keyword: s');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', minimum: 1 } } }), 'Unsupported schema keyword: s');
  assert.equal(unsupported({ type: 'object', properties: { i: { type: 'integer', enum: ['a'] } } }), 'Unsupported schema keyword: i');
  assert.equal(unsupported({ type: 'object', properties: { b: { type: 'boolean', default: true } } }), null);
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', enum: ['a'], oneOf: [{ const: 'a' }] } } }), 'Ambiguous string choices');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', enum: 'a' } } }), 'Invalid enum');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', enum: [1] } } }), 'Invalid enum');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', oneOf: 'a' } } }), 'Unsupported oneOf');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', oneOf: [null] } } }), 'Unsupported oneOf');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', oneOf: [{ const: 1 }] } } }), 'Unsupported oneOf');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', oneOf: [{ const: 'a', pattern: 'x' }] } } }), 'Unsupported oneOf');
  assert.equal(unsupported({ type: 'object', properties: { n: { type: 'number', minimum: 'low' } } }), 'Invalid constraint');
  assert.equal(unsupported({ type: 'object', properties: { n: { type: 'number', minimum: -1 } } }), null);
  assert.equal(unsupported({ type: 'object', properties: { n: { type: 'integer', maximum: 1.5 } } }), null, 'a fractional bound on an integer field only narrows the accepted integers');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', minLength: -1 } } }), 'Invalid constraint');
  assert.equal(unsupported({ type: 'object', properties: { s: { type: 'string', minLength: 1.5 } } }), 'Invalid constraint');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array' } } }), 'Unsupported array items');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { type: 'string', pattern: 'x' } } } }), 'Unsupported array items');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { type: 'number' } } } }), 'Only string arrays are supported');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { type: 'string', enum: ['a'], anyOf: [{ const: 'a' }] } } } }), 'Ambiguous array choices');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { anyOf: 'x' } } } }), 'Invalid array choices');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { type: 'string' } } } }), 'Array must declare string choices');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { anyOf: [null] } } } }), 'Array must declare string choices');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { anyOf: [{}, { const: 'b' }] } } } }), 'Array must declare string choices');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { anyOf: [{ const: 'a', other: 1 }, { const: 'b' }] } } } }), 'Unsupported array choice');
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { anyOf: [{ const: 'a', title: 't', description: 'd', _meta: {} }] } } } }), null);
  assert.equal(unsupported({ type: 'object', properties: { a: { type: 'array', items: { anyOf: [{ const: 'a', pattern: 'x' }] } } } }), 'Unsupported array choice');
  assert.equal(unsupported({ type: 'object', title: 'Form', description: 'd', additionalProperties: false, required: ['a'],
    properties: { a: { type: 'array', minItems: 1, maxItems: 2, items: { enum: ['x', 'y'] } }, n: { type: 'integer', minimum: 1, maximum: 3, title: 'N' },
      s: { type: 'string', minLength: 1, maxLength: 3, default: 'x' }, b: { type: 'boolean' } }, _meta: {} }), null);
});

test('validateElicitationContent rejects answers that do not satisfy the form', () => {
  const schema = { type: 'object', required: ['s', 'n'], properties: {
    s: { type: 'string', minLength: 2, maxLength: 3 }, n: { type: 'integer', minimum: 1, maximum: 3 },
    b: { type: 'boolean' }, f: { type: 'number', minimum: 0 }, pick: { type: 'string', enum: ['a', 'b'] }, one: { type: 'string', oneOf: [{ const: 'x' }, { const: 'y' }] },
    many: { type: 'array', minItems: 1, maxItems: 2, items: { enum: ['p', 'q', 'r'] } } } };
  const invalid = message => error => error.code === 'invalid_elicitation_content' && error.message === message;
  assert.throws(() => validateElicitationContent({ type: 'string' }, {}), { code: 'elicitation_schema_unsupported' });
  assert.throws(() => validateElicitationContent(null, {}), { code: 'elicitation_schema_unsupported' });
  assert.throws(() => validateElicitationContent(schema, null), invalid('Form content must be an object'));
  assert.throws(() => validateElicitationContent(schema, []), invalid('Form content must be an object'));
  assert.throws(() => validateElicitationContent(schema, 'x'), invalid('Form content must be an object'));
  assert.throws(() => validateElicitationContent(schema, { s: 'x'.repeat(65536) }), invalid('Form content too large'));
  assert.throws(() => validateElicitationContent(schema, { n: 1 }), invalid('Missing required field: s'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, extra: 1 }), invalid('Unknown field: extra'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, many: 'p' }), invalid('Invalid multi-select: many'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, many: [1] }), invalid('Invalid multi-select: many'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, many: ['z'] }), invalid('Invalid multi-select: many'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, many: ['p', 'p'] }), invalid('Invalid multi-select: many'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, many: [] }), invalid('Selection count out of range: many'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, many: ['p', 'q', 'r'] }), invalid('Selection count out of range: many'));
  assert.throws(() => validateElicitationContent(schema, { s: 1, n: 1 }), invalid('Expected string: s'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, pick: 'c' }), invalid('Value is not an allowed choice: pick'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, one: 'z' }), invalid('Value is not an allowed choice: one'));
  assert.throws(() => validateElicitationContent(schema, { s: 'abcd', n: 1 }), invalid('String length out of range: s'));
  assert.throws(() => validateElicitationContent(schema, { s: 'a', n: 1 }), invalid('String length out of range: s'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, b: 'yes' }), invalid('Expected boolean: b'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 'x' }), invalid('Expected integer: n'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1.5 }), invalid('Expected integer: n'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 4 }), invalid('Number out of range: n'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, f: 'x' }), invalid('Expected number: f'));
  assert.throws(() => validateElicitationContent(schema, { s: 'ab', n: 1, f: -1 }), invalid('Number out of range: f'));
  const content = { s: 'ab', n: 2, b: false, f: 1.5, pick: 'b', one: 'y', many: ['p', 'r'] };
  assert.equal(validateElicitationContent(schema, content), content);
  assert.deepEqual(validateElicitationContent({ type: 'object', properties: { many: { type: 'array', items: { anyOf: [{ const: 'm' }] } } } }, { many: ['m'] }), { many: ['m'] });
  assert.deepEqual(validateElicitationContent({ type: 'object' }, {}), {});
  // Length counts code points, not UTF-16 units.
  assert.deepEqual(validateElicitationContent({ type: 'object', properties: { s: { type: 'string', maxLength: 2 } } }, { s: '😀😀' }), { s: '😀😀' });
});

/* ------------------------------------------------------------------ *
 * lib/native-content.js
 * ------------------------------------------------------------------ */

test('nativeContentConverter admits text, images and text resources through the attachment store', async () => {
  const admitted = [];
  const attachments = {
    admitEncodedFile: async descriptor => { admitted.push(descriptor); return { id: 'att-' + admitted.length, name: descriptor.name }; },
    admitPromptContent: async parts => ({ admitted: parts }),
  };
  const convert = nativeContentConverter(attachments);
  const result = await convert([
    { type: 'text', text: 'see attached' },
    { type: 'image', mimeType: 'image/png', data: 'AAAA', name: 'qr.png' },
    { type: 'image', mimeType: 'image/jpeg', data: 'BBB' },
    { type: 'resource', resource: { uri: 'file:///tmp/report%20final.txt', text: 'hello' } },
    { type: 'resource', resource: { uri: 'not a uri', text: 'x' } },
    { type: 'resource', resource: { uri: 'file:///dir/', text: 'y' } },
  ]);
  assert.deepEqual(result, { admitted: [
    { type: 'text', text: 'see attached' },
    { type: 'image', mediaType: 'image/png', data: 'AAAA', name: 'qr.png' },
    { type: 'image', mediaType: 'image/jpeg', data: 'BBB' },
    { type: 'file', attachment: { id: 'att-1', name: 'report final.txt' } },
    { type: 'file', attachment: { id: 'att-2', name: 'attachment.txt' } },
    { type: 'file', attachment: { id: 'att-3', name: 'attachment.txt' } },
  ] });
  assert.deepEqual(admitted.map(item => [item.name, Buffer.from(item.data, 'base64').toString()]), [['report final.txt', 'hello'], ['attachment.txt', 'x'], ['attachment.txt', 'y']]);
  await assert.rejects(convert([{ type: 'audio', data: 'AA' }]), code('native_content_unsupported'));
});

test('nativeContentConverter refuses binary content and refuses everything when no store exists', async () => {
  const textOnly = nativeContentConverter(null);
  assert.deepEqual(await textOnly([{ type: 'text', text: 'plain' }]), [{ type: 'text', text: 'plain' }], 'text needs no store and is returned unchanged');
  await assert.rejects(textOnly([{ type: 'image', mimeType: 'image/png', data: 'AA' }]), error => error.code === 'native_attachment_unavailable' && /image attachment store/.test(error.message));
  await assert.rejects(textOnly([{ type: 'resource', resource: { uri: 'file:///a', text: 'a' } }]), error => error.code === 'native_attachment_unavailable' && /file attachment store/.test(error.message));
  const withStore = nativeContentConverter({ admitEncodedFile: async () => ({}), admitPromptContent: async parts => parts });
  await assert.rejects(withStore([{ type: 'resource', resource: { uri: 'file:///a', blob: 'AA' } }]), code('native_content_unsupported'));
  await assert.rejects(withStore([{ type: 'resource' }]), code('native_content_unsupported'));
});

/* ------------------------------------------------------------------ *
 * lib/output-images.js
 * ------------------------------------------------------------------ */

const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const base = { id: 'acp-1', dshSessionId: 'dsh-1', turnId: 'turn-1', generation: 'gen-1', fromSeq: 1, throughSeq: 2, sourceSessionId: 'remote-1', href: '/tmp/qr.png' };
const textEvent = (seq, text, extra = {}) => ({ type: 'text', sessionId: 'remote-1', turnId: 'turn-1', seq, text, append: true, ...extra });
function imageFixture({ events = [textEvent(1, '![授权二维码](/tmp/qr.png)'), textEvent(2, ' done')], remote = { ok: true, data: PNG.toString('base64') }, record, result } = {}) {
  const sshCommands = [];
  const found = { state: { sessionId: 'remote-1' }, resolved: { workspace: { profileId: 'p1', remotePath: '/remote/repo' }, binding: { id: 'acp-1' }, canonicalRemotePath: '/remote/canonical' } };
  return {
    found,
    sshCommands,
    record: record || (async () => found),
    runtime: { events: async (_id, cursor) => ({ events: events.filter(event => event.seq > cursor.seq), hasMore: false }) },
    configuration: { profile: id => ({ id, host: 'example.invalid' }) },
    ssh: {
      run: async (_profile, command, options) => { sshCommands.push({ command, options }); return result ? result(command) : { stdout: JSON.stringify(remote) }; },
      // The image is read as raw bytes (lib/output-images.js): a JSON header line, the file, a digest line.
      open: async (_profile, command, options) => {
        sshCommands.push({ command, options });
        const frames = [];
        if (remote.ok === false) frames.push(Buffer.from(JSON.stringify({ ok: false, code: remote.code, error: remote.error }) + '\n'));
        else {
          const data = Buffer.from(remote.data || '', 'base64');
          frames.push(Buffer.from(JSON.stringify({ ok: true, size: data.length, version: 'v1' }) + '\n'), data,
            Buffer.from(JSON.stringify({ ok: true, version: 'v1', digest: 'sha256:' + createHash('sha256').update(data).digest('hex') }) + '\n'));
        }
        return { stdout: Readable.from(frames), cancel() {}, done: Promise.resolve({ ok: true }) };
      },
    },
  };
}

test('an assistant image reference is proven from the journal before the remote file is read', async () => {
  const f = imageFixture();
  const result = await createOutputImages(f).read(base);
  assert.deepEqual(result, { data: PNG, mimeType: 'image/png', name: 'qr.png' });
  assert.equal(f.sshCommands.length, 1);
  const command = f.sshCommands[0].command;
  assert.match(command, /python3 -c/);
  assert.match(command, /'read' '\/tmp\/qr\.png' '52428800' '-'$/);
  assert.match(command, /remote_python_missing/);
  assert.equal(f.sshCommands[0].options.idleMs, 30000, 'a raw read is bounded by idle time, not by an aggregated byte budget');
});

test('output image requests are validated and must match the source Session, its journal and a unique reference', async () => {
  const images = createOutputImages(imageFixture());
  for (const patch of [{ id: '' }, { dshSessionId: 1 }, { turnId: 'x'.repeat(1025) }, { generation: null }, { fromSeq: 0 }, { fromSeq: 5 }, { throughSeq: 8192 + 1 }, { sourceSessionId: '' }, { href: 'a\nb' }]) {
    await assert.rejects(images.read({ ...base, ...patch }), code('invalid_image_request'));
  }
  await assert.rejects(images.read(null), code('invalid_image_request'));
  await assert.rejects(createOutputImages(imageFixture({ record: async () => ({ state: { sessionId: 'other' } }) })).read(base), code('source_session_mismatch'));
  await assert.rejects(createOutputImages(imageFixture({ record: async () => null })).read(base), code('source_session_mismatch'));
  const reset = imageFixture(); reset.runtime.events = async () => ({ reset: true });
  await assert.rejects(createOutputImages(reset).read(base), code('generation_mismatch'));
  await assert.rejects(createOutputImages(imageFixture({ events: [textEvent(1, 'a')] })).read(base), code('event_gap'));
  await assert.rejects(createOutputImages(imageFixture({ events: [textEvent(1, 'a'), textEvent(3, 'b')] })).read(base), code('event_gap'), 'a missing sequence inside the range is a gap');
  await assert.rejects(createOutputImages(imageFixture({ events: [{ type: 'tool_call', seq: 1 }, textEvent(2, 'b')] })).read(base), code('event_gap'), 'every sequence in the range must be assistant text');
  await assert.rejects(createOutputImages(imageFixture({ events: [textEvent(1, '![x](/tmp/other.png)'), textEvent(2, 'b')] })).read(base), code('image_reference_mismatch'));
  await assert.rejects(createOutputImages(imageFixture({ events: [textEvent(1, '![x](/tmp/qr.png)'), textEvent(2, '![y](/tmp/qr.png)')] })).read(base), code('image_reference_mismatch'));
});

test('the remote path follows the reference form and the captured remote root', async () => {
  for (const [href, expected] of [['https://evil.invalid/x.png', 'invalid_image_href'], ['/a/../etc/passwd.png', 'invalid_image_href'], ['-rf.png', 'invalid_image_href'], ['~user/x.png', 'invalid_image_href']]) {
    await assert.rejects(createOutputImages(imageFixture({ events: [textEvent(1, `![x](${href})`), textEvent(2, '')] })).read({ ...base, href }), code(expected));
  }
  const read = async (href, resolved) => {
    const f = imageFixture({ events: [textEvent(1, `![x](<${href}>)`), textEvent(2, '')] });
    if (resolved) f.found.resolved = resolved;
    await createOutputImages(f).read({ ...base, href });
    return f.sshCommands[0].command.match(/'read' '(.*)' '52428800' '-'$/)[1];
  };
  assert.equal(await read('~/Pictures/a.png'), '~/Pictures/a.png');
  assert.equal(await read('docs/a.png'), '/remote/canonical/docs/a.png');
  assert.equal(await read('docs/a.png', { workspace: { remotePath: '/remote/repo' }, binding: { id: 'acp-1' } }), '/remote/repo/docs/a.png');
  await assert.rejects(read('docs/a.png', { workspace: {}, binding: { id: 'acp-1' } }), code('invalid_image_href'));
  await assert.rejects(read('docs/a.png', { workspace: { remotePath: '/x\n' }, binding: { id: 'acp-1' } }), code('invalid_image_href'));
  // An unterminated angle bracket is not a destination, and an escaped marker is not a reference.
  const broken = imageFixture({ events: [textEvent(1, '![x](</tmp/qr.png)'), textEvent(2, '')] });
  await assert.rejects(createOutputImages(broken).read(base), code('image_reference_mismatch'));
  const escaped = imageFixture({ events: [textEvent(1, '\\![x](/tmp/qr.png)', { append: false }), textEvent(2, '')] });
  await assert.rejects(createOutputImages(escaped).read(base), code('image_reference_mismatch'));
});

test('the requested journal window is read backwards in tail pages until it is complete', async () => {
  // Each page ends at the earliest event it returned; a short page therefore narrows `beforeSeq`
  // instead of advancing a forward cursor out of the window (the old loop's 25 s walk).
  const pages = [
    { events: [{ type: 'text', seq: 'x' }, null, textEvent(2, '')], hasMore: true, cursor: { generation: 'g', seq: 2 } },
    { events: [textEvent(1, '![x](/tmp/qr.png)'), textEvent(1, 'ignored duplicate'), { type: 'text', sessionId: 'remote-1', turnId: 'other', seq: 3, text: 'outside the range' }], hasMore: true, cursor: { seq: 1 } },
  ];
  const cursors = [], reads = [];
  const f = imageFixture();
  f.runtime.events = async (_id, cursor, opts) => { cursors.push(cursor); reads.push(opts); return pages.shift(); };
  assert.equal((await createOutputImages(f).read(base)).mimeType, 'image/png');
  assert.deepEqual(cursors, [{ generation: 'gen-1', seq: 0 }, { generation: 'gen-1', seq: 0 }]);
  assert.deepEqual(reads, [{ limit: 2, beforeSeq: 3 }, { limit: 2, beforeSeq: 2 }]);
  // A runtime that ignores `beforeSeq` and repeats an event after fromSeq makes no progress toward
  // the start of the window; the read stops and the missing sequence is reported as a gap.
  const stuck = imageFixture();
  stuck.runtime.events = async () => ({ events: [textEvent(2, '')], hasMore: true, cursor: { seq: 2 } });
  await assert.rejects(createOutputImages(stuck).read(base), code('event_gap'));
  // Only the last full message of a position counts (append:false replaces earlier chunks).
  const replaced = imageFixture({ events: [textEvent(1, '![x](/tmp/other.png)', { messageId: 'm1' }), textEvent(2, '![x](/tmp/qr.png)', { append: false, messageId: 'm2' })] });
  assert.equal((await createOutputImages(replaced).read(base)).name, 'qr.png');
});

test('remote read failures, oversized or unsupported bytes and a changed binding are reported by code', async () => {
  const read = (remote, events) => createOutputImages(imageFixture({ remote, events })).read(base);
  await assert.rejects(read({ ok: false, code: 'file_too_large', error: 'file_too_large' }), error => error.code === 'file_too_large' && error.message === 'file_too_large');
  await assert.rejects(read({ ok: true }), code('unsupported_image_type'), 'an answer with no bytes is no image');
  // A raw read whose first line is not a frame: the connection's own code names a failed command, the parse names what was wrong with the answer.
  const raw = (value, codeValue) => { const f = imageFixture(); f.ssh.open = async () => ({ stdout: Readable.from([Buffer.from(value)]), cancel() {}, done: Promise.resolve(codeValue ? { ok: false, code: codeValue } : { ok: true }) }); return createOutputImages(f).read(base); };
  await assert.rejects(raw('', 'ssh_failed'), error => error.code === 'ssh_failed' && error.message === 'Remote command did not return a valid bounded JSON result');
  await assert.rejects(raw('garbage'), error => error.code === 'remote_protocol_error' && /valid bounded JSON/.test(error.message));
  await assert.rejects(raw('garbage', 'ssh_exit'), error => error.code === 'ssh_exit' && /valid bounded JSON/.test(error.message));
  await assert.rejects(raw(JSON.stringify({ ok: 'yes' })), code('remote_protocol_error'));
  // The remote program refuses a file past the limit before its header; a header that claims more than the limit is a protocol fault.
  await assert.rejects(read({ ok: true, data: Buffer.alloc(OUTPUT_IMAGE_LIMIT + 1).toString('base64') }), code('remote_protocol_error'));
  await assert.rejects(read({ ok: false, code: 'file_too_large', error: 'The image is larger than 50 MiB' }), code('file_too_large'));
  await assert.rejects(read({ ok: true, data: Buffer.from('not an image').toString('base64') }), code('unsupported_image_type'));
  assert.equal((await read({ ok: true, data: Buffer.from('ffd8ffe00000', 'hex').toString('base64') })).mimeType, 'image/jpeg');
  assert.equal((await read({ ok: true, data: Buffer.from('GIF89a....', 'ascii').toString('base64') })).mimeType, 'image/gif');
  assert.equal((await read({ ok: true, data: Buffer.from('RIFF0000WEBP0000', 'ascii').toString('base64') })).mimeType, 'image/webp');
  await assert.rejects(read({ ok: true, data: Buffer.from('RIFF0000WAVE0000', 'ascii').toString('base64') }), code('unsupported_image_type'));
  // The source and its binding are re-checked after the remote read.
  const changed = imageFixture(); let reads = 0;
  changed.record = async () => (++reads === 1 ? changed.found : { ...changed.found, state: { sessionId: 'remote-2' } });
  await assert.rejects(createOutputImages(changed).read(base), code('source_session_mismatch'));
  const rebound = imageFixture(); reads = 0;
  rebound.record = async () => (++reads === 1 ? rebound.found : { ...rebound.found, resolved: { ...rebound.found.resolved, binding: { id: 'acp-2' } } });
  await assert.rejects(createOutputImages(rebound).read(base), code('binding_mismatch'));
});

function mockResponse() {
  return { headersSent: false, status: 0, headers: null, frames: [], body: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; },
    write(line) { this.frames.push(line); return true; }, flushHeaders() { this.flushed = true; },
    end(value) { this.body = value; this.writableEnded = true; } };
}
const query = params => '/remote-ssh/v3/output-image?' + new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString();
const imageRequest = (method, params) => Object.assign(new EventEmitter(), { method, url: query(params) });
const outputParams = { id: 'a', dshSessionId: 'd', turnId: 't', generation: 'g', fromSeq: '01', throughSeq: '2', sourceSessionId: 's', href: '/tmp/qr.png' };

test('outputImageHandler serves proven bytes with restrictive headers and reports every refusal as JSON', async () => {
  const requests = [];
  const handler = outputImageHandler({ authorize: (_req, method, args) => { requests.push([method, args]); return () => true; },
    images: { read: async (args, signal) => { requests.push({ args, aborted: signal.aborted }); return { data: PNG, mimeType: 'image/png', name: 'q r.png' }; } } });
  const req = imageRequest('GET', outputParams);
  const res = mockResponse();
  await handler(req, res);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'image/png');
  assert.equal(res.headers['content-length'], PNG.length);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.equal(res.headers['content-disposition'], "inline; filename*=UTF-8''q%20r.png");
  assert.deepEqual(res.body, PNG);
  assert.deepEqual(requests, [['outputImage', { id: 'a', dshSessionId: 'd', turnId: 't', generation: 'g', fromSeq: NaN, throughSeq: 2, sourceSessionId: 's', href: '/tmp/qr.png' }],
    { args: { id: 'a', dshSessionId: 'd', turnId: 't', generation: 'g', fromSeq: NaN, throughSeq: 2, sourceSessionId: 's', href: '/tmp/qr.png' }, aborted: false }]);
  assert.equal(req.listenerCount('aborted'), 0, 'the abort listener is removed after the response');
  // A client disconnect aborts the remote read.
  const slow = mockResponse();
  const hanging = outputImageHandler({ authorize: () => () => true, images: { read: (_args, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('remote detail'), { code: 'upload_cancelled' })))) } });
  const disconnected = imageRequest('GET', { ...outputParams, fromSeq: '1' });
  const pending = hanging(disconnected, slow);
  disconnected.emit('aborted');
  await pending;
  assert.equal(slow.status, 404);
  assert.deepEqual(JSON.parse(slow.body), { ok: false, error: { code: 'upload_cancelled', message: 'Output image is unavailable' } });
  assert.equal(disconnected.listenerCount('aborted'), 0);
});

test('outputImageHandler refuses other methods, revoked access and failed reads', async () => {
  const handler = outputImageHandler({ authorize: () => () => false, images: { read: async () => ({ data: PNG, mimeType: 'image/png', name: 'x.png' }) } });
  const res = mockResponse();
  await handler(imageRequest('POST', {}), res);
  assert.equal(res.status, 405);
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: { code: 'method_not_allowed', message: 'Output image is unavailable' } });
  const revoked = mockResponse();
  await handler(imageRequest('GET', { fromSeq: '1', throughSeq: '2' }), revoked);
  assert.equal(revoked.status, 403);
  assert.equal(JSON.parse(revoked.body).error.code, 'remote_access_denied');
  const failed = outputImageHandler({ authorize: () => () => true, images: { read: async () => { throw Object.assign(new Error('secret detail'), { code: 'event_gap' }); } } });
  const notFound = mockResponse();
  await failed(imageRequest('GET', {}), notFound);
  assert.equal(notFound.status, 404);
  assert.deepEqual(JSON.parse(notFound.body), { ok: false, error: { code: 'event_gap', message: 'Output image is unavailable' } }, 'the remote detail never reaches the browser');
  const plain = outputImageHandler({ authorize: () => () => true, images: { read: async () => { throw new Error('plain'); } } });
  const uncoded = mockResponse();
  await plain(imageRequest('GET', {}), uncoded);
  assert.equal(JSON.parse(uncoded.body).error.code, 'output_image_unavailable');
});

const toolArgs = { id: 'acp-1', dshSessionId: 'dsh-1', generation: 'gen-1', seq: 4, toolCallId: 'call-1', sourceSessionId: 'remote-1', href: '/remote/a.png' };
const readCall = { type: 'tool_call', seq: 4, generation: 'gen-1', sessionId: 'remote-1', toolCallId: 'call-1', kind: 'read', locations: [{ path: '/remote/b.png' }, { path: '/remote/a.png' }] };
const updateCall = (seq, patch = {}) => ({ type: 'tool_call_update', seq, generation: 'gen-1', sessionId: 'remote-1', toolCallId: 'call-1', ...patch });

test('proveToolRead accepts exactly the recorded read tool call that lists the requested path', () => {
  assert.equal(proveToolRead([readCall, { type: 'text', seq: 4 }], toolArgs), '/remote/a.png');
  assert.throws(() => proveToolRead([], { ...toolArgs, seq: 9 }), code('event_gap'));
  assert.throws(() => proveToolRead([{ type: 'text', seq: 4 }], toolArgs), code('event_gap'));
  assert.throws(() => proveToolRead([readCall, readCall], toolArgs), code('event_gap'));
  assert.throws(() => proveToolRead([{ ...readCall, generation: 'other' }], toolArgs), code('generation_mismatch'));
  assert.throws(() => proveToolRead([{ ...readCall, sessionId: 'other' }], toolArgs), code('source_session_mismatch'));
  assert.throws(() => proveToolRead([{ ...readCall, toolCallId: 'other' }], toolArgs), code('tool_call_mismatch'));
  assert.throws(() => proveToolRead([{ ...readCall, kind: 'write' }], toolArgs), code('not_a_read'));
  assert.throws(() => proveToolRead([{ ...readCall, locations: undefined }], toolArgs), code('location_mismatch'));
  assert.throws(() => proveToolRead([{ ...readCall, locations: [{ path: '/remote/other.png' }, null] }], toolArgs), code('location_mismatch'));
  assert.throws(() => proveToolRead([{ ...readCall, locations: [{ path: '/remote/../a.png' }] }], { ...toolArgs, href: '/remote/../a.png' }), code('invalid_image_href'), 'a traversing path is refused even when the journal lists it');
});

test('createToolImages reads a file only after the journal proves the agent read it', async () => {
  const toolFixture = options => { const f = imageFixture(options); f.runtime.events = async () => ({ events: [readCall] }); return f; };
  const f = toolFixture();
  const images = createToolImages(f);
  assert.deepEqual(await images.read(toolArgs), { data: PNG, mimeType: 'image/png', name: 'a.png' });
  assert.match(f.sshCommands[0].command, /'read' '\/remote\/a\.png'/);
  for (const patch of [{ id: '' }, { dshSessionId: 1 }, { generation: false }, { seq: 0 }, { seq: 1.5 }, { toolCallId: 'x'.repeat(1025) }, { sourceSessionId: null }, { href: 'a\r.png' }]) {
    await assert.rejects(images.read({ ...toolArgs, ...patch }), code('invalid_image_request'));
  }
  await assert.rejects(images.read({ ...toolArgs, href: '/a.txt' }), code('unsupported_image_type'));
  await assert.rejects(images.read(null), code('invalid_image_request'));
  await assert.rejects(createToolImages(imageFixture({ record: async () => ({ state: { sessionId: 'other' } }) })).read(toolArgs), code('source_session_mismatch'));
  const reset = imageFixture(); reset.runtime.events = async () => ({ reset: true });
  await assert.rejects(createToolImages(reset).read(toolArgs), code('generation_mismatch'));
  await assert.rejects(createToolImages(imageFixture({ events: [] })).read({ ...toolArgs, seq: 5 }), code('event_gap'));
  await assert.rejects(createToolImages(toolFixture({ remote: { ok: false, code: 'not_regular_file', error: 'not_regular_file' } })).read(toolArgs), code('not_regular_file'));
  await assert.rejects(createToolImages(toolFixture({ remote: { ok: true } })).read(toolArgs), code('unsupported_image_type'), 'an answer with no bytes is no image');
  await assert.rejects(createToolImages(toolFixture({ remote: { ok: true, data: Buffer.alloc(OUTPUT_IMAGE_LIMIT + 1).toString('base64') } })).read(toolArgs), code('remote_protocol_error'), 'a header past the limit is a protocol fault; the remote program refuses such a file before its header');
  await assert.rejects(createToolImages(toolFixture({ remote: { ok: true, data: Buffer.from('text').toString('base64') } })).read(toolArgs), code('unsupported_image_type'));
  const changed = imageFixture(); changed.runtime.events = async () => ({ events: [readCall] }); let reads = 0;
  changed.record = async () => (++reads === 1 ? changed.found : { ...changed.found, state: { sessionId: 'remote-2' } });
  await assert.rejects(createToolImages(changed).read(toolArgs), error => error.code === 'source_session_mismatch' && /changed while reading/.test(error.message));
  const rebound = imageFixture(); rebound.runtime.events = async () => ({ events: [readCall] }); reads = 0;
  rebound.record = async () => (++reads === 1 ? rebound.found : { ...rebound.found, resolved: { ...rebound.found.resolved, binding: { id: 'acp-2' } } });
  await assert.rejects(createToolImages(rebound).read(toolArgs), code('binding_mismatch'));
});

test('createToolImages follows later tool_call_update pages for this call and ignores other calls', async () => {
  const opening = { ...readCall, locations: [], status: 'pending' };
  const pages = [
    { events: [opening], hasMore: true, cursor: { generation: 'gen-1', seq: 4 } },
    { events: [updateCall(5, { toolCallId: 'other', locations: [{ path: '/remote/a.png' }] }),
               updateCall(6, { sessionId: 'other', locations: [{ path: '/remote/a.png' }] }),
               updateCall(7, { generation: 'other', locations: [{ path: '/remote/a.png' }] })], hasMore: true, cursor: { generation: 'gen-1', seq: 7 } },
    { events: [updateCall(8, { toolCallId: 'other' }), updateCall(9, { locations: [{ path: '/remote/a.png' }] }), updateCall(10, { status: 'completed' })], hasMore: false, cursor: { generation: 'gen-1', seq: 10 } },
  ];
  const calls = [];
  const f = imageFixture();
  f.runtime.events = async (id, cursor, opts) => { calls.push([id, cursor, opts]); return pages.shift() || { events: [], hasMore: false }; };
  assert.deepEqual(await createToolImages(f).read(toolArgs), { data: PNG, mimeType: 'image/png', name: 'a.png' });
  assert.deepEqual(calls, [
    ['acp-1', { generation: 'gen-1', seq: 3 }, { limit: 1, beforeSeq: 5 }],
    ['acp-1', { generation: 'gen-1', seq: 4 }, { limit: 256, beforeSeq: 261 }],
    ['acp-1', { generation: 'gen-1', seq: 7 }, { limit: 256, beforeSeq: 264 }],
  ], 'the opening call, then bounded tail windows until the matching update lists the path');
  assert.match(f.sshCommands[0].command, /'read' '\/remote\/a\.png'/);
});

test('createToolImages stops the update scan at this call\'s end, a bound, or a page that cannot advance', async () => {
  let terminalCalls = 0;
  const terminal = imageFixture();
  terminal.runtime.events = async () => (++terminalCalls === 1
    ? { events: [{ ...readCall, locations: [], status: 'pending' }], hasMore: true, cursor: { generation: 'gen-1', seq: 4 } }
    : { events: [updateCall(5, { status: 'completed' })], hasMore: true, cursor: { generation: 'gen-1', seq: 5 } });
  await assert.rejects(createToolImages(terminal).read(toolArgs), code('location_mismatch'));
  assert.equal(terminalCalls, 2, 'no page is read after this call\'s terminal update');

  let resetCalls = 0;
  const reset = imageFixture();
  reset.runtime.events = async () => (++resetCalls === 1
    ? { events: [{ ...readCall, locations: [], status: 'pending' }], hasMore: true }
    : { reset: true });
  await assert.rejects(createToolImages(reset).read(toolArgs), code('generation_mismatch'));
  assert.equal(resetCalls, 2);

  let stuckCalls = 0;
  const stuck = imageFixture();
  stuck.runtime.events = async () => (++stuckCalls === 1
    ? { events: [{ ...readCall, locations: [], status: 'pending' }], hasMore: true, cursor: { generation: 'gen-1', seq: 4 } }
    : { events: [], hasMore: true, cursor: { generation: 'gen-1', seq: 4 } });
  await assert.rejects(createToolImages(stuck).read(toolArgs), code('location_mismatch'));
  assert.equal(stuckCalls, 2, 'a page whose cursor cannot advance ends the scan');

  let lostCalls = 0;
  const lost = imageFixture();
  lost.runtime.events = async () => (++lostCalls === 1
    ? { events: [{ ...readCall, locations: [], status: 'pending' }], hasMore: true }
    : { events: [], hasMore: true });
  await assert.rejects(createToolImages(lost).read(toolArgs), code('location_mismatch'));
  assert.equal(lostCalls, 2, 'a page with neither a sequence nor a cursor ends the scan');

  let boundedCalls = 0;
  const bounded = imageFixture();
  bounded.runtime.events = async (_id, cursor) => {
    boundedCalls++;
    if (cursor.seq === 3) return { events: [{ ...readCall, locations: [], status: 'pending' }], hasMore: true, cursor: { generation: 'gen-1', seq: 4 } };
    return { events: [updateCall(cursor.seq + 1, { toolCallId: 'other' })], hasMore: true, cursor: { generation: 'gen-1', seq: cursor.seq + 1 } };
  };
  await assert.rejects(createToolImages(bounded).read(toolArgs), code('location_mismatch'));
  assert.equal(boundedCalls, 17, 'the opening call and at most 16 update pages are read');
});

test('toolImageHandler shares the output image response contract', async () => {
  const seen = [];
  const handler = toolImageHandler({ authorize: (_req, method, args) => { seen.push([method, args]); return () => true; }, images: { read: async () => ({ data: PNG, mimeType: 'image/png', name: 'a.png' }) } });
  const res = mockResponse();
  const req = imageRequest('GET', { id: 'a', dshSessionId: 'd', generation: 'g', seq: '4', toolCallId: 'c', sourceSessionId: 's', href: '/a.png' });
  await handler(req, res);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'image/png');
  assert.equal(res.headers['content-length'], PNG.length);
  assert.equal(res.headers['content-disposition'], "inline; filename*=UTF-8''a.png");
  assert.deepEqual(res.body, PNG);
  assert.deepEqual(seen, [['toolImage', { id: 'a', dshSessionId: 'd', generation: 'g', seq: 4, toolCallId: 'c', sourceSessionId: 's', href: '/a.png' }]]);
  assert.equal(req.listenerCount('aborted'), 0);
  const images = { read: async () => ({ data: PNG, mimeType: 'image/png', name: 'a.png' }) };
  const denied = mockResponse();
  await toolImageHandler({ authorize: () => () => false, images })(imageRequest('GET', { seq: 'x' }), denied);
  assert.equal(denied.status, 403);
  assert.equal(JSON.parse(denied.body).error.code, 'remote_access_denied');
  const badMethod = mockResponse();
  await handler(imageRequest('DELETE', {}), badMethod);
  assert.equal(badMethod.status, 405);
  assert.equal(JSON.parse(badMethod.body).error.code, 'method_not_allowed');
  const failed = mockResponse();
  await toolImageHandler({ authorize: () => () => true, images: { read: async () => { throw Object.assign(new Error('x'), { code: 'location_mismatch' }); } } })(imageRequest('GET', {}), failed);
  assert.deepEqual(JSON.parse(failed.body), { ok: false, error: { code: 'location_mismatch', message: 'Tool image is unavailable' } });
});

/* ------------------------------------------------------------------ *
 * lib/rolling-ndjson.js
 * ------------------------------------------------------------------ */

const journalOf = (dir, options = {}) => new RollingNdjsonJournal({ path: join(dir, 'events.ndjson'), blockBytes: 64, ...options });
const lines = n => Array.from({ length: n }, (_, i) => JSON.stringify({ seq: i + 1, text: 'x'.repeat(20) }) + '\n').join('');
const roles = journal => journal.segments().map(segment => [segment.role, segment.compressed]);

test('a rolling journal seals oversized hot bytes into gzip blocks and replays them in order', t => {
  const dir = tempDir(t, 'rolling-ndjson-');
  // The production broker indexes each sealed block by the event sequence numbers it holds.
  const inspectBlock = raw => { const seqs = raw.toString().split('\n').filter(Boolean).map(line => JSON.parse(line).seq); return { firstSeq: seqs[0], lastSeq: seqs.at(-1), eventCount: seqs.length }; };
  const journal = journalOf(dir, { inspectBlock });
  assert.equal(journal.revision, 0);
  assert.equal(journal.activePath, journal.path);
  journal.append(lines(1));
  assert.deepEqual(roles(journal), [['hot', false]]);
  // The next append would exceed the block size, so the existing bytes are published first.
  journal.append(lines(3));
  assert.deepEqual(roles(journal), [['block', true], ['hot', false]]);
  const [block, hot] = journal.segments();
  assert.equal(block.file, 'block-000000000001.ndjson.gz');
  assert.deepEqual([block.firstSeq, block.lastSeq, block.eventCount], [1, 1, 1]);
  assert.equal(journal.readSegment(block).toString(), lines(1));
  assert.equal(journal.readSegment(hot).toString(), lines(3));
  assert.equal(journal.retainedBytes(), block.gzipBytes + Buffer.byteLength(lines(3)));
  const manifest = JSON.parse(readFileSync(journal.manifestPath, 'utf8'));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.nextBlock, 2);
  assert.equal(manifest.sealedBase, false);
  assert.deepEqual(manifest.blocks[0], { file: 'block-000000000001.ndjson.gz', rawBytes: Buffer.byteLength(lines(1)), gzipBytes: block.gzipBytes, firstSeq: 1, lastSeq: 1, eventCount: 1 });
  assert.deepEqual(roles(new RollingNdjsonJournal({ path: journal.path })), [['block', true], ['hot', false]], 'a new instance reads the published manifest');
  assert.equal(readdirSync(journal.directory).filter(name => name.startsWith('.')).length, 0, 'no temporary file is left behind');
  // An explicit seal publishes the hot bytes as they are.
  journal.seal();
  assert.deepEqual(roles(journal), [['block', true], ['block', true]]);
  assert.equal(journal.seal(), undefined, 'sealing an empty hot file is a no-op');
  assert.equal(statSync(journal.path).size, 0);
  assert.equal(JSON.parse(readFileSync(journal.manifestPath, 'utf8')).nextBlock, 3);
  assert.ok(journal.revision >= 6);
  const sealed = journal.segments();
  assert.deepEqual(sealed.map(segment => [segment.firstSeq, segment.lastSeq, segment.eventCount]), [[1, 1, 1], [1, 3, 3]]);
  assert.equal(journal.retainedBytes(), sealed.reduce((sum, segment) => sum + segment.gzipBytes, 0));
});

test('an oversized legacy base becomes immutable and new writes move to an independent hot tail', async t => {
  const dir = tempDir(t, 'rolling-legacy-');
  const path = join(dir, 'legacy.ndjson');
  writeFileSync(path, lines(5), { mode: 0o600 });
  const journal = new RollingNdjsonJournal({ path, blockBytes: 64, maxSealBytes: 160 });
  assert.equal(journal.activePath, journal.path);
  journal.append(lines(1));
  assert.equal(journal.activePath, journal.hotPath, 'the large base is never re-sealed on the first append');
  assert.deepEqual(roles(journal), [['base', false], ['hot', false]]);
  // The hot tail keeps rolling on its own.
  journal.append(lines(2));
  const segments = journal.segments();
  assert.deepEqual(roles(journal), [['base', false], ['block', true], ['hot', false]]);
  assert.equal(journal.readSegment(segments[1]).toString(), lines(1));
  assert.equal(journal.readSegment(segments[2]).toString(), lines(2));
  // Compaction replaces the raw base with record-aligned blocks while the tail stays as it is.
  const result = await journal.compactBase();
  assert.equal(result.compressed, 5);
  assert.equal(result.bytes, journal.segments().filter(segment => segment.role === 'base').reduce((sum, segment) => sum + segment.gzipBytes, 0));
  assert.deepEqual(roles(journal), [['base', true], ['base', true], ['base', true], ['base', true], ['base', true], ['block', true], ['hot', false]]);
  assert.equal(journal.segments().slice(0, 5).map(segment => journal.readSegment(segment).toString()).join(''), lines(5));
  assert.equal(statSync(path).size, 0);
  assert.equal(journal.retainedBytes(), result.bytes + journal.segments()[5].gzipBytes + Buffer.byteLength(lines(2)));
});

test('sealing beyond the budget refuses a hot block and moves an oversized base to legacy mode', t => {
  const dir = tempDir(t, 'rolling-budget-');
  const path = join(dir, 'journal.ndjson');
  writeFileSync(path, lines(5), { mode: 0o600 });
  const journal = new RollingNdjsonJournal({ path, blockBytes: 64, maxSealBytes: 160 });
  journal.seal();
  assert.equal(journal.activePath, journal.hotPath, 'an oversized base is set aside instead of sealed');
  writeFileSync(journal.hotPath, lines(5), { mode: 0o600 });
  assert.throws(() => journal.seal(), code('journal_block_too_large'));
  // A manifest that is not JSON, or not of this schema, is refused rather than guessed.
  writeFileSync(journal.manifestPath, '{not json', { mode: 0o600 });
  assert.throws(() => new RollingNdjsonJournal({ path }).segments(), error => error.code === 'journal_corrupt' && /unreadable/.test(error.message));
  const valid = { version: 1, blocks: [], baseBlocks: [], nextBlock: 1, nextBase: 1, legacyMode: false, sealedBase: false, sealedHot: false };
  const withManifest = (t, manifest) => {
    const fresh = journalOf(tempDir(t, 'rolling-manifest-'));
    mkdirSync(fresh.directory, { recursive: true, mode: 0o700 });
    writeFileSync(fresh.manifestPath, JSON.stringify(manifest), { mode: 0o600 });
    return fresh;
  };
  assert.throws(() => withManifest(t, { ...valid, version: 2 }).segments(), error => error.code === 'journal_corrupt' && /Unsupported or invalid/.test(error.message));
  assert.throws(() => withManifest(t, { ...valid, sealedHot: 'no' }).segments(), code('journal_corrupt'));
  assert.throws(() => withManifest(t, { ...valid, blocks: [{ file: '../escape.ndjson.gz', rawBytes: 1, gzipBytes: 1 }] }).segments(), error => error.code === 'journal_corrupt' && /block entry/.test(error.message));
  assert.throws(() => withManifest(t, { ...valid, blocks: [{ file: 'block-000000000001.ndjson.gz', rawBytes: -1, gzipBytes: 1 }] }).segments(), code('journal_corrupt'));
  assert.throws(() => withManifest(t, { ...valid, blocks: [{ file: 'block-000000000001.ndjson.gz', rawBytes: 1, gzipBytes: 0 }] }).segments(), code('journal_corrupt'));
  assert.throws(() => withManifest(t, { ...valid, baseBlocks: [{ file: 'base-000000000001.ndjson.gz', rawBytes: 1, gzipBytes: 1, eventCount: 'x' }] }).segments(), error => error.code === 'journal_corrupt' && /block index/.test(error.message));
  assert.throws(() => new RollingNdjsonJournal({ path: 'relative.ndjson' }), code('bad_path'));
  assert.throws(() => new RollingNdjsonJournal({ path: join(dir, 'x.ndjson'), blockBytes: 100, maxSealBytes: 10 }), code('bad_limits'));
  assert.equal(new RollingNdjsonJournal({ path: join(dir, 'x.ndjson') }).blockBytes, DEFAULT_ROLLING_BLOCK_BYTES);
  // A block whose bytes no longer match its index is not replayed.
  const tampered = journalOf(tempDir(t, 'rolling-tamper-'));
  tampered.append(lines(1)); tampered.append(lines(3)); tampered.seal();
  const manifest = JSON.parse(readFileSync(tampered.manifestPath, 'utf8'));
  manifest.blocks[0].rawBytes += 1;
  writeFileSync(tampered.manifestPath, JSON.stringify(manifest), { mode: 0o600 });
  const reread = new RollingNdjsonJournal({ path: tampered.path });
  assert.throws(() => reread.readSegment(reread.segments()[0]), error => error.code === 'journal_corrupt' && /differs from its index/.test(error.message));
});

test('a durable journal requires private regular files and recovers an interrupted seal', t => {
  const dir = tempDir(t, 'rolling-durable-');
  let syncs = 0;
  const journal = journalOf(dir, { durable: true, syncFile: () => { syncs++; } });
  journal.append(lines(2));
  assert.ok(syncs > 0);
  chmodSync(journal.path, 0o644);
  assert.throws(() => journal.seal(), code('unsafe_file'));
  chmodSync(journal.path, 0o600);
  journal.seal();
  assert.deepEqual(roles(journal), [['block', true]]);
  // A seal interrupted after publication leaves sealedBase set; the next load truncates the stale hot bytes.
  const manifest = JSON.parse(readFileSync(journal.manifestPath, 'utf8'));
  writeFileSync(journal.path, 'stale', { mode: 0o600 });
  writeFileSync(journal.manifestPath, JSON.stringify({ ...manifest, sealedBase: true }), { mode: 0o600 });
  const resumed = journalOf(dir, { durable: true });
  assert.equal(resumed.activePath, resumed.path);
  assert.equal(statSync(resumed.path).size, 0);
  assert.equal(JSON.parse(readFileSync(resumed.manifestPath, 'utf8')).sealedBase, false);
  writeFileSync(resumed.hotPath, 'stale hot', { mode: 0o600 });
  writeFileSync(resumed.manifestPath, JSON.stringify({ ...manifest, legacyMode: true, sealedHot: true }), { mode: 0o600 });
  const resumedHot = journalOf(dir, { durable: true });
  assert.equal(resumedHot.activePath, resumedHot.hotPath);
  assert.equal(statSync(resumedHot.hotPath).size, 0);
  assert.equal(JSON.parse(readFileSync(resumedHot.manifestPath, 'utf8')).sealedHot, false);
  // Hard links are neither read nor sealed by a durable journal.
  const linked = journalOf(tempDir(t, 'rolling-link-'));
  linked.append(lines(1));
  linkSync(linked.path, join(dirname(linked.path), 'alias'));
  assert.throws(() => new RollingNdjsonJournal({ path: linked.path, blockBytes: 64, durable: true }).seal(), code('unsafe_file'));
  // A symlink standing where the hot file should be is never truncated.
  const symlinked = journalOf(tempDir(t, 'rolling-symlink-'));
  mkdirSync(symlinked.directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(dirname(symlinked.path), 'target'), 'x', { mode: 0o600 });
  symlinkSync(join(dirname(symlinked.path), 'target'), symlinked.path);
  writeFileSync(symlinked.manifestPath, JSON.stringify({ version: 1, blocks: [], baseBlocks: [], nextBlock: 1, nextBase: 1, legacyMode: false, sealedBase: true, sealedHot: false }), { mode: 0o600 });
  assert.throws(() => symlinked.activePath, code('unsafe_file'));
  assert.equal(readFileSync(join(dirname(symlinked.path), 'target'), 'utf8'), 'x');
  // A segment path that is not a real directory is refused before anything is written into it.
  const linkedDir = journalOf(tempDir(t, 'rolling-dirlink-'));
  linkedDir.append(lines(1));
  rmSync(linkedDir.directory, { recursive: true, force: true });
  symlinkSync(dirname(linkedDir.directory), linkedDir.directory);
  assert.throws(() => linkedDir.seal(), code('unsafe_directory'));
  // Removal is idempotent for a missing journal and refuses anything it cannot unlink.
  const missing = journalOf(tempDir(t, 'rolling-missing-'));
  missing.remove();
  missing.remove();
  const asDirectory = new RollingNdjsonJournal({ path: join(tempDir(t, 'rolling-asdir-'), 'journal.ndjson') });
  mkdirSync(asDirectory.path);
  assert.throws(() => asDirectory.remove(), error => error.code !== 'ENOENT');
});

test('compaction publishes record-aligned base blocks, leaves small bases alone and is cancelled by removal', async t => {
  const record = i => JSON.stringify({ seq: i, text: 'r'.repeat(30) }) + '\n';
  const dir = tempDir(t, 'rolling-compact-');
  const path = join(dir, 'legacy.ndjson');
  writeFileSync(path, record(1) + record(2) + record(3) + record(4), { mode: 0o600 });
  const journal = new RollingNdjsonJournal({ path, blockBytes: 96, maxSealBytes: 96, gzipLevel: 1, inspectBlock: raw => ({ tagged: raw.length }) });
  const result = await journal.compactBase();
  assert.equal(result.compressed, 4);
  assert.equal(result.bytes, journal.segments().filter(segment => segment.role === 'base').reduce((sum, segment) => sum + segment.gzipBytes, 0));
  const segments = journal.segments();
  assert.deepEqual(segments.map(segment => [segment.role, segment.path.split('/').pop()]), [['base', 'base-000000000001.ndjson.gz'], ['base', 'base-000000000002.ndjson.gz'], ['base', 'base-000000000003.ndjson.gz'], ['base', 'base-000000000004.ndjson.gz']], 'the empty hot file is not a segment');
  assert.equal(segments.map(segment => journal.readSegment(segment).toString()).join(''), record(1) + record(2) + record(3) + record(4));
  assert.equal(segments[0].tagged, Buffer.byteLength(record(1)));
  assert.equal(statSync(path).size, 0, 'the legacy base is replaced only after every block was published');
  const manifest = JSON.parse(readFileSync(journal.manifestPath, 'utf8'));
  assert.equal(manifest.nextBase, 5);
  assert.equal(manifest.legacyMode, true);
  assert.equal(journal.activePath, journal.hotPath);
  // New writes continue in the hot tail; a second compaction has nothing left to do.
  journal.append(record(5));
  assert.deepEqual(await journal.compactBase(), { compressed: 0, bytes: 0 });
  const small = journalOf(tempDir(t, 'rolling-small-'));
  small.append(lines(1));
  assert.deepEqual(await small.compactBase(), { compressed: 0, bytes: 0 }, 'a base within the seal budget is left for ordinary rolling');
  const empty = journalOf(tempDir(t, 'rolling-empty-'));
  assert.deepEqual(await empty.compactBase(), { compressed: 0, bytes: 0 });
  // A long record within the limit is published as a block of its own.
  const long = join(dir, 'long.ndjson');
  writeFileSync(long, JSON.stringify({ text: 'b'.repeat(2000) }) + '\n' + '{"text":"after"}\n', { mode: 0o600 });
  const bounded = new RollingNdjsonJournal({ path: long, blockBytes: 64, maxSealBytes: 1024 });
  assert.equal((await bounded.compactBase()).compressed, 2);
  // Concurrent callers share one compaction.
  const shared = join(dir, 'shared.ndjson');
  writeFileSync(shared, record(1) + record(2), { mode: 0o600 });
  const sharedJournal = new RollingNdjsonJournal({ path: shared, blockBytes: 96, maxSealBytes: 96 });
  const [first, second] = await Promise.all([sharedJournal.compactBase(), sharedJournal.compactBase()]);
  assert.equal(first, second);
  assert.equal(first.compressed, 2);
});

test('compaction is cancelled by removal and refuses a legacy record above the 16 MiB reader limit', async t => {
  const record = i => JSON.stringify({ seq: i, text: 'r'.repeat(30) }) + '\n';
  // Removal while the base is still being read cancels the compaction and keeps nothing.
  const dir = tempDir(t, 'rolling-cancel-');
  const cancelling = new RollingNdjsonJournal({ path: join(dir, 'legacy.ndjson'), blockBytes: 96, maxSealBytes: 96 });
  writeFileSync(cancelling.path, record(1) + record(2) + record(3), { mode: 0o600 });
  const pending = cancelling.compactBase();
  await tick();
  cancelling.remove();
  assert.deepEqual(await pending, { compressed: 0, bytes: 0, cancelled: true });
  assert.equal(existsSync(cancelling.directory), false);
  const removed = journalOf(tempDir(t, 'rolling-removed-'));
  removed.remove();
  assert.deepEqual(await removed.compactBase(), { compressed: 0, bytes: 0, cancelled: true });
  assert.throws(() => removed.append(lines(1)), code('journal_removed'));
  assert.throws(() => removed.segments(), code('journal_removed'));
  removed._state = { blocks: [], baseBlocks: [] };
  assert.throws(() => removed._saveManifest(), code('journal_removed'));
  // A single record above the reader limit is refused rather than buffered or published.
  const huge = tempDir(t, 'rolling-huge-');
  const write = (name, chunks) => {
    const target = join(huge, name), fd = openSync(target, 'w', 0o600);
    for (const chunk of chunks) writeSync(fd, chunk);
    closeSync(fd);
    return target;
  };
  const limit = 16 * 1024 * 1024;
  const over = write('over.ndjson', ['{"text":"' + 'a'.repeat(limit) + '"}\n', '{"text":"tail"}\n']);
  const before = statSync(over).size;
  await assert.rejects(new RollingNdjsonJournal({ path: over, blockBytes: 1024 * 1024, maxSealBytes: 1024 * 1024 }).compactBase(), code('journal_record_too_large'));
  // With a block target above the limit, an unterminated tail record is refused after the chunk is buffered.
  const unterminated = write('unterminated.ndjson', ['b'.repeat(1024 * 1024) + '\n', 'a'.repeat(limit + 100)]);
  await assert.rejects(new RollingNdjsonJournal({ path: unterminated, blockBytes: 17 * 1024 * 1024, maxSealBytes: 17 * 1024 * 1024 }).compactBase(), code('journal_record_too_large'));
  assert.equal(statSync(over).size, before, 'the refused base is left exactly as it was');
  const refused = new RollingNdjsonJournal({ path: over });
  assert.equal(refused.activePath, refused.hotPath, 'the oversized base is set aside for a later compaction');
  assert.deepEqual(roles(refused), [['base', false]], 'and nothing was published');
});

/* ------------------------------------------------------------------ *
 * lib/acp-transport.js
 * ------------------------------------------------------------------ */

const profile = { id: 'p1', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };

test('patchClaudeSteeringSource applies an exact, idempotent priority patch to the pinned adapter layout', () => {
  const original = 'const a = 1;\nuserMessage.priority =\n  steeringPriority((session.openUserInputs?.size ?? 0) > 0, options.interrupt);\nconst capabilities = {\n  steering: {\n    supported: true,\n  },\n  plan: {}\n};\n';
  const patched = patchClaudeSteeringSource(original);
  assert.equal(patched.patched, true);
  assert.match(patched.source, /params\._meta\?\.steering\?\.priority === "now" \? "now"/);
  assert.match(patched.source, /"later" \? \(\(session\.openUserInputs\?\.size \?\? 0\) > 0 \? "later" : "next"\)/);
  assert.match(patched.source, /steering: \{ supported: true, priorities: \["now", "later"\] \} \/\* dsh-steering-priorities \*\//);
  assert.match(patched.source, /steeringPriority\(\(session\.openUserInputs\?\.size \?\? 0\) > 0, options\.interrupt\); \/\* dsh-steering-priorities \*\/\nconst capabilities/);
  assert.equal(patchClaudeSteeringSource(patched.source).source, patched.source, 'a second application changes nothing');
  assert.equal(patchClaudeSteeringSource('already marked /* dsh-steering-priorities */').patched, true);
  assert.throws(() => patchClaudeSteeringSource('userMessage.priority = steeringPriority((session.openUserInputs?.size ?? 0) > 0, options.interrupt);'), code('steering_patch_unavailable'));
  assert.throws(() => patchClaudeSteeringSource(''), code('steering_patch_unavailable'));
});

test('buildRemoteAcpLaunchSpec validates the profile and emits a quoted remote command that carries only the spec', () => {
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'claude', remotePath: "/repo/it's", remoteRuntimeDir: '/runtime', agentPath: '/bin/claude' });
  assert.equal(launch.command, 'ssh');
  assert.equal(launch.runtimeTransport, 'remote');
  assert.equal(launch.action, 'start');
  assert.deepEqual(launch.args.slice(0, -3), ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
    '-p', '22', '-o', 'GSSAPIAuthentication=yes', '-o', 'PreferredAuthentications=gssapi-with-mic']);
  assert.equal(launch.args.at(-2), 'alice@example.invalid');
  assert.equal(launch.args.at(-1), launch.remoteCommand);
  assert.match(launch.remoteCommand, /^exec \/bin\/bash -ic 'command -v node >\/dev\/null 2>&1 \|\| \{ printf/);
  assert.match(launch.remoteCommand, /exit 127; \}; exec 1>&3 3>&-; exec node -e /);
  assert.match(launch.remoteCommand, /' 3>&1 1>&2$/);
  assert.deepEqual(launch.payload, { action: 'start', agent: 'claude', remotePath: "/repo/it's", runtimeDir: '/runtime', agentPath: '/bin/claude', adapterPackage: '@agentclientprotocol/claude-agent-acp', adapterEntry: 'dist/index.js', envVar: 'CLAUDE_CODE_EXECUTABLE',
    packages: REMOTE_ACP_PACKAGES, installSpecs: { '@wujiaming88/pi-agent-acp': 'github:wujiaming88/pi-agent-acp#v0.6.0' } });
  assert.match(launch.bootstrapSource, /^const patchClaudeSteeringSource=\(function patchClaudeSteeringSource\(source\) \{/);
  assert.match(launch.bootstrapSource, /function remoteBootstrap\(patchClaudeSteeringSource\) \{[\s\S]*\}\)\(patchClaudeSteeringSource\)$/);
  const key = buildRemoteAcpLaunchSpec({ profile: { ...profile, authMethod: 'key', keyPath: "/keys/bob's", proxyJump: 'jump@bastion', port: 2222 }, agent: 'codex', sshPath: '/usr/local/bin/ssh', action: 'probe', remotePath: '~/work', remoteRuntimeDir: '~' });
  assert.equal(key.command, '/usr/local/bin/ssh');
  assert.equal(key.action, 'probe');
  assert.deepEqual(key.args.slice(11, -3), ['-J', 'jump@bastion', '-p', '2222', '-i', "/keys/bob's"]);
  assert.equal(key.payload.agentPath, '');
  assert.equal(key.payload.runtimeDir, '~');
  assert.equal(key.payload.adapterEntry, 'dist/index.js');
  // An agent whose executable speaks ACP installs nothing.
  const server = buildRemoteAcpLaunchSpec({ profile, agent: 'traecli', action: 'prepare', agentPath: 'traecli' });
  assert.deepEqual(server.payload.server, { command: 'traecli', args: ['acp', 'serve'], searchPaths: ['.local/bin'] });
  assert.deepEqual(server.payload.packages, {});
  assert.equal(server.payload.adapterPackage, undefined);
  const errors = [
    [{ agent: 'nope' }, 'unsupported_agent'], [{ profile: { ...profile, authMethod: 'password' } }, 'password_unsupported'], [{ profile: { ...profile, authMethod: 'otp' } }, 'bad_profile'],
    [{ profile: { ...profile, host: 'a\nb' } }, 'bad_profile'], [{ profile: { ...profile, host: '-oProxyCommand' } }, 'bad_profile'], [{ profile: { ...profile, user: '' } }, 'bad_profile'],
    [{ profile: { ...profile, port: 70000 } }, 'bad_profile'], [{ profile: { ...profile, port: 1.5 } }, 'bad_profile'], [{ action: 'destroy' }, 'bad_request'], [{ remotePath: 'relative' }, 'bad_remote_path'],
    [{ remoteRuntimeDir: 'relative' }, 'bad_remote_path'], [{ remotePath: '/a\nb' }, 'bad_remote_path'], [{ profile: null }, 'bad_profile'],
  ];
  for (const [patch, expected] of errors) assert.throws(() => buildRemoteAcpLaunchSpec({ profile, agent: 'claude', ...patch }), code(expected), JSON.stringify(patch));
  assert.equal(buildRemoteAcpLaunchSpec({ profile }).action, 'start');
  assert.equal(buildRemoteAcpLaunchSpec({ profile, agent: 'CLAUDE' }).payload.agent, 'claude');
  const hostMcp = buildRemoteAcpLaunchSpec({ profile, agent: 'claude', hostMcp: true });
  assert.equal(hostMcp.payload.hostMcp, true);
  assert.equal(buildRemoteAcpLaunchSpec({ profile, agent: 'claude' }).payload.hostMcp, undefined, 'durable mode never gets the Host Runtime watchdog');
  assert.match(hostMcp.bootstrapSource, /DSH_HOST_RUNTIME_WATCH/);
  assert.match(hostMcp.bootstrapSource, /process\.stdin\.on\("end", stop\)/);
  assert.match(hostMcp.bootstrapSource, /signalAll\("SIGKILL"\)/);
});

test('remoteAcpPreparationPlan describes what preparation does for adapter and server agents', () => {
  const plan = remoteAcpPreparationPlan({ profile, agent: 'claude' });
  assert.equal(plan.requiresConfirmation, true);
  assert.equal(plan.installScripts, false);
  assert.equal(plan.nodeRequirement, '>=22');
  assert.deepEqual(plan.packages, ['@agentclientprotocol/sdk@2.16.1', '@agentclientprotocol/claude-agent-acp@0.120.1', '@agentclientprotocol/codex-acp@2.18.0', '@wujiaming88/pi-agent-acp@github:wujiaming88/pi-agent-acp#v0.6.0']);
  assert.match(plan.description, /Install fixed ACP adapters in a private remote directory/);
  assert.equal(plan.action, 'prepare');
  const server = remoteAcpPreparationPlan({ profile, agent: 'traecli' });
  assert.deepEqual(server.packages, []);
  assert.match(server.description, /TRAE speaks ACP itself, so nothing is downloaded or installed/);
});

function remoteActionFixture({ stdout = '', stderr = '', code: exitCode = 0, error, hang = false } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.pid = undefined;
  child.killed = [];
  child.kill = signal => { child.killed.push(signal); };
  const spawned = [];
  const spawn = (command, args, options) => { spawned.push({ command, args, options }); if (!hang) setImmediate(finish); return child; };
  const finish = () => {
    if (error) { child.emit('error', error); return; }
    if (stdout) child.stdout.write(stdout);
    if (stderr) child.stderr.write(stderr);
    child.emit('close', exitCode);
  };
  void hang;
  return { spawn, child, spawned, finish };
}

test('probeRemoteAcp and prepareRemoteAcp report the remote runtime result or its coded failure', async () => {
  const ready = { type: 'ready', runtimeTransport: 'remote', cwd: '/remote/repo', versions: { '@agentclientprotocol/sdk': '2.16.1' }, steeringPriorities: ['now', 'later'] };
  const ok = remoteActionFixture({ stdout: 'bash chatter\n' + JSON.stringify({ ok: true, ...ready }) + '\n' });
  const probed = await probeRemoteAcp({ profile, agent: 'claude', spawn: ok.spawn });
  assert.deepEqual(probed, { ok: true, ...ready });
  assert.equal(ok.spawned[0].command, 'ssh');
  assert.deepEqual(ok.spawned[0].options, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: true });
  assert.equal(ok.spawned[0].args.at(-2), 'alice@example.invalid');
  assert.equal(ok.spawned[0].args.at(-1), buildRemoteAcpLaunchSpec({ profile, agent: 'claude', action: 'probe' }).remoteCommand);
  const failed = remoteActionFixture({ stdout: '', stderr: '[dsh-acp-runtime] {"type":"error","code":"remote_prepare_required","message":"prepare first","prepareRequired":true}\n', code: 127 });
  await assert.rejects(probeRemoteAcp({ profile, agent: 'claude', spawn: failed.spawn }), error => error.code === 'remote_prepare_required' && error.prepareRequired === true && error.message === 'prepare first');
  const crashed = remoteActionFixture({ stdout: '', stderr: 'fatal: unreachable\n', code: 255 });
  await assert.rejects(probeRemoteAcp({ profile, agent: 'claude', spawn: crashed.spawn }), error => error.code === 'remote_transport_error' && /exit 255/.test(error.message) && /unreachable/.test(error.message));
  const spawnError = remoteActionFixture({ error: new Error('ssh: command not found') });
  await assert.rejects(probeRemoteAcp({ profile, agent: 'claude', spawn: spawnError.spawn }), error => error.code === 'remote_transport_error' && /ssh: command not found/.test(error.message));
  const prepare = remoteActionFixture({ stdout: JSON.stringify({ ok: true, type: 'ready' }) + '\n' });
  assert.throws(() => prepareRemoteAcp({ profile, agent: 'claude', spawn: prepare.spawn }), { code: 'confirmation_required' });
  assert.equal(prepare.spawned.length, 0, 'nothing is started without confirmation');
  assert.deepEqual(await prepareRemoteAcp({ profile, agent: 'claude', spawn: prepare.spawn }, { confirmed: true }), { ok: true, type: 'ready' });
  assert.equal(prepare.spawned[0].args.at(-1), buildRemoteAcpLaunchSpec({ profile, agent: 'claude', action: 'prepare' }).remoteCommand);
  const outputError = remoteActionFixture({ stdout: JSON.stringify({ ok: false, error: { code: 'remote_x', message: 'explained', prepareRequired: true } }) + '\n', code: 2 });
  await assert.rejects(probeRemoteAcp({ profile, agent: 'claude', spawn: outputError.spawn }), error => error.code === 'remote_x' && error.prepareRequired === true);
});

test('remote actions are cancelled by an abort signal, a Kerberos failure or a timeout, each reclaiming the process group', async () => {
  const hanging = remoteActionFixture({ hang: true });
  const controller = new AbortController();
  const pending = probeRemoteAcp({ profile, agent: 'claude', spawn: hanging.spawn, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, code('remote_cancelled'));
  // The process group first, then the process itself: a group that cannot be signalled must not leave ssh alive.
  assert.deepEqual(hanging.child.killed, ['SIGKILL', 'SIGKILL']);
  const aborted = remoteActionFixture({ hang: true });
  await assert.rejects(probeRemoteAcp({ profile, agent: 'claude', spawn: aborted.spawn, signal: AbortSignal.abort() }), code('remote_cancelled'));
  assert.equal(aborted.spawned.length, 0, 'an already-aborted request never starts SSH');
  const slow = remoteActionFixture({ hang: true });
  await assert.rejects(probeRemoteAcp({ profile, agent: 'claude', spawn: slow.spawn, timeoutMs: 30 }), code('timeout'));
  assert.deepEqual(slow.child.killed, ['SIGKILL', 'SIGKILL']);
  let kerberos = 0;
  const kerberosFailure = remoteActionFixture({ hang: true });
  await assert.rejects(probeRemoteAcp({ profile, agent: 'claude', spawn: kerberosFailure.spawn, beforeSsh: async () => { kerberos++; throw Object.assign(new Error('no ticket'), { code: 'ssh_cancelled' }); } }), code('remote_cancelled'));
  assert.equal(kerberos, 1);
  assert.equal(kerberosFailure.spawned.length, 0, 'SSH is not started when the credential step is cancelled');
  const keyAuth = remoteActionFixture({ stdout: JSON.stringify({ ok: true }) + '\n' });
  assert.deepEqual(await probeRemoteAcp({ profile: { ...profile, authMethod: 'key' }, agent: 'claude', spawn: keyAuth.spawn, beforeSsh: async () => { throw new Error('not consulted for key auth'); } }), { ok: true });
  const recovered = remoteActionFixture({ stdout: JSON.stringify({ ok: true, recovered: true }) + '\n' });
  assert.deepEqual(await probeRemoteAcp({ profile, agent: 'claude', spawn: recovered.spawn, beforeSsh: async () => { throw Object.assign(new Error('renewed elsewhere'), { code: 'other' }); } }), { ok: true, recovered: true }, 'a Kerberos failure that was not a cancellation does not stop the probe');
});

test('supportsSessionAction and normalizeCapabilities read only advertised capabilities', () => {
  assert.equal(supportsSessionAction({ agentCapabilities: { sessionCapabilities: { fork: {} } } }, 'fork'), true);
  assert.equal(supportsSessionAction({ agentCapabilities: { sessionCapabilities: { fork: null } } }, 'fork'), false);
  assert.equal(supportsSessionAction({ agentCapabilities: { sessionCapabilities: { fork: [] } } }, 'fork'), false);
  assert.equal(supportsSessionAction(null, 'fork'), false);
  assert.deepEqual(normalizeCapabilities(null), { protocolVersion: null, agentCapabilities: {}, promptCapabilities: {}, authMethods: [], steering: { supported: false, protocol: null }, meta: {} });
  const caps = normalizeCapabilities({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } }, authMethods: 'x', _meta: { steering: { supported: true, priorities: ['later', 'now', 'later', 'other'] }, other: 1 } });
  assert.deepEqual(caps, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } }, promptCapabilities: { image: true }, authMethods: [],
    steering: { supported: true, protocol: '_session/steering', priorities: ['later', 'now'] }, meta: { steering: { supported: true, priorities: ['later', 'now', 'later', 'other'] }, other: 1 } });
  assert.deepEqual(normalizeCapabilities({ _meta: { steering: { supported: 'yes', priorities: 'x' } } }).steering, { supported: false, protocol: null });
  assert.deepEqual(normalizeCapabilities({ _meta: { steering: { supported: true } } }).steering, { supported: true, protocol: '_session/steering' });
  assert.deepEqual(normalizeCapabilities({ authMethods: ['a'] }).authMethods, ['a']);
});

/* The production remote bootstrap, compiled from its own source position so that
 * its lines are the file's lines. `process`, `child_process` and the adapter are
 * stand-ins; the filesystem is a temporary runtime root. */
const transportUrl = pathToFileURL(resolve(new URL('../lib/acp-transport.js', import.meta.url).pathname));
const transportSource = readFileSync(transportUrl, 'utf8');
const bootstrapStart = transportSource.indexOf('export function patchClaudeSteeringSource');
const bootstrapEnd = transportSource.indexOf('\n}\n', transportSource.indexOf('function remoteBootstrap(')) + 3;
assert.ok(bootstrapStart > 0 && bootstrapEnd > bootstrapStart);
const bootstrapProgram = ' '.repeat(bootstrapStart) + transportSource.slice(bootstrapStart, bootstrapEnd).replace('export function', '       function')
  + '\nremoteBootstrap(patchClaudeSteeringSource);';
const MARKER = '[dsh-acp-runtime] ';
const bootstrapSpec = (patch = {}) => ({ action: 'probe', agent: 'claude', remotePath: 'WORK', runtimeDir: 'ROOT', agentPath: '', adapterPackage: 'acp-test-adapter', adapterEntry: 'dist/index.js', envVar: 'CLAUDE_CODE_EXECUTABLE',
  packages: { '@agentclientprotocol/sdk': '2.16.1', 'acp-test-adapter': '0.120.1' }, installSpecs: {}, ...patch });
const piSpec = patch => bootstrapSpec({ agent: 'pi', adapterPackage: 'pi-test', adapterEntry: 'src/index.js', packages: { '@agentclientprotocol/sdk': '2.16.1', 'pi-test': '0.4.1' }, envVar: 'PI_ACP_PI_BIN', ...patch });
const piFiles = { 'runtime/node_modules/pi-test/package.json': JSON.stringify({ version: '0.4.1' }), 'runtime/node_modules/pi-test/src/index.js': '' };
const serverSpec = patch => bootstrapSpec({ agent: 'traecli', packages: {}, adapterPackage: undefined, adapterEntry: undefined, envVar: undefined, server: { command: 'traecli', args: ['acp', 'serve'], searchPaths: ['.local/bin'] }, ...patch });
const cliFile = { contents: '#!/bin/sh\nexit 0\n', mode: 0o755 };
const ADAPTER_LAYOUT = 'userMessage.priority =\n  steeringPriority((session.openUserInputs?.size ?? 0) > 0, options.interrupt);\nexport const x = { steering: {\n    supported: true,\n  } };\n';

async function runBootstrap(t, spec, { env, versions = { node: '22.1.0' }, childProcess = {}, files = {}, executables = [], pid = 4242, procFiles = null } = {}) {
  const dir = tempDir(t, 'acp-bootstrap-');
  const root = join(dir, 'runtime'), bin = join(dir, 'bin'), work = join(dir, 'work'), home = join(dir, 'home');
  for (const directory of [root, bin, work, home, join(root, 'node_modules', '@agentclientprotocol', 'sdk'), join(root, 'node_modules', 'acp-test-adapter', 'dist', 'v1')]) mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'node_modules', '@agentclientprotocol', 'sdk', 'package.json'), JSON.stringify({ version: '2.16.1' }));
  writeFileSync(join(root, 'node_modules', 'acp-test-adapter', 'package.json'), JSON.stringify({ version: '0.120.1' }));
  writeFileSync(join(root, 'node_modules', 'acp-test-adapter', 'dist', 'index.js'), 'globalThis.__bootstrapAdapterLoaded?.();\n');
  writeFileSync(join(root, 'node_modules', 'acp-test-adapter', 'dist', 'v1', 'acp-agent.js'), ADAPTER_LAYOUT, { mode: 0o644 });
  for (const [name, entry] of Object.entries(files)) {
    if (entry && entry.remove) { rmSync(join(dir, name), { force: true }); continue; }
    const { contents, mode = 0o600 } = typeof entry === 'string' ? { contents: entry } : entry;
    mkdirSync(dirname(join(dir, name)), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, name), contents, { mode });
  }
  for (const name of executables) writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const done = Promise.withResolvers();
  let settled = false;
  const settle = () => { if (!settled) { settled = true; setImmediate(done.resolve); } };
  const writes = { stdout: [], stderr: [], listeners: {} };
  const proc = new EventEmitter();
  Object.assign(proc, { versions, env: { PATH: bin, ...env }, pid, execPath: process.execPath, chdir() { writes.chdir = true; }, stdin: new PassThrough(),
    exit(code) { writes.exitCode = code; } });
  Object.defineProperty(proc, 'argv', { writable: true, value: [process.execPath, Buffer.from(JSON.stringify({ ...spec, agentPath: spec.agentPath === '/CLI' ? join(dir, 'CLI') : spec.agentPath, remotePath: spec.remotePath === 'WORK' ? work : spec.remotePath.startsWith('/') ? spec.remotePath : join(dir, spec.remotePath), runtimeDir: spec.runtimeDir.replace('ROOT', root) })).toString('base64')] });
  Object.defineProperty(proc, 'exitCode', { get: () => writes.exitCode, set: value => { writes.exitCode = value; settle(); } });
  proc.stdout = { write: line => { writes.stdout.push(String(line)); settle(); return true; } };
  proc.stderr = { write: line => { writes.stderr.push(String(line)); if (JSON.parse(String(line).slice(MARKER.length)).type === 'error') settle(); return true; } };
  proc.on = (event, listener) => { (writes.listeners[event] ||= []).push(listener); return proc; };
  const spawns = [];
  const child = Object.assign(new EventEmitter(), { killed: [], kill: signal => { child.killed.push(signal); return true; } });
  const sandboxFs = Object.create(nodeRequire('node:fs'));
  if (procFiles) {
    sandboxFs.readdirSync = path => path === '/proc' ? Object.keys(procFiles) : nodeRequire('node:fs').readdirSync(path);
    sandboxFs.readFileSync = (path, ...rest) => path.startsWith('/proc/') ? procFiles[path.slice(6, path.indexOf('/', 6))]?.[path.endsWith('/environ') ? 'environ' : 'stat'] : nodeRequire('node:fs').readFileSync(path, ...rest);
  }
  const sandboxRequire = name => name === 'node:fs' ? sandboxFs : name === 'node:child_process' ? {
    spawnSync: (command, args, options) => { spawns.push({ command, args, options }); return childProcess.spawnSync ? childProcess.spawnSync(command, args, options) : { status: 0 }; },
    spawn: (command, args, options) => { spawns.push({ command, args, options }); childProcess.onSpawn?.(child); settle(); return child; },
  } : name === 'node:os' ? { ...nodeRequire('node:os'), homedir: () => home } : nodeRequire(name);
  let adapterLoaded = false;
  globalThis.__bootstrapAdapterLoaded = () => { adapterLoaded = true; settle(); };
  globalThis.__bootstrapCli = join(dir, 'CLI');
  new Script(bootstrapProgram, { filename: transportUrl.href, importModuleDynamically: vmConstants.USE_MAIN_CONTEXT_DEFAULT_LOADER ?? vmConstants.USE_MAIN_THREAD_DEFAULT_LOADER })
    .runInNewContext({ Buffer, process: proc, require: sandboxRequire, setTimeout, clearTimeout, console });
  const timer = setTimeout(() => done.reject(new Error('bootstrap did not settle: ' + JSON.stringify(writes))), 5000);
  await done.promise;
  clearTimeout(timer);
  delete globalThis.__bootstrapAdapterLoaded;
  delete globalThis.__bootstrapCli;
  await tick();
  const messages = type => writes.stderr.map(line => JSON.parse(line.slice(MARKER.length))).filter(message => message.type === type);
  return { dir, root, bin, work, home, writes, spawns, child, proc, agentPath: join(dir, 'CLI'), adapterLoaded: () => adapterLoaded,
    report: () => messages('ready')[0] || JSON.parse(writes.stdout[0]), failure: () => messages('error').at(-1), warnings: () => messages('warning') };
}

test('remote bootstrap probes a prepared runtime and reports its versions', async t => {
  const f = await runBootstrap(t, bootstrapSpec({ agentPath: '/CLI' }), { files: { CLI: cliFile } });
  assert.deepEqual(f.writes.stderr, []);
  assert.deepEqual(JSON.parse(f.writes.stdout[0]), { ok: true, type: 'ready', runtimeTransport: 'remote', cwd: realpathSync(f.work), runtimeDir: f.root, nodeVersion: '22.1.0', versions: { '@agentclientprotocol/sdk': '2.16.1', 'acp-test-adapter': '0.120.1' },
    agent: 'claude', adapterEntry: join(f.root, 'node_modules', 'acp-test-adapter', 'dist', 'index.js'), steeringPriorities: ['now', 'later'] });
  assert.equal(f.writes.chdir, true, 'the adapter runs in the remote workspace');
  assert.equal(f.writes.exitCode, undefined);
  assert.equal(f.adapterLoaded(), false, 'a probe never starts the adapter');
  assert.equal(f.spawns.length, 0);
  assert.equal(f.writes.stdout.length, 1);
});

test('Host Runtime bootstrap keeps loopback off the proxy and stops its adapter when its channel closes', async t => {
  const f = await runBootstrap(t, bootstrapSpec({ agentPath: '/CLI', action: 'start', hostMcp: true }), { env: { NO_PROXY: 'corp.invalid', http_proxy: 'http://proxy.invalid' }, files: { CLI: cliFile }, pid: 4_000_000_000 });
  assert.equal(f.writes.exitCode, undefined);
  assert.equal(f.adapterLoaded(), true, 'the adapter is started as usual');
  assert.match(f.proc.env.NO_PROXY, /corp\.invalid/);
  for (const host of ['127.0.0.1', 'localhost', '::1']) assert.match(f.proc.env.NO_PROXY, new RegExp(host.replace(/\./g, '\\.')));
  assert.match(f.proc.env.no_proxy, /127\.0\.0\.1/, 'both spellings are set');
  assert.match(f.proc.env.DSH_HOST_RUNTIME_WATCH, /^host-runtime:4000000000:\d+$/);
  f.proc.stdin.emit('end');
  await delay(1000);
  assert.equal(f.writes.exitCode, 1, 'the watchdog exits the remote bootstrap after its grace period');
});

test('Host Runtime watchdog stops the adapter and its marked descendants, reading Linux process state', async t => {
  const procFiles = {
    'self': { stat: '', environ: '' },
    '4000000001': { stat: '4000000001 (node) S 4000000000 1 1 0 -1 4194304 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0', environ: 'PATH=/bin\0OTHER=1\0' },
    '4000000002': { stat: '4000000002 (sh) S 4000000001 1 1 0 -1 4194304 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0', environ: 'DSH_HOST_RUNTIME_WATCH=other\0' },
    '4000000003': { stat: '4000000003 (zombie) Z 1 1 1 0 -1 4194304 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0', environ: '' },
  };
  const f = await runBootstrap(t, bootstrapSpec({ agentPath: '/CLI', action: 'start', hostMcp: true }), { files: { CLI: cliFile }, pid: 4_000_000_000, procFiles });
  assert.equal(f.adapterLoaded(), true);
  const killed = [];
  f.proc.kill = (pid, signal) => { killed.push([pid, signal]); return true; };
  f.proc.stdin.emit('end');
  await delay(1100);
  assert.deepEqual(killed, [[4000000001, 'SIGTERM'], [4000000002, 'SIGTERM'], [4000000001, 'SIGKILL'], [4000000002, 'SIGKILL']], 'the child tree is stopped gracefully, then forcefully');
  assert.equal(f.writes.exitCode, 1);
});

test('remote bootstrap refuses an unprepared or mismatched runtime with prepare-required codes', async t => {
  const sdk = 'runtime/node_modules/@agentclientprotocol/sdk/package.json';
  const cases = [
    [{ agent: 'codex' }, { [sdk]: JSON.stringify({ version: '2.15.0' }) }, 'remote_prepare_required', /must be 2\.16\.1 \(found 2\.15\.0\)/],
    [{ adapterPackage: 'missing-adapter' }, {}, 'remote_prepare_required', /Missing remote missing-adapter/],
    [{ adapterEntry: 'dist/absent.js' }, {}, 'remote_prepare_required', /adapter entry missing/],
    [{ agentPath: '/nowhere/cli' }, {}, 'remote_agent_missing', /executable not found: \/nowhere\/cli/],
    [{ remotePath: 'runtime/node_modules/@agentclientprotocol/sdk/package.json' }, {}, 'remote_cwd_missing', /not a directory/],
    // The runtime directory's own refusal keeps its specific code instead of the generic preflight failure.
    [{ runtimeDir: 'relative' }, {}, 'bad_remote_runtime_dir', /absolute/],
  ];
  for (const [patch, files, expected, message] of cases) {
    const f = await runBootstrap(t, bootstrapSpec(patch), { files });
    assert.equal(f.writes.stderr.filter(line => !line.includes('"type":"warning"')).length, 1, JSON.stringify(patch));
    const failure = f.failure();
    assert.equal(failure.code, expected, JSON.stringify(failure));
    assert.match(failure.message, message);
    assert.equal(failure.prepareRequired, expected === 'remote_prepare_required');
    assert.deepEqual(JSON.parse(f.writes.stdout[0]), { ok: false, error: failure }, 'a probe answers on stdout as well');
    assert.equal(f.writes.exitCode, 2);
  }
  const old = await runBootstrap(t, bootstrapSpec(), { versions: { node: '18.20.0' } });
  assert.equal(old.failure().code, 'remote_node_unsupported');
  const start = await runBootstrap(t, bootstrapSpec({ action: 'start', adapterPackage: 'missing-adapter' }), { files: { CLI: cliFile } });
  assert.equal(start.writes.stdout.length, 0, 'a failed start says nothing on the protocol channel');
  assert.equal(start.failure().code, 'remote_prepare_required');
});

test('remote bootstrap prepares the private runtime with pinned packages and never runs lifecycle scripts', async t => {
  const f = await runBootstrap(t, bootstrapSpec({ action: 'prepare', agentPath: '/CLI' }), { executables: ['npm'], files: { CLI: cliFile } });
  assert.equal(f.spawns.length, 1);
  const install = f.spawns[0];
  assert.equal(install.command, join(f.bin, 'npm'));
  assert.deepEqual(Array.from(install.args), ['install', '--prefix', f.root, '--ignore-scripts', '--include=optional', '--no-audit', '--no-fund', '--save-exact', '@agentclientprotocol/sdk@2.16.1', 'acp-test-adapter@0.120.1']);
  assert.deepEqual(Array.from(install.options.stdio), ['ignore', 2, 2]);
  assert.equal(install.options.timeout, 300000);
  assert.equal(install.options.env.PATH, f.bin);
  assert.equal(f.warnings().length, 0, 'an up-to-date adapter layout produces no warning');
  assert.equal(JSON.parse(f.writes.stdout[0]).ok, true);
  assert.equal(statSync(f.root).mode & 0o777, 0o700);
  const failing = { packages: { x: '1.0.0', '@agentclientprotocol/sdk': '2.16.1' }, adapterPackage: '@agentclientprotocol/sdk' };
  const failed = await runBootstrap(t, bootstrapSpec({ action: 'prepare', agentPath: '/CLI', ...failing }), { childProcess: { spawnSync: () => ({ status: 1 }) }, files: { CLI: cliFile }, executables: ['npm'] });
  assert.equal(failed.failure().code, 'remote_prepare_failed');
  assert.match(failed.failure().message, /Remote npm installation failed: 1/);
  const errored = await runBootstrap(t, bootstrapSpec({ action: 'prepare', agentPath: '/CLI', ...failing }), { childProcess: { spawnSync: () => ({ error: new Error('spawn npm ENOENT') }) }, files: { CLI: cliFile }, executables: ['npm'] });
  assert.match(errored.failure().message, /spawn npm ENOENT/);
  const noNpm = await runBootstrap(t, bootstrapSpec({ action: 'prepare', agentPath: '/CLI' }), { executables: ['npm'], env: { PATH: '' }, files: { CLI: cliFile } });
  assert.equal(noNpm.failure().code, 'remote_npm_missing');
  assert.equal(noNpm.spawns.length, 0);
  // An agent that speaks ACP itself only needs the private directory.
  const server = await runBootstrap(t, serverSpec({ action: 'prepare', agentPath: '/CLI' }), { files: { CLI: cliFile }, env: { PATH: '' } });
  assert.equal(server.spawns.length, 0);
  assert.deepEqual(server.report().versions, {});
  assert.equal(server.report().adapterEntry, null);
});

test('remote bootstrap patches the pinned Claude adapter in place, or warns and continues when the layout differs', async t => {
  const agentFile = 'runtime/node_modules/acp-test-adapter/dist/v1/acp-agent.js';
  const layout = ADAPTER_LAYOUT;
  const patched = await runBootstrap(t, bootstrapSpec({ agentPath: '/CLI' }), { files: { CLI: cliFile, [agentFile]: { contents: layout, mode: 0o644 } } });
  const after = readFileSync(join(patched.dir, agentFile), 'utf8');
  assert.match(after, /dsh-steering-priorities/);
  assert.equal(statSync(join(patched.dir, agentFile)).mode & 0o777, 0o644, 'the patched file keeps its mode');
  assert.equal(readdirSync(dirname(join(patched.dir, agentFile))).filter(name => name.includes('.dsh-')).length, 0, 'the temporary file is renamed away');
  assert.deepEqual(patched.report().steeringPriorities, ['now', 'later']);
  const unchanged = await runBootstrap(t, bootstrapSpec({ agentPath: '/CLI' }), { files: { CLI: cliFile, [agentFile]: { contents: 'already /* dsh-steering-priorities */ marked', mode: 0o644 } } });
  assert.equal(readFileSync(join(unchanged.dir, agentFile), 'utf8'), 'already /* dsh-steering-priorities */ marked');
  assert.deepEqual(unchanged.report().steeringPriorities, ['now', 'later']);
  const missing = await runBootstrap(t, bootstrapSpec({ agentPath: '/CLI' }), { files: { CLI: cliFile, [agentFile]: { remove: true } } });
  assert.deepEqual(missing.writes.stderr.map(line => JSON.parse(line.slice(MARKER.length)).type), ['warning'], 'a probe reports readiness on stdout only');
  const warning = missing.warnings()[0];
  assert.equal(warning.type, 'warning');
  assert.equal(warning.code, 'steering_patch_unavailable');
  assert.deepEqual(missing.report().steeringPriorities, []);
  const codexFiles = { CLI: cliFile, 'runtime/node_modules/@agentclientprotocol/codex-acp/package.json': JSON.stringify({ version: '2.18.0' }), 'runtime/node_modules/@agentclientprotocol/codex-acp/dist/index.js': '', 'runtime/node_modules/@openai/codex/bin/codex.js': '' };
  const codex = await runBootstrap(t, bootstrapSpec({ agent: 'codex', agentPath: '/CLI', adapterPackage: '@agentclientprotocol/codex-acp', packages: { '@agentclientprotocol/sdk': '2.16.1', '@agentclientprotocol/codex-acp': '2.18.0' } }), { files: codexFiles });
  assert.deepEqual(codex.writes.stderr, [], 'no steering patch is attempted for other adapters');
  assert.equal(codex.proc.env.NO_BROWSER, '1');
});

test('remote bootstrap resolves each agent executable from the launch request, PATH or the adapter itself', async t => {
  // An explicit agent path is exported through the adapter's environment variable.
  const explicit = await runBootstrap(t, bootstrapSpec({ agentPath: '/CLI' }), { files: { CLI: cliFile }, env: { CLAUDE_CODE_EXECUTABLE: '/stale', CODEX_PATH: '/stale', PI_ACP_PI_BIN: '/stale' } });
  assert.equal(explicit.proc.env.CLAUDE_CODE_EXECUTABLE, explicit.agentPath);
  assert.equal(explicit.proc.env.CODEX_PATH, undefined);
  assert.equal(explicit.proc.env.PI_ACP_PI_BIN, undefined);
  // Claude without an explicit path uses the adapter's own CLI lookup.
  const helper = 'runtime/node_modules/acp-test-adapter/dist/claude-cli.js';
  const viaHelper = await runBootstrap(t, bootstrapSpec(), { files: { [helper]: 'export async function claudeCliPath() { return globalThis.__bootstrapCli; }\n', CLI: cliFile } });
  assert.deepEqual(viaHelper.writes.stderr, []);
  assert.equal(viaHelper.proc.env.CLAUDE_CODE_EXECUTABLE, undefined);
  const missingCli = await runBootstrap(t, bootstrapSpec(), { files: { [helper]: 'export async function claudeCliPath() { return "/nowhere"; }\n' } });
  assert.equal(missingCli.warnings().length, 0);
  assert.equal(missingCli.failure().code, 'remote_prepare_required');
  assert.match(missingCli.failure().message, /Remote Claude native CLI missing/);
  const brokenHelper = await runBootstrap(t, bootstrapSpec(), { files: { [helper]: 'export async function claudeCliPath() { throw new Error("no bundle"); }\n' } });
  assert.match(brokenHelper.failure().message, /no bundle/);
  // Pi's CLI is looked up on PATH and handed to its adapter through its own variable.
  const pi = await runBootstrap(t, piSpec(), { files: piFiles, executables: ['pi'] });
  assert.deepEqual(pi.writes.stderr, []);
  assert.equal(pi.proc.env.PI_ACP_PI_BIN, join(pi.bin, 'pi'));
  const noPi = await runBootstrap(t, piSpec(), { files: piFiles });
  assert.equal(noPi.failure().code, 'remote_prepare_required');
  assert.match(noPi.failure().message, /Remote Pi CLI is missing/);
  // Codex needs its pinned CLI dependency next to the adapter.
  const codexBase = { agent: 'codex', envVar: 'CODEX_PATH', adapterPackage: '@agentclientprotocol/codex-acp', packages: { '@agentclientprotocol/sdk': '2.16.1', '@agentclientprotocol/codex-acp': '2.18.0' } };
  const codexFiles = { CLI: cliFile, 'runtime/node_modules/@agentclientprotocol/codex-acp/package.json': JSON.stringify({ version: '2.18.0' }), 'runtime/node_modules/@agentclientprotocol/codex-acp/dist/index.js': '' };
  const noDependency = await runBootstrap(t, bootstrapSpec(codexBase), { files: codexFiles });
  assert.equal(noDependency.failure().code, 'remote_prepare_required');
  assert.match(noDependency.failure().message, /Remote Codex CLI dependency missing/);
  const ready = await runBootstrap(t, bootstrapSpec(codexBase), { files: { ...codexFiles, 'runtime/node_modules/@openai/codex/bin/codex.js': '' } });
  assert.deepEqual(ready.writes.stderr, []);
  assert.equal(ready.proc.env.CODEX_PATH, undefined, 'without a launch override the adapter resolves its own CLI');
  const overridden = await runBootstrap(t, bootstrapSpec({ ...codexBase, agentPath: '/CLI' }), { files: { ...codexFiles, CLI: cliFile } });
  assert.equal(overridden.proc.env.CODEX_PATH, overridden.agentPath);
  // A server agent is found on PATH when no path is given.
  const server = await runBootstrap(t, serverSpec(), { executables: ['traecli'] });
  assert.deepEqual(server.writes.stderr, []);
  assert.equal(server.spawns.length, 0, 'a probe does not start the server');
  // Off PATH, the agent is looked up in its known home-relative locations.
  const inHome = await runBootstrap(t, serverSpec(), { files: { 'home/.local/bin/traecli': cliFile } });
  assert.deepEqual(inHome.writes.stderr, []);
  assert.equal(inHome.report().type, 'ready');
  const started = await runBootstrap(t, serverSpec({ action: 'start' }), { files: { 'home/.local/bin/traecli': cliFile } });
  assert.equal(started.spawns[0].command, join(started.home, '.local', 'bin', 'traecli'));
  const noServer = await runBootstrap(t, serverSpec());
  assert.equal(noServer.failure().code, 'remote_agent_missing');
  assert.match(noServer.failure().message, /Remote traecli is not installed or not on the remote PATH/);
});

test('remote bootstrap starts a server agent as a child and follows it out', async t => {
  const children = [];
  const f = await runBootstrap(t, serverSpec({ action: 'start', agentPath: '/CLI' }), { files: { CLI: cliFile }, childProcess: { onSpawn: child => children.push(child) } });
  assert.equal(f.writes.stderr.length, 1);
  const ready = f.report();
  assert.equal(ready.type, 'ready');
  assert.equal(ready.adapterEntry, null);
  assert.deepEqual(ready.versions, {});
  assert.equal(f.writes.stdout.length, 0);
  assert.equal(f.spawns.length, 1);
  assert.equal(f.spawns[0].command, f.agentPath);
  assert.deepEqual(Array.from(f.spawns[0].args), ['acp', 'serve']);
  assert.equal(f.spawns[0].options.stdio, 'inherit');
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) assert.equal(typeof f.writes.listeners[signal]?.[0], 'function', signal + ' is forwarded to the server');
  assert.equal(f.writes.exitCode, undefined);
  f.writes.listeners.SIGTERM[0]();
  assert.deepEqual(f.child.killed, ['SIGTERM']);
  f.child.emit('exit', 3);
  await tick();
  assert.equal(f.writes.exitCode, 3);
  const signalled = await runBootstrap(t, serverSpec({ action: 'start', agentPath: '/CLI' }), { files: { CLI: cliFile }, childProcess: { onSpawn: child => setImmediate(() => child.emit('exit', null)) } });
  assert.equal(signalled.writes.exitCode, 1, 'a server killed by a signal is reported as a failure exit');
  const crashed = await runBootstrap(t, serverSpec({ action: 'start', agentPath: '/CLI' }), { files: { CLI: cliFile }, childProcess: { onSpawn: child => setImmediate(() => child.emit('error', new Error('spawn failed'))) } });
  assert.equal(crashed.writes.exitCode, 2);
  assert.equal(crashed.failure().message, 'spawn failed');
});

test('remote bootstrap starts an adapter by importing its entry with the protocol streams inherited', async t => {
  const f = await runBootstrap(t, bootstrapSpec({ action: 'start', agentPath: '/CLI' }), { files: { CLI: cliFile }, env: { CLAUDE_CODE_EXECUTABLE: '/stale', CODEX_PATH: '/stale', PI_ACP_PI_BIN: '/stale' } });
  assert.equal(f.adapterLoaded(), true);
  assert.equal(f.report().type, 'ready');
  assert.equal(f.writes.stdout.length, 0, 'the protocol channel is left to the adapter');
  assert.deepEqual(Array.from(f.proc.argv), [process.execPath, join(f.root, 'node_modules', 'acp-test-adapter', 'dist', 'index.js')]);
  assert.equal(f.proc.env.CLAUDE_CODE_EXECUTABLE, f.agentPath);
  assert.equal(f.proc.env.CODEX_PATH, undefined, 'inherited agent overrides are dropped');
  assert.equal(f.proc.env.PI_ACP_PI_BIN, undefined);
  const pi = await runBootstrap(t, piSpec({ action: 'start' }), { files: { ...piFiles, 'runtime/node_modules/pi-test/src/index.js': 'globalThis.__bootstrapAdapterLoaded?.();\n' }, executables: ['pi'] });
  assert.equal(pi.adapterLoaded(), true);
  assert.equal(pi.report().adapterEntry, join(pi.root, 'node_modules', 'pi-test', 'src', 'index.js'));
});

/* connectAcp: the SSH stdio transport driven by a fake adapter process and SDK. */
function sdkFixture({ initialize = { agentCapabilities: { sessionCapabilities: { fork: {}, title: {} }, promptCapabilities: { image: true } }, _meta: { steering: { supported: true } } }, respond = {} } = {}) {
  const requests = [], streams = [];
  const handlers = { requests: {}, notifications: {} };
  const sdk = {
    respond,
    client() {
      const app = { onRequest(name, fn) { handlers.requests[name] = fn; return app; }, onNotification(name, fn) { handlers.notifications[name] = fn; return app; },
        async connectWith(stream, ready) {
          let writer;
          const ctx = { signal: new AbortController().signal,
            request: async (method, params) => {
              requests.push([method, params]);
              writer ||= stream.writable.getWriter();
              await writer.write(JSON.stringify({ jsonrpc: '2.0', id: requests.length, method, params }) + '\n');
              if (Object.hasOwn(sdk.respond, method)) return typeof sdk.respond[method] === 'function' ? sdk.respond[method](params) : structuredClone(sdk.respond[method]);
              if (method === 'initialize') return structuredClone(initialize);
              if (method === 'session/new') return { sessionId: 'remote-1', modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] } };
              if (method === 'session/prompt') return { stopReason: 'end_turn' };
              if (method === 'session/resume') return { sessionId: params.sessionId, modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }] } };
              if (method === 'session/set_title') return { title: params.title };
              throw Object.assign(new Error('unhandled ' + method), { code: -32601 });
            },
            notify: async (method, params) => { requests.push(['notify:' + method, params]); } };
          await ready(ctx);
          return 'done';
        } };
      return app;
    },
    ndJsonStream(writable, readable) { streams.push({ writable, readable }); return { writable, readable }; },
  };
  return { sdk, requests, handlers, streams };
}
function adapterFixture() {
  const adapter = new EventEmitter();
  adapter.stdin = new PassThrough(); adapter.stdout = new PassThrough(); adapter.stderr = new PassThrough();
  adapter.killed = [];
  adapter.kill = signal => { adapter.killed.push(signal); adapter.emit('exit', null, signal); return true; };
  adapter.collect = () => { const lines = []; adapter.stdin.on('data', chunk => lines.push(...String(chunk).split('\n').filter(Boolean))); return lines; };
  return adapter;
}
async function connected({ sdk, connect, beforeReady } = {}) {
  const f = sdkFixture(sdk);
  const adapter = adapterFixture();
  const errors = [];
  const controller = await connectAcp({ launchSpec: { command: 'ssh', args: [] }, spawn: () => adapter, sdk: f.sdk, onFatal: error => errors.push(error), ...connect });
  // A failed start rejects `ready` before the test can observe it; keep that rejection observed.
  controller.ready.catch(() => {});
  beforeReady?.(adapter);
  // The ready marker on stderr (bash chatter goes to stderr as well) releases the transport.
  adapter.stderr.write('[dsh-acp-runtime] {"type":"ready","cwd":"/remote/repo"}\n');
  await tick();
  return { ...f, adapter, controller, errors };
}

test('connectAcp completes initialize/session/new and serves the controller surface over one transport', async () => {
  const f = await connected({ connect: { env: { A: '1' }, mcpServers: [{ name: 'm' }] } });
  const ready = await f.controller.ready;
  assert.equal(ready.sessionId, 'remote-1');
  assert.equal(ready.protocolCwd, '/remote/repo');
  assert.equal(ready.capabilities.steering.supported, true);
  assert.equal(f.controller.initialize, ready.initialize);
  assert.deepEqual(f.requests.slice(0, 2).map(([method, params]) => [method, params.cwd]), [['initialize', undefined], ['session/new', '/remote/repo']]);
  assert.deepEqual(f.requests[1][1].mcpServers, [{ name: 'm' }]);
  assert.ok(f.streams[0].writable instanceof WritableStream && f.streams[0].readable instanceof ReadableStream, 'the SDK receives web streams over the adapter pipes');
  const lines = f.adapter.collect();
  assert.deepEqual(await f.controller.prompt('hello'), { stopReason: 'end_turn', response: { stopReason: 'end_turn' } });
  assert.deepEqual(await f.controller.prompt([{ type: 'text', text: 'blocks' }]), { stopReason: 'end_turn', response: { stopReason: 'end_turn' } });
  await tick();
  const prompts = lines.filter(line => line.includes('"method":"session/prompt"'));
  assert.equal(prompts.length, 2, 'each prompt is one JSON-RPC frame on the adapter stdin');
  assert.match(prompts[0], /"prompt":\[\{"type":"text","text":"hello"\}\]/);
  assert.match(prompts[1], /"prompt":\[\{"type":"text","text":"blocks"\}\]/);
  assert.match(lines[0], /"method":"initialize","params":\{"protocolVersion":1,"clientCapabilities"/);
  assert.equal(await f.controller.cancel(), true);
  assert.deepEqual(f.requests.at(-1), ['notify:session/cancel', { sessionId: 'remote-1' }]);
  assert.deepEqual(await f.controller.setTitle('New'), { title: 'New' });
  f.sdk.respond = { 'session/set_config_option': { configOptions: [] }, 'session/set_mode': { modes: {} } };
  assert.deepEqual(await f.controller.setConfig('model', 'm2'), { configOptions: [] });
  assert.deepEqual(f.requests.at(-1), ['session/set_config_option', { sessionId: 'remote-1', configId: 'model', value: 'm2' }]);
  assert.deepEqual(await f.controller.setMode('plan'), { modes: {} });
  assert.deepEqual(f.requests.at(-1), ['session/set_mode', { sessionId: 'remote-1', modeId: 'plan' }]);
  await f.controller.dispose();
  assert.equal(f.requests.filter(([method]) => method === 'session/close').length, 0, 'dispose keeps the remote session');
  assert.deepEqual(f.adapter.killed, ['SIGTERM']);
  assert.equal(f.adapter.stdin.writableEnded, true);
  assert.equal(f.errors.length, 0);
  await assert.rejects(f.controller.prompt('late'), code('closed'));
  await f.controller.close();
  assert.deepEqual(f.adapter.killed, ['SIGTERM'], 'a closed transport is not reclaimed twice');
});

test('connectAcp closes the remote session, reclaims the process and reports transport failures', async () => {
  const f = await connected();
  await f.controller.ready;
  await f.controller.close();
  assert.deepEqual(f.requests.at(-1), ['session/close', { sessionId: 'remote-1' }]);
  assert.equal(f.adapter.stdin.writableEnded, true);
  assert.deepEqual(f.adapter.killed, ['SIGTERM']);
  await f.controller.close();
  assert.equal(f.requests.filter(([method]) => method === 'session/close').length, 1);
  // A failing session/close still reclaims the transport.
  const failing = await connected({ sdk: { respond: { 'session/close': () => { throw new Error('adapter refused'); } } } });
  await failing.controller.ready;
  await failing.controller.close();
  assert.deepEqual(failing.adapter.killed, ['SIGTERM']);
  // An adapter that exits or fails to spawn rejects the ready promise and every pending turn.
  const lost = await connected();
  await lost.controller.ready;
  const prompting = lost.controller.prompt('pending');
  lost.adapter.emit('exit', 1, null);
  await assert.rejects(prompting, code('adapter_exit'));
  assert.equal((await lost.controller.ready).sessionId, 'remote-1', 'a ready promise that already resolved is not rewritten');
  assert.equal(lost.errors.length, 1);
  assert.equal(lost.errors[0].code, 'adapter_exit');
  assert.match(lost.errors[0].message, /code=1, signal=null/);
  const spawnFailure = await connected({ beforeReady: adapter => adapter.emit('error', new Error('ssh spawn failed')) });

  await assert.rejects(spawnFailure.controller.ready, error => error.code === 'adapter_spawn' && /ssh spawn failed/.test(error.message));
  assert.equal(spawnFailure.errors[0].code, 'adapter_spawn');
  // A preflight failure reported on stderr fails the transport before any request.
  const preflight = await connected({ beforeReady: adapter => adapter.stderr.write('[dsh-acp-runtime] {"type":"error","code":"remote_prepare_required","message":"prepare it","prepareRequired":true}\n') });

  await assert.rejects(preflight.controller.ready, error => error.code === 'remote_prepare_required' && error.prepareRequired === true);
  assert.equal(preflight.errors.length, 1);
  // A protocol failure inside the connection task is fatal once, and the caller sees the code.
  const protocol = await connected({ sdk: { respond: { 'session/new': { noSession: true } } } });
  await assert.rejects(protocol.controller.ready, code('protocol_error'));
  assert.equal(protocol.errors[0].code, 'protocol_error');
  await assert.rejects(protocol.controller.steer('x'), code('not_ready'));
  // A prompt whose response is an error rejects only that turn.
  const rpc = await connected({ sdk: { respond: { 'session/prompt': () => { throw new Error('rpc failed'); } } } });
  await rpc.controller.ready;
  await assert.rejects(rpc.controller.prompt('x'), /rpc failed/);
});

test('connectAcp negotiates resume, fork and metadata-only title connections exactly as asked', async () => {
  const resumed = await connected({ connect: { resumeSessionId: 'remote-9' } });
  assert.equal((await resumed.controller.ready).sessionId, 'remote-9');
  assert.deepEqual(resumed.requests[1], ['session/resume', { sessionId: 'remote-9', cwd: '/remote/repo', mcpServers: [] }]);
  await resumed.controller.close();
  assert.deepEqual(resumed.requests.at(-1), ['session/close', { sessionId: 'remote-9' }]);
  // A resume that answers with another id is not a restore, even though the old code rewrote
  // the response to the requested id. The Host must be told so it can start a fresh session.
  for (const response of [{ sessionId: 'remote-other' }, { sessionId: 'remote-9', _meta: { pi: { sessionId: 'remote-other' } } },
    { sessionId: 'remote-9', _meta: { hermes: { sessionProvenance: { acpSessionId: 'remote-other' } } } }]) {
    const mismatch = await connected({ connect: { resumeSessionId: 'remote-9' }, sdk: { respond: { 'session/resume': response } } });
    await assert.rejects(mismatch.controller.ready, code('resume_identity_mismatch'));
  }
  const piMeta = await connected({ connect: { resumeSessionId: 'remote-9' }, sdk: { respond: { 'session/resume': { _meta: { pi: { sessionId: 'remote-9' } } } } } });
  assert.equal((await piMeta.controller.ready).sessionId, 'remote-9');
  const marks = {};
  const forked = await connected({ connect: { forkSessionId: 'remote-1', onForkSubmitted: () => { marks.submitted = true; }, onForkResponse: () => { marks.responded = true; } }, sdk: { respond: { 'session/fork': { sessionId: 'remote-2' } } } });
  assert.equal((await forked.controller.ready).sessionId, 'remote-2');
  assert.deepEqual(forked.requests[1], ['session/fork', { sessionId: 'remote-1', cwd: '/remote/repo', mcpServers: [] }]);
  assert.deepEqual(marks, { submitted: true, responded: true });

  await forked.controller.close();
  for (const response of [{}, { sessionId: 1 }]) {
    const invalid = await connected({ connect: { forkSessionId: 'remote-1' }, sdk: { respond: { 'session/fork': response } } });
    await assert.rejects(invalid.controller.ready, code('fork_invalid_response'));
  }
  const noFork = await connected({ connect: { forkSessionId: 'remote-1' }, sdk: { initialize: { agentCapabilities: { sessionCapabilities: {} } } } });
  await assert.rejects(noFork.controller.ready, code('fork_unsupported'));
  const titled = await connected({ connect: { titleSessionId: 'remote-7' } });
  assert.equal((await titled.controller.ready).sessionId, 'remote-7');
  assert.equal(titled.requests.length, 1, 'a metadata-only connection creates or resumes nothing');
  await titled.controller.close();
  assert.equal(titled.requests.length, 1, 'and never closes the target session');
  assert.deepEqual(titled.adapter.killed, ['SIGTERM']);
  const noTitle = await connected({ connect: { titleSessionId: 'remote-7' }, sdk: { initialize: { agentCapabilities: { sessionCapabilities: {} } } } });
  await assert.rejects(noTitle.controller.ready, code('title_unsupported'));
});

test('connectAcp exposes steering, client requests and notifications to the owner', async () => {
  const f = await connected({ sdk: { respond: { '_session/steering': { outcome: 'injected' } } } });
  await f.controller.ready;
  assert.deepEqual(await f.controller.steer('now', { priority: 'later' }), { outcome: 'injected' });
  assert.deepEqual(f.requests.at(-1), ['_session/steering', { sessionId: 'remote-1', prompt: [{ type: 'text', text: 'now' }], _meta: { steering: { idleBehavior: 'promptRequired', priority: 'later' } } }]);
  await f.controller.steer([{ type: 'text', text: 'x' }], { priority: 'whenever' });
  assert.deepEqual(f.requests.at(-1)[1]._meta, { steering: { idleBehavior: 'promptRequired' } });
  await assert.rejects(f.controller.steer([]), code('bad_prompt'));
  await assert.rejects(f.controller.steer(5), code('bad_prompt'));
  await f.controller.close();
  const seen = [];
  f.sdk.respond = { '_session/steering': { outcome: 'injected' } };
  const observed = await connected({ connect: { onClientRequest: (method, params) => { seen.push([method, params]); throw new Error('observer failure is ignored'); },
    onPermission: async (params, requestId) => ({ params, requestId }), onElicitation: async (params, requestId, signal) => ({ params, requestId, aborted: signal.aborted }) } });
  await observed.controller.ready;
  assert.deepEqual(await observed.handlers.requests['session/request_permission']({ params: { a: 1 }, requestId: 'r' }), { params: { a: 1 }, requestId: 'r' });
  assert.deepEqual(await observed.handlers.requests['elicitation/create']({ params: { mode: 'form' }, requestId: 'e', signal: new AbortController().signal }), { params: { mode: 'form' }, requestId: 'e', aborted: false });
  await assert.rejects(observed.handlers.requests['*']({ method: 'fs/read_text_file', params: { p: 1 } }), code('unsupported_client_request'));
  await assert.rejects(observed.handlers.requests['*']({}), code('unsupported_client_request'));
  assert.deepEqual(seen, [['fs/read_text_file', { p: 1 }], ['unknown', undefined]]);
  await observed.controller.close();
  // Without handlers, permission requests are cancelled and forms declined.
  assert.deepEqual(await f.handlers.requests['session/request_permission']({ params: {}, requestId: 'r' }), { outcome: { outcome: 'cancelled' } });
  assert.deepEqual(await f.handlers.requests['elicitation/create']({ params: {}, requestId: 'r' }), { action: 'decline' });
  const updates = [];
  const listening = await connected({ connect: { onUpdate: (update, notification) => updates.push([update, notification]) } });
  listening.handlers.notifications['session/update']({ params: { update: { sessionUpdate: 'agent_message_chunk' }, sessionId: 's' } });
  listening.handlers.notifications['session/update']({ params: {} });
  await listening.controller.ready;
  await listening.controller.close();
  listening.handlers.notifications['session/update']({ params: { update: { sessionUpdate: 'late' } } });
  assert.deepEqual(updates, [[{ sessionUpdate: 'agent_message_chunk' }, { update: { sessionUpdate: 'agent_message_chunk' }, sessionId: 's' }]]);
  // Steering and titles are refused unless the adapter advertised them; a not-ready controller refuses everything.
  const plain = await connected({ sdk: { initialize: { agentCapabilities: {} } } });
  await plain.controller.ready;
  await assert.rejects(plain.controller.steer('x'), code('steering_unsupported'));
  await assert.rejects(plain.controller.setTitle('x'), code('title_unsupported'));
  const early = sdkFixture();
  const earlyController = await connectAcp({ launchSpec: { command: 'ssh', args: [] }, spawn: adapterFixture, sdk: early.sdk, onFatal() {} });
  earlyController.ready.catch(() => {});
  await tick();
  await assert.rejects(earlyController.steer('x'), code('not_ready'));
  await assert.rejects(earlyController.setTitle('x'), code('not_ready'));
  await assert.rejects(earlyController.setConfig('a', 1), code('not_ready'));
  await assert.rejects(earlyController.setMode('a'), code('not_ready'));
  assert.equal(await earlyController.cancel(), false);
  await earlyController.close();
});

test('connectAcp honours Kerberos preparation and abort signals before starting SSH', async () => {
  let spawns = 0;
  const base = { launchSpec: { command: 'ssh', args: [] }, spawn: () => { spawns++; return adapterFixture(); }, sdk: sdkFixture().sdk };
  await assert.rejects(connectAcp({ ...base, profile: { authMethod: 'kerberos' }, beforeSsh: async () => { throw Object.assign(new Error('cancelled'), { code: 'ssh_cancelled' }); } }), code('remote_cancelled'));
  await assert.rejects(connectAcp({ ...base, signal: AbortSignal.abort() }), code('remote_cancelled'));
  assert.equal(spawns, 0);
  const controller = new AbortController();
  await assert.rejects(connectAcp({ ...base, profile: { authMethod: 'kerberos' }, signal: controller.signal, beforeSsh: async () => { controller.abort(); } }), code('remote_cancelled'));
  assert.equal(spawns, 0);
  assert.equal(await connectAcp({ connectImpl: () => 42 }), 42, 'an injected connection is returned untouched');
  // A child without a process id is signalled directly; one whose group is already gone is left alone.
  const direct = await connected();
  await direct.controller.ready;
  await direct.controller.close();
  assert.deepEqual(direct.adapter.killed, ['SIGTERM']);
  const gone = await connected();
  gone.adapter.pid = 99999999;
  gone.adapter.killed = [];
  await gone.controller.ready;
  await gone.controller.close();
  assert.deepEqual(gone.adapter.killed, [], 'nothing is signalled when the process group no longer exists');
});

test('connectAcp relays spawn options, stderr and the optional protocol log', async () => {
  const stderr = [], debugLines = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => { debugLines.push(String(chunk)); return true; };
  try {
    const spawns = [];
    const adapter = adapterFixture();
    const f = sdkFixture();
    const controller = await connectAcp({ launchSpec: { command: '/usr/bin/ssh', args: ['-p', '22'] }, spawn: (...args) => { spawns.push(args); return adapter; }, sdk: f.sdk, debug: true, env: { TOKEN: 'x' },
      onStderr: chunk => stderr.push(chunk) });
    assert.equal(spawns[0][0], '/usr/bin/ssh');
    assert.deepEqual(spawns[0][1], ['-p', '22']);
    assert.deepEqual(spawns[0][2], { env: { TOKEN: 'x' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: true });
    adapter.stderr.write('noise\n[dsh-acp-runtime] {"type":"ready","cwd":"/w"}\n');
    await controller.ready;
    await controller.prompt('logged');
    adapter.stdout.write('{"jsonrpc":"2.0","id":3,"result":{}}\n\n');
    await tick();
    assert.deepEqual(stderr, ['noise\n[dsh-acp-runtime] {"type":"ready","cwd":"/w"}\n']);
    assert.ok(debugLines.some(line => line.startsWith('[acp>>] {"jsonrpc":"2.0","id":3,"method":"session/prompt"')), 'outbound frames are logged: ' + debugLines.join(''));
    assert.deepEqual(debugLines.filter(line => line.startsWith('[acp<<]')), ['[acp<<] {"jsonrpc":"2.0","id":3,"result":{}}\n'], 'inbound frames are logged and blank lines are skipped');
    await controller.close();
  } finally { process.stderr.write = original; }
});
