import z from '@deepseek-ai/schemastery';
import { ACP_AGENT_IDS, ACP_AGENTS, agentPermissions, isAcpAgent, HOST_RUNTIME_AGENT_IDS } from './acp-agents.js';
import { isAbsolute } from 'node:path';
import { error, remotePath, validateProfile } from './ssh.js';

export const CONFIG_VERSION = 3;
export const REMOTE_SUBAGENT_PERMISSIONS = Object.freeze(['plan', 'acceptEdits', 'bypass']);
const REMOTE_SUBAGENT_KEYS = Object.freeze(['claude', 'codex', 'pi', 'defaultWorkspaceId', 'maxDurationMinutes', 'maxResultKiB', 'maxConcurrent', 'maxConcurrentPerHost', 'startTimeoutSeconds']);
export function remoteSubagentDefaults() {
  return { claude: { enabled: true, permission: 'bypass' }, codex: { enabled: true, permission: 'bypass' }, pi: { enabled: true },
    defaultWorkspaceId: '', maxDurationMinutes: 0, maxResultKiB: 0, maxConcurrent: 4, maxConcurrentPerHost: 2, startTimeoutSeconds: 90 };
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
    // Unset means the production default; an explicit 0 keeps the earlier unlimited behaviour.
    maxConcurrent: value.maxConcurrent == null ? 4 : value.maxConcurrent,
    maxConcurrentPerHost: value.maxConcurrentPerHost == null ? 2 : value.maxConcurrentPerHost,
    startTimeoutSeconds: value.startTimeoutSeconds == null ? 90 : value.startTimeoutSeconds };
  if (typeof result.defaultWorkspaceId !== 'string' || result.defaultWorkspaceId.length > 1024 || /[\0\r\n]/.test(result.defaultWorkspaceId)) throw error('invalid_remote_subagents', 'Invalid default remote workspace');
  for (const key of ['maxDurationMinutes', 'maxResultKiB', 'maxConcurrent', 'maxConcurrentPerHost']) if (!Number.isSafeInteger(result[key]) || result[key] < 0) throw error('invalid_remote_subagents', 'Invalid remote subagent ' + key);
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
  maxConcurrent: z.number().default(4),
  maxConcurrentPerHost: z.number().default(2),
  startTimeoutSeconds: z.number().default(90),
});
export const OWNER_SLEEP_KEYS = Object.freeze(['enabled', 'autoAgents', 'minPromptedTurns', 'idleMs', 'detachedIdleMs', 'residentOwnersPerHost', 'residentOwnersGlobal', 'memoryHighWaterBytes', 'hardQuota', 'sweepIntervalMs', 'hibernateSpacingMs', 'wakeConcurrencyPerHost', 'wakeConcurrencyGlobal', 'wakeRetryJitter', 'verifyPerSweepPerHost']);
const OWNER_SLEEP_INTEGERS = Object.freeze(['minPromptedTurns', 'idleMs', 'detachedIdleMs', 'residentOwnersPerHost', 'residentOwnersGlobal', 'memoryHighWaterBytes', 'sweepIntervalMs', 'hibernateSpacingMs', 'wakeConcurrencyPerHost', 'wakeConcurrencyGlobal', 'verifyPerSweepPerHost']);
const OWNER_SLEEP_DEFAULTS = Object.freeze({ enabled: false, autoAgents: Object.freeze(['claude', 'codex', 'pi', 'traecli', 'hermes']), minPromptedTurns: 1, idleMs: 1_800_000, detachedIdleMs: 0,
  residentOwnersPerHost: 0, residentOwnersGlobal: 0, memoryHighWaterBytes: 4 * 1024 ** 3, hardQuota: false, sweepIntervalMs: 60_000, hibernateSpacingMs: 5000,
  // Two wakes at once per host: measured on devbox, three sleeping conversations then wake in 6.2–6.7 s instead of 9.6 s,
  // with a 1 MiB read meanwhile at 1.2–1.4 s and no failure.
  wakeConcurrencyPerHost: 2, wakeConcurrencyGlobal: 2, wakeRetryJitter: 0.25, verifyPerSweepPerHost: 2 });
