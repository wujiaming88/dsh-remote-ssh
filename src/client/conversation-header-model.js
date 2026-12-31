// What the header of a conversation states, worked out here from what the
// Session, its Agent and its host report — and from nothing else. Each part is
// null when nothing was reported for it, and the header draws nothing for it
// then: no placeholder, no estimate.

import { acpNativeState } from './presentation.js';

/**
 * The sub-agents an Agent has running now, and the ones it has running in the
 * background: two things a person wants to know without reading the
 * conversation. Taken from what the Agent reported of them (docs: the
 * `subagent` items of the transcript). One whose last report says it is still
 * working, or waiting for something, is running.
 * @param items the items of the Session's transcript
 * @returns `{ subagents, background }`, each a list of the items still running
 */
export function runningSubagents(items) {
  // One entry per sub-agent: where more than one report of it is in the list, the last is what it is doing now.
  const latest = new Map();
  for (const item of Array.isArray(items) ? items : []) if (item?.type === 'subagent') latest.set(String(item.identity ?? item.subagent?.toolCallId ?? subagentName(item)), item);
  const running = [...latest.values()].filter(item => {
    const state = acpNativeState(item.subagent?.state ?? item.subagent?.status);
    return state.dot === 'ongoing' || state.key === 'acp.stateRequiresAction';
  });
  const background = item => item.subagent?.background === true || stateBackground(item.subagent).length > 0;
  return { subagents: running.filter(item => !background(item)), background: running.filter(background) };
}

/** The name a sub-agent is known by: its title, else the first words of what it was asked to do. */
export function subagentName(item) {
  const sub = item?.subagent || {};
  return String(sub.title || sub.description || '').trim();
}

/** The background list of a sub-agent's reported state: `subagent.state.background`, when the Agent gave one. */
function stateBackground(subagent) {
  const state = subagent?.state;
  return state && typeof state === 'object' && Array.isArray(state.background) ? state.background : [];
}

/** The words of a background task type; a type the plugin has no word for is named by the type the Agent reported. */
const BACKGROUND_TYPE_KEYS = { subagent: 'acp.backgroundTypeSubagent', tool_call: 'acp.backgroundTypeToolCall', terminal: 'acp.backgroundTypeTerminal' };
/** How a reported status reads, and the app's StateDot mark that stands for it: `[dot, text]`. */
const BACKGROUND_STATUS = {
  running: ['ongoing', 'acp.backgroundStatusRunning'], in_progress: ['ongoing', 'acp.backgroundStatusRunning'], working: ['ongoing', 'acp.backgroundStatusRunning'],
  started: ['ongoing', 'acp.backgroundStatusRunning'], starting: ['ongoing', 'acp.backgroundStatusRunning'], stopping: ['ongoing', 'acp.backgroundStatusStopping'],
  pending: ['warning', 'acp.backgroundStatusWaiting'], waiting: ['warning', 'acp.backgroundStatusWaiting'], requires_action: ['warning', 'acp.backgroundStatusWaiting'],
  'requires-action': ['warning', 'acp.backgroundStatusWaiting'], queued: ['idle', 'acp.backgroundStatusQueued'],
  completed: ['done', 'acp.backgroundStatusCompleted'], done: ['done', 'acp.backgroundStatusCompleted'], finished: ['done', 'acp.backgroundStatusCompleted'],
  succeeded: ['done', 'acp.backgroundStatusCompleted'], success: ['done', 'acp.backgroundStatusCompleted'], failed: ['error', 'acp.backgroundStatusFailed'],
  error: ['error', 'acp.backgroundStatusFailed'], killed: ['idle', 'acp.backgroundStatusCancelled'], cancelled: ['idle', 'acp.backgroundStatusCancelled'],
  canceled: ['idle', 'acp.backgroundStatusCancelled'], stopped: ['idle', 'acp.backgroundStatusStopped'], aborted: ['idle', 'acp.backgroundStatusStopped'],
};

const trimmed = value => typeof value === 'string' ? value.trim() : '';

