/** DSH Host tool bridge for MCP over ACP. Reuses the DSH tool registry and its execution pipeline. */
import { randomUUID } from 'node:crypto';
import { hostToolDecision, isHostToolExposed, toolAnnotations } from './host-tool-policy.js';

export { HOST_TOOL_EXCLUDED, hostToolDecision, isHostToolExposed, isReadOnlyHostTool, toolAnnotations } from './host-tool-policy.js';

/**
 * The bridge is created per Host runtime Session. `tools` is the DSH ToolsService;
 * `resolveAgent(dshSessionId)` resolves the live DSH Agent (the execution scope).
 * The tool list is snapshotted on first discovery so later changes to the DSH
 * tool registry do not alter this Session's declaration.
 */
export function createHostToolBridge({ tools, resolveAgent, dshSessionId, agent = '', getPermissionMode, readImage, executeBatch } = {}) {
  if (!tools || typeof tools.getAll !== 'function' || (typeof tools.execute !== 'function' && typeof executeBatch !== 'function')) throw new TypeError('Host tool bridge requires the DSH tools service');
  if (typeof resolveAgent !== 'function') throw new TypeError('Host tool bridge requires resolveAgent');
  const policies = new WeakMap();
  const approvedOnce = new Map();
  const approvedAlways = new Map();
  const pendingOnce = new Map();
  let snapshot = null;
  /** Remember a user's answer to a Host tool permission request for this Session. */
  function noteApproval({ toolCallId, name, kind, mode } = {}) {
    const tool = String(name || '');
    if (!tool) return;
    const at = String(mode || '');
    if (kind === 'allow_always') { approvedAlways.set(tool, at); return; }
    if (kind !== 'allow_once') return;
    const id = String(toolCallId || '');
    if (id) approvedOnce.set(id, { name: tool, mode: at });
    else { const key = tool + '\0' + at; pendingOnce.set(key, (pendingOnce.get(key) || 0) + 1); }
  }
  /** An approval only covers the mode it was granted in; changing to plan revokes it. */
  function approved({ toolCallId, name, mode } = {}) {
    const at = String(mode || '');
    if (!at || at === 'plan') return false;
    if (approvedAlways.get(name) === at) return true;
    const id = String(toolCallId || '');
    const once = id ? approvedOnce.get(id) : null;
    if (once && once.name === name && once.mode === at) { approvedOnce.delete(id); return true; }
    if (!id) {
      const key = name + '\0' + at;
      const count = pendingOnce.get(key) || 0;
      if (count > 0) { if (count === 1) pendingOnce.delete(key); else pendingOnce.set(key, count - 1); return true; }
    }
    return false;
  }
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
  function sandboxMode(permission, approved) {
    if (permission === 'bypass') return 'danger-full-access';
    if (permission === 'acceptEdits') return 'workspace-write';
    // An approved non-plan call in an extra mode (Claude's auto mode, which the
    // product maps to `default`) may write inside the workspace; read-only
    // would reject the very action the person just approved.
    if (approved && permission !== 'plan') return 'workspace-write';
    return 'read-only';
  }
  function applyPolicy(live, permission, { approved: userApproved = false } = {}) {
    const session = live?.session;
    if (!session || typeof session.append !== 'function') return;
    const mode = sandboxMode(permission, userApproved);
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
      let defs;
      if (typeof tools.visible === 'function') {
        // A PTC-root Agent's model-visible root lists only `run_code`; the tools
        // the Host exposes are the registrations that root binds in programs.
        // The registry's visible candidates are exactly those registrations for
        // this Agent's scope (including its preset-scoped tools).
        try {
          const candidates = tools.visible(live);
          defs = [...candidates.values()].flatMap(candidate => candidate && Array.isArray(candidate.definitions) ? candidate.definitions : candidate ? [candidate] : []);
        } catch {}
      }
      if (!defs && typeof tools.getRegistration === 'function') {
        // Public fallback when the service does not expose its visible candidates:
        // collect names from both roots and resolve each in the Agent's scope.
        const names = new Set();
        for (const read of [() => tools.getAll(), () => tools.getAll(live)]) {
          try { for (const def of read() || []) if (def?.name) names.add(String(def.name)); } catch {}
        }
        defs = [];
        for (const name of names) {
          let def;
          try { def = tools.getRegistration(name, live); } catch {}
          if (def) defs.push(def);
        }
      } else if (!defs) defs = tools.getAll(live);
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
    const userApproved = approved({ toolCallId, name, mode });
    const decision = userApproved ? { allowed: true } : hostToolDecision({ agent: fromCall.agent || agent, permission: mode, name, annotations: entry.annotations });
    if (!decision.allowed) return { content: [{ type: 'text', text: decision.reason }], isError: true };
    applyPolicy(live, mode, { approved: userApproved });
    const controller = new AbortController();
    const callerSignal = signal && typeof signal.addEventListener === 'function' ? signal : null;
    if (callerSignal?.aborted) controller.abort(callerSignal.reason);
    const onAbort = () => controller.abort(callerSignal.reason);
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    const callId = String(toolCallId || 'host-' + randomUUID());
    try {
      const input = { calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args ?? {}) }], signal: controller.signal, agent: live, maxParallelToolCalls: 1 };
      const result = await (typeof executeBatch === 'function' ? executeBatch(input) : tools.execute(input));
      const first = result && Array.isArray(result.results) ? result.results[0]?.result : null;
      if (!first) return { content: [{ type: 'text', text: 'Host tool returned no result: ' + name }], isError: true };
      return { content: await mcpContent(first.content, controller.signal), isError: first.isError === true };
    } catch (error) {
      return { content: [{ type: 'text', text: String(error?.message || error || 'Host tool failed') }], isError: true };
    } finally { callerSignal?.removeEventListener('abort', onAbort); }
  }
  return { listTools, callTool, agentFor, dshSessionId, noteApproval };
}
