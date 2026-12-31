/** DSH Host tool bridge for MCP over ACP. Reuses the DSH tool registry and its execution pipeline. */
import { randomUUID } from 'node:crypto';

// Tools that are not meaningful or safe as remote Agent Runtime tools in the first phase.
export const HOST_TOOL_EXCLUDED = Object.freeze(new Set([
  'run_code', 'remote_session_status', 'list_host', 'change_host',
  'workflow', 'agent_team', 'agent-team', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'
]));

const READ_ONLY = new Set([
  'read', 'read_image', 'glob', 'grep', 'skill',
  'job_list', 'job_output',
  'session_search', 'session_trace', 'session_event_read', 'session_event_search', 'session_event_trace',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'schedule_list', 'schedule_view', 'get_goal', 'timeline_read', 'timeline_pull'
]);
const INTERACTIVE = new Set(['ask_user_question', 'present']);
const EDIT = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch']);
const EXECUTE = new Set(['bash', 'terminal_open', 'terminal_send', 'terminal_read', 'terminal_signal', 'terminal_close', 'terminal_list']);
const EXTERNAL = new Set(['web_search', 'web_fetch']);

export function isHostToolExposed(name) {
  return typeof name === 'string' && name.length > 0 && !HOST_TOOL_EXCLUDED.has(name) && !name.startsWith('team_task_');
}
export function isReadOnlyHostTool(name, annotations) {
  return READ_ONLY.has(name) || annotations?.readOnlyHint === true;
}
export function toolAnnotations(name, annotations) {
  if (annotations && typeof annotations === 'object') return { ...annotations };
  if (READ_ONLY.has(name)) return { readOnlyHint: true };
  if (EDIT.has(name) || EXECUTE.has(name)) return { destructiveHint: true };
  if (EXTERNAL.has(name)) return { readOnlyHint: true, openWorldHint: true };
  return undefined;
}

/**
 * Decide whether a remote Agent's current permission mode may call one Host tool.
 * `agent` is the selected ACP Agent (`claude` or `codex`); `permission` is the
 * product mode (`plan`, `acceptEdits`, `bypass`). Unknown tools are refused
 * outside bypass, as are MCP tools without a read-only annotation.
 */
export function hostToolDecision({ agent, permission, name, annotations } = {}) {
  if (!isHostToolExposed(name)) return { allowed: false, reason: 'Host tool is not available: ' + String(name || '') };
  const mode = permission === 'bypass' || permission === 'acceptEdits' || permission === 'plan' ? permission : 'plan';
  if (mode === 'bypass') return { allowed: true };
  if (isReadOnlyHostTool(name, annotations) || INTERACTIVE.has(name)) return { allowed: true };
  if (mode === 'plan') return EXTERNAL.has(name) ? { allowed: true } : { allowed: false, reason: 'Host tool "' + name + '" is not allowed in plan mode.' };
  const kind = EDIT.has(name) ? 'edit' : EXECUTE.has(name) ? 'execute' : EXTERNAL.has(name) ? 'external' : 'unknown';
  if (kind === 'edit') return { allowed: true };
  if (kind === 'execute' && agent === 'codex') return { allowed: true };
  if (kind === 'external') return { allowed: false, reason: 'Host tool "' + name + '" is not allowed in acceptEdits mode.' };
  return { allowed: false, reason: 'Host tool "' + name + '" requires bypass permission for this Agent.' };
}

/**
 * The bridge is created per Host runtime Session. `tools` is the DSH ToolsService;
 * `resolveAgent(dshSessionId)` resolves the live DSH Agent (the execution scope).
 * The tool list is snapshotted on first discovery so later changes to the DSH
 * tool registry do not alter this Session's declaration.
 */