/** The name of a background task nothing named: its type's own word, or the type itself when there is no word for it. */
function backgroundTypeName(type, t) {
  const key = BACKGROUND_TYPE_KEYS[type];
  return key ? t(key) : type || t('acp.backgroundTitle');
}

/** What a reported status says: its word and the StateDot mark. A status the plugin has no word for is kept as the Agent wrote it. */
function backgroundStatus(status, t) {
  const value = trimmed(status);
  if (!value) return { dot: 'idle', status: t('acp.stateUnknown') };
  const known = BACKGROUND_STATUS[value.toLowerCase()];
  return known ? { dot: known[0], status: t(known[1]) } : { dot: acpNativeState(value).dot, status: value };
}

const backgroundFirstLine = value => trimmed(value).split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';

/** A terminal's own exit report, when it gave one, as a background status word. */
function terminalBackgroundStatus(terminal) {
  const exit = terminal && terminal.exitStatus && typeof terminal.exitStatus === 'object' ? terminal.exitStatus : null;
  if (!exit) return '';
  if (typeof exit.exitCode === 'number' && Number.isFinite(exit.exitCode)) return exit.exitCode === 0 ? 'completed' : 'failed';
  if (trimmed(exit.signal)) return 'stopped';
  return '';
}

/** Terminal blocks a tool row carries, from either its own list or its content blocks. */
function toolTerminalBlocks(tool) {
  const blocks = [];
  for (const list of [tool?.terminals, tool?.content]) for (const block of Array.isArray(list) ? list : []) {
    if (block && typeof block === 'object' && block.type === 'terminal') blocks.push(block);
  }
  return blocks;
}

/**
 * What the transcript already reported about a background entry. Codex's `state_update.background`
 * names a terminal/tool by id only; the matching terminal and tool events in the same Session carry
 * the command, cwd, exit status and tool state. The client folds a terminal into its tool row, so
 * the same evidence is also read from the tool's terminal blocks. Explicit fields win later.
 */
function backgroundEvidence(entry, items, sessionId) {
  const ids = [trimmed(entry.terminalId), trimmed(entry.toolCallId)].filter(Boolean);
  if (!ids.length || !Array.isArray(items)) return {};
  let terminal = null, tool = null;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const own = item.type === 'tool' ? ((item.tool && item.tool.sessionId) || item.sessionId) : item.sessionId;
    if (sessionId && own && trimmed(own) !== sessionId) continue;
    if (!terminal && item.type === 'terminal_event' && ids.includes(trimmed(item.terminalId))) terminal = item;
    if (!tool && item.type === 'tool' && item.tool) {
      const toolIds = [trimmed(item.tool.toolCallId), ...toolTerminalBlocks(item.tool).map(block => trimmed(block.terminalId))].filter(Boolean);
      if (ids.some(id => toolIds.includes(id))) tool = item;
    }
    if (terminal && tool) break;
  }
  if (!terminal && tool) {
    const blocks = toolTerminalBlocks(tool.tool);
    terminal = blocks.find(block => ids.includes(trimmed(block.terminalId)))
      || (ids.includes(trimmed(tool.tool.toolCallId)) ? blocks[0] : null) || null;
  }
  if (!terminal && !tool) return {};
  const raw = tool && tool.tool && tool.tool.rawInput && typeof tool.tool.rawInput === 'object' ? tool.tool.rawInput : null;
  const command = trimmed(terminal && terminal.command) || trimmed(tool && tool.tool && tool.tool.title) || (raw && trimmed(raw.command)) || '';
  return { title: backgroundFirstLine(command), detail: command,
    cwd: trimmed(terminal && terminal.cwd) || (raw && trimmed(raw.cwd)) || '',
    status: terminalBackgroundStatus(terminal) || trimmed(tool && tool.tool && tool.tool.status) };
}

/** A row's stable key: a tool_call by its toolCallId, a terminal by its terminalId, a sub-agent by its sessionId. */
function backgroundEntryKey(entry, type, index) {
  const id = type === 'tool_call' ? trimmed(entry.toolCallId)
    : type === 'terminal' ? trimmed(entry.terminalId)
    : type === 'subagent' ? trimmed(entry.sessionId) || trimmed(entry.toolCallId)
    : trimmed(entry.id) || trimmed(entry.sessionId) || trimmed(entry.toolCallId) || trimmed(entry.terminalId);
  return (type || 'background') + ':' + (id || '#' + index);
}

