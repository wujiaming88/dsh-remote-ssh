/** What each Session did, kept in a file beside its journal — for the page that watches every Session at once.
 *
 * The turn ledger (turn-ledger.js) keeps a Session's turn boundaries for the composer dock. The plugin's overview
 * page (furnace.js) asks for more, and of every Session at once: how long each turn took, how many tools it called,
 * how long it waited for a person's answer, where it stopped with an error, and what it is doing now. None of that is
 * read from the journals when the page is opened — the largest journal here is 430 MB — and none of it costs a
 * connection to a host.
 *
 * So the store's guest that keeps the turn ledger keeps this file too: one line for each event of the few kinds that
 * matter, written after it is on disk. The file has the turn ledger's format — `{"through":seq,"event":{…}}`, and a
 * mark `{"through":seq}` where a read found nothing — so its rules are the same: the last whole record's `through`
 * is what the file claims, a line that is not whole ends it, and what the journal holds beyond it is read.
 *
 * A journal written before this file existed is read once, in the background and one at a time, when the page first
 * asks for it; until then the page is told that the Session's record is not complete, and shows no total over it.
 */
import { readFileSync, truncateSync } from 'node:fs';
import { appendRecords, mergeBoundaryEvents, parseLedger } from './turn-ledger.js';

// The kinds of event that say what a Session did. Nothing of their content is kept: no prompt, no reply, no tool
// input, no permission payload — a tool's title alone, cut short.
export const ACTIVITY_TYPES = Object.freeze(['turn_start', 'stop', 'tool_call', 'permission', 'permission_resolved', 'error', 'usage', 'token_usage']);
const TYPES = new Set(ACTIVITY_TYPES);

// The file's name beside its journal: `<hex>.ndjson.activity-v2`. ACP v2 reports
// each model call in `token_usage` rather than on the prompt response; 3.0.0-rc.244
// added those calls so the versioned suffix leaves an older activity file unread and
// the journal is scanned once more to rebuild the missing token detail.
export const ACTIVITY_SUFFIX = 'activity-v2';

// Sessions held in memory at once. One that is not held is read from its file, which is small.
const ACTIVITY_LIMIT = 256;
const TEXT_LIMIT = 80;

const text = value => typeof value === 'string' && value ? value.slice(0, TEXT_LIMIT) : null;
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const firstNumber = (...values) => values.map(nonnegative).find(value => value !== null) ?? null;

/** The tokens of one turn, from the stop's response as the Agent reported it: `input`, `output`, `cachedRead`, `cachedWrite`, each null where it was not reported, and null altogether where nothing was. */
export function usageTokens(response) {
  const usage = response?.usage && typeof response.usage === 'object' ? response.usage : null;
  // Codex counts its tokens under its own key.
  const counter = response?._meta?.quota && typeof response._meta.quota === 'object' && response._meta.quota.token_count && typeof response._meta.quota.token_count === 'object' ? response._meta.quota.token_count : null;
  const source = usage || counter;
  if (!source) return null;
  const input = firstNumber(source.inputTokens, source.input_tokens, source.uncachedInputTokens, source.uncached_input_tokens);
  const output = firstNumber(source.outputTokens, source.output_tokens);
  if (input === null && output === null) return null;
  return { input, output,
    cachedRead: firstNumber(source.cachedReadTokens, source.cached_read_input_tokens, source.cache_read_input_tokens, source.cachedInputTokens, source.cached_input_tokens),
    cachedWrite: firstNumber(source.cachedWriteTokens, source.cache_creation_input_tokens, source.cached_write_tokens) };
}