export function ownerSleepDefaults() { return { ...OWNER_SLEEP_DEFAULTS, autoAgents: [...OWNER_SLEEP_DEFAULTS.autoAgents] }; }
/** Validate saved owner-sleep settings (lib/owner-governor.js); omitted fields keep their defaults, so an older profile still opens. */
export function normalizeOwnerSleep(input) {
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) throw error('invalid_owner_sleep', 'Owner sleep settings must be an object');
  const value = input || {};
  if (Object.keys(value).some(key => !OWNER_SLEEP_KEYS.includes(key))) throw error('invalid_owner_sleep', 'Unknown owner sleep settings');
  const defaults = ownerSleepDefaults(), result = {};
  for (const key of OWNER_SLEEP_KEYS) result[key] = value[key] == null ? defaults[key] : value[key];
  if (typeof result.enabled !== 'boolean' || typeof result.hardQuota !== 'boolean') throw error('invalid_owner_sleep', 'Invalid owner sleep switch');
  // The allow-list names Agents; an unknown name never matches and is harmless, a malformed one is refused.
  if (!Array.isArray(result.autoAgents) || result.autoAgents.length > 32 || new Set(result.autoAgents).size !== result.autoAgents.length
      || result.autoAgents.some(agent => typeof agent !== 'string' || !agent || agent.length > 64 || /[\s\0]/.test(agent))) throw error('invalid_owner_sleep', 'Invalid owner sleep Agent allow-list');
  result.autoAgents = [...result.autoAgents];
  for (const key of OWNER_SLEEP_INTEGERS) if (!Number.isSafeInteger(result[key]) || result[key] < 0) throw error('invalid_owner_sleep', 'Invalid owner sleep ' + key);
  if (result.detachedIdleMs !== 0 && (result.detachedIdleMs < 60_000 || result.detachedIdleMs > 86_400_000)) throw error('invalid_owner_sleep', 'Detached owner sleep must be off or between one minute and one day');
  if (!Number.isFinite(result.wakeRetryJitter) || result.wakeRetryJitter < 0 || result.wakeRetryJitter > 1) throw error('invalid_owner_sleep', 'Invalid owner sleep wakeRetryJitter');
  return result;
}
const OwnerSleep = z.object({ enabled: z.boolean().default(false), autoAgents: z.array(z.string()).default(OWNER_SLEEP_DEFAULTS.autoAgents), minPromptedTurns: z.number().default(1),
  idleMs: z.number().default(1_800_000), detachedIdleMs: z.number().default(0), residentOwnersPerHost: z.number().default(0), residentOwnersGlobal: z.number().default(0), memoryHighWaterBytes: z.number().default(4 * 1024 ** 3),
  hardQuota: z.boolean().default(false), sweepIntervalMs: z.number().default(60_000), hibernateSpacingMs: z.number().default(5000), wakeConcurrencyPerHost: z.number().default(2),
  wakeConcurrencyGlobal: z.number().default(2), wakeRetryJitter: z.number().default(0.25), verifyPerSweepPerHost: z.number().default(2) });
export function hostRuntimeDefaults() { return { defaultProfileId: '', autoContinue: false, keepAwake: true }; }
export function normalizeHostRuntime(input) {
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) throw error('invalid_host_runtime', 'Host runtime settings must be an object');
  const value = input || {};
  if (Object.keys(value).some(key => !['defaultProfileId', 'autoContinue', 'keepAwake'].includes(key))) throw error('invalid_host_runtime', 'Unknown Host runtime settings');
  const result = { ...hostRuntimeDefaults(), ...value };
  if (typeof result.defaultProfileId !== 'string' || result.defaultProfileId.length > 1024 || /[\0\r\n]/.test(result.defaultProfileId)) throw error('invalid_host_runtime', 'Invalid default Host runtime profile');
  if (typeof result.autoContinue !== 'boolean' || typeof result.keepAwake !== 'boolean') throw error('invalid_host_runtime', 'Invalid Host runtime switch');
  return result;
}
const HostRuntime = z.object({ defaultProfileId: z.string().default(''), autoContinue: z.boolean().default(false), keepAwake: z.boolean().default(true) });
const Backend = z.object({ type: z.union([...ACP_AGENT_IDS]).default('claude'), permission: z.string().default('acceptEdits'), model: z.string().default(''), modeId: z.string().default(''), reasoningEffort: z.string().default(''), systemPrompt: z.string().default(''), remoteRuntimeDir: z.string().default(''),
  additionalDirectories: z.any(), mcpServers: z.any(), systemPromptMode: z.any(), resumeSessionId: z.any(), runtimeProfileId: z.any() });