/** One row from an item of a reported background list. Nothing is invented: a missing title is the type's name, a missing status is the unknown state. */
function backgroundEntryRow(entry, t, index, evidence = {}) {
  const type = trimmed(entry.type);
  const title = trimmed(entry.title) || evidence.title || backgroundTypeName(type, t);
  const status = backgroundStatus(trimmed(entry.status) || evidence.status, t);
  const detail = evidence.detail && evidence.detail !== title ? evidence.detail : '';
  const cwd = trimmed(entry.cwd) || evidence.cwd || '';
  return { key: backgroundEntryKey(entry, type, index), type, title, status: status.status, dot: status.dot,
    ...(detail ? { detail } : {}), ...(cwd ? { cwd } : {}) };
}

/** What a sub-agent item is called and what its own state reported, for its row and for matching the state list's entry by sessionId. */
function subagentBackground(item) {
  const sub = item?.subagent && typeof item.subagent === 'object' ? item.subagent : {};
  const state = sub.state && typeof sub.state === 'object' ? sub.state : null;
  const sessionId = trimmed(sub.sessionId) || trimmed(item?.sessionId);
  return {
    sessionId,
    identity: trimmed(item?.identity) || trimmed(sub.taskId) || trimmed(sub.toolCallId) || trimmed(sub.agentId) || sessionId,
    status: state ? (state.state ?? state.status ?? state.type ?? sub.status) : (sub.state ?? sub.status),
  };
}

/** The row of a sub-agent still running in the background: its reported title (else the type's name) and its own state. */
function backgroundSubagentRow(item, t, index) {
  const info = subagentBackground(item);
  const status = backgroundStatus(info.status, t);
  return { key: 'subagent:' + (info.sessionId || info.identity || '#' + index), type: 'subagent', title: subagentName(item) || t('acp.backgroundTypeSubagent'),
    status: status.status, dot: status.dot };
}

/**
 * Rows for the background tasks one list reports (a Session's `state.background` or a
 * sub-agent's `state.background`): its title, its status and the StateDot mark of
 * that status. A row is only what was reported: a task without a title is named by
 * its type's localized name, and one without a status says its state is unknown.
 * A repeated tool_call (same toolCallId) or terminal (same terminalId) is one row.
 * @param entries the reported background list
 * @param t the translator
 * @returns the rows in the order reported; no list, no rows
 */
export function backgroundTaskRows(entries, t) {
  const translate = typeof t === 'function' ? t : key => key;
  const rows = [], seen = new Set();
  if (!Array.isArray(entries)) return rows;
  entries.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const row = backgroundEntryRow(entry, translate, index);
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  });
  return rows;
}

/**
 * The background tasks a Session has running, as rows: the latest `state` item of
 * that Session carries the Agent's `background` list, and `runningSubagents` carries
 * the sub-agents the transcript reports still running in the background. When the
 * state list names a sub-agent by sessionId, the sub-agent's own row is preferred
 * (it carries the transcript's title and state); a tool_call is identified by its
 * toolCallId and a terminal by its terminalId, so repeats collapse into one row.
 * A Session whose Host only sent a count (`statusEntry.background`) has no rows:
 * the header then keeps its read-only count instead of opening a panel.
 * @param items the items of the Session's transcript
 * @param sessionId the Session whose state item is read
 * @param t the translator
 * @returns rows `{ key, type, title, status, dot }`, in the order reported
 */
