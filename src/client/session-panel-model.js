// What the Session panel shows of a remote conversation: its sub-agents and the
// background work its Agent reports. Only what the Agent reported is here; a
// field it did not give is left out, not filled in.
import { backgroundTasks, timeAgo } from './conversation-header-model.js';

const trimmed = value => typeof value === 'string' ? value.trim() : '';
const list = value => Array.isArray(value) ? value : [];

// How a status reads, the app's StateDot for it, and whether it is still live:
// [dot, word, live, failed]. The words are the ones the plugin already uses
// for background work, so a sub-agent and a background entry say the same thing.
const STATUS = {
  running: ['ongoing', 'acp.backgroundStatusRunning', true, false],
  in_progress: ['ongoing', 'acp.backgroundStatusRunning', true, false],
  working: ['ongoing', 'acp.backgroundStatusRunning', true, false],
  started: ['ongoing', 'acp.backgroundStatusRunning', true, false],
  starting: ['ongoing', 'acp.backgroundStatusRunning', true, false],
  stopping: ['ongoing', 'acp.backgroundStatusStopping', true, false],
  pending: ['warning', 'acp.backgroundStatusWaiting', true, false],
  pendinginit: ['warning', 'acp.backgroundStatusWaiting', true, false],
  pending_init: ['warning', 'acp.backgroundStatusWaiting', true, false],
  waiting: ['warning', 'acp.backgroundStatusWaiting', true, false],
  requires_action: ['warning', 'acp.backgroundStatusWaiting', true, false],
  'requires-action': ['warning', 'acp.backgroundStatusWaiting', true, false],
  queued: ['idle', 'acp.backgroundStatusQueued', false, false],
  completed: ['done', 'acp.backgroundStatusCompleted', false, false],
  done: ['done', 'acp.backgroundStatusCompleted', false, false],
  finished: ['done', 'acp.backgroundStatusCompleted', false, false],
  succeeded: ['done', 'acp.backgroundStatusCompleted', false, false],
  success: ['done', 'acp.backgroundStatusCompleted', false, false],
  failed: ['error', 'acp.backgroundStatusFailed', false, true],
  error: ['error', 'acp.backgroundStatusFailed', false, true],
  errored: ['error', 'acp.backgroundStatusFailed', false, true],
  killed: ['idle', 'acp.backgroundStatusCancelled', false, false],
  cancelled: ['idle', 'acp.backgroundStatusCancelled', false, false],
  canceled: ['idle', 'acp.backgroundStatusCancelled', false, false],
  stopped: ['idle', 'acp.backgroundStatusStopped', false, false],
  aborted: ['idle', 'acp.backgroundStatusStopped', false, false],
  interrupted: ['idle', 'acp.backgroundStatusCancelled', false, false],
  shutdown: ['idle', 'acp.backgroundStatusStopped', false, false],
  idle: ['idle', 'acp.stateIdle', false, false],
};

/**
 * One sub-agent's state, as the panel draws it. An Agent's own state may be a
 * string or an object carrying `state`, `status` or `type`; a state no one
 * knows is shown by the word the Agent wrote, with the neutral dot.
 * @returns `{ dot, label, running, failed }`.
 */
export function panelStatus(state, t = key => key) {
  const object = state && typeof state === 'object' ? state : null;
  const raw = object ? object.state ?? object.status ?? object.type : state;
  const value = trimmed(raw);
  const normalized = value.toLowerCase().replace(/\s+/g, '_');
  // A settled sub-agent often reports `idle` with the reason it stopped; that reason is what says whether it finished,
  // failed or was cancelled. Only the states without one keep the plain `idle` reading.
  if (object && normalized === 'idle') {
    const reason = trimmed(object.stopReason).toLowerCase();
    if (reason === 'end_turn' || reason === 'completed') return { dot: 'done', label: t('acp.backgroundStatusCompleted'), running: false, failed: false };
    if (reason === 'error' || reason === 'failed') return { dot: 'error', label: t('acp.backgroundStatusFailed'), running: false, failed: true };
    if (reason === 'cancelled' || reason === 'canceled' || reason === 'interrupted') return { dot: 'idle', label: t('acp.backgroundStatusCancelled'), running: false, failed: false };
  }
  const known = value ? STATUS[normalized] : undefined;
  if (known) return { dot: known[0], label: t(known[1]), running: known[2], failed: known[3] };
  return { dot: 'idle', label: value || t('acp.stateUnknown'), running: false, failed: false };
}

/**
 * A running stretch as the panel shows it: `42s`, `3m 05s`, `1h 02m`. A
 * value that is not a non-negative finite number of milliseconds has no label.
 */
export function elapsedLabel(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
  const hours = Math.floor(minutes / 60);
  return hours + 'h ' + String(minutes % 60).padStart(2, '0') + 'm';
}

/** The word for a background entry's type; an unknown type keeps its own name. */
function backgroundTypeName(type, t) {
  const keys = { subagent: 'acp.backgroundTypeSubagent', tool_call: 'acp.backgroundTypeToolCall', terminal: 'acp.backgroundTypeTerminal' };
  return keys[type] ? t(keys[type]) : (type || t('acp.backgroundTitle'));
}

/** The stable name of one sub-agent item: the same identity the transcript reducer uses. */
function subagentId(item, sub) {
  return String(item.identity ?? sub.taskId ?? sub.toolUseId ?? sub.agentId ?? sub.sessionId ?? item._key ?? '');
}

/** The first non-empty line of a prompt, as a fallback sub-agent's short name. */
function firstLine(text) {
  return trimmed(text).split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
}

