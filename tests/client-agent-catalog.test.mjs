// The reader names agents the way the catalog does, and reads an agent's
// reports without inventing what it left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPermissionForAgent, permissionMessageKey, permissionScopeKey, permissionValuesForAgent, sessionBackendPayload, sessionFormForAgent } from '../src/client/session-setup-model.js';
import { ACP_AGENTS } from '../lib/acp-agents.js';
import { AGENT_ICON_NAMES, agentMask, agentMark } from '../src/client/agent-icon.js';
import { initialState, reduceEvent } from '../src/client/events.js';
import { toolHeaderPresentation, toolInputPath } from '../src/client/tool-header-model.js';
import { mapPermissionRequest, mapSessionUpdate } from '../lib/acp-events.js';

// Events as the Host records them, reduced in order as they arrive.
const reduce = events => events.reduce((state, event, index) => reduceEvent(state, { ...event, seq: index + 1, generation: 'g', sessionId: 's', dshSessionId: 'd' }), initialState());
const toolCall = (fields, sessionId = 's') => mapSessionUpdate({ sessionUpdate: 'tool_call', ...fields }, { sessionId });

test('the setup form offers each agent its own permissions, wording and starting permission', () => {
  assert.deepEqual(permissionValuesForAgent('traecli'), ['default', 'plan', 'bypass']);
  assert.equal(defaultPermissionForAgent('traecli'), 'default');
  const blank = { confirmBypass: false, model: '', reasoningEffort: '', systemPrompt: '', modeId: '', systemPromptMode: 'append', additionalDirectoriesText: '', mcpServersText: '', resumeSessionId: '' };
  assert.deepEqual(sessionFormForAgent('traecli'), { type: 'traecli', permission: 'default', ...blank });
  assert.equal(permissionMessageKey('traecli', 'default'), 'session.setup.traecli.default');
  assert.equal(permissionMessageKey('traecli', 'bypass'), 'session.setup.traecli.bypass');
  // The other agents read exactly as before.
  for (const [agent, values, initial] of [['claude', ['plan', 'acceptEdits', 'bypass'], 'acceptEdits'], ['codex', ['plan', 'acceptEdits', 'bypass'], 'acceptEdits'], ['pi', ['default'], 'default'], ['unknown', [], 'acceptEdits']]) {
    assert.deepEqual(permissionValuesForAgent(agent), values, agent); assert.equal(defaultPermissionForAgent(agent), initial, agent);
  }
  assert.equal(permissionMessageKey('codex', 'plan'), 'session.setup.codex.plan');
  assert.equal(permissionMessageKey('pi', 'default'), 'session.setup.pi.default');
  assert.equal(permissionMessageKey('claude', 'plan'), 'rssh.flow.plan');
  // Hermes offers the three modes it advertises, each under the plugin's name for it, and starts on the one that asks before an edit.
  assert.deepEqual(permissionValuesForAgent('hermes'), ['default', 'acceptEdits', 'bypass']);
  assert.equal(defaultPermissionForAgent('hermes'), 'default');
  assert.deepEqual(sessionFormForAgent('hermes'), { type: 'hermes', permission: 'default', ...blank });
  assert.deepEqual(['default', 'acceptEdits', 'bypass'].map(value => permissionMessageKey('hermes', value)), ['session.setup.hermes.default', 'session.setup.hermes.acceptEdits', 'session.setup.hermes.bypass']);
  assert.deepEqual(sessionBackendPayload('d1', { type: 'hermes', permission: 'default' }).value, { sessionId: 'd1', backend: { type: 'hermes', permission: 'default' } });
  assert.equal(sessionBackendPayload('d1', { type: 'hermes', permission: 'plan' }).error, 'invalid', 'a mode Hermes does not advertise is not one it can be given');
});

test('only an agent whose modes govern file edits alone is said to govern file edits alone', () => {
  assert.equal(permissionScopeKey('hermes'), 'session.setup.modeScopeEdits');
  for (const agent of [...Object.keys(ACP_AGENTS).filter(agent => agent !== 'hermes'), 'unknown', '']) assert.equal(permissionScopeKey(agent), '', agent);
});

test('a selection is sent only with a permission the agent can honour', () => {
  assert.deepEqual(sessionBackendPayload('d1', { type: 'traecli', permission: 'default' }), { value: { sessionId: 'd1', backend: { type: 'traecli', permission: 'default' } } });
  assert.deepEqual(sessionBackendPayload('d1', { type: 'traecli', permission: 'bypass', confirmBypass: true }), { value: { sessionId: 'd1', backend: { type: 'traecli', permission: 'bypass' }, confirmBypass: true } });
  assert.deepEqual(sessionBackendPayload('d1', { type: 'traecli', permission: 'bypass' }), { error: 'bypassConfirm' });
  assert.deepEqual(sessionBackendPayload('d1', { type: 'traecli', permission: 'acceptEdits' }), { error: 'invalid' });
});

