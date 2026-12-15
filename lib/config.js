import z from '@deepseek-ai/schemastery';
import { ACP_AGENT_IDS, ACP_AGENTS, agentPermissions, isAcpAgent } from './acp-agents.js';
import { isAbsolute } from 'node:path';
import { error, remotePath, validateProfile } from './ssh.js';

export const CONFIG_VERSION = 3;
export const REMOTE_SUBAGENT_PERMISSIONS = Object.freeze(['plan', 'acceptEdits', 'bypass']);
const REMOTE_SUBAGENT_KEYS = Object.freeze(['claude', 'codex', 'pi', 'defaultWorkspaceId', 'maxDurationMinutes', 'maxResultKiB', 'maxConcurrent', 'startTimeoutSeconds']);
export function remoteSubagentDefaults() {
  return { claude: { enabled: true, permission: 'bypass' }, codex: { enabled: true, permission: 'bypass' }, pi: { enabled: true },
    defaultWorkspaceId: '', maxDurationMinutes: 0, maxResultKiB: 0, maxConcurrent: 0, startTimeoutSeconds: 90 };
}
/** Validate saved remote-subagent settings; omitted fields keep their defaults so an older profile still opens. */
export function normalizeRemoteSubagents(input) {
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) throw error('invalid_remote_subagents', 'Remote subagent settings must be an object');
  const value = input || {};
  if (Object.keys(value).some(key => !REMOTE_SUBAGENT_KEYS.includes(key))) throw error('invalid_remote_subagents', 'Unknown remote subagent settings');
  const defaults = remoteSubagentDefaults();
  function agentSettings(key) {
    const raw = value[key] == null ? {} : value[key];
    if (typeof raw !== 'object' || Array.isArray(raw)) throw error('invalid_remote_subagents', 'Invalid remote subagent Agent settings');
    const allowed = key === 'pi' ? ['enabled'] : ['enabled', 'permission'];
    if (Object.keys(raw).some(name => !allowed.includes(name))) throw error('invalid_remote_subagents', 'Invalid remote subagent Agent settings');
    const enabled = raw.enabled == null ? defaults[key].enabled : raw.enabled;
    if (typeof enabled !== 'boolean') throw error('invalid_remote_subagents', 'Invalid remote subagent enabled switch');
    if (key === 'pi') return { enabled };
    const permission = raw.permission == null ? defaults[key].permission : raw.permission;
    if (!REMOTE_SUBAGENT_PERMISSIONS.includes(permission)) throw error('invalid_remote_subagents', 'Invalid remote subagent permission');
    return { enabled, permission };
  }
  const result = { claude: agentSettings('claude'), codex: agentSettings('codex'), pi: agentSettings('pi'),
    defaultWorkspaceId: value.defaultWorkspaceId == null ? '' : value.defaultWorkspaceId,
    maxDurationMinutes: value.maxDurationMinutes == null ? 0 : value.maxDurationMinutes,
    maxResultKiB: value.maxResultKiB == null ? 0 : value.maxResultKiB,
    maxConcurrent: value.maxConcurrent == null ? 0 : value.maxConcurrent,
    startTimeoutSeconds: value.startTimeoutSeconds == null ? 90 : value.startTimeoutSeconds };
  if (typeof result.defaultWorkspaceId !== 'string' || result.defaultWorkspaceId.length > 1024 || /[\0\r\n]/.test(result.defaultWorkspaceId)) throw error('invalid_remote_subagents', 'Invalid default remote workspace');
  for (const key of ['maxDurationMinutes', 'maxResultKiB', 'maxConcurrent']) if (!Number.isSafeInteger(result[key]) || result[key] < 0) throw error('invalid_remote_subagents', 'Invalid remote subagent ' + key);
  if (!Number.isSafeInteger(result.startTimeoutSeconds) || result.startTimeoutSeconds < 1) throw error('invalid_remote_subagents', 'Invalid remote subagent startTimeoutSeconds');
  return result;
}
const RemoteSubagentAgent = z.object({ enabled: z.boolean().default(true), permission: z.string().default('bypass') });
const RemoteSubagentPi = z.object({ enabled: z.boolean().default(true) });
const RemoteSubagents = z.object({
  claude: RemoteSubagentAgent.default({ enabled: true, permission: 'bypass' }),
  codex: RemoteSubagentAgent.default({ enabled: true, permission: 'bypass' }),
  pi: RemoteSubagentPi.default({ enabled: true }),
  defaultWorkspaceId: z.string().default(''),
  maxDurationMinutes: z.number().default(0),
  maxResultKiB: z.number().default(0),
  maxConcurrent: z.number().default(0),
  startTimeoutSeconds: z.number().default(90),
});
const Backend = z.object({ type: z.union([...ACP_AGENT_IDS]).default('claude'), permission: z.string().default('acceptEdits'), model: z.string().default(''), modeId: z.string().default(''), remoteRuntimeDir: z.string().default('') });
const Worktree = z.object({ repo: z.string().default(''), path: z.string().default(''), branch: z.string().default(''), owned: z.boolean().default(false) });
const Profile = z.object({ id: z.string(), name: z.string(), host: z.string(), user: z.string(), port: z.number().default(22), authMethod: z.string().default('key'), keyPath: z.string().default(''), proxyJump: z.string().default(''), remoteRoot: z.string().default('~') });
const Workspace = z.object({ id: z.string(), profileId: z.string(), title: z.string(), remotePath: z.string(), mirrorPath: z.string(), shellWorkspaceId: z.string().default(''), backend: Backend.default(undefined), worktree: Worktree.default({ repo: '', path: '', branch: '', owned: false }) });
/** All mutable configuration lives in volatile references; edits do not restart the runtime. */
export const Config = z.object({ schemaVersion: z.number().default(CONFIG_VERSION).volatile(), profiles: z.array(Profile).default([]).volatile(), workspacesV3: z.array(Workspace).default([]).volatile(), preventHostSleep: z.boolean().default(true).volatile(), kerberosAutoRefresh: z.boolean().default(false).volatile(), remoteSubagents: RemoteSubagents.default(remoteSubagentDefaults()).volatile() });

