import { realpath } from 'node:fs/promises';
import { ACP_AGENT_IDS, ACP_AGENTS, HOST_RUNTIME_AGENT_IDS } from './acp-agents.js';
import { resolve, relative, isAbsolute, posix } from 'node:path';
import { normalizeBackend, validateWorkspace } from './config.js';
import { error } from './ssh.js';
import { inside } from './files.js';
import { isVerifiedAttachmentText, isCanonicalBase64, REFERENCE_TEXT_LIMIT, IMAGE_ATTACHMENT_LIMIT } from './file-attachments.js';
import { REMOTE_ACP_RUNTIME_DIR } from './acp-transport.js';

async function canonical(path) {
  try { return await realpath(path); }
  catch (e) { if (e.code === 'ENOENT') return resolve(path); throw e; }
}
/** The caller selects workspaces by registered Session membership; cwd only maps a member into its remote directory. */
export async function resolveSessionBackend({ sessionId, sessions, persistence, workspaces, ownerDirectory, runtime, bindings, selectBackend, capture = true }) {
  if (typeof sessionId !== 'string' || !sessionId) throw error('session_required', 'DSH sessionId is required');
  const header = sessions.get(sessionId)?.header ?? (await persistence?.stat(sessionId))?.header;
  if (!header) throw error('session_not_found', 'DSH Session not found');
  if (!header.cwd || !isAbsolute(header.cwd)) throw error('session_cwd_unknown', 'DSH Session has no absolute workspace path');
  const cwd = await canonical(header.cwd); const hits = [];
  for (const record of workspaces) {
    if (!record?.mirrorPath || !isAbsolute(record.mirrorPath)) continue;
    let root;
    try { root = await canonical(record.mirrorPath); }
    catch (e) {
      if (ownerDirectory !== undefined || inside(record.mirrorPath, header.cwd) || inside(record.mirrorPath, cwd)) throw error('workspace_unavailable', 'The registered remote workspace path is unavailable');
      continue;
    }
    if (ownerDirectory !== undefined && (ownerDirectory !== root || !inside(root, cwd))) throw error('workspace_environment_changed', 'The native workspace main directory or Session cwd does not match its remote mirror');
    if (inside(root, cwd)) hits.push({ record, root });
  }
  hits.sort((a, b) => b.root.length - a.root.length);
  // Local Sessions never inspect an ACP store or validate unrelated remote configuration.
  if (!hits.length) return { ok: true, sessionId, cwd, remote: false, workspace: null, backend: normalizeBackend(), binding: null, remoteCwd: null, canonicalRemotePath: null };
  if (hits.length > 1 && hits[0].root === hits[1].root && hits[0].record.profileId !== hits[1].record.profileId) throw error('workspace_ambiguous', 'Several profiles claim this workspace');
  const { record, root } = hits[0]; const workspace = { ...validateWorkspace(record), mirrorPath: root };
  const suffix = relative(root, cwd).split('\\').join('/');
  const remoteCwd = suffix ? posix.join(workspace.remotePath, suffix) : workspace.remotePath;
  let selected = await bindings.get(sessionId);
  if (workspace.mode === 'host-runtime') {
    if (!selected) return { ok: true, sessionId, cwd, remote: true, hostRuntime: true, selectionRequired: true, workspace, backend: null, binding: null, remoteCwd: cwd, canonicalRemotePath: null };
    if (selected.workspaceId !== workspace.id || selected.cwd !== cwd) throw error('binding_mismatch', 'Workspace identity changed after this Session was bound');
    if (!selected.profileId || !['claude', 'codex'].includes(selected.backend?.type)) throw error('binding_mismatch', 'Host Runtime binding is incomplete');
    const backend = normalizeBackend(selected.backend);
    const active = typeof runtime?.findActive === 'function' ? runtime.findActive(sessionId) : null;
    const acpState = active ? active.state() : (typeof runtime?.list === 'function' ? runtime.list({ dshSessionId: sessionId })[0] : null) || null;
    // The ACP record check compares the selected binding's id with the live
    // ACP Session id; the immutable selection store itself is keyed by DSH id.
    return { ok: true, sessionId, cwd, remote: true, hostRuntime: true, selectionRequired: false, workspace: { ...workspace, profileId: selected.profileId }, backend, binding: { ...selected, ...(acpState?.id ? { id: acpState.id } : {}) }, remoteCwd: cwd, canonicalRemotePath: null };
  }
  if (!selected) {
    // Reading workspace/session metadata is never a backend-selection command.
    // The classifier may identify a historical native Session, but must not
    // inherit any workspace default or create a durable binding.
    const backend = await selectBackend(sessionId, workspace);
    if (!backend) return { ok: true, sessionId, cwd, remote: true, selectionRequired: true, workspace, backend: null, binding: null, remoteCwd, canonicalRemotePath: null };
    if (backend.type !== 'dsh') throw error('backend_selection_required', 'Choose ' + ACP_AGENT_IDS.map(id => ACP_AGENTS[id].label).join(', ') + ' explicitly for this Session');
    return { ok: true, sessionId, cwd, remote: true, selectionRequired: false, workspace, backend, binding: null, remoteCwd, canonicalRemotePath: null };
  }
  if (selected.workspaceId !== workspace.id || selected.profileId !== workspace.profileId || selected.cwd !== cwd || selected.configuredRemotePath !== remoteCwd) throw error('binding_mismatch', 'Workspace identity changed after this Session was bound');
  if (selected.backend.type === 'dsh') return { ok: true, sessionId, cwd, remote: true, selectionRequired: false, workspace, backend: selected.backend, binding: null, remoteCwd, canonicalRemotePath: null };
  const active = runtime.findActive(sessionId);
  const binding = active ? active.state() : runtime.list({ dshSessionId: sessionId })[0] || null;
  if (binding && (binding.agent !== selected.backend.type || binding.profileId !== workspace.profileId || await canonical(binding.cwd) !== cwd || binding.configuredRemotePath !== remoteCwd)) throw error('binding_mismatch', 'ACP identity does not match the authoritative DSH workspace');
  const backend = binding ? normalizeBackend({ ...selected.backend, type: binding.agent, permission: binding.permission, model: binding.config?.model || selected.backend.model || '', modeId: binding.config?.mode || selected.backend.modeId || '', reasoningEffort: selected.backend.reasoningEffort || '', systemPrompt: selected.backend.systemPrompt || '', remoteRuntimeDir: binding.remoteRuntimeDir || selected.backend.remoteRuntimeDir || '' }) : selected.backend;
  const canonicalRemotePath = binding?.remotePath?.startsWith('/') ? posix.resolve(binding.remotePath, ...suffix.split('/').filter(Boolean).map(() => '..')) : null;
  return { ok: true, sessionId, cwd, remote: true, selectionRequired: false, workspace, backend, binding, remoteCwd, canonicalRemotePath,
    agentPath: selected.agentPath || binding?.agentPath || '', ...(selected.contextCopy ? { contextCopy: structuredClone(selected.contextCopy) } : {}) };
}
export function runtimeOptions(resolved, profile) {
  if (resolved.selectionRequired) throw error('backend_selection_required', 'Choose ' + ACP_AGENT_IDS.map(id => ACP_AGENTS[id].label).join(', ') + ' and permissions for this Session first');
  if (!resolved.remote || !resolved.backend || resolved.backend.type === 'dsh') throw error('backend_not_acp', 'Select ' + ACP_AGENT_IDS.map(id => ACP_AGENTS[id].label).join(', ') + ' for this remote workspace');
  if (resolved.hostRuntime) {
    if (!HOST_RUNTIME_AGENT_IDS.includes(resolved.backend.type)) throw error('invalid_remote_backend', 'Host Runtime supports Claude Code and Codex only');
    const runtimeDir = resolved.backend.remoteRuntimeDir || REMOTE_ACP_RUNTIME_DIR;
    return { profile, profileId: profile.id, workspaceId: resolved.workspace.id, agent: resolved.backend.type,
      cwd: resolved.cwd, remotePath: posix.join(runtimeDir, 'host-runtime', resolved.sessionId), configuredRemotePath: resolved.cwd,
      dshSessionId: resolved.sessionId, permission: resolved.backend.permission, model: resolved.backend.model, modeId: resolved.backend.modeId,
      reasoningEffort: resolved.backend.reasoningEffort || '', systemPrompt: resolved.backend.systemPrompt || '',
      systemPromptMode: resolved.backend.systemPromptMode || 'append', additionalDirectories: [], mcpServers: [], resumeSessionId: resolved.backend.resumeSessionId || '',
      remoteRuntimeDir: resolved.backend.remoteRuntimeDir || undefined, agentPath: resolved.agentPath || resolved.binding?.agentPath || undefined, runtimeMode: 'host',
      hostInstruction: 'This session runs the Agent Runtime on a remote host, but the project files, terminal, search, skills and MCP tools live on the local DSH Host. The remote working directory is an empty scratch directory. Use the `dsh` MCP tools for all project file, shell and other work; do not look for project files on the remote machine.' };
  }
  return { profile, profileId: profile.id, workspaceId: resolved.workspace.id, agent: resolved.backend.type,
    cwd: resolved.cwd, remotePath: resolved.remoteCwd, configuredRemotePath: resolved.remoteCwd, dshSessionId: resolved.sessionId,
    permission: resolved.backend.permission, model: resolved.backend.model, modeId: resolved.backend.modeId,
    reasoningEffort: resolved.backend.reasoningEffort || '', systemPrompt: resolved.backend.systemPrompt || '',
    systemPromptMode: resolved.backend.systemPromptMode || 'append',
    additionalDirectories: resolved.backend.additionalDirectories || [], mcpServers: resolved.backend.mcpServers || [],
    resumeSessionId: resolved.backend.resumeSessionId || '',
    remoteRuntimeDir: resolved.backend.remoteRuntimeDir || undefined, agentPath: resolved.agentPath || resolved.binding?.agentPath || undefined };
}
export function normalizeAttachments(input, resolved) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 16) throw error('bad_attachment', 'At most 16 attachments are accepted');
  let textBytes = 0, imageBytes = 0, referenceBytes = 0;
  return input.map(value => {
    if (!value || typeof value !== 'object') throw error('bad_attachment', 'Invalid attachment');
    if (value.type === 'remote_file') throw error('attachment_reference_required', 'Uploaded file descriptors must be verified through the Session file reference service');
    if (value.path !== undefined) throw error('attachment_snapshot_required', 'Path attachments must be resolved through the Session file snapshot service');
    if (typeof value.text === 'string') {
      if (isVerifiedAttachmentText(value)) {
        referenceBytes += Buffer.byteLength(value.text);
        if (referenceBytes > REFERENCE_TEXT_LIMIT) throw error('attachment_too_large', 'File reference descriptions exceed 64 KiB');
      } else {
        textBytes += Buffer.byteLength(value.text); if (textBytes > 1048576) throw error('attachment_too_large', 'Text attachments exceed 1 MiB');
      }
      return { ...(value.type === 'text' ? { type: 'text' } : {}), name: String(value.name || 'attachment.txt').slice(0, 256), text: value.text, mimeType: String(value.mimeType || 'text/plain'),
        ...(value.type === 'text' && typeof value.remotePath === 'string' && Number.isSafeInteger(value.size) ? { remotePath: value.remotePath, size: value.size } : {}) };
    }
    if (value.type === 'image' && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(value.mimeType) && typeof value.data === 'string' && isCanonicalBase64(value.data)) {
      const bytes = Buffer.from(value.data, 'base64'); imageBytes += bytes.length;
      if (!bytes.length || imageBytes > IMAGE_ATTACHMENT_LIMIT) throw error('attachment_too_large', `Image attachments exceed ${IMAGE_ATTACHMENT_LIMIT / (1024 * 1024)} MiB`);
      const valid = value.mimeType === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : value.mimeType === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : value.mimeType === 'image/gif' ? /^GIF8[79]a/.test(bytes.subarray(0, 6).toString('ascii')) : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
      if (!valid) throw error('bad_attachment', 'Image MIME does not match its content');
      const name = String(value.name || 'image').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 256) || 'image';
      return { type: 'image', name, mimeType: value.mimeType, data: value.data };
    }
    throw error('attachment_unsupported', 'Only Session paths, text, and PNG/JPEG/WebP/GIF images are supported');
  });
}
