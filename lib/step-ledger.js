/** Step-level timing, model/tool time and decode windows for a Session, folded from the observed ACP event stream.
 *
 * ACP has no `step/start` or per-step usage: one turn can contain several model calls, separated by tool calls.
 * The turn ledger's single `ttftMs` covered only the first of them, and its `duration - ttftMs` counted every tool
 * wait as generation time. Here a step begins at `turn_start` or when every announced tool call has reached a
 * terminal state, and ends at the next `tool_call` or `stop`. The first non-empty streamed text/thought chunk is its
 * first token. A step that ends without one is counted as a step but has no TTFT reading; a turn with such a step
 * is not complete for TPS because the stop reports only one output-token total for the whole turn. ACP v2 reports
 * each model call in `token_usage`; when the stop carries no usage, those call outputs give the turn's output total.
 *
 * The derived file is `<hex>.ndjson.steps-v2` beside the journal, in the turn ledger's append-only format. Its last
 * record is a completed stop; events after that stop are read again until the next stop, so a running turn is never
 * persisted half-way. `peek(id, lastStopSeq)` says whether the file has reached the newest stop the activity ledger
 * knows; `ensure` scans the journal for the steps not yet in it. Nothing here is a provider's own step counter.
 */
import { readFileSync, truncateSync } from 'node:fs';
import { appendRecords, mergeBoundaryEvents, parseLedger } from './turn-ledger.js';
import { usageTokens } from './activity-ledger.js';

export const STEP_TYPES = Object.freeze(['turn_start', 'stop', 'tool_call', 'tool_call_update', 'text', 'thought', 'token_usage']);
export const STEP_SUFFIX = 'steps-v2';

const STEP_LIMIT = 128;
const TERMINAL_TOOL_STATUSES = new Set(['completed', 'failed', 'cancelled']);

const ownEvent = event => event && !event.parentToolCallId;
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** The newest stop sequence among activity events, or 0. */
export function lastStopSequence(events) {
  let at = 0;
  for (const event of events || []) {
    if (event?.type === 'stop' && Number.isSafeInteger(event.seq) && event.seq > at) at = event.seq;
  }
  return at;
}

/**
 * The observed steps of one turn's events, in order. Each step ends at a tool call or the stop; the next begins
 * only after every tool call that step announced has a terminal update. No provider usage is distributed per step.
 * @param events one turn's ACP events, in sequence order
 */
export function summarizeStepTiming(events) {
  const ttftMs = [];
  let steps = 0, decodeMs = 0, llmMs = 0, toolMs = 0, inStep = false, boundary = null, firstTokenAt = null, active = false, ended = false;
  // A step's announced calls hold the next boundary until every one of them is terminal. Their individual walls
  // add up to tool time, even when they run in parallel.
  const pending = new Map();
  const closeStep = at => {
    if (!inStep) return;
    steps += 1;
    if (boundary !== null && Number.isFinite(at)) llmMs += Math.max(0, at - boundary);
    if (firstTokenAt !== null && Number.isFinite(at)) decodeMs += Math.max(0, at - firstTokenAt);
    inStep = false;
    boundary = null;
    firstTokenAt = null;
  };
  const toolId = event => event.toolCallId != null ? String(event.toolCallId) : `seq-${event.seq ?? steps}`;
  for (const event of events || []) {
    if (!ownEvent(event)) continue;
    if (event.type === 'turn_start') {
      if (ended) break;
      active = true;
      inStep = true;
      boundary = Number.isFinite(event.ts) ? event.ts : null;
      firstTokenAt = null;
      pending.clear();
      continue;
    }
    if (!active) continue;
    if (event.type === 'text' || event.type === 'thought') {
      if (inStep && firstTokenAt === null && event.append === true && typeof event.text === 'string' && event.text.length > 0) {
        if (Number.isFinite(event.ts)) {
          firstTokenAt = event.ts;
          if (boundary !== null) ttftMs.push(Math.max(0, event.ts - boundary));
        }
      }
    } else if (event.type === 'tool_call') {
      closeStep(event.ts);
      pending.set(toolId(event), Number.isFinite(event.ts) ? event.ts : null);
    } else if (event.type === 'tool_call_update') {
      if (!TERMINAL_TOOL_STATUSES.has(event.status)) continue;
      const id = toolId(event), startedAt = pending.get(id);
      pending.delete(id);
      if (startedAt !== null && startedAt !== undefined && Number.isFinite(event.ts)) toolMs += Math.max(0, event.ts - startedAt);
      if (!inStep && pending.size === 0) {
        boundary = Number.isFinite(event.ts) ? event.ts : null;
        inStep = true;
        firstTokenAt = null;
      }
    } else if (event.type === 'stop') {
      closeStep(event.ts);
      active = false;
      ended = true;
      break;
    }
  }
  return { steps, ttftMs, decodeMs, llmMs, toolMs, complete: steps > 0 && ttftMs.length === steps };
}