export function backgroundTasks(items, sessionId, t) {
  const translate = typeof t === 'function' ? t : key => key;
  const list = Array.isArray(items) ? items : [];
  let state = null;
  // The Host decorates every event with the DSH Session it belongs to (dshSessionId) beside the Agent's own
  // sessionId; a report without that decoration is matched by the sessionId the caller has. A state report
  // of a child Session names its root in rootSessionId: only the Session's own root state is its state.
  for (const item of list) if (item?.type === 'state' && (!item.rootSessionId || item.rootSessionId === item.sessionId)
    && (item.dshSessionId ? item.dshSessionId === sessionId : item.sessionId === sessionId)) state = item;
  const entries = Array.isArray(state?.background) ? state.background : [];
  const background = runningSubagents(list).background;
  const rows = [], seen = new Set(), used = new Set(), bySession = new Map();
  for (const item of background) {
    const sid = subagentBackground(item).sessionId;
    if (sid) bySession.set(sid, item);
  }
  entries.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const type = trimmed(entry.type);
    if (type === 'subagent') {
      const match = bySession.get(trimmed(entry.sessionId));
      if (match) {
        used.add(match);
        const row = backgroundSubagentRow(match, translate, rows.length);
        if (!seen.has(row.key)) { seen.add(row.key); rows.push(row); }
        return;
      }
    }
    const row = backgroundEntryRow(entry, translate, index, backgroundEvidence(entry, list, trimmed(state?.sessionId)));
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  });
  background.forEach((item, index) => {
    if (used.has(item)) return;
    const row = backgroundSubagentRow(item, translate, index);
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  });
  return rows;
}

/**
 * The state of the Session, as a mark and the word the mark stands for.
 *
 * The mark is the one the app's own Session list draws for that state, so that
 * the two cannot disagree: its `StateDot`, spinning for a Session that is
 * running, amber for one waiting for the person, green for a completion not yet
 * seen, red for an error. A Session at rest is not stated: no grey dot, no word
 * — the app's own header draws no state at all, and its list keeps the grey dot
 * for a row's hover card and leaves the row itself bare (DSH 0.3.0-rc.1
 * dsh-client-ui-workspace/src/client/rows/Rows.tsx:551,646-650). The app has no
 * mark for two states this plugin knows, a Session whose Agent is detached and a
 * turn that was cancelled: each takes an icon of the app's own icon set that
 * stands for it, an `x` and the app's stop mark.
 * @returns `{ dot, icon, label }` — `dot` is one of the app's StateDot states
 * or null, `icon` an icon of the app's icon set or null, never both — or null
 * when nothing is reported, or when the Session is at rest.
 */
export function headerStatus(entry, sessionId) {
  if (!sessionId || !entry || entry.sessionId !== sessionId) return null;
  const mark = (dot, label, icon = null) => ({ dot, icon, label });
  switch (entry.status) {
    case 'running': return mark('ongoing', 'header.status.running');
    case 'waiting': return mark('warning', entry.waitingFor === 'permission' ? 'header.status.permission'
      : entry.waitingFor === 'elicitation' ? 'header.status.input' : 'header.status.waiting');
    // A completion that was seen, like a Session that never ran, is a Session at rest: nothing is drawn for it.
    case 'completed': return entry.completionUnread === true ? mark('done', 'header.status.completed') : null;
    case 'error': return mark('error', 'header.status.error');
    case 'idle': return null;
    // Said with an icon, not a dot: the app's Session list draws none for these, as an overview of a connection is not
    // proof that a turn failed.
    case 'disconnected': return mark(null, 'header.status.disconnected', 'close');
    case 'stopped': return mark(null, 'header.status.stopped', 'stop');
    case 'unknown': return mark(null, 'header.status.unknown', 'warning');
    default: return null;
  }
}

/** How often the host is read while its Session is looked at. */
export const METRICS_INTERVAL_MS = 10000;
/** A reading older than this is not shown: it no longer says what the host is doing. */
export const METRICS_MAX_AGE_MS = 45000;
/**
 * The longest that passes before a host that could not be reached is asked again.
 * Shorter than the time a reading stays on screen less one interval (35 s). That
 * alone does not keep a reading on screen through two failures in a row — the
 * second ask would come 50 s after the reading — so the poller also asks early
 * enough for an answer to replace a reading that is still shown
 * (createMetricsPoller).
 */
export const METRICS_RETRY_MAX_MS = 30000;
/**
 * What an answer of the host is given beyond the time the last one took, when the
 * next ask is placed so that its answer replaces a reading before that grows too
 * old: a margin of two seconds for an answer that comes slower than the last.
 * The owner's three hosts answered in 1.0 s, 1.0–1.7 s and 2.2–2.8 s.
 */
