import {ACP_AGENTS} from '../lib/acp-agents.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { sessionBackendPayload, createSessionSelection, createFreshSession, permissionValuesForAgent, defaultPermissionForAgent, sessionFormForAgent, permissionMessageKey, previewChoices } from '../src/client/session-setup-model.js';

const form = { type: 'claude', permission: 'acceptEdits', confirmBypass: false };
test('Agent selection is session scoped, explicit, and validates each Agent capability', () => {
  for (const type of ['claude', 'codex']) {
    assert.deepEqual(sessionBackendPayload('s', { ...form, type }).value, { sessionId: 's', backend: { type, permission: 'acceptEdits' } });
  }
  assert.deepEqual(sessionBackendPayload('s', { type: 'pi', permission: 'default' }).value,
    { sessionId: 's', backend: { type: 'pi', permission: 'default' } });
  for (const patch of [{ type: '' }, { type: 'dsh' }, { type: 'unknown' }, { permission: 'unknown' }, { type: 'claude', permission: 'default' }]) {
    assert.equal(sessionBackendPayload('s', { ...form, ...patch }).error, 'invalid');
  }
  for (const permission of ['plan', 'acceptEdits', 'bypass']) assert.equal(sessionBackendPayload('s', { type: 'pi', permission, confirmBypass: true }).error, 'invalid');
  assert.equal(sessionBackendPayload('', form).error, 'invalid');
  assert.deepEqual(sessionBackendPayload('s', { ...form, model: 'm2', reasoningEffort: 'low', systemPrompt: ' Rules ' }).value.backend,
    { type: 'claude', permission: 'acceptEdits', model: 'm2', reasoningEffort: 'low', systemPrompt: ' Rules ' });
  const advanced = sessionBackendPayload('s', { ...form, modeId: 'auto', systemPrompt: 'Only this', systemPromptMode: 'override',
    additionalDirectoriesText: '/one\n/two\n', mcpServersText: '[{"name":"m","type":"http","url":"https://example.test"}]', resumeSessionId: 'remote-1' });
  assert.deepEqual(advanced.value.backend, { type: 'claude', permission: 'acceptEdits', systemPrompt: 'Only this', systemPromptMode: 'override',
    modeId: 'auto', additionalDirectories: ['/one', '/two'], mcpServers: [{ name: 'm', type: 'http', url: 'https://example.test' }], resumeSessionId: 'remote-1' });
  assert.equal(sessionBackendPayload('s', { ...form, systemPromptMode: 'override' }).error, 'overridePrompt');
  assert.equal(sessionBackendPayload('s', { ...form, additionalDirectoriesText: 'relative' }).error, 'directories');
  assert.equal(sessionBackendPayload('s', { ...form, additionalDirectoriesText: '/' + 'a'.repeat(1100) }).error, 'directories');
  assert.equal(sessionBackendPayload('s', { ...form, mcpServersText: 'not json' }).error, 'mcp');
  assert.equal(sessionBackendPayload('s', { ...form, mcpServersText: '{"name":"m"}' }).error, 'mcp');
  assert.equal(sessionBackendPayload('s', { ...form, mcpServersText: '[{"type":"http"}]' }).error, 'mcp');
});
test('Preview choices flatten grouped selects and omit capabilities the Agent did not advertise', () => {
  const choices = previewChoices({ configOptions: [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }, { name: 'More', options: [{ value: 'm2', name: 'M2' }] }] },
    { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'plan', options: [{ value: 'plan', name: 'Plan' }] }
  ] });
  assert.deepEqual(choices.model, { configId: 'model', label: 'Model', currentValue: 'm1', options: [{ id: 'm1', label: 'M1' }, { id: 'm2', label: 'M2' }] });
  assert.deepEqual(choices.reasoning, { configId: 'effort', label: 'Effort', currentValue: 'high', options: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }] });
  assert.deepEqual(previewChoices({ configOptions: [] }), { model: null, reasoning: null, mode: null, features: {} });
  assert.deepEqual(previewChoices(null), { model: null, reasoning: null, mode: null, features: {} });
  const full = previewChoices({ features: { additionalDirectories: true }, configOptions: [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'auto', options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] }
  ] });
  assert.deepEqual(full.mode, { configId: 'mode', label: 'Mode', currentValue: 'auto', options: [{ id: 'default', label: 'Default' }, { id: 'auto', label: 'Auto' }] });
  assert.deepEqual(full.features, { additionalDirectories: true });
});
test('Permission catalogs, defaults, labels and Agent switches preserve real backend semantics', () => {
  assert.deepEqual(permissionValuesForAgent('claude'), ['plan', 'acceptEdits', 'bypass']);
  assert.deepEqual(permissionValuesForAgent('codex'), ['plan', 'acceptEdits', 'bypass']);
  assert.deepEqual(permissionValuesForAgent('pi'), ['default']);
  assert.deepEqual(permissionValuesForAgent('unknown'), []);
  assert.equal(defaultPermissionForAgent('pi'), 'default');
  const blankForm = { confirmBypass: false, model: '', reasoningEffort: '', systemPrompt: '', modeId: '', systemPromptMode: 'append', additionalDirectoriesText: '', mcpServersText: '', resumeSessionId: '' };
  assert.deepEqual(sessionFormForAgent('codex'), { type: 'codex', permission: 'acceptEdits', ...blankForm });
  assert.deepEqual(sessionFormForAgent('pi'), { type: 'pi', permission: 'default', ...blankForm });
  assert.equal(permissionMessageKey('claude', 'plan'), 'rssh.flow.plan');
  assert.equal(permissionMessageKey('codex', 'plan'), 'session.setup.codex.plan');
  assert.equal(permissionMessageKey('codex', 'acceptEdits'), 'session.setup.codex.acceptEdits');
  assert.equal(permissionMessageKey('codex', 'bypass'), 'session.setup.codex.bypass');
  assert.equal(permissionMessageKey('pi', 'default'), 'session.setup.pi.default');
});
test('Bypass needs a fresh explicit confirmation; safe modes never forward it', () => {
  for (const confirmBypass of [false, undefined, 'true', 1]) assert.equal(sessionBackendPayload('s', { ...form, permission: 'bypass', confirmBypass }).error, 'bypassConfirm');
  assert.equal(sessionBackendPayload('s', { ...form, permission: 'bypass', confirmBypass: true }).value.confirmBypass, true);
  assert.equal(sessionBackendPayload('s', { ...form, permission: 'plan', confirmBypass: true }).value.confirmBypass, undefined);
});
function fixture() {
  const calls = [], states = [], results = [];
  const selection = createSessionSelection({ request: (method, args) => new Promise((resolve, reject) => calls.push({ method, args, resolve, reject })), changed: state => states.push(state), selected: result => results.push(result) });
  return { selection, calls, states, results };
}
test('No request on mounting; duplicate submits are coalesced; success refreshes selection', async () => {
  const f = fixture(), value = sessionBackendPayload('s', form).value;
  assert.equal(f.calls.length, 0);
  const pending = f.selection.submit(value);
  await f.selection.submit(value);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].method, 'selectSessionBackend');
  assert.deepEqual(f.calls[0].args, value); assert.equal(f.states.at(-1).busy, true);
  const result = { ok: true, sessionId: 's' }; f.calls[0].resolve(result); await pending;
  assert.deepEqual(f.results, [result]);
});
test('Host rejection and network failure preserve the form and allow retry', async () => {
  const f = fixture(), value = sessionBackendPayload('s', form).value;
  let pending = f.selection.submit(value); const denied = { ok: false, error: { code: 'session_archived', message: 'archived' } };
  f.calls[0].resolve(denied); await pending;
  assert.deepEqual(f.states.at(-1), { busy: false, error: denied }); assert.equal(f.results.length, 0);
  pending = f.selection.submit(value); const error = new Error('offline'); f.calls[1].reject(error); await pending;
  assert.deepEqual(f.states.at(-1), { busy: false, error });
  pending = f.selection.submit(value); f.calls[2].resolve({ ok: true }); await pending; assert.equal(f.results.length, 1);
});
test('Navigating away discards late success or failure; a replacement is independent', async () => {
  for (const result of [{ ok: true }, { ok: false }]) {
    const f = fixture(); const pending = f.selection.submit(sessionBackendPayload('a', form).value);
    f.selection.dispose(); const count = f.states.length; f.calls[0].resolve(result); await pending;
    assert.equal(f.results.length, 0); assert.equal(f.states.length, count);
    await f.selection.submit({ sessionId: 'b' }); assert.equal(f.calls.length, 1);
  }
});
test('Fresh-session creation omits named blank reuse and coalesces duplicate clicks', async () => {
  const calls = [], opened = [], states = [];
  let resolve;
  const action = createFreshSession({ createSession: args => { calls.push(args); return new Promise(done => { resolve = done; }); },
    openSession: id => opened.push(id), beginNavigation: () => new AbortController().signal, changed: state => states.push(state) });
  const pending = action.run('w'); await action.run('w');
  assert.deepEqual(calls, [{ workspaceId: 'w' }]);
  resolve('new-id'); await pending; assert.deepEqual(opened, ['new-id']);
  assert.equal(states.at(-1).busy, false);
});
test('Later navigation intent or component disposal suppresses late session opening', async () => {
  for (const cancel of ['navigation', 'dispose']) {
    const navigation = new AbortController(); let resolve; const opened = [];
    const action = createFreshSession({ createSession: () => new Promise(done => { resolve = done; }), openSession: id => opened.push(id),
      beginNavigation: () => navigation.signal, changed: () => {} });
    const pending = action.run('w');
    if (cancel === 'navigation') navigation.abort(); else action.dispose();
    resolve('new-id'); await pending; assert.deepEqual(opened, []);
  }
});
test('Opening failure retains the created identity for explicit retry', async () => {
  let creates = 0, opens = 0; const states = [];
  const action = createFreshSession({ createSession: async () => { creates++; return 'new-id'; },
    openSession: id => { assert.equal(id, 'new-id'); if (++opens === 1) throw new Error('open failed'); },
    beginNavigation: () => new AbortController().signal, changed: state => states.push(state) });
  await action.run('w'); assert.ok(states.some(state => state.error?.message === 'open failed'));
  await action.run('w'); assert.equal(creates, 1); assert.equal(opens, 2);
});
test('Setup UI stays localized and accessible and cannot mount the runtime before selection', () => {
  const source = readFileSync(new URL('../src/client/session-setup.js', import.meta.url), 'utf8');
  parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  assert.match(source, /type: ''/); assert.match(source, /key === 'permission' \? \{ confirmBypass: false, modeId: '' \}/);
  assert.match(source, /h\(Select,/); assert.match(source, /h\(ui\.Modal,/); assert.match(source, /h\(ui\.Checkbox,/);
  // The trigger of the Agent choice carries the chosen Agent's own mark, where a generic icon once stood; each row of its menu carries its Agent's.
  assert.match(source, /icon: form\.type \? h\(AgentMark, \{ agent: form\.type \}\) : h\(NativeIcon, \{ name: 'agent-preset-outline', size: 16 \}\)/); assert.match(source, /icon: h\(AgentMark, \{ agent: id \}\)/); assert.match(source, /name: 'permission'/);
  assert.doesNotMatch(source, /ui\.SelectField/);
  assert.match(source, /type: 'submit'/); assert.match(source, /role: 'alert'/);
  assert.match(source, /invalidPermission\s*=\s*!!form\.type/); assert.match(source, /invalidPermission\s*\|\| form\.permission === 'bypass'/);
  // The screen names both choices with short labels and keeps its own prose to a line that is read at a glance.
  assert.match(source, /'session\.setup\.agentField': 'Agent'/); assert.match(source, /'session\.setup\.permissionField': '权限模式'/);
  assert.match(source, /'session\.setup\.description': '选择 Agent 和权限'/);
  // The fixed-Agent sentence is gone, and the page is one card: a workspace row heading two bounded fields and the primary action alone in its footer.
  assert.doesNotMatch(source, /'session\.setup\.fixed'|开始后不可更换 Agent|The Agent cannot be changed after starting/);
  assert.match(source, /\.rssh-session-setup-form\{[^}]*max-width:560px/);
  assert.match(source, /\.rssh-session-setup-workspace\{[^}]*border-bottom:1px solid var\(--dsw-alias-border-l1\)/);
  assert.match(source, /\.rssh-session-setup-field \.rssh-selector\{[^}]*height:40px;[^}]*border:1px solid var\(--dsw-alias-border-l2\)/);
  assert.match(source, /\.rssh-session-setup-actions\{[^}]*justify-content:flex-end[^}]*border-top:1px solid var\(--dsw-alias-border-l1\)/);
  assert.doesNotMatch(source, /\.rssh-session-setup-fixed/);
  assert.doesNotMatch(source, /不会改变工作区或其他会话/);
  assert.match(source, /session\.setup\.riskAcknowledge.*permissionMessageKey\(form\.type, 'bypass'\)/s);
  assert.match(source, /backend.archived === true/); assert.match(source, /return \(\) => selection.dispose\(\)/);
  assert.doesNotMatch(source, /acpStart|acpResume|new SessionClient|@deepseek-ai\/dsh-client|#[0-9a-fA-F]{3,8}/);
  const workspace = readFileSync(new URL('../src/client/workspaces.js', import.meta.url), 'utf8');
  assert.doesNotMatch(workspace, /form\.type|form\.permission|form\.confirmBypass/);
  const index = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8');
  assert.match(index, /routing.phase === 'selection' \? h\(SessionSetup, \{ key: props.sessionId/);
});
test('Pi uses only its disclosed autonomous policy instead of fake Claude permissions', () => {
  const source = readFileSync(new URL('../src/client/session-setup.js', import.meta.url), 'utf8');
  // The agent list, Pi included, is read from the one catalog.
  // The names are still the catalog's own; what was added is each Agent's mark beside its name.
  assert.match(source, /const agentIds = backend\.hostRuntime \? HOST_RUNTIME_AGENT_IDS : ACP_AGENT_IDS;/);
  assert.match(source, /agentIds\.map\(id => \(\{ id, label: ACP_AGENTS\[id\]\.label, icon: h\(AgentMark, \{ agent: id \}\) \}\)\)/);
  assert.equal(ACP_AGENTS.pi.label, 'Pi');
  assert.match(source, /session\.setup\.piPermission/);
  assert.match(source, /form\.type === 'pi'/);
  assert.match(source, /session\.setup\.pi\.default/);
  assert.doesNotMatch(source, /\['plan', 'acceptEdits', 'bypass'\]\.map/);
});

test('The confirmation names the mode as its Agent does, and says only what the plugin does', () => {
  const source = readFileSync(new URL('../src/client/session-setup.js', import.meta.url), 'utf8');
  const workspace = readFileSync(new URL('../src/client/workspaces.js', import.meta.url), 'utf8');
  // The title is built from the name the selector and the checkbox already show, not chosen between two Agents.
  assert.match(source, /title: t\('session\.setup\.riskTitle', \{ mode: t\(permissionMessageKey\(form\.type, 'bypass'\)\) \}\)/);
  assert.doesNotMatch(source, /form\.type === 'codex' \? 'session\.setup\.|claudeRiskTitle|codexRiskTitle|bypassConfirm'\s*\)/);
  assert.match(source, /bypassConfirm: 'session\.setup\.riskAcknowledge'/);
  assert.match(source, /payload\.error === 'bypassConfirm' \? \{ mode: t\(permissionMessageKey\(form\.type, 'bypass'\)\) \} : \{\}/);
  // The messages as the reader holds them, in each language, read from the two files that define them.
  const tables = text => { const zh = text.indexOf('zh: {'), en = text.indexOf('en: {'); assert.ok(zh >= 0 && en > zh);
    const read = block => Object.fromEntries([...block.matchAll(/'([a-z]+(?:\.[a-zA-Z]+)+)':\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)].map(m => [m[1], m[2] ?? m[3]]));
    return { zh: read(text.slice(zh, en)), en: read(text.slice(en)) }; };
  const setup = tables(source), flow = tables(workspace);
  const agents = Object.keys(ACP_AGENTS).filter(type => permissionValuesForAgent(type).includes('bypass'));
  assert.deepEqual(agents, ['claude', 'codex', 'traecli', 'hermes']);
  for (const type of agents) {
    const key = permissionMessageKey(type, 'bypass');
    for (const lang of ['zh', 'en']) {
      const label = setup[lang][key] ?? flow[lang][key], title = setup[lang]['session.setup.riskTitle'];
      assert.ok(label && title, `${type} ${lang}: a name for the permission and a title`);
      const shown = title.replace('{mode}', label);
      assert.ok(shown.includes(label), `${type} ${lang}: the title names the mode as this Agent does — ${shown}`);
      // "Bypass" is the name of one Agent's mode; it is not put on another.
      if (type !== 'claude') assert.doesNotMatch(shown, /Bypass/, `${type} ${lang}: ${shown}`);
      assert.doesNotMatch(flow[lang]['rssh.flow.bypassWarning'], /Bypass/i, `${lang}: the description names no Agent's mode`);
    }
  }
  // What the description does say is the plugin's own doing under this permission, the same for every Agent.
  assert.match(flow.zh['rssh.flow.bypassWarning'], /审批请求由插件自动允许/);
  assert.match(flow.en['rssh.flow.bypassWarning'], /approval requests from the Agent are allowed by the plugin/);
});
