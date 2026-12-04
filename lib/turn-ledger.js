/** The turn boundaries of a whole ACP journal, kept per Session.
 *
 * The composer dock counts turns and sums token detail over the turns it is
 * given. The browser holds only the newest page of a long Session — 6 of 41
 * turns in the journal this was found on — so its count was a count of what
 * had been loaded, and moved as the reader scrolled up.
 *
 * This reads the journal once, keeps the few events that settle a turn, and
 * afterwards reads only what was appended. The journal is the record; nothing
 * here is derived from it that the client does not derive again itself.
 */
import { error } from './ssh.js';
import { TURN_BOUNDARY_TYPES } from './protocol.js';

// What the client's reducer reads to settle a turn and to read its token
// detail. Nothing of the content travels: no prompt, no reply, no compaction
// summary or native payload. Nor does the generation: the reducer resets its
// whole view when one changes, which is right for a live replay and wrong for
// a whole-Session count — a Session that reconnected would lose every turn
// from before the drop. A turn id already embeds its generation, so turns
// from different ones never share a key.
const BOUNDARY_FIELDS = Object.freeze(['type', 'seq', 'ts', 'sessionId', 'turnId', 'parentToolCallId',
  'requestId', 'inherited', 'submitted', 'stopReason', 'busy', 'pendingTurns', 'status', 'compactionId', 'response']);

// Sessions held in memory at once. A ledger is small (about a hundred events
// for forty turns) and is rebuilt from the journal in well under a second, so
// the bound is about not keeping every Session ever opened, not about bytes.
const LEDGER_LIMIT = 32;

export function projectBoundary(event) {
  const projected = {};
  for (const field of BOUNDARY_FIELDS) if (event[field] !== undefined) projected[field] = event[field];
  return projected;
}

// One event per sequence, in sequence order. A later read overlaps the block
// that was the end of the journal the time before, so the same boundary can
// arrive twice; the later reading is the one taken.
export function mergeBoundaryEvents(previous, scanned) {
  const bySeq = new Map();
  for (const event of [...(previous || []), ...(scanned || [])]) if (Number.isSafeInteger(event?.seq)) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

export function validateTurnBoundaryArgs(args) {
  if (!args || typeof args !== 'object') throw error('invalid_turn_boundary_request', 'Turn boundary request arguments are required');
  if (typeof args.id !== 'string' || !args.id || args.id.length > 128) throw error('invalid_turn_boundary_request', 'An ACP Session id is required');
  if (typeof args.dshSessionId !== 'string' || !args.dshSessionId || args.dshSessionId.length > 128) throw error('invalid_turn_boundary_request', 'A DSH Session identity is required');
  return args;
}

/**
 * @param store the ACP store: `readEvents` with `tail` for the journal's last
 *   sequence, `scanEvents` for the boundaries.
 */
export function createTurnLedger({ store }) {
  const entries = new Map(), inflight = new Map();

  async function read(id) {
    // Read the end before scanning, never after: the scan then covers at least
    // this sequence whatever is appended meanwhile, so `tailSeq` stays a lower
    // bound on what the ledger holds.
    const tail = store.readEvents(id, { tail: true, limit: 1 });
    const lastSeq = Number.isSafeInteger(tail?.lastSeq) ? tail.lastSeq : 0;
    const cached = entries.get(id);
    if (cached && cached.tailSeq === lastSeq) return cached;
    const scanned = await store.scanEvents(id, { types: TURN_BOUNDARY_TYPES, sinceSeq: cached ? cached.tailSeq : 0 });
    const entry = { tailSeq: lastSeq, events: mergeBoundaryEvents(cached?.events, scanned.map(projectBoundary)) };
    // Most recently used last, so the bound evicts the coldest Session.
    entries.delete(id);
    entries.set(id, entry);
    while (entries.size > LEDGER_LIMIT) entries.delete(entries.keys().next().value);
    return entry;
  }

  return {
    /** The journal's turn boundaries through its last sequence at the time of
     *  the call. Concurrent callers for one Session share a single read. */
    boundaries(id) {
      const running = inflight.get(id);
      if (running) return running;
      const pending = read(id).finally(() => inflight.delete(id));
      inflight.set(id, pending);
      return pending;
    },
  };
}
