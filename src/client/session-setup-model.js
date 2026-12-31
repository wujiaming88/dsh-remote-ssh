import { ACP_AGENTS, agentPermissions } from '../../lib/acp-agents.js';
export function createFreshSession({ createSession, openSession, beginNavigation, changed }) {
  let alive = true, pending = false, createdId = null;
  return {
    async run(workspaceId) {
      if (!alive || pending) return;
      const navigation = beginNavigation(); pending = true; changed({ busy: true, error: null });
      try {
        const id = createdId || await createSession({ workspaceId });
        if (!alive) return;
        createdId = id;
        if (!navigation.aborted) await openSession(id);
      } catch (error) {
        if (alive && !navigation.aborted) changed({ busy: false, error });
      } finally {
        pending = false;
        if (alive) changed({ busy: false });
      }
    },
    dispose() { alive = false; },
  };
}

export function permissionValuesForAgent(type) { return agentPermissions(type); }
export function defaultPermissionForAgent(type) { return ACP_AGENTS[type]?.defaultPermission ?? 'acceptEdits'; }
export function sessionFormForAgent(type) {
  return { type, permission: defaultPermissionForAgent(type), confirmBypass: false, model: '', reasoningEffort: '', systemPrompt: '',
    modeId: '', systemPromptMode: 'append', additionalDirectoriesText: '', mcpServersText: '', resumeSessionId: '' };
}
// An agent whose permissions read differently from the general wording has
// its own labels; an agent with a single permission names only that one.
const AGENT_PERMISSION_LABELS = Object.freeze({ codex: 'session.setup.codex.', pi: 'session.setup.pi.', traecli: 'session.setup.traecli.', hermes: 'session.setup.hermes.' });
export function permissionMessageKey(type, permission) {
  const prefix = AGENT_PERMISSION_LABELS[type];
  if (prefix) return prefix + (permissionValuesForAgent(type).length === 1 ? 'default' : permission);
  return 'rssh.flow.' + permission;
}

// An agent whose modes govern file edits only (`modeScope` in the catalog) is
// said so under its permissions: what a mode is set to decides nothing about
// whether a terminal command asks first. The sentence is shown for that agent
// alone; no other agent has it.
export function permissionScopeKey(type) { return ACP_AGENTS[type]?.modeScope === 'edits' ? 'session.setup.modeScopeEdits' : ''; }

export function sessionBackendPayload(sessionId, form) {
  if (!sessionId || !permissionValuesForAgent(form.type).includes(form.permission)) return { error: 'invalid' };
  if (form.permission === 'bypass' && form.confirmBypass !== true) return { error: 'bypassConfirm' };
  const backend = { type: form.type, permission: form.permission };
  if (typeof form.model === 'string' && form.model) backend.model = form.model;
  if (typeof form.reasoningEffort === 'string' && form.reasoningEffort) backend.reasoningEffort = form.reasoningEffort;
  if (typeof form.systemPrompt === 'string' && form.systemPrompt.trim()) backend.systemPrompt = form.systemPrompt;
  if (typeof form.modeId === 'string' && form.modeId) backend.modeId = form.modeId;
  if (form.systemPromptMode === 'override') {
    if (!(typeof form.systemPrompt === 'string' && form.systemPrompt.trim())) return { error: 'overridePrompt' };
    backend.systemPromptMode = 'override';
  }
  if (typeof form.additionalDirectoriesText === 'string' && form.additionalDirectoriesText.trim()) {
    const directories = form.additionalDirectoriesText.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (!directories.length || directories.length > 16 || directories.some(value => value.length > 1024 || !value.startsWith('/') || /[\u0000-\u001f\u007f]/.test(value))) return { error: 'directories' };
    backend.additionalDirectories = directories;
  }
  if (typeof form.mcpServersText === 'string' && form.mcpServersText.trim()) {
    let servers;
    try { servers = JSON.parse(form.mcpServersText); } catch { return { error: 'mcp' }; }
    if (!Array.isArray(servers) || servers.some(server => !server || typeof server !== 'object' || typeof server.name !== 'string' || !server.name || typeof server.type !== 'string')) return { error: 'mcp' };
    backend.mcpServers = servers;
  }
  if (typeof form.resumeSessionId === 'string' && form.resumeSessionId.trim()) backend.resumeSessionId = form.resumeSessionId.trim();
  if (typeof form.runtimeProfileId === 'string' && form.runtimeProfileId) backend.runtimeProfileId = form.runtimeProfileId;
  return { value: { sessionId, backend,
    ...(form.permission === 'bypass' ? { confirmBypass: true } : {}) } };
}

function selectOptions(option) {
  const out = [];
  for (const item of Array.isArray(option?.options) ? option.options : []) {
    if (item && Array.isArray(item.options)) {
      for (const entry of item.options) if (entry && entry.value !== undefined) out.push({ id: String(entry.value), label: String(entry.name || entry.value) });
    } else if (item && item.value !== undefined) out.push({ id: String(item.value), label: String(item.name || item.value) });
  }
  return out;
}

/** What a v2 options preview can offer before a session exists: model and thinking level are common to Claude, Codex and Pi. */
export function previewChoices(result) {
  const configOptions = Array.isArray(result?.configOptions) ? result.configOptions : [];
  const find = (ids, category) => configOptions.find(option => option && (option.category === category || ids.includes(String(option.id ?? option.configId ?? ''))));
  const describe = option => {
    if (!option) return null;
    const options = selectOptions(option);
    return { configId: String(option.id ?? option.configId ?? ''), label: String(option.name || ''), currentValue: option.currentValue === undefined ? '' : String(option.currentValue), options };
  };
  return {
    model: describe(find(['model'], 'model')),
    reasoning: describe(find(['effort', 'thought_level', 'reasoning_effort'], 'thought_level')),
    mode: describe(find(['mode'], 'mode')),
    features: result?.features && typeof result.features === 'object' ? result.features : {},
  };
}

// Selection is explicitly submitted, never inferred from mounting a conversation.
// A closed/replaced form cannot refresh another session with a late result.
export function createSessionSelection({ request, changed, selected }) {
  let alive = true, pending = false, generation = 0;
  return {
    async submit(value) {
      if (!alive || pending) return;
      const token = ++generation; pending = true; changed({ busy: true, error: null });
      try {
        const result = await request('selectSessionBackend', value);
        if (!alive || token !== generation) return;
        if (!result?.ok) { changed({ busy: false, error: result }); return; }
        selected(result);
      } catch (error) {
        if (alive && token === generation) changed({ busy: false, error });
      } finally {
        if (alive && token === generation) pending = false;
      }
    },
    dispose() { alive = false; generation++; },
  };
}
