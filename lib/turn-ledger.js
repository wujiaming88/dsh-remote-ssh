/** The turn boundaries of a whole ACP journal, kept per Session.
 *
 * The composer dock counts turns and sums token detail over the turns it is
 * given. The browser holds only the newest page of a long Session — 6 of 42
 * turns in the journal this was found on — so its count was a count of what
 * had been loaded, and moved as the reader scrolled up.
 *
 * One Host writes the journal, and every event passes through the store on
 * its way to disk with its type already known. So a boundary is noted as it
 * is written — one small line, O(1) — in a file beside the journal, and
 * reading the boundaries is reading that file: 95 lines, 51 KB, for 42 turns,
 * however long the Session. Reading them from the journal instead took 1.3 s
 * on the largest one here (1723 blocks, 430 MB inflated) as this was first
 * written, 0.5 s with the fastest search — and grows with every event. From
 * the file it is a fraction of a millisecond.
 *
 * Journals written before this had no such file. Each is read once — in the
 * background when the Host starts, or on demand if it is opened first; a few
 * seconds for the 51 kept here, most of them small — and from then on is like
 * any other. The journal remains the record: a ledger is trusted only through
 * the sequence it says it is complete to, and whatever the journal holds
 * beyond that is read.
 */
import { error } from './ssh.js';
import { closeSync, constants, openSync, readFileSync, truncateSync, writeSync } from 'node:fs';
import { TURN_BOUNDARY_TYPES } from './protocol.js';

// What the client's reducer reads to settle a turn and to read its token
// detail. Nothing of the content travels — no prompt, no reply, no compaction
// summary or native payload — to the client or to this file. Of a stop's
// `response` only what the token detail is read from is kept, so a reply put
// there by some agent would not travel either. Nor does the generation: the
// reducer resets its whole view when one changes, which is right for a live
// replay and wrong for a whole-Session count — a Session that reconnected
// would lose every turn from before the drop. A turn id already embeds its
// generation, so turns from different ones never share a key.
const BOUNDARY_FIELDS = Object.freeze(['type', 'seq', 'ts', 'sessionId', 'turnId', 'parentToolCallId',
  'requestId', 'inherited', 'submitted', 'stopReason', 'busy', 'pendingTurns', 'status', 'compactionId', 'usage']);
const RESPONSE_FIELDS = Object.freeze(['usage', '_meta']);
const BOUNDARY_TYPES = new Set(TURN_BOUNDARY_TYPES);

// The file's name beside its journal: `<hex>.ndjson.turns-v2`. ACP v2's
// `token_usage` events joined the boundary types in 3.0.0-rc.240; the versioned
// suffix leaves an older boundary-only file unread so the journal is scanned
// once more and the missing token detail is rebuilt, rather than read as a
// complete ledger that has no tokens.
export const LEDGER_SUFFIX = 'turns-v2';

// Sessions held in memory at once. A ledger is small (95 events for 42 turns),
// and one not held is read from its file in about a millisecond, so the bound
// is about not keeping every Session ever opened, not about bytes.
const LEDGER_LIMIT = 32;

export function projectBoundary(event) {
  const projected = {};
  for (const field of BOUNDARY_FIELDS) if (event[field] !== undefined) projected[field] = event[field];
  // The model a per-call usage report names is not a reading of the turn the
  // Agent began and no client content; it only lets a footer name the model
  // when the Session's config carries no current value.
  if (event.type === 'token_usage' && typeof event.model === 'string' && event.model) projected.model = event.model;
  if (event.response && typeof event.response === 'object') {
    projected.response = {};
    for (const field of RESPONSE_FIELDS) if (event.response[field] !== undefined) projected.response[field] = event.response[field];
  }
  return projected;
}