/**
 * Old Codex sessions negotiated ACP v1, where the collaboration tools are ordinary
 * `spawnAgent`/`wait`/`closeAgent` calls carrying receiver thread ids, agent states
 * and prompts. When no ACP `subagent_update` was reported for such a session, these
 * reported calls are the panel's only evidence of its sub-agents: one row per
 * receiver thread id, with the prompt as its title/description and the reported
 * agent state as its state. The rows are read-only and are never mixed into a v2
 * session that already has structured sub-agent items.
 */
function legacySubagents(items, t, now) {
  const found = new Map();
  for (const item of list(items)) {
    if (item?.type !== 'tool') continue;
    const tool = item.tool && typeof item.tool === 'object' ? item.tool : {};
    const raw = tool.rawInput && typeof tool.rawInput === 'object' ? tool.rawInput : {};
    const ids = list(raw.receiverThreadIds).map(trimmed).filter(Boolean);
    if (!ids.length) continue;
    const name = trimmed(tool.title) || trimmed(tool.name);
    const prompt = trimmed(raw.prompt);
    const states = raw.agentsStates && typeof raw.agentsStates === 'object' ? raw.agentsStates : {};
    const ts = Number.isFinite(tool.ts) ? tool.ts : (Number.isFinite(item.ts) ? item.ts : null);
    for (const id of ids) {
      const entry = states[id] && typeof states[id] === 'object' ? states[id] : {};
      const current = found.get(id);
      const state = entry.status !== undefined ? entry.status : entry.state;
      const spawn = /^spawn_?agent$/i.test(name);
      const title = spawn && prompt ? firstLine(prompt) : (current?.title || '');
      found.set(id, {
        key: 'legacy:' + id, transcriptId: id, title,
        description: prompt || current?.description || '',
        state: state !== undefined && state !== null && state !== '' ? state : current?.state,
        startedAt: current?.startedAt ?? ts,
        updatedAt: ts ?? current?.updatedAt ?? null,
      });
    }
  }
  return [...found.values()].map(entry => {
    const status = panelStatus(entry.state, t);
    const time = status.running
      ? (entry.startedAt === null ? null : elapsedLabel(Math.max(0, now - entry.startedAt)))
      : (entry.updatedAt === null ? null : timeAgo(entry.updatedAt, now, t));
    return { key: entry.key, title: entry.title || t('acp.subagent'), description: entry.description, status: status.label, statusDot: status.dot,
      running: status.running, failed: status.failed, background: false, time, startedAt: entry.startedAt, updatedAt: entry.updatedAt, outputFile: '', source: 'tool', transcriptId: entry.transcriptId };
  }).sort((left, right) => Number(right.running) - Number(left.running) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
}

/**
 * The rows of the Session panel:
 * - `subagents`: every sub-agent the transcript knows, active ones first and
 *   then the most recently updated. A running row carries the time it has run
 *   since first seen, when its start was reported; a settled row carries how
 *   long ago it last reported, when that was reported. A row without a time
 *   shows its state word in the trailing column instead.
 * - `background`: what the Agent's latest state reported as background work,
 *   brought together with background sub-agents as the header does; a row
 *   carries its type's word for its hover details and its state word.
 * @param items the Session's transcript items
 * @param sessionId the DSH Session whose state is read
 * @param t the plugin's words
 * @param now the current moment, for elapsed and relative time
 */
export function sessionPanelRows(items, sessionId, t = key => key, now = Date.now()) {
  const translate = typeof t === 'function' ? t : key => key;
  const source = list(items);
  const subagents = new Map();
  for (const item of source) {
    if (item?.type !== 'subagent') continue;
    const sub = item.subagent && typeof item.subagent === 'object' ? item.subagent : {};
    const key = subagentId(item, sub);
    if (!key) continue;
    const status = panelStatus(sub.state !== undefined ? sub.state : sub.status, translate);
    const title = trimmed(sub.title) || trimmed(sub.description) || translate('acp.subagent');
    const startedAt = Number.isFinite(item.startedAt) ? item.startedAt : null;
    const updatedAt = Number.isFinite(sub.ts) ? sub.ts : (Number.isFinite(item.ts) ? item.ts : null);
    const time = status.running
      ? (startedAt === null ? null : elapsedLabel(Math.max(0, now - startedAt)))
      : (updatedAt === null ? null : timeAgo(updatedAt, now, translate));
    subagents.set(key, {
      key, title,
      description: trimmed(sub.description),
      status: status.label, statusDot: status.dot, running: status.running, failed: status.failed,
      background: sub.background === true || list(sub.state?.background).length > 0,
      time, startedAt, updatedAt,
      outputFile: trimmed(sub.outputFile),
      // The child session id the Agent announced; raw tool-fallback rows use their reported thread id instead.
      transcriptId: trimmed(sub.sessionId) || null,
    });
  }
  const ordered = [...subagents.values()].sort((left, right) =>
    Number(right.running) - Number(left.running) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  const background = backgroundTasks(source, sessionId, translate).map(row => ({
    key: row.key, type: row.type, typeLabel: backgroundTypeName(row.type, translate),
    title: row.title, status: row.status, dot: row.dot,
    running: row.dot === 'ongoing' || row.dot === 'warning',
    ...(row.detail ? { detail: row.detail } : {}), ...(row.cwd ? { cwd: row.cwd } : {}),
  }));
  return { subagents: ordered.length ? ordered : legacySubagents(source, translate, now), background };
}
