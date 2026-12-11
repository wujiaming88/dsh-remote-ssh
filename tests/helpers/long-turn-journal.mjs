// A journal in the shape of the owner's (tests/fixtures/long-turn-journal.json): three short turns, then one turn
// the person began that wrote far more records than the newest page of history holds, cut at the command that was
// running when the owner saw the running line without a time. The fixture keeps the order of the kinds of the
// records, how many of each kind followed one another, and when each run began; this file gives every record
// stand-in content — no text, title, path or id of the owner's is here or there.
import { readFileSync } from 'node:fs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/long-turn-journal.json', import.meta.url), 'utf8'));

// How long the turn had run at its last record.
export const LONG_TURN_SPAN_MS = fixture.spanMs;

// The page of history the Host hands a page opened on the journal's end (acp-store.js `_readTailEvents`): records
// from the tail back to and including the `minTurns`-th `turn_start` counted from the tail, or `limit` records,
// whichever comes first.
export function tailPage(events, { limit = 2000, minTurns = 3 } = {}) {
  const found = [];
  let turns = 0;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.type === 'turn_start') turns++;
    found.push(event);
    if (found.length >= limit || turns >= minTurns) break;
  }
  return found.reverse();
}

const TOOL_NAMES = { execute: 'Bash', read: 'Read', edit: 'Edit', search: 'Grep', fetch: 'WebFetch' };

// The records of one run of the fixture. `at` is the run's first record; a run of several records spreads them
// evenly over the time the real run took.
function expand([kind, count, offset, duration, ...extra], base, ids) {
  const out = [];
  for (let index = 0; index < count; index++) {
    const event = { ...base, ts: base.startedAt + offset + Math.floor(duration * index / count) };
    const piece = index > 0;
    switch (kind) {
      case 'turn_start': Object.assign(event, { type: 'turn_start', requestId: ids.request, submitted: true }); break;
      case 'usage': Object.assign(event, { type: 'usage', used: 1000, size: 100000 }); break;
      case 'thought': Object.assign(event, { type: 'thought', text: 'thinking ', messageId: `thought-${ids.run}`, append: piece }); break;
      case 'text': Object.assign(event, { type: 'text', text: 'a piece of the reply ', messageId: `reply-${ids.run}`, append: piece }); break;
      case 'tool_call': {
        const toolKind = extra[0] || undefined;
        Object.assign(event, { type: 'tool_call', toolCallId: ids.calls.at(-1), name: TOOL_NAMES[toolKind] || 'Tool', kind: toolKind,
          status: 'pending', title: toolKind === 'execute' ? 'A command' : 'A tool' });
        break;
      }
      case 'tool_call_update':
        // Which call it reports on: calls can run side by side, so the run says how many calls back its own began.
        Object.assign(event, { type: 'tool_call_update', toolCallId: ids.calls[ids.calls.length - extra[1]],
          status: index === count - 1 ? extra[0] || undefined : undefined, output: index === count - 1 ? 'done' : undefined });
        break;
      case 'user_message': {
        // What the person sent while the turn ran: queued under a turn of its own, then injected into the running one.
        ids.queued++;
        Object.assign(event, { type: 'user_message', requestId: `queued-${ids.queued}`, text: 'A message sent while the turn ran',
          delivery: extra[0], steering: extra[0] === 'steered', queued: extra[0] === 'queued',
          turnId: extra[1] === 'in-turn' ? base.turnId : `${base.turnId}:queued-${ids.queued}` });
        break;
      }
      case 'queue_snapshot':
        Object.assign(event, { type: 'queue_snapshot', queuedMessages: extra[0] ? [{ requestId: `queued-${ids.queued}`, turnId: `${base.turnId}:queued-${ids.queued}`,
          text: 'A message sent while the turn ran', textTruncated: false, attachments: [], attachmentsTruncated: false }] : [] });
        break;
      case 'compaction': Object.assign(event, { type: 'compaction', compactionId: ids.compaction, status: extra[0], error: '' }); break;
      default: throw new Error('A run of a kind this file does not know: ' + kind);
    }
    delete event.startedAt;
    out.push(event);
  }
  return out;
}

/**
 * The whole journal: three short turns that ended, the message that began the long turn, and the long turn's records
 * up to the command that was running. `sessionId`, `generation` and `startAt` are the test's to choose.
 */
export function longTurnJournal({ sessionId = fixture.sessionId, generation = fixture.generation, startAt = 1_800_000_000_000 } = {}) {
  const base = { eventVersion: 1, generation, sessionId, agent: 'claude' };
  const stamp = events => events.map((event, index) => ({ ...base, seq: index + 1, ...event }));
  const turnId = fixture.turnId, startedAt = startAt + 6000;
  const earlier = [];
  for (const turn of [1, 2, 3]) {
    const at = startAt + (turn - 1) * 2000;
    earlier.push(
      { type: 'turn_start', turnId: `turn-${turn}`, requestId: `request-${turn}`, submitted: true, ts: at },
      { type: 'user_message', requestId: `request-${turn}`, text: 'An earlier question', delivery: 'accepted', turnId: `turn-${turn}`, ts: at },
      { type: 'thought', text: 'Thinking about it', messageId: `thought-earlier-${turn}`, turnId: `turn-${turn}`, ts: at + 200 },
      { type: 'text', text: 'An earlier answer', messageId: `reply-earlier-${turn}`, turnId: `turn-${turn}`, ts: at + 900 },
      { type: 'stop', turnId: `turn-${turn}`, requestId: `request-${turn}`, stopReason: 'end_turn', busy: false, pendingTurns: 0, submitted: true, ts: at + 1500,
        response: { usage: { totalTokens: 1000, inputTokens: 500, cachedReadTokens: 400, cachedWriteTokens: 0, outputTokens: 100 } } });
  }
  const opening = [
    { type: 'user_message', requestId: 'request-long', text: 'A long task', delivery: 'accepted', turnId, ts: startedAt - 5 },
  ];
  const ids = { run: 0, calls: [], request: 'request-long', queued: 0, compaction: 0 }, records = [];
  for (const run of fixture.runs) {
    ids.run++;
    if (run[0] === 'tool_call') ids.calls.push(`call-${ids.run}`);
    if (run[0] === 'compaction' && run[4] === 'in_progress') ids.compaction = `compaction-${ids.run}`;
    records.push(...expand(run, { ...base, turnId, startedAt }, ids));
  }
  const events = stamp([...earlier, ...opening, ...records]);
  return { events, turnId, sessionId, startedAt, spanMs: events.at(-1).ts - startedAt,
    // The command that was running when the owner saw the line: the journal's last record.
    commandSeq: events.at(-1).seq,
    // The same instant without that record: the turn is writing its thought, and nothing runs.
    beforeCommandSeq: events.at(-2).seq,
    endedAt: events.at(-1).ts };
}