// One event per sequence, in sequence order. The same boundary can be recorded
// twice — a read that crossed an append sees it in the journal and the append
// writes it too — and the later reading is the one taken.
export function mergeBoundaryEvents(previous, scanned) {
  const bySeq = new Map();
  for (const event of [...(previous || []), ...(scanned || [])]) if (Number.isSafeInteger(event?.seq)) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

// The same for the usual case: every added boundary is at least as new as the
// newest one kept, as a journal that only grows makes them. The kept events
// are copied once and each addition is compared with the last of them, so a
// boundary costs a linear step and no sort. An addition older than what is
// kept — the only disorder a journal can show — takes the general merge above.
export function appendBoundaryEvents(previous, added) {
  const kept = previous || [], events = Array.isArray(added) ? added : [];
  const last = kept.at(-1)?.seq ?? -Infinity;
  if (!events.every(event => Number.isSafeInteger(event?.seq) && event.seq >= last)) return mergeBoundaryEvents(kept, events);
  const merged = kept.slice();
  for (const event of events) {
    if (merged.at(-1)?.seq === event.seq) merged[merged.length - 1] = event; else merged.push(event);
  }
  return merged;
}

export function validateTurnBoundaryArgs(args) {
  if (!args || typeof args !== "object") throw error('invalid_turn_boundary_request', 'Turn boundary request arguments are required');
  if (typeof args.id !== 'string' || !args.id || args.id.length > 128) throw error('invalid_turn_boundary_request', 'An ACP Session id is required');
  if (typeof args.dshSessionId !== 'string' || !args.dshSessionId || args.dshSessionId.length > 128) throw error('invalid_turn_boundary_request', 'A DSH Session identity is required');
  return args;
}

// A ledger file is append-only NDJSON. Each record says through which journal
// sequence the ledger is complete — the end of the batch that carried the
// boundary — and carries the boundary itself when there is one:
//
//   {"through":666877,"event":{"type":"stop",…}}
//   {"through":666878}
//
// The second is a mark, written after a read found nothing newer, so that the
// next read has nothing to scan. The last whole record's `through` is what the
// ledger claims. A line that is not whole — an append that did not finish —
// ends the file there: nothing after it is read, and the caller cuts it away
// before more is written, so the journal is read again from where it stopped.
//
// `text` is the file's bytes decoded one per character, which makes a position
// in it a byte offset; each line is decoded properly before it is parsed.
export function parseLedger(text) {
  const events = [];
  let through = 0, whole = 0, at = 0;
  for (let newline; (newline = text.indexOf("\n", at)) >= 0; at = newline + 1) {
    const line = text.slice(at, newline);
    whole = newline + 1;
    if (!line) continue;
    let record;
    try { record = JSON.parse(Buffer.from(line, "latin1").toString("utf8")); }
    catch { whole = at; break; }
    if (!record || !Number.isSafeInteger(record.through)) { whole = at; break; }
    through = record.through;
    if (record.event && typeof record.event === 'object' && Number.isSafeInteger(record.event.seq)) events.push(record.event);
  }
  return { events: mergeBoundaryEvents([], events), through, whole };
}

function readLedgerFile(path) {
  if (!path) return { events: [], through: 0, whole: 0, size: 0 };
  let text;
  try { text = readFileSync(path, "latin1"); }
  catch (failure) { if (failure.code === "ENOENT") return { events: [], through: 0, whole: 0, size: 0 }; throw failure; }
  return { ...parseLedger(text), size: text.length };
}

// Appended in the manner of the journal's own active file. A ledger is derived
// from the journal, so a write that fails is an error to no one: the file is
// simply behind, the next read notices, and the journal is read from there.
export function appendRecords(path, records) {
  if (!path) return;
  let fd;
  try {
    fd = openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW || 0), 0o600);
    // A buffer, as the journal writes one: to writeSync a string with this
    // signature, the offset is taken as a position and each append lands at
    // the head of the file instead of its end.
    const data = Buffer.from(records.map(record => JSON.stringify(record) + "\n").join(""), "utf8");
    for (let offset = 0; offset < data.length;) offset += writeSync(fd, data, offset, data.length - offset);
  } catch { /* derived from the journal, which is written */ }
  finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } } }
}

/**
 * @param store the ACP store. The least it needs is `readEvents` with `tail`
 *   for the journal's last sequence and `scanEvents` for what is not yet
 *   known; with `onAppend` and `derivedPath` it also keeps a file beside each
 *   journal, which is what makes an open cost a file and not a journal.
 */