export const METRICS_ANSWER_MARGIN_MS = 2000;
/**
 * The time an answer is given when none has been timed on this look at the
 * conversation — the reading shown was remembered from an earlier look: the
 * slowest answer measured on the owner's hosts, rounded up.
 */
export const METRICS_ANSWER_DEFAULT_MS = 3000;

/**
 * When the next reading of the host is taken, after `failures` in a row.
 * A host that cannot be reached is asked less and less often, down to once every
 * 30 s; a reading that comes back starts again from the interval.
 */
export function nextMetricsDelay(failures) {
  return Math.min(METRICS_INTERVAL_MS * 2 ** Math.min(Math.max(failures, 0), 3), METRICS_RETRY_MAX_MS);
}

/**
 * Whether a reading still says what the host is doing: it was taken no longer
 * ago than the maximum age, and is not dated ahead of this page.
 */
export function readingIsFresh(reading, now = Date.now(), maxAge = METRICS_MAX_AGE_MS) {
  return !!reading && Number.isFinite(reading.at) && now - reading.at <= maxAge && reading.at - now <= 5000;
}

/** The moment a reading grows too old to be shown; null when there is no reading. */
export function readingExpiresAt(reading, maxAge = METRICS_MAX_AGE_MS) {
  return Number.isFinite(reading?.at) ? reading.at + maxAge : null;
}

/** A size in bytes, in the units a person reads: 15.8 GB, 512 MB, 1.2 TB. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return null;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  // One decimal below a hundred, from megabytes up: 6.1 GB, 14.7 GB — and none from a hundred: 252 GB.
  const digits = unit >= 2 && value < 100 ? 1 : 0;
  // 6.1 GB, 14.7 GB, and 16 GB — not 16.0 GB.
  return value.toFixed(digits).replace(/\.0$/, '') + ' ' + units[unit];
}

/**
 * A reading of the host as its items, one for each part that was read —
 * `CPU 7%`, `内存 38%`, `磁盘 61%` — each with the amounts behind its
 * percentage, for its own tooltip. A part that was not read is not an item, so
 * nothing is left behind for it: no separator, no placeholder.
 * @returns the items in that order, or null when there is no reading, when it
 * is too old to show, or when it has no part
 */
export function metricsItems(metrics, t, now = Date.now(), maxAge = METRICS_MAX_AGE_MS) {
  if (!readingIsFresh(metrics, now, maxAge)) return null;
  const sized = part => formatBytes(part?.usedBytes) && formatBytes(part?.totalBytes);
  const item = (key, icon, name, part, amounts) => {
    if (!part || !Number.isInteger(part.percent)) return null;
    const label = t(name) + ' ' + part.percent + '%';
    return { key, icon, name: t(name), value: part.percent + '%', label, detail: [label, ...amounts.filter(Boolean), t('header.metricsHint')].join('\n') };
  };
  const latencyMs = Number.isFinite(metrics.latencyMs) && metrics.latencyMs >= 0 ? Math.round(metrics.latencyMs) : null;
  const items = [
    item('cpu', 'host-cpu', 'header.cpu', metrics.cpu,
      [Number.isInteger(metrics.cpu?.cores) && metrics.cpu.cores > 0 ? t('header.cores', { count: metrics.cpu.cores }) : null]),
    item('memory', 'host-memory', 'header.memory', metrics.memory,
      [sized(metrics.memory) ? t('header.memoryDetail', { used: formatBytes(metrics.memory.usedBytes), total: formatBytes(metrics.memory.totalBytes) }) : null]),
    item('disk', 'host-disk', 'header.disk', metrics.disk,
      [sized(metrics.disk) ? t('header.diskDetail', { used: formatBytes(metrics.disk.usedBytes), total: formatBytes(metrics.disk.totalBytes) }) : null]),
    latencyMs === null ? null : {
      key: 'latency', icon: 'link', name: t('header.latency'), value: latencyMs + ' ms',
      label: t('header.latency') + ' ' + latencyMs + ' ms',
      detail: [t('header.latencyDetail', { ms: latencyMs }), t('header.metricsHint')].join('\n'),
    },
  ].filter(Boolean);
  return items.length ? items : null;
}

