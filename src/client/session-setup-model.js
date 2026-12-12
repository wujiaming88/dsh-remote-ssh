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
  return { type, permission: defaultPermissionForAgent(type), confirmBypass: false };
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
  return { value: { sessionId, backend: { type: form.type, permission: form.permission },
    ...(form.permission === 'bypass' ? { confirmBypass: true } : {}) } };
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