test('every agent of the catalog has its own mark, and nothing else does', () => {
  assert.equal(AGENT_ICON_NAMES.traecli, 'TRAE');
  assert.equal(agentMask('nope'), '');
  for (const agent of ['codex', 'pi', 'traecli']) assert.match(agentMask(agent), /^url\("data:image\/svg\+xml,%3Csvg/);
  assert.match(agentMask('pi'), /viewBox%3D%220%200%20800%20800%22/);
  // The TRAE mark is drawn in one colour like the others, whatever colour the site gives it.
  assert.match(decodeURIComponent(agentMask('traecli')), /viewBox="0 0 28 21"><path fill="#000"/);
  // Claude's mark is the official App icon picture, drawn by the stylesheet in its own orange and white — never a mask.
  assert.equal(agentMark('claude'), 'image');
  assert.equal(agentMask('claude'), '');
  assert.equal(AGENT_ICON_NAMES.hermes, 'Hermes');
  // Hermes' mark is the official picture of its logo, drawn by the stylesheet in its own colours — never a mask.
  assert.equal(agentMark('hermes'), 'image');
  assert.equal(agentMask('hermes'), '');
});

test('an approval that names no target shows the one its tool call already reported', () => {
  const permission = (toolCallId, extra = {}) => mapPermissionRequest({ sessionId: 's', toolCall: { toolCallId, kind: 'edit', status: 'pending', title: 'Editing files', ...extra }, options: [{ optionId: 'approved', name: 'Yes', kind: 'allow_once' }, { optionId: 'abort', name: 'No', kind: 'reject_once' }] }, 'req-1');
  const inherited = reduce([toolCall({ toolCallId: 'c1', kind: 'edit', title: 'Editing files', status: 'in_progress', rawInput: { file_path: '/remote/repo/app.py' } }), permission('c1')]);
  assert.equal(inherited.permissions.length, 1);
  assert.equal(inherited.permissions[0].tool.title, 'Editing files');
  assert.equal(inherited.permissions[0].tool.rawInput.file_path, '/remote/repo/app.py');
  assert.equal(toolInputPath(inherited.permissions[0].tool), '/remote/repo/app.py');
  // As TRAE CLI reports an edit: the path and diff are on the call, the request names only the tool.
  const located = reduce([toolCall({ toolCallId: 'c9', kind: 'edit', title: 'Editing files', status: 'in_progress', locations: [{ path: '/remote/repo/notes.txt' }], content: [{ type: 'diff', path: '/remote/repo/notes.txt', newText: 'hello\n' }] }), permission('c9')]);
  assert.deepEqual(located.permissions[0].tool.locations, [{ path: '/remote/repo/notes.txt', line: null }]);
  // The agent's own report wins: a request that states its locations or input is left as it is.
  const own = reduce([toolCall({ toolCallId: 'c1', kind: 'edit', status: 'in_progress', rawInput: { file_path: '/remote/repo/a.txt' } }), permission('c1', { locations: [{ path: '/remote/other.txt', line: 3 }] })]);
  assert.deepEqual(own.permissions[0].tool.locations, [{ path: '/remote/other.txt', line: 3 }]);
  assert.equal(own.permissions[0].tool.rawInput, undefined);
  // Nothing is borrowed from a different call, or for a call the transcript never saw.
  const other = reduce([toolCall({ toolCallId: 'c1', kind: 'edit', status: 'in_progress', rawInput: { file_path: '/remote/repo/a.txt' } }), permission('c2')]);
  assert.equal(other.permissions[0].tool.rawInput, undefined);
});

test('the tool row and an approval read a path from a call\'s input the same way', () => {
  assert.equal(toolInputPath({ rawInput: { file_path: '/remote/repo/a.txt' } }), '/remote/repo/a.txt');
  assert.equal(toolInputPath({ rawInput: { filePath: '/remote/repo/b.txt' } }), '/remote/repo/b.txt');
  assert.equal(toolInputPath({ rawInput: { command: 'ls' } }), '');
  assert.equal(toolInputPath({ rawInput: { truncated: true, file_path: '/remote/repo/c.txt' } }), '');
  assert.equal(toolHeaderPresentation({ kind: 'edit', title: 'Editing files', rawInput: { file_path: '/remote/repo/a.txt' } }, {}).summary, '/remote/repo/a.txt');
  assert.equal(toolHeaderPresentation({ kind: 'edit', title: 'Editing files', locations: [{ path: '/remote/repo/d.txt', line: 4 }] }, {}).summary, '/remote/repo/d.txt:4');
});
