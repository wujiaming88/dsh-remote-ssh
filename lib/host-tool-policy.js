/** Policy for the DSH Host tools a remote Agent Runtime may call through MCP over ACP. */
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