/** The output total of a turn's model calls from ACP v2 `token_usage`; null when no call reported it, or one did not. */
function tokenUsageOutput(events, stopSeq) {
  let total = null;
  for (const event of events || []) {
    if (event?.type !== 'token_usage' || event.parentToolCallId || (Number.isSafeInteger(stopSeq) && event.seq > stopSeq)) continue;
    const output = nonnegative(event.usage?.outputTokens ?? event.usage?.output_tokens);
    if (output === null) return null;
    total = (total ?? 0) + output;
  }
  return total;
}

/** One record per stopped turn in these events, in stop-sequence order. Unsubmitted turns are kept as records so
 * the caller can advance its cursor, but the summary counts only submitted ones. */
export function collectStepRecords(events) {
  const groups = new Map();
  for (const event of events || []) {
    const turnId = typeof event?.turnId === 'string' && event.turnId ? event.turnId : null;
    if (!turnId) continue;
    let group = groups.get(turnId);
    if (!group) groups.set(turnId, group = []);
    group.push(event);
  }
  const records = [];
  for (const [turnId, group] of groups) {
    group.sort((left, right) => left.seq - right.seq);
    let stop = null;
    for (const event of group) if (event.type === 'stop' && Number.isSafeInteger(event.seq)) stop = event;
    if (!stop) continue;
    const timing = summarizeStepTiming(group);
    const submitted = group.some(event => event.type === 'turn_start' && event.submitted === true);
    const usage = usageTokens(stop.response);
    const output = usage && usage.output !== null ? usage.output : tokenUsageOutput(group, stop.seq);
    records.push({ seq: stop.seq, turnId, ts: stop.ts, submitted, ...timing, output });
  }
  records.sort((left, right) => left.seq - right.seq);
  return records;
}

function readStepFile(path) {
  if (!path) return { records: [], through: 0, whole: 0, size: 0 };
  let raw;
  try { raw = readFileSync(path, 'latin1'); }
  catch (failure) { if (failure.code === 'ENOENT') return { records: [], through: 0, whole: 0, size: 0 }; throw failure; }
  const parsed = parseLedger(raw);
  return { records: parsed.events, through: parsed.through, whole: parsed.whole, size: raw.length };
}

/** @param store the ACP store: `scanEvents`, and with `derivedPath` a file beside the journal. */
export function createStepLedger({ store }) {
  const entries = new Map(), inflight = new Map(), failures = new Set();
  const keepsFile = typeof store.derivedPath === 'function';
  const fileOf = id => keepsFile ? store.derivedPath(id, STEP_SUFFIX) : null;
  // Reads of whole journals are the expensive part of a first backfill after an upgrade; they run one at a time.
  let queue = Promise.resolve();

  function remember(id, entry) {
    entries.delete(id);
    entries.set(id, entry);
    while (entries.size > STEP_LIMIT) entries.delete(entries.keys().next().value);
    return entry;
  }

  function loaded(id) {
    const key = String(id);
    const entry = entries.get(key);
    if (entry) return entry;
    const file = readStepFile(fileOf(key));
    return remember(key, { records: mergeBoundaryEvents([], file.records), through: file.through, whole: file.whole, size: file.size });
  }

  /** Whether the file has reached the newest stop (a number from the activity events), without reading a journal. */
  function peek(id, lastStop = 0) {
    const key = String(id);
    const entry = loaded(key);
    const unavailable = failures.has(key);
    return { records: entry.records, complete: entry.through >= lastStop || unavailable, unavailable };
  }

  async function read(id, lastStop, key) {
    const entry = loaded(key);
    const from = entry.through;
    if (from >= lastStop) return;
    if (entry.whole < entry.size) {
      try { truncateSync(fileOf(key), entry.whole); } catch { /* derived */ }
    }
    const scanned = await store.scanEvents(id, { types: STEP_TYPES, sinceSeq: from });
    const records = collectStepRecords(scanned);
    if (records.length) {
      entry.records = mergeBoundaryEvents(entry.records, records);
      appendRecords(fileOf(key), records.map(record => ({ through: record.seq, event: record })));
    }
    let through = from;
    for (const event of scanned) if (event?.type === 'stop' && Number.isSafeInteger(event.seq) && event.seq > through) through = event.seq;
    if (through > entry.through) {
      if (!records.length) appendRecords(fileOf(key), [{ through }]);
      entry.through = through;
    }
    entry.whole = entry.size;
  }

  /** Brings the step readings up to `lastStop` (from `lastStopSequence(activity events)`); concurrent asks share one read. */
  function ensure(id, lastStop = 0) {
    const key = String(id);
    if (failures.has(key)) return Promise.resolve();
    if (loaded(key).through >= lastStop) return Promise.resolve();
    if (inflight.has(key)) return inflight.get(key);
    const pending = queue.then(() => read(key, lastStop, key)).catch(() => failures.add(key)).finally(() => inflight.delete(key));
    queue = pending.then(() => undefined, () => undefined);
    inflight.set(key, pending);
    return pending;
  }

  return { peek, ensure, keepsFile };
}