export function createTurnLedger({ store }) {
  const entries = new Map(), inflight = new Map();
  // The file is an optimisation. A store without the means to keep one still
  // answers — from memory, and by reading the journal for each Session opened
  // in this process. Nothing was written, so nothing is found behind.
  const keepsFile = typeof store.onAppend === 'function' && typeof store.derivedPath === 'function';
  const fileOf = id => keepsFile ? store.derivedPath(id, LEDGER_SUFFIX) : null;

  function remember(id, entry) {
    // Most recently used last, so the bound evicts the coldest Session.
    entries.delete(id);
    entries.set(id, entry);
    while (entries.size > LEDGER_LIMIT) entries.delete(entries.keys().next().value);
    return entry;
  }

  // The store's guest: called for every event, after it is on disk. Almost
  // none is a boundary, and those return before doing anything. One that is
  // goes to the file and to the ledger in memory, which is complete through
  // the end of its batch either way.
  function appended(id, events) {
    if (!Array.isArray(events) || !events.length) return;
    let through = 0;
    const boundaries = [];
    for (const event of events) {
      if (Number.isSafeInteger(event?.seq)) through = Math.max(through, event.seq);
      if (BOUNDARY_TYPES.has(event?.type)) boundaries.push(projectBoundary(event));
    }
    const entry = entries.get(id);
    if (entry) {
      // Complete through the end of the batch either way; the turns themselves
      // are rebuilt only when there is one to add — most events add none.
      entry.tailSeq = Math.max(entry.tailSeq, through);
      if (boundaries.length) entry.events = appendBoundaryEvents(entry.events, boundaries);
    }
    if (boundaries.length) appendRecords(fileOf(id), boundaries.map(event => ({ through, event })));
  }
  if (keepsFile) store.onAppend(appended);

  async function read(id) {
    // Read the end before scanning, never after: the scan then covers at least
    // this sequence whatever is appended meanwhile, so `tailSeq` stays a lower
    // bound on what the ledger holds.
    const tail = store.readEvents(id, { tail: true, limit: 1 });
    const lastSeq = Number.isSafeInteger(tail?.lastSeq) ? tail.lastSeq : 0;
    const cached = entries.get(id);
    const kept = cached || readLedgerFile(fileOf(id));
    if (!cached && kept.whole < kept.size) {
      // Cut a torn line away now, while nothing can be written after it: the
      // read below then covers everything the journal holds past it.
      try { truncateSync(fileOf(id), kept.whole); } catch { /* derived */ }
    }
    const from = cached ? cached.tailSeq : kept.through;
    if (from >= lastSeq) return remember(id, { tailSeq: lastSeq, events: kept.events });
    const scanned = await store.scanEvents(id, { types: TURN_BOUNDARY_TYPES, sinceSeq: from });
    const boundaries = scanned.map(projectBoundary);
    const through = boundaries.reduce((seq, event) => Math.max(seq, event.seq), lastSeq);
    appendRecords(fileOf(id), boundaries.length ? boundaries.map(event => ({ through, event })) : [{ through }]);
    return remember(id, { tailSeq: lastSeq, events: appendBoundaryEvents(kept.events, boundaries) });
  }

  /** The journal's turn boundaries through its last sequence at the time of
   *  the call. Concurrent callers for one Session share a single read. */
  function boundaries(id) {
    const key = String(id);
    const running = inflight.get(key);
    if (running) return running;
    const pending = read(key).finally(() => inflight.delete(key));
    inflight.set(key, pending);
    return pending;
  }

  // Journals written before a ledger existed are read here rather than on
  // their first open: in the background, and one unreadable journal does not
  // stop the rest. A ledger already complete costs a tail read and nothing.
  // Stopping lets the current read finish and opens no further journal;
  // `done` settles when the pass has ended, either way.
  function prewarm(ids) {
    let stopped = false;
    const run = (async () => {
      for (const id of ids || []) {
        if (stopped) return;
        try { await boundaries(id); } catch { /* one journal is not the others */ }
        await new Promise(resolve => setImmediate(resolve));
      }
    })();
    const stop = () => { stopped = true; };
    stop.done = run;
    return stop;
  }

  return { boundaries, prewarm };
}