/** One ACP v2 model call's token counters: inputTokens includes the two cache counters, so the uncached input is their difference; a missing counter stays unknown. */
export function acpUsageTokens(usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const rawInput = firstNumber(u.inputTokens, u.input_tokens);
  const cacheRead = firstNumber(u.cachedReadTokens, u.cached_read_input_tokens, u.cachedInputTokens, u.cached_input_tokens);
  const cacheWrite = firstNumber(u.cachedWriteTokens, u.cache_creation_input_tokens, u.cached_write_tokens);
  const output = firstNumber(u.outputTokens, u.output_tokens);
  const input = rawInput !== null && cacheRead !== null && cacheWrite !== null && rawInput >= cacheRead + cacheWrite
    ? rawInput - cacheRead - cacheWrite : null;
  if (input === null && output === null && cacheRead === null && cacheWrite === null) return null;
  return { input, output, cachedRead: cacheRead, cachedWrite: cacheWrite };
}

/** One journal event as this file keeps it; null for an event of another kind, and for a permission request the Agent's own rule answered. */
export function projectActivity(event) {
  if (!event || !TYPES.has(event.type) || !Number.isSafeInteger(event.seq)) return null;
  const line = { type: event.type, seq: event.seq };
  if (Number.isSafeInteger(event.ts)) line.ts = event.ts;
  const turnId = typeof event.turnId === 'string' && event.turnId ? event.turnId.slice(0, 128) : null;
  if (turnId) line.turnId = turnId;
  switch (event.type) {
    case 'turn_start': return { ...line, submitted: event.submitted === true };
    case 'stop': {
      const usage = usageTokens(event.response);
      const ttftMs = nonnegative(event.ttftMs);
      return { ...line, stopReason: text(event.stopReason)?.slice(0, 32) ?? null, ...(ttftMs !== null ? { ttftMs } : {}), ...(usage ? { usage } : {}) };
    }
    case 'tool_call': return { ...line, title: text(event.title) ?? text(event.name), ...(event.kind ? { kind: text(event.kind) } : {}) };
    case 'token_usage': {
      const usage = acpUsageTokens(event.usage);
      return usage ? { ...line, usage } : null;
    }
    case 'permission': return event.autoResolved === true ? null : { ...line, requestId: text(event.requestId) };
    case 'permission_resolved': return { ...line, requestId: text(event.requestId), outcome: text(event.outcome) };
    // How full the Agent says its context is, as numbers alone.
    case 'usage': {
      const used = nonnegative(event.usage?.used), size = nonnegative(event.usage?.size);
      return used === null && size === null ? null : { type: 'usage', seq: event.seq, ...(Number.isSafeInteger(event.ts) ? { ts: event.ts } : {}), ...(used !== null ? { used } : {}), ...(size !== null ? { size } : {}) };
    }
    default: return { ...line, code: text(event.code), fatal: event.fatal === true };
  }
}

function readActivityFile(path) {
  if (!path) return { events: [], through: 0, whole: 0, size: 0 };
  let raw;
  try { raw = readFileSync(path, 'latin1'); }
  catch (failure) { if (failure.code === 'ENOENT') return { events: [], through: 0, whole: 0, size: 0 }; throw failure; }
  return { ...parseLedger(raw), size: raw.length };
}

/**
 * @param store the ACP store, as the turn ledger needs it: `readEvents` with `tail`, `scanEvents`, and — to keep a
 *   file — `onAppend` and `derivedPath`.
 */