/**
 * What each Session's host last said, kept while it is fresh. A conversation
 * looked at again — switched back to, or opened once more — shows what its host
 * said a moment ago at once, instead of showing nothing until the host has been
 * asked once more; what is too old to show is forgotten.
 */
export function createReadingsMemory({ now = Date.now, maxAge = METRICS_MAX_AGE_MS } = {}) {
  const readings = new Map();
  const fresh = reading => readingIsFresh(reading, now(), maxAge);
  return {
    keep(sessionId, reading) { if (fresh(reading)) readings.set(sessionId, reading); },
    recall(sessionId) {
      for (const [key, reading] of readings) if (!fresh(reading)) readings.delete(key);
      const reading = readings.get(sessionId);
      return fresh(reading) ? reading : null;
    },
  };
}

/**
 * Asks for the reading of a host while its Session is looked at, and tells each
 * reading that comes back. What the host last said is all that is shown while
 * it is fresh — a failure takes nothing off the screen; the reading leaves when
 * it is too old (metricsItems). The host is not asked more often than the
 * interval, whoever asks or however often the conversation is left and looked at
 * again: the next ask is due one interval after the last. A host that cannot be
 * reached is asked again later and later (nextMetricsDelay), until a reading
 * comes back — with one exception: while its last reading is still shown, the
 * ask that follows a failure is also placed early enough for its answer to
 * replace that reading before it grows too old, and never more often than the
 * interval. Without it, two failures in a row emptied the header of a host that
 * was about to answer (a reading at 0 s, failures answering at 10 s and 30 s,
 * the next ask at 60 s, the reading leaving at 45 s). An ask that could only
 * start once the reading has left is not hurried: the back-off stands, and a
 * host that stays unreachable is asked no more often than before.
 * A page that is hidden asks nothing: it waits to be looked at again.
 * @param ask          reads the host; a promise of what the Host's route answers, `{ ok, metrics }` or `{ ok: false }`
 * @param report       told every reading that is to be shown
 * @param memory       what each Session's host last said, shared with other looks at the same Session
 * @param maxAge       how old a reading may be and still be shown
 * @param answerMs     the time an answer is given when none has been timed on this look (METRICS_ANSWER_DEFAULT_MS)
 * @param marginMs     what an answer is given beyond the time the last one took (METRICS_ANSWER_MARGIN_MS)
 */
export function createMetricsPoller({ ask, report, delay = nextMetricsDelay, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now,
  memory = null, hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden', maxAge = METRICS_MAX_AGE_MS,
  answerMs: untimedAnswerMs = METRICS_ANSWER_DEFAULT_MS, marginMs = METRICS_ANSWER_MARGIN_MS }) {
  let timer = null, failures = 0, running = false, inFlight = null, sessionId = null, lastAt = 0, reading = null, answerMs = null;
  const cancel = () => { if (timer !== null) { clearTimer(timer); timer = null; } };
  // When the next ask is due: after the answer that came at `at` — a reading or a failure.
  function nextAskAt(at) {
    const back = at + delay(failures);
    if (!failures || !reading) return back;
    const expiresAt = readingExpiresAt(reading, maxAge);
    if (expiresAt === null) return back;
    // Early enough for an answer that takes what the last one took, and a margin, to arrive before the reading leaves; but no earlier than one interval after the failure.
    const hurried = at + Math.max(METRICS_INTERVAL_MS, Math.min(delay(failures), expiresAt - (answerMs ?? untimedAnswerMs) - marginMs - at));
    // Hurried only while that ask, made then or now — whichever is later — still starts before the reading leaves.
    return Math.max(hurried, now()) < expiresAt ? hurried : back;
  }
  async function tick() {
    timer = null;
    // Only a page that is looked at asks its host.
    if (!running || hidden()) return;
    const controller = new AbortController(); inFlight = controller;
    const askedAt = now();
    let result;
    try { result = await ask(controller.signal); } catch (error) { result = { ok: false, error }; }
    inFlight = null;
    // Stopped while the answer was on its way (the controller was aborted): it is no one's answer now, neither a reading nor a failure.
    if (!running) return;
    lastAt = now();
    if (result?.ok && result.metrics) {
      failures = 0; answerMs = Math.max(0, lastAt - askedAt); reading = result.metrics;
      memory?.keep(sessionId, result.metrics); report(result.metrics);
    } else failures++;
    timer = setTimer(tick, nextAskAt(lastAt) - lastAt);
  }
  // Asks at once unless the host was asked too recently for the interval; then when the interval has passed.
  function schedule() {
    const wait = nextAskAt(lastAt) - now();
    if (wait > 0) { cancel(); timer = setTimer(tick, wait); } else void tick();
  }
  return {
    start(id) {
      if (running) return;
      running = true; sessionId = id;
      // What the host said last is shown at once while it is still fresh, and stands for an ask as recent as it is.
      const remembered = memory?.recall(id);
      if (remembered) { reading = remembered; report(remembered); }
      lastAt = Math.max(lastAt, remembered?.at ?? 0);
      schedule();
    },
    stop() {
      running = false; cancel(); inFlight?.abort(); inFlight = null;
    },
    // Looked at again after being hidden: asked at once if due, or the ask already planned stands.
    resume() {
      if (!running || hidden() || inFlight) return;
      schedule();
    },
  };
}