export function createHostToolBridge({ tools, resolveAgent, dshSessionId, agent = '', getPermissionMode, readImage } = {}) {
  if (!tools || typeof tools.getAll !== 'function' || typeof tools.execute !== 'function') throw new TypeError('Host tool bridge requires the DSH tools service');
  if (typeof resolveAgent !== 'function') throw new TypeError('Host tool bridge requires resolveAgent');
  const policies = new WeakMap();
  let snapshot = null;
  async function agentFor() {
    const found = await resolveAgent(dshSessionId);
    const live = found && typeof found === 'object' && found.agent ? found.agent : found;
    if (!live) throw Object.assign(new Error('The DSH Session has no live Agent to execute Host tools'), { code: 'host_agent_unavailable' });
    return live;
  }
  function permissionOf(value) {
    if (value && typeof value === 'object') return { permission: String(value.permission || value.mode || ''), agent: value.agent ? String(value.agent) : '' };
    return { permission: String(value || ''), agent: '' };
  }
  function sandboxMode(permission) {
    if (permission === 'bypass') return 'danger-full-access';
    if (permission === 'acceptEdits') return 'workspace-write';
    return 'read-only';
  }
  function applyPolicy(live, permission) {
    const session = live?.session;
    if (!session || typeof session.append !== 'function') return;
    const mode = sandboxMode(permission);
    if (policies.get(session) === mode) return;
    // The remote Agent's permission mode is authoritative for this Session; DSH
    // enforces the same sandbox and does not add a second approval prompt.
    try { session.append('sandbox/mode', { mode }); } catch {}
    try { session.append('approval/policy', { policy: 'never' }); } catch {}
    policies.set(session, mode);
  }
  async function mcpContent(content, signal) {
    const out = [];
    for (const block of Array.isArray(content) ? content : []) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string') out.push({ type: 'text', text: block.text });
      else if (block.type === 'reasoning' && typeof block.text === 'string') out.push({ type: 'text', text: block.text });
      else if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') out.push({ type: 'image', data: block.data, mimeType: block.mimeType });
      else if (block.type === 'image' && block.attachment && typeof readImage === 'function') {
        try {
          const stored = await readImage(block.attachment, signal);
          const mimeType = String(stored?.ref?.mediaType || block.attachment.mediaType || '');
          if (stored?.data && mimeType) out.push({ type: 'image', data: Buffer.from(stored.data).toString('base64'), mimeType });
          else out.push({ type: 'text', text: '[image]' });
        } catch { out.push({ type: 'text', text: '[image]' }); }
      }
      else if (block.type === 'image') out.push({ type: 'text', text: '[image]' });
      else if (block.type === 'file') out.push({ type: 'text', text: '[file]' });
      else if (block.type === 'text') out.push({ type: 'text', text: String(block.text || '') });
    }
    if (!out.length) out.push({ type: 'text', text: '' });
    return out;
  }
  async function snapshotTools() {
    if (!snapshot) snapshot = (async () => {
      const live = await agentFor();
      const defs = tools.getAll(live);
      return (Array.isArray(defs) ? defs : []).filter(def => def && isHostToolExposed(def.name)).map(def => ({
        name: String(def.name),
        description: typeof def.description === 'string' ? def.description : '',
        parameters: def.parameters && typeof def.parameters === 'object' ? def.parameters : { type: 'object', properties: {} },
        annotations: toolAnnotations(def.name, def.annotations)
      }));
    })();
    return snapshot;
  }
  async function listTools() {
    return (await snapshotTools()).map(tool => ({ ...tool, parameters: structuredClone(tool.parameters), ...(tool.annotations ? { annotations: { ...tool.annotations } } : {}) }));
  }
  async function callTool({ name, arguments: args, signal, toolCallId, permission } = {}) {
    if (!isHostToolExposed(name)) return { content: [{ type: 'text', text: 'Host tool is not available: ' + String(name || '') }], isError: true };
    const live = await agentFor();
    const listed = await snapshotTools();
    const entry = listed.find(tool => tool.name === name);
    if (!entry) return { content: [{ type: 'text', text: 'Unknown Host tool: ' + String(name || '') }], isError: true };
    const fromCall = permissionOf(permission ?? (typeof getPermissionMode === 'function' ? getPermissionMode() : ''));
    const mode = fromCall.permission || '';
    const decision = hostToolDecision({ agent: fromCall.agent || agent, permission: mode, name, annotations: entry.annotations });
    if (!decision.allowed) return { content: [{ type: 'text', text: decision.reason }], isError: true };
    applyPolicy(live, mode);
    const controller = new AbortController();
    const callerSignal = signal && typeof signal.addEventListener === 'function' ? signal : null;
    if (callerSignal?.aborted) controller.abort(callerSignal.reason);
    const onAbort = () => controller.abort(callerSignal.reason);
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    const callId = String(toolCallId || 'host-' + randomUUID());
    try {
      const result = await tools.execute({ calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args ?? {}) }], signal: controller.signal, agent: live, maxParallelToolCalls: 1 });
      const first = result && Array.isArray(result.results) ? result.results[0]?.result : null;
      if (!first) return { content: [{ type: 'text', text: 'Host tool returned no result: ' + name }], isError: true };
      return { content: await mcpContent(first.content, controller.signal), isError: first.isError === true };
    } catch (error) {
      return { content: [{ type: 'text', text: String(error?.message || error || 'Host tool failed') }], isError: true };
    } finally { callerSignal?.removeEventListener('abort', onAbort); }
  }
  return { listTools, callTool, agentFor, dshSessionId };
}