export function createActivityLedger({ store }) {
  const entries = new Map(), inflight = new Map(), failures = new Set();
  const keepsFile = typeof store.onAppend === 'function' && typeof store.derivedPath === 'function';
  const fileOf = id => keepsFile ? store.derivedPath(id, ACTIVITY_SUFFIX) : null;

  function remember(id, entry) {
    entries.delete(id);
    entries.set(id, entry);
    while (entries.size > ACTIVITY_LIMIT) entries.delete(entries.keys().next().value);
    return entry;
  }

  // The store's guest: called for every event after it is on disk. Most events are of no kind kept here.
  function appended(id, events) {
    if (!Array.isArray(events) || !events.length) return;
    let through = 0;
    const lines = [];
    for (const event of events) {
      if (Number.isSafeInteger(event?.seq)) through = Math.max(through, event.seq);
      const line = projectActivity(event);
      if (line) lines.push(line);
    }
    const entry = entries.get(id);
    if (entry) {
      entry.tailSeq = Math.max(entry.tailSeq, through);
      if (lines.length) entry.events = mergeActivityEvents(entry.events, lines);
    }
    if (lines.length) appendRecords(fileOf(id), lines.map(event => ({ through, event })));
  }
  if (keepsFile) store.onAppend(appended);

  const lastSeqOf = id => {
    const tail = store.readEvents(id, { tail: true, limit: 1 });
    return Number.isSafeInteger(tail?.lastSeq) ? tail.lastSeq : 0;
  };

  // Brings one Session's record up to its journal's end, scanning the journal for what the file lacks.
  async function read(id) {
    const lastSeq = lastSeqOf(id);
    const cached = entries.get(id);
    const kept = cached ? { events: cached.events, through: cached.tailSeq, whole: 0, size: 0 } : readActivityFile(fileOf(id));
    if (!cached && kept.whole < kept.size) {
      // Cut a torn line away while nothing can be written after it.
      try { truncateSync(fileOf(id), kept.whole); } catch { /* derived */ }
    }
    const from = cached ? cached.tailSeq : kept.through;
    if (from >= lastSeq) return remember(id, { tailSeq: lastSeq, events: kept.events });
    const scanned = (await store.scanEvents(id, { types: ACTIVITY_TYPES, sinceSeq: from })).map(projectActivity).filter(Boolean);
    const through = scanned.reduce((seq, event) => Math.max(seq, event.seq), lastSeq);
    appendRecords(fileOf(id), scanned.length ? scanned.map(event => ({ through, event })) : [{ through }]);
    return remember(id, { tailSeq: lastSeq, events: mergeActivityEvents(kept.events, scanned) });
  }

  /** What is held for a Session now, without reading its journal: `complete` is false while its file is behind its journal. */
  // A journal that could not be read is not asked for again in this process: what its file holds is given as it is, marked.
  function peek(id) {
    const key = String(id);
    if (failures.has(key)) return { events: entries.get(key)?.events || readActivityFile(fileOf(key)).events, complete: true, unavailable: true };
    const cached = entries.get(key);
    if (cached && !inflight.has(key)) {
      if (cached.tailSeq >= lastSeqOf(key)) return { events: cached.events, complete: true };
    } else if (!cached && !inflight.has(key)) {
      const kept = readActivityFile(fileOf(key));
      if (kept.through >= lastSeqOf(key)) return { events: kept.events, complete: true };
      return { events: kept.events, complete: false };
    }
    const held = cached?.events || readActivityFile(fileOf(key)).events;
    return { events: held, complete: false };
  }

  /** Starts bringing a Session's record up to date in the background when it is behind; concurrent asks share one read. */
  function ensure(id) {
    const key = String(id);
    if (inflight.has(key)) return inflight.get(key);
    if (failures.has(key) || peek(key).complete) return Promise.resolve();
    const pending = read(key).catch(() => failures.add(key)).finally(() => inflight.delete(key));
    inflight.set(key, pending);
    return pending;
  }

  // Journals written before this file existed are read here: in the background, one at a time, and one unreadable
  // journal does not stop the rest. Stopping lets the current read finish and opens no further journal. Every pass
  // goes through ensure, so the snapshot that also asks for a Session shares that one read and scans its journal once.
  function prewarm(ids) {
    let stopped = false;
    const run = (async () => {
      for (const id of ids || []) {
        if (stopped) return;
        try { await ensure(id); } catch { /* one journal is not the others */ }
        await new Promise(resolve => setImmediate(resolve));
      }
    })();
    const stop = () => { stopped = true; };
    stop.done = run;
    return stop;
  }

  return { peek, ensure, prewarm, keepsFile };
}

/** One event per sequence, in sequence order, the later reading of one that was recorded twice being the one taken. */
export function mergeActivityEvents(previous, added) {
  return mergeBoundaryEvents(previous, added);
}
