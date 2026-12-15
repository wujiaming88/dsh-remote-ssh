/** One-shot remote subagents over ACP for Claude Code, Codex and Pi.
 *
 * Each delegation is its own SSH connection and ACP session; nothing here touches the durable
 * session runtime, its store or its journal. The provider shapes are registered into DSH's
 * subagent runtime by lib/index.js and exposed to the model by dsh-tool-subagent rows in
 * cordis.patch.yml.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, posix, relative, resolve } from 'node:path';
import { ACP_AGENTS } from './acp-agents.js';
import { normalizeSessionConfig, resolvePermissionMode } from './acp-config.js';
import { withTimeout } from './acp-core.js';
import { cancelledOutcome, pickAutoPermissionOption, selectedOutcome } from './acp-requests.js';
import { buildRemoteAcpLaunchSpec, connectAcp } from './acp-transport.js';
import { error } from './ssh.js';

export const REMOTE_SUBAGENTS = Object.freeze({
  claude: Object.freeze({ provider: 'remote-ssh-claude', toolName: 'remote_claude' }),
  codex: Object.freeze({ provider: 'remote-ssh-codex', toolName: 'remote_codex' }),
  pi: Object.freeze({ provider: 'remote-ssh-pi', toolName: 'remote_pi' }),
});
export const REMOTE_SUBAGENT_AGENT_IDS = Object.freeze(Object.keys(REMOTE_SUBAGENTS));
export const REMOTE_SUBAGENT_DIAGNOSTIC_BYTES = 4096;
export const REMOTE_SUBAGENT_CANCEL_WAIT_MS = 5000;
// Unattended work has no person to answer a form, so elicitation is not advertised. Anything that
// still arrives is cancelled.
export const REMOTE_SUBAGENT_CLIENT_CAPABILITIES = Object.freeze({
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  session: { configOptions: { boolean: true }, notices: {}, compaction: {} },
  plan: {},
});
const NOT_READY = new Set(['remote_prepare_required', 'remote_node_missing', 'remote_node_unsupported', 'remote_npm_missing', 'remote_agent_missing', 'remote_cwd_missing', 'remote_prepare_failed', 'remote_preflight_failed', 'bad_remote_runtime_dir']);
const DIAGNOSTIC_SUFFIX = '\n[diagnostic truncated]';

function cancelledStart() { return error('cancelled', 'Remote subagent start was cancelled'); }

async function canonicalPath(path) {
  try { return await realpath(path); }
  catch (failure) { if (failure.code === 'ENOENT') return resolve(path); throw failure; }
}

function insidePath(root, path) {
  const rel = relative(root, path);
  return rel === '' || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\');
}

/** Validate and join the initial prompt; only non-empty text blocks are accepted. */
export function remoteSubagentPromptBlocks(prompt) {
  if (!Array.isArray(prompt) || prompt.length === 0) throw error('invalid_prompt', 'A remote subagent requires a non-empty text prompt');
  let text = '';
  for (const block of prompt) {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') throw error('invalid_prompt', 'A remote subagent prompt accepts only text blocks');
    text += block.text;
  }
  if (!text.trim()) throw error('invalid_prompt', 'A remote subagent requires a non-empty text prompt');
  return [{ type: 'text', text }];
}