const Worktree = z.object({ repo: z.string().default(''), path: z.string().default(''), branch: z.string().default(''), owned: z.boolean().default(false) });
const Profile = z.object({ id: z.string(), name: z.string(), host: z.string(), user: z.string(), port: z.number().default(22), authMethod: z.string().default('key'), keyPath: z.string().default(''), proxyJump: z.string().default(''), remoteRoot: z.string().default('~') });
const Workspace = z.object({ id: z.string(), profileId: z.string(), title: z.string(), remotePath: z.string(), mirrorPath: z.string(), shellWorkspaceId: z.string().default(''), mode: z.string().default('remote'), backend: Backend.default(undefined), worktree: Worktree.default({ repo: '', path: '', branch: '', owned: false }) });
/** All mutable configuration lives in volatile references; edits do not restart the runtime. */
export const Config = z.object({ schemaVersion: z.number().default(CONFIG_VERSION).volatile(), profiles: z.array(Profile).default([]).volatile(), workspacesV3: z.array(Workspace).default([]).volatile(), preventHostSleep: z.boolean().default(true).volatile(), kerberosAutoRefresh: z.boolean().default(false).volatile(), remoteSubagents: RemoteSubagents.default(remoteSubagentDefaults()).volatile(),
  ownerSleep: OwnerSleep.default(ownerSleepDefaults()).volatile(), hostRuntime: HostRuntime.default(hostRuntimeDefaults()).volatile(), connectionReuse: z.boolean().default(true).volatile() });