/**
 * A moment in words of how far away it is: just now, minutes, hours or days —
 * or the date, when it is further back than that. Null when there is no moment.
 */
export function timeAgo(at, now, t) {
  if (!Number.isFinite(at) || at <= 0) return null;
  const gone = now - at;
  if (gone < 45000) return t('header.justNow');
  const minutes = Math.floor(gone / 60000);
  if (minutes < 60) return t('header.minutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('header.hoursAgo', { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t('header.daysAgo', { count: days });
  return moment(at);
}

/** A moment as a short local date and time: `12/5 14:02`, with the year when it is not this one. */
export function moment(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return null;
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleString(undefined, { ...(sameYear ? {} : { year: 'numeric' }), month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** The words of the header, in both languages of the plugin. */
export const headerMessages = {
  zh: {
    'header.status.running': '运行中', 'header.status.permission': '等待确认', 'header.status.input': '等待输入', 'header.status.waiting': '等待中',
    'header.status.completed': '已完成', 'header.status.error': '出错', 'header.status.disconnected': '未连接', 'header.status.stopped': '已停止',
    'header.status.unknown': '状态未知',
    'header.subagents': '{count} 个子 Agent', 'header.subagentsOne': '1 个子 Agent',
    'header.backgroundTasks': '{count} 个后台任务', 'header.backgroundTasksOne': '1 个后台任务',
    'acp.backgroundTitle': '后台任务', 'acp.backgroundTypeSubagent': '子 Agent', 'acp.backgroundTypeToolCall': '工具调用', 'acp.backgroundTypeTerminal': '终端', 'acp.backgroundWorkingDirectory': '工作目录',
    'acp.backgroundStatusRunning': '运行中', 'acp.backgroundStatusStopping': '正在停止', 'acp.backgroundStatusWaiting': '等待中', 'acp.backgroundStatusQueued': '排队中',
    'acp.backgroundStatusCompleted': '已完成', 'acp.backgroundStatusFailed': '已失败', 'acp.backgroundStatusCancelled': '已取消', 'acp.backgroundStatusStopped': '已停止',
    'header.runningList': '运行中：{names}', 'header.nameSeparator': '、',
    'header.cpu': 'CPU', 'header.memory': '内存', 'header.disk': '磁盘', 'header.cores': '{count} 核',
    'header.memoryDetail': '内存已用 {used} / {total}', 'header.diskDetail': '磁盘已用 {used} / {total}',
    'header.latency': '延迟', 'header.latencyDetail': '远端主机往返延迟：{ms} ms',
    'header.metricsHint': '远端主机状态与延迟，独立 SSH 连接每 10 秒读取。',
    'header.updatedAt': '最近活动 {ago}', 'header.createdAtFull': '创建于 {time}', 'header.updatedAtFull': '最近一次活动：{time}',
    'header.justNow': '刚刚', 'header.minutesAgo': '{count} 分钟前', 'header.hoursAgo': '{count} 小时前', 'header.daysAgo': '{count} 天前',
    'header.terminal': '打开远端终端', 'header.files': '文件', 'header.more': '更多操作',
    'header.showSessionPanel': '打开会话面板', 'header.hideSessionPanel': '关闭会话面板',
    'header.modeHostRuntime': 'Host Runtime', 'header.modeRemote': '远端 SSH', 'header.modeNative': '本机 DSH',
    'sessionPanel.title': '会话面板', 'sessionPanel.subagents': '子智能体', 'sessionPanel.background': '后台任务',
    'sessionPanel.empty': '暂无子智能体和后台任务', 'sessionPanel.showMore': '显示其余 {count} 个', 'sessionPanel.showLess': '收起',
    'sessionPanel.openTranscript': '查看完整对话', 'sessionPanel.showInConversation': '在对话中定位',
  },
  en: {
    'header.status.running': 'Running', 'header.status.permission': 'Waiting for approval', 'header.status.input': 'Waiting for input', 'header.status.waiting': 'Waiting',
    'header.status.completed': 'Completed', 'header.status.error': 'Error', 'header.status.disconnected': 'Not connected', 'header.status.stopped': 'Stopped',
    'header.status.unknown': 'Status unknown',
    'header.subagents': '{count} sub-agents', 'header.subagentsOne': '1 sub-agent',
    'header.backgroundTasks': '{count} background tasks', 'header.backgroundTasksOne': '1 background task',
    'acp.backgroundTitle': 'Background tasks', 'acp.backgroundTypeSubagent': 'Subagent', 'acp.backgroundTypeToolCall': 'Tool call', 'acp.backgroundTypeTerminal': 'Terminal', 'acp.backgroundWorkingDirectory': 'Working directory',
    'acp.backgroundStatusRunning': 'Running', 'acp.backgroundStatusStopping': 'Stopping', 'acp.backgroundStatusWaiting': 'Waiting', 'acp.backgroundStatusQueued': 'Queued',
    'acp.backgroundStatusCompleted': 'Completed', 'acp.backgroundStatusFailed': 'Failed', 'acp.backgroundStatusCancelled': 'Cancelled', 'acp.backgroundStatusStopped': 'Stopped',
    'header.runningList': 'Running: {names}', 'header.nameSeparator': ', ',
    'header.cpu': 'CPU', 'header.memory': 'Memory', 'header.disk': 'Disk', 'header.cores': '{count} cores',
    'header.memoryDetail': 'Memory {used} of {total} in use', 'header.diskDetail': 'Disk {used} of {total} in use',
    'header.latency': 'Latency', 'header.latencyDetail': 'Remote host round-trip latency: {ms} ms',
    'header.metricsHint': 'Remote host status and latency, read over a separate SSH connection every 10 seconds.',
    'header.updatedAt': 'active {ago}', 'header.createdAtFull': 'Created {time}', 'header.updatedAtFull': 'Last activity {time}',
    'header.justNow': 'just now', 'header.minutesAgo': '{count} min ago', 'header.hoursAgo': '{count} h ago', 'header.daysAgo': '{count} days ago',
    'header.terminal': 'Open a remote terminal', 'header.files': 'Files', 'header.more': 'More actions',
    'header.showSessionPanel': 'Open the session panel', 'header.hideSessionPanel': 'Close the session panel',
    'header.modeHostRuntime': 'Host Runtime', 'header.modeRemote': 'Remote SSH', 'header.modeNative': 'Local DSH',
    'sessionPanel.title': 'Session panel', 'sessionPanel.subagents': 'Subagents', 'sessionPanel.background': 'Background tasks',
    'sessionPanel.empty': 'No subagents or background tasks', 'sessionPanel.showMore': 'Show {count} more', 'sessionPanel.showLess': 'Show less',
    'sessionPanel.openTranscript': 'View full conversation', 'sessionPanel.showInConversation': 'Show in conversation',
  },
};