/** The remote target a delegation runs in: the longest matching registered workspace, or the configured default. */
export async function resolveRemoteSubagentTarget({ cwd, workspaces = [], profiles = [], defaultWorkspaceId = '', canonicalize = canonicalPath }) {
  const hits = [];
  let local = null;
  if (typeof cwd === 'string' && isAbsolute(cwd)) {
    local = await canonicalize(cwd);
    for (const record of workspaces) {
      if (!record || typeof record.mirrorPath !== 'string' || !isAbsolute(record.mirrorPath)) continue;
      const root = await canonicalize(record.mirrorPath);
      if (insidePath(root, local)) hits.push({ record, root });
    }
    hits.sort((a, b) => b.root.length - a.root.length);
    if (hits.length > 1 && hits[0].root === hits[1].root && hits[0].record.profileId !== hits[1].record.profileId) throw error('workspace_ambiguous', 'Several profiles claim this workspace');
  }
  let workspace;
  let remotePath;
  if (hits.length) {
    const hit = hits[0];
    workspace = hit.record;
    const suffix = relative(hit.root, local).split(/[\\/]/).filter(Boolean);
    remotePath = posix.join(workspace.remotePath, ...suffix);
  } else {
    if (!defaultWorkspaceId) throw error('remote_subagent_no_workspace', 'No remote workspace is available for this conversation: choose a default remote workspace in Settings → Remote SSH → Remote subagents.');
    workspace = workspaces.find(record => record && record.id === defaultWorkspaceId);
    if (!workspace) throw error('remote_subagent_default_workspace_missing', 'The default remote workspace is no longer registered: choose another one in Settings → Remote SSH → Remote subagents.');
    remotePath = workspace.remotePath;
  }
  const profile = profiles.find(record => record && record.id === workspace.profileId);
  if (!profile) throw error('profile_not_found', 'The SSH profile of the selected remote workspace is not configured');
  return { workspace, profile, remotePath };
}

/** Collect the last non-empty assistant text from raw `session/update` notifications. */
export function createRemoteSubagentTextCollector() {
  const messages = new Map();
  function keyOf(id) { return typeof id === 'string' && id ? id : typeof id === 'number' ? String(id) : ''; }
  function set(key, text) { messages.delete(key); messages.set(key, text); }
  function append(key, text) { set(key, (messages.get(key) || '') + text); }
  return {
    update(update) {
      if (!update || typeof update !== 'object') return;
      if (update.sessionUpdate === 'agent_message_chunk') {
        const content = update.content;
        if (content && content.type === 'text' && typeof content.text === 'string') append(keyOf(update.messageId), content.text);
      } else if (update.sessionUpdate === 'agent_message') {
        const blocks = Array.isArray(update.content) ? update.content : update.content && typeof update.content === 'object' ? [update.content] : [];
        set(keyOf(update.messageId), blocks.filter(block => block && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join(''));
      }
    },
    last() {
      let text = '';
      for (const value of messages.values()) if (value.trim()) text = value;
      return text;
    },
  };
}

/** Limit provider-authored diagnostics to 4096 UTF-8 bytes without splitting a character. */
export function limitRemoteSubagentDiagnostic(text) {
  const value = String(text == null ? '' : text);
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length <= REMOTE_SUBAGENT_DIAGNOSTIC_BYTES) return value;
  let end = REMOTE_SUBAGENT_DIAGNOSTIC_BYTES - Buffer.byteLength(DIAGNOSTIC_SUFFIX);
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8') + DIAGNOSTIC_SUFFIX;
}

export function truncateRemoteSubagentAnswer(text, maxBytes) {
  const value = String(text == null ? '' : text);
  if (!(maxBytes > 0)) return value;
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8') + `\n\n[Answer truncated: showing the first ${end} of ${bytes.length} bytes (limit ${maxBytes} bytes).]`;
}

function mapStopReason(value) {
  switch (value) {
    case 'end_turn': return 'completed';
    case 'cancelled': case 'canceled': return 'aborted';
    case 'refusal': return 'refusal';
    case 'max_tokens': case 'maxTokens': return 'max-tokens';
    default: return 'error';
  }
}

function mapStartupFailure(failure, startTimeoutSeconds) {
  if (failure && failure.code === 'timeout') return error('remote_subagent_start_timeout', `The remote Agent did not start within ${startTimeoutSeconds} seconds.`);
  if (failure && (failure.prepareRequired === true || NOT_READY.has(failure.code))) return error('remote_subagent_not_ready', 'The remote ACP runtime is not ready (missing Node.js, adapter or CLI). Check "Prepare remote runtime" for the remote workspace; nothing was installed automatically.');
  return error('remote_subagent_start_failed', 'The remote Agent could not be started (connection or protocol failure).');
}