const BACKEND_KEYS = Object.freeze(['type', 'permission', 'model', 'modeId', 'reasoningEffort', 'systemPrompt', 'remoteRuntimeDir', 'additionalDirectories', 'mcpServers', 'systemPromptMode', 'resumeSessionId', 'runtimeProfileId']);
function normalizeEnvEntries(value, label) {
  if (value === undefined) return undefined;
  if (value && typeof value === 'object' && !Array.isArray(value)) value = Object.entries(value).map(([name, value]) => ({ name, value }));
  if (!Array.isArray(value) || value.length > 256) throw error('invalid_backend', 'Invalid backend ' + label);
  return value.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.name !== 'string' || !entry.name || entry.name.length > 256 || /[\0\r\n]/.test(entry.name) || typeof entry.value !== 'string' || entry.value.length > 16384) throw error('invalid_backend', 'Invalid backend ' + label);
    return { name: entry.name, value: entry.value };
  });
}
function normalizeMcpServers(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 32) throw error('invalid_backend', 'Invalid backend mcpServers');
  const names = new Set();
  return value.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 256 || /[\0\r\n]/.test(raw.name) || names.has(raw.name)) throw error('invalid_backend', 'Invalid backend mcpServers');
    names.add(raw.name);
    if (!['stdio', 'http', 'acp'].includes(raw.type)) throw error('invalid_backend', 'Invalid backend mcpServers');
    const out = { name: raw.name, type: raw.type };
    if (raw.type === 'stdio') {
      if (typeof raw.command !== 'string' || !isAbsolute(raw.command) || /[\0\r\n]/.test(raw.command) || raw.command.length > 1024) throw error('invalid_backend', 'Invalid backend mcpServers');
      out.command = raw.command;
      if (raw.args !== undefined) {
        if (!Array.isArray(raw.args) || raw.args.length > 256 || raw.args.some(arg => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0'))) throw error('invalid_backend', 'Invalid backend mcpServers');
        out.args = [...raw.args];
      }
      if (raw.env !== undefined) out.env = normalizeEnvEntries(raw.env, 'mcpServers.env');
    } else if (raw.type === 'http') {
      if (typeof raw.url !== 'string' || !/^https?:\/\//.test(raw.url) || /[\0\r\n]/.test(raw.url) || raw.url.length > 4096) throw error('invalid_backend', 'Invalid backend mcpServers');
      out.url = raw.url;
      if (raw.headers !== undefined) out.headers = normalizeEnvEntries(raw.headers, 'mcpServers.headers');
    } else {
      if (typeof raw.serverId !== 'string' || !raw.serverId || raw.serverId.length > 1024 || /[\0\r\n]/.test(raw.serverId)) throw error('invalid_backend', 'Invalid backend mcpServers');
      out.serverId = raw.serverId;
    }
    return out;
  });
}
function normalizeDirectories(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 16) throw error('invalid_backend', 'Invalid backend additionalDirectories');
  return value.map(dir => {
    if (typeof dir !== 'string' || !isAbsolute(dir) || /[\0\r\n]/.test(dir) || dir.length > 1024) throw error('invalid_backend', 'Invalid backend additionalDirectories');
    return dir;
  });
}
export function normalizeBackend(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error('invalid_backend', 'backend must be an object');
  if (Object.keys(input).some(key => !BACKEND_KEYS.includes(key))) throw error('backend_schema_unsupported', 'Unknown backend configuration fields');
  const value = { type: input.type ?? 'dsh', permission: input.permission ?? 'acceptEdits', model: input.model ?? '', modeId: input.modeId ?? '', remoteRuntimeDir: input.remoteRuntimeDir ?? '' };
  if (input.reasoningEffort !== undefined) value.reasoningEffort = input.reasoningEffort ?? '';
  if (input.systemPrompt !== undefined) value.systemPrompt = input.systemPrompt ?? '';
  if (input.additionalDirectories !== undefined) value.additionalDirectories = normalizeDirectories(input.additionalDirectories);
  if (input.mcpServers !== undefined) value.mcpServers = normalizeMcpServers(input.mcpServers);
  if (input.runtimeProfileId !== undefined) {
    if (typeof input.runtimeProfileId !== 'string' || input.runtimeProfileId.length > 1024 || /[\0\r\n]/.test(input.runtimeProfileId)) throw error('invalid_backend', 'Invalid backend runtimeProfileId');
    value.runtimeProfileId = input.runtimeProfileId;
  }
  if (input.systemPromptMode !== undefined) {
    if (!['append', 'override'].includes(input.systemPromptMode)) throw error('invalid_backend', 'Invalid backend systemPromptMode');
    value.systemPromptMode = input.systemPromptMode;
  }
  if (input.resumeSessionId !== undefined) {
    if (typeof input.resumeSessionId !== 'string' || /[\0\r\n]/.test(input.resumeSessionId) || input.resumeSessionId.length > 1024) throw error('invalid_backend', 'Invalid backend resumeSessionId');
    value.resumeSessionId = input.resumeSessionId;
  }
  // Runtime snapshots also use default when no Host auto-approval mode is
  // confirmed. Preserve that fact on reopen; never replace it with bypass.
  if (!(value.type === 'dsh' || isAcpAgent(value.type)) || !['default', 'plan', 'acceptEdits', 'bypass'].includes(value.permission)) throw error('invalid_backend', 'Invalid backend type or permission');
  for (const key of ['model', 'modeId', 'remoteRuntimeDir']) if (typeof value[key] !== 'string' || /[\0\r\n]/.test(value[key]) || value[key].length > 1024) throw error('invalid_backend', 'Invalid backend ' + key);
  if (value.reasoningEffort !== undefined && (typeof value.reasoningEffort !== 'string' || /[\0\r\n]/.test(value.reasoningEffort) || value.reasoningEffort.length > 1024)) throw error('invalid_backend', 'Invalid backend reasoningEffort');
  if (value.systemPrompt !== undefined && (typeof value.systemPrompt !== 'string' || value.systemPrompt.includes('\0') || value.systemPrompt.length > 200000)) throw error('invalid_backend', 'Invalid backend systemPrompt');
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
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !BACKEND_KEYS.includes(key))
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
/** Optional defaults a Host Runtime workspace carries for its new Sessions. */
export function normalizeHostRuntimeDefaults(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error('invalid_workspace', 'Host Runtime defaults must be an object');
  if (Object.keys(value).some(key => !['agent', 'permission', 'profileId'].includes(key))) throw error('invalid_workspace', 'Unknown Host Runtime default');
  const out = {};
  if (value.agent !== undefined) {
    if (!HOST_RUNTIME_AGENT_IDS.includes(value.agent)) throw error('invalid_workspace', 'Host Runtime default Agent must be Claude Code or Codex');
    out.agent = value.agent;
  }
  if (value.permission !== undefined) {
    if (!['plan', 'acceptEdits'].includes(value.permission)) throw error('invalid_workspace', 'Host Runtime default permission must be plan or acceptEdits');
    out.permission = value.permission;
  }
  if (value.profileId !== undefined) {
    if (typeof value.profileId !== 'string') throw error('invalid_workspace', 'Host Runtime default Runtime host must be a profile id');
    out.profileId = value.profileId;
  }
  return Object.keys(out).length ? out : undefined;
}
export function validateWorkspace(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error('invalid_workspace', 'Invalid workspace record');
  if (value.mode === 'host-runtime') {
    if (!['id', 'title', 'mirrorPath', 'remotePath'].every(key => typeof value[key] === 'string' && value[key]) || !isAbsolute(value.mirrorPath) || !isAbsolute(value.remotePath)) throw error('invalid_workspace', 'Invalid host-runtime workspace record');
    const defaults = normalizeHostRuntimeDefaults(value.defaults);
    return { id: value.id, mode: 'host-runtime', profileId: typeof value.profileId === 'string' ? value.profileId : '', title: value.title, mirrorPath: value.mirrorPath, shellWorkspaceId: typeof value.shellWorkspaceId === 'string' ? value.shellWorkspaceId : '', remotePath: remotePath(value.remotePath), ...(defaults ? { defaults } : {}) };
  }
  if (!['id', 'profileId', 'title', 'mirrorPath'].every(key => typeof value[key] === 'string' && value[key]) || !isAbsolute(value.mirrorPath)) throw error('invalid_workspace', 'Invalid workspace record');
  return { id: value.id, profileId: value.profileId, title: value.title, mirrorPath: value.mirrorPath, shellWorkspaceId: value.shellWorkspaceId || '', remotePath: remotePath(value.remotePath), ...(value.backend === undefined ? {} : { backend: normalizeRemoteBackend(value.backend) }), ...(normalizeWorktreeRecord(value.worktree) ? { worktree: normalizeWorktreeRecord(value.worktree) } : {}) };
}
export function publicProfile(value) { return validateProfile(value); }
export function createConfiguration(ctx, config) {
  for (const key of ['schemaVersion', 'profiles', 'workspacesV3']) if (typeof config[key]?.get !== 'function') throw error('configuration_contract', 'Modern DSH volatile configuration is required');
  function validateVersion() {
    if (config.schemaVersion.get() !== CONFIG_VERSION) throw error('configuration_schema_unsupported', 'Unsupported remote SSH configuration version');
  }
  const readOwnerSleep = () => normalizeOwnerSleep(typeof config.ownerSleep?.get === 'function' ? config.ownerSleep.get() : undefined);
  function snapshot() {
    validateVersion();
    return { schemaVersion: CONFIG_VERSION, profiles: structuredClone(config.profiles.get()), workspaces: structuredClone(config.workspacesV3.get()),
      preventHostSleep: typeof config.preventHostSleep?.get === 'function' ? config.preventHostSleep.get() !== false : true,
      kerberosAutoRefresh: typeof config.kerberosAutoRefresh?.get === 'function' ? config.kerberosAutoRefresh.get() === true : false,
      connectionReuse: typeof config.connectionReuse?.get === 'function' ? config.connectionReuse.get() !== false : true,
      ownerSleep: readOwnerSleep(),
      hostRuntime: normalizeHostRuntime(typeof config.hostRuntime?.get === 'function' ? config.hostRuntime.get() : undefined),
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
      next.ownerSleep = normalizeOwnerSleep(next.ownerSleep);
      next.hostRuntime = normalizeHostRuntime(next.hostRuntime);
      if (!ctx.fiber.entry || !ctx.configEditor?.edit) throw error('configuration_unavailable', 'The profile config editor is unavailable');
      await ctx.configEditor.edit(ctx.fiber.entry, current => ({ ...current, schemaVersion: CONFIG_VERSION, profiles: next.profiles, workspacesV3: next.workspaces, preventHostSleep: next.preventHostSleep !== false, kerberosAutoRefresh: next.kerberosAutoRefresh === true,
        connectionReuse: next.connectionReuse !== false, ownerSleep: next.ownerSleep, remoteSubagents: next.remoteSubagents, hostRuntime: next.hostRuntime }));
      const saved = snapshot();
      for (const listener of listeners) { try { listener(saved); } catch { /* a listener cannot undo a saved change */ } }
      return saved;
    });
    tail = task.catch(() => {}); return task;
  }
  return { snapshot, update, subscribe, ownerSleep() { validateVersion(); return readOwnerSleep(); }, hostRuntime() { validateVersion(); return normalizeHostRuntime(typeof config.hostRuntime?.get === 'function' ? config.hostRuntime.get() : undefined); },
    profile(id) { const found = snapshot().profiles.find(p => p.id === id); if (!found) throw error('profile_not_found', 'SSH profile not found'); return validateProfile(found); } };
}