export function normalizeBackend(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error('invalid_backend', 'backend must be an object');
  if (Object.keys(input).some(key => !['type', 'permission', 'model', 'modeId', 'remoteRuntimeDir'].includes(key))) throw error('backend_schema_unsupported', 'Unknown backend configuration fields');
  const value = { type: input.type ?? 'dsh', permission: input.permission ?? 'acceptEdits', model: input.model ?? '', modeId: input.modeId ?? '', remoteRuntimeDir: input.remoteRuntimeDir ?? '' };
  // Runtime snapshots also use default when no Host auto-approval mode is
  // confirmed. Preserve that fact on reopen; never replace it with bypass.
  if (!(value.type === 'dsh' || isAcpAgent(value.type)) || !['default', 'plan', 'acceptEdits', 'bypass'].includes(value.permission)) throw error('invalid_backend', 'Invalid backend type or permission');
  for (const key of ['model', 'modeId', 'remoteRuntimeDir']) if (typeof value[key] !== 'string' || /[\0\r\n]/.test(value[key]) || value[key].length > 1024) throw error('invalid_backend', 'Invalid backend ' + key);
  if (value.remoteRuntimeDir) remotePath(value.remoteRuntimeDir);
  return value;
}
export function normalizeRemoteBackend(input = {}) {
  const backend = normalizeBackend({ type: 'claude', ...input });
  if (!isAcpAgent(backend.type)) throw error('invalid_remote_backend', 'Remote workspaces require ' + ACP_AGENT_IDS.map(id => ACP_AGENTS[id].label).join(', ') + '; native DSH belongs to local workspaces');
  return backend;
}
export function validateSessionBackendSelection(input) {
  const permissions = agentPermissions(input?.type);
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['type', 'permission'].includes(key))
      || !isAcpAgent(input.type) || !permissions.includes(input.permission)) {
    throw error('invalid_remote_backend', 'Unsupported agent or permission. ' + ACP_AGENT_IDS.map(id => ACP_AGENTS[id].label + ': ' + agentPermissions(id).join(', ')).join('; '));
  }
  return normalizeBackend(input);
}
export function normalizeWorktreeRecord(value) {
  if (value == null || value.owned === false) return null;
  if (value.owned !== true || !value.repo?.startsWith('/') || !value.path?.startsWith('/') || value.path === value.repo || !value.branch || /[\0\r\n]/.test(value.repo + value.path + value.branch)) throw error('invalid_worktree_record', 'Invalid owned worktree record');
  return { repo: value.repo, path: value.path, branch: value.branch, owned: true };
}
export function validateWorkspace(value) {
  if (!value || !['id', 'profileId', 'title', 'mirrorPath'].every(key => typeof value[key] === 'string' && value[key]) || !isAbsolute(value.mirrorPath)) throw error('invalid_workspace', 'Invalid workspace record');
  return { id: value.id, profileId: value.profileId, title: value.title, mirrorPath: value.mirrorPath, shellWorkspaceId: value.shellWorkspaceId || '', remotePath: remotePath(value.remotePath), ...(value.backend === undefined ? {} : { backend: normalizeRemoteBackend(value.backend) }), ...(normalizeWorktreeRecord(value.worktree) ? { worktree: normalizeWorktreeRecord(value.worktree) } : {}) };
}
export function publicProfile(value) { return validateProfile(value); }
export function createConfiguration(ctx, config) {
  for (const key of ['schemaVersion', 'profiles', 'workspacesV3']) if (typeof config[key]?.get !== 'function') throw error('configuration_contract', 'Modern DSH volatile configuration is required');
  function snapshot() {
    if (config.schemaVersion.get() !== CONFIG_VERSION) throw error('configuration_schema_unsupported', 'Unsupported remote SSH configuration version');
    return { schemaVersion: CONFIG_VERSION, profiles: structuredClone(config.profiles.get()), workspaces: structuredClone(config.workspacesV3.get()),
      preventHostSleep: typeof config.preventHostSleep?.get === 'function' ? config.preventHostSleep.get() !== false : true,
      kerberosAutoRefresh: typeof config.kerberosAutoRefresh?.get === 'function' ? config.kerberosAutoRefresh.get() === true : false,
      remoteSubagents: normalizeRemoteSubagents(typeof config.remoteSubagents?.get === 'function' ? config.remoteSubagents.get() : undefined) };
  }
  let tail = Promise.resolve();
  const listeners = new Set();
  // Told after a change has been saved, with what is saved now. Whatever is derived from the
  // configuration — the terminal launcher's files — keeps up from this one place.
  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  function update(change) {
    const task = tail.then(async () => {
      const before = snapshot(); const next = await change(before);
      next.profiles = next.profiles.map(validateProfile); next.workspaces = next.workspaces.map(validateWorkspace);
      next.remoteSubagents = normalizeRemoteSubagents(next.remoteSubagents);
      if (!ctx.fiber.entry || !ctx.configEditor?.edit) throw error('configuration_unavailable', 'The profile config editor is unavailable');
      await ctx.configEditor.edit(ctx.fiber.entry, current => ({ ...current, schemaVersion: CONFIG_VERSION, profiles: next.profiles, workspacesV3: next.workspaces, preventHostSleep: next.preventHostSleep !== false, kerberosAutoRefresh: next.kerberosAutoRefresh === true, remoteSubagents: next.remoteSubagents }));
      const saved = snapshot();
      for (const listener of listeners) { try { listener(saved); } catch { /* a listener cannot undo a saved change */ } }
      return saved;
    });
    tail = task.catch(() => {}); return task;
  }
  return { snapshot, update, subscribe, profile(id) { const found = snapshot().profiles.find(p => p.id === id); if (!found) throw error('profile_not_found', 'SSH profile not found'); return validateProfile(found); } };
}