/** External subagent providers and their one-shot ACP runner. */
export function createRemoteSubagents(options = {}) {
  const configuration = options.configuration;
  const logger = options.logger;
  const connect = options.connectAcp || connectAcp;
  const buildLaunch = options.buildLaunchSpec || buildRemoteAcpLaunchSpec;
  const spawnProcess = options.spawn || nodeSpawn;
  const canonicalize = options.canonicalize || canonicalPath;
  const newId = options.randomUUID || randomUUID;
  const cancelWaitMs = Number.isFinite(options.cancelWaitMs) && options.cancelWaitMs > 0 ? options.cancelWaitMs : REMOTE_SUBAGENT_CANCEL_WAIT_MS;
  const setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer || (id => clearTimeout(id));
  const live = new Set();
  let slots = 0; const hostSlots = new Map();
  let stopped = false;
  let stopping = null;

  function provider(agent) {
    const info = REMOTE_SUBAGENTS[agent];
    if (!info) throw error('unsupported_agent', 'Unsupported remote subagent agent');
    return {
      name: info.provider,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
      inheritsParentContext: false,
      start: request => start(agent, request),
    };
  }

  async function start(agent, request) {
    const info = REMOTE_SUBAGENTS[agent];
    if (!info) throw error('unsupported_agent', 'Unsupported remote subagent agent');
    if (stopped) throw error('host_stopped', 'Remote subagents are stopped');
    const prompt = remoteSubagentPromptBlocks(request.prompt);
    const snapshot = configuration.snapshot();
    const settings = snapshot.remoteSubagents;
    const agentSettings = settings[agent];
    if (!agentSettings || agentSettings.enabled !== true) throw error('remote_subagent_disabled', 'This remote subagent is disabled in Settings → Remote SSH → Remote subagents.');
    const signal = request.signal;
    if (signal.aborted) throw cancelledStart();
    const target = await resolveRemoteSubagentTarget({ cwd: request.cwd, workspaces: snapshot.workspaces, profiles: snapshot.profiles, defaultWorkspaceId: settings.defaultWorkspaceId, canonicalize });
    if (signal.aborted) throw cancelledStart();
    const maxConcurrent = settings.maxConcurrent;
    const maxPerHost = settings.maxConcurrentPerHost ?? 2, hostKey = target.profile?.id ?? target.profileId ?? '';
    if (maxConcurrent > 0 && slots >= maxConcurrent) throw error('remote_subagent_concurrency_limit', `The remote subagent concurrency limit (${maxConcurrent}) has been reached; wait for one to finish and try again.`);
    if (maxPerHost > 0 && (hostSlots.get(hostKey) || 0) >= maxPerHost) throw error('remote_subagent_concurrency_limit', `The remote subagent concurrency limit for this host (${maxPerHost}) has been reached; wait for one to finish and try again.`);
    slots++; hostSlots.set(hostKey, (hostSlots.get(hostKey) || 0) + 1);
    let released = false;
    const release = () => { if (released) return; released = true; slots--; hostSlots.set(hostKey, Math.max(0, (hostSlots.get(hostKey) || 1) - 1)); };
    let controller = null;
    let settled = false;
    let promptStarted = false;
    let promptSettled = false;
    let graceful = false;
    let cancelRequested = false;
    let runPublished = false;
    let forcedDiagnostic = null;
    let failureCode = null;
    let timer = null;
    let disposePromise = null;
    let cleaned = false;
    let resolveSettled;
    const settledPromise = new Promise(resolveSettledValue => { resolveSettled = resolveSettledValue; });
    let resolveResult;
    const result = new Promise(resolveResultValue => { resolveResult = resolveResultValue; });
    const collector = createRemoteSubagentTextCollector();
    const maxResultBytes = settings.maxResultKiB > 0 ? Math.min(settings.maxResultKiB * 1024, Number.MAX_SAFE_INTEGER) : 0;
    const lifecycle = new AbortController();
    const onRequestAbort = () => lifecycle.abort();
    signal.addEventListener('abort', onRequestAbort, { once: true });
    let rejectAborted;
    const aborted = new Promise((_, reject) => { rejectAborted = reject; });
    aborted.catch(() => {});
    const onAbort = () => {
      if (runPublished) { void dispose(); return; }
      rejectAborted(cancelledStart());
    };
    lifecycle.signal.addEventListener('abort', onAbort, { once: true });
    const entry = { abort: () => lifecycle.abort(), dispose: null };
    live.add(entry);

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      live.delete(entry);
      release();
      signal.removeEventListener('abort', onRequestAbort);
      lifecycle.signal.removeEventListener('abort', onAbort);
      if (timer !== null) { clearTimer(timer); timer = null; }
    }

    function settle(value) {
      if (settled) return;
      settled = true;
      cleanup();
      resolveSettled();
      resolveResult(value);
    }

    function finish(stopReason, diagnostic) {
      if (settled) return;
      let reason = stopReason;
      let text = diagnostic;
      if (forcedDiagnostic !== null) { reason = 'error'; text = forcedDiagnostic; }
      const answer = truncateRemoteSubagentAnswer(collector.last(), maxResultBytes);
      if (reason === 'completed' && !answer.trim()) { reason = 'error'; text = 'The remote Agent finished without returning a text answer.'; }
      const value = { output: answer ? [{ type: 'text', text: answer }] : [], stopReason: reason };
      if (text !== undefined) value.diagnostic = limitRemoteSubagentDiagnostic(text);
      settle(value);
    }

    function cancelRemote() { return controller.cancel(); }

    function failNow(message) {
      if (settled) return;
      forcedDiagnostic = message;
      void cancelRemote().catch(() => {});
      finish('error', message);
      void dispose();
    }

    function connectionDiagnostic() {
      return `The connection to the remote host ended while waiting for the answer${failureCode ? ` (${failureCode})` : ''}.`;
    }

    function dispose() {
      if (disposePromise) return disposePromise;
      disposePromise = (async () => {
        signal.removeEventListener('abort', onRequestAbort);
        lifecycle.signal.removeEventListener('abort', onAbort);
        if (timer !== null) { clearTimer(timer); timer = null; }
        if (!promptSettled && promptStarted && !settled) {
          cancelRequested = true;
          void cancelRemote().catch(() => {});
          await withTimeout(settledPromise, cancelWaitMs, 'Remote subagent cancel').catch(() => {});
          if (!settled) finish('aborted');
        } else if (!promptStarted && !settled) {
          finish('aborted');
        }
        if (controller) {
          try {
            if (graceful) await controller.close();
            else await controller.dispose();
          } catch (closeFailure) { /* the transport is already being reclaimed */ }
        }
        cleanup();
      })();
      return disposePromise;
    }

    try {
      const launchSpec = buildLaunch({ profile: target.profile, agent, remotePath: target.remotePath });
      controller = await connect({
        launchSpec,
        profile: target.profile,
        beforeSsh: options.beforeSsh,
        signal: lifecycle.signal,
        spawn: spawnProcess,
        clientCapabilities: REMOTE_SUBAGENT_CLIENT_CAPABILITIES,
        onUpdate: update => collector.update(update),
        onPermission: async params => {
          const option = pickAutoPermissionOption(params && params.options);
          if (option) return selectedOutcome(option.optionId);
          failNow('The remote Agent requested a permission that could not be granted automatically; no allowed option was offered, so the delegation was cancelled.');
          return cancelledOutcome();
        },
        onElicitation: async () => {
          failNow('The remote Agent asked for user input; this delegation is unattended, so it could not answer and was cancelled.');
          return { action: 'cancel' };
        },
        onFatal: failure => { failureCode = typeof failure?.code === 'string' && failure.code ? failure.code : 'acp_error'; },
      });
      if (lifecycle.signal.aborted) throw cancelledStart();
      const startup = (async () => {
        const ready = await controller.ready;
        const normalized = normalizeSessionConfig(ready && ready.sessionResponse);
        const configured = ACP_AGENTS[agent].ownPolicy === 'always' ? 'default' : agentSettings.permission;
        if (configured !== 'default') {
          const modeId = resolvePermissionMode(configured, normalized.modes);
          if (!modeId) throw error('remote_subagent_mode_unsupported', `The remote Agent (${ACP_AGENTS[agent].label}) does not offer the configured permission mode "${configured}".`);
          try { await controller.setMode(modeId); }
          catch (modeFailure) { throw error('remote_subagent_mode_unsupported', `The remote Agent (${ACP_AGENTS[agent].label}) rejected the configured permission mode "${configured}".`); }
        }
        return ready;
      })();
      await Promise.race([withTimeout(startup, Math.min(settings.startTimeoutSeconds * 1000, 2147483647), 'Remote ACP start'), aborted]);
    } catch (failure) {
      try { if (controller) await controller.close(); } catch (closeFailure) { /* the half-open transport is already going away */ }
      cleanup();
      if (failure?.code === 'cancelled' || lifecycle.signal.aborted) throw cancelledStart();
      if (failure?.code === 'remote_subagent_mode_unsupported') throw failure;
      const mapped = mapStartupFailure(failure, settings.startTimeoutSeconds);
      logger?.warn?.('Remote subagent start failed (%s): %s', agent, mapped.code);
      throw mapped;
    }

    runPublished = true;
    entry.dispose = dispose;
    const run = { id: newId(), result, dispose };
    if (settings.maxDurationMinutes > 0) {
      const minutes = settings.maxDurationMinutes;
      timer = setTimer(() => {
        if (settled) return;
        const message = `The delegation exceeded its configured maximum wait (${minutes} min); the remote Agent was asked to cancel.`;
        forcedDiagnostic = message;
        void cancelRemote().catch(() => {});
        finish('error', message);
        void dispose();
      }, Math.min(minutes * 60000, 2147483647));
      timer?.unref?.();
    }
    setImmediate(() => {
      if (settled) return;
      promptStarted = true;
      Promise.resolve().then(() => controller.prompt(prompt)).then(response => {
        promptSettled = true;
        graceful = true;
        if (settled) return;
        if (cancelRequested) { finish('aborted'); return; }
        const reason = mapStopReason(response && response.stopReason);
        finish(reason, reason === 'error' ? 'The remote Agent ended with an error.' : undefined);
        void dispose();
      }, failure => {
        promptSettled = true;
        graceful = false;
        if (settled) return;
        if (cancelRequested || failure?.code === 'cancelled' || failure?.code === 'remote_cancelled') finish('aborted');
        else finish('error', connectionDiagnostic());
        void dispose();
      });
    });
    return run;
  }

  function dispose() {
    if (stopping) return stopping;
    stopped = true;
    stopping = (async () => {
      const tasks = [];
      for (const entry of [...live]) {
        if (entry.dispose) tasks.push(entry.dispose());
        else entry.abort();
      }
      await Promise.allSettled(tasks);
    })();
    return stopping;
  }

  return { provider, start, dispose, get activeCount() { return slots; } };
}

/** Keep the registered providers in step with the saved switches; a disabled provider removes its tool. */
export function createRemoteSubagentRegistrations({ service, remote, configuration, logger }) {
  const registered = new Map();
  let stopped = false;
  function sync() {
    if (stopped) return;
    const settings = configuration.snapshot().remoteSubagents;
    for (const agent of REMOTE_SUBAGENT_AGENT_IDS) {
      const wanted = settings[agent]?.enabled === true;
      const current = registered.get(agent);
      if (wanted && !current) {
        try {
          registered.set(agent, service.registerProvider(remote.provider(agent)));
        } catch (failure) {
          logger?.warn?.('Remote subagent provider %s was not registered: %s', REMOTE_SUBAGENTS[agent].provider, failure?.code || failure?.message || 'unknown');
        }
      } else if (!wanted && current) {
        registered.delete(agent);
        current();
      }
    }
  }
  const unsubscribe = configuration.subscribe(() => sync());
  sync();
  function dispose() {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    for (const current of registered.values()) current();
    registered.clear();
  }
  return { sync, dispose, registered };
}
