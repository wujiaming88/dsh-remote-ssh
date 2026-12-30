// Whole-Session turns for the composer dock and for the running line.
//
// The dock counts turns over `state.turns`, and the browser holds only the
// newest page of a long Session — 6 of 41 turns in the journal this was found
// on — so its figures were figures for what had been loaded, and moved as the
// reader scrolled up. The Host sends the journal's turn boundaries
// (`acpTurnBoundaries`); they are folded here with the reducer that settles
// live turns, so the whole-Session figure follows exactly the rules the loaded
// one does — a new turn retires the previous running turn of the same Session,
// a stop's status follows its stopReason, token detail is normalised the same
// way — rather than a second implementation of those rules on the Host.
//
// One thing is not carried: a turn's live context reading, which comes from
// `usage` events — 2,056 of them against 84 boundaries in the journal this was
// found on. The reducer stores it on the turn; no whole-Session figure reads it.
import { initialState, replay, reconcileRunningTurns } from './events.js';

// The generation is left out on purpose. The reducer resets its whole view when
// one changes — right for a live replay, wrong for a whole-Session count: a
// Session that reconnected would lose every turn from before the drop, and
// the devbox drops many times a day. Sequences stay monotonic across a
// generation change and a turn id embeds its own, so one continuous fold is
// the true history. (The Host does not send the field; this holds whatever
// the caller has.)
export function foldTurnBoundaries(events, config) {
  const continuous = (Array.isArray(events) ? events : []).map(({ generation, ...event }) => event);
  const state = replay(continuous, {}, { ...initialState(), config: config || {} });
  return { turns: state.turns, compactions: state.compactions };
}

// The ledger covers the journal through `throughSeq`. A live turn is the turn
// the ledger already knows unless it moved after that point: one that started
// or ended later is newer and wins. One that was running at the cut and has
// since been retired by a newer turn is taken from the live side too — the
// ledger cannot have seen the turn that retired it.
export function mergeLedgerTurns(ledgerTurns, liveTurns, throughSeq) {
  const cut = Number.isSafeInteger(throughSeq) ? throughSeq : 0;
  const merged = { ...(ledgerTurns || {}) };
  for (const [scope, turn] of Object.entries(liveTurns || {})) {
    const moved = [turn?.startSeq, turn?.endSeq].some(seq => Number.isSafeInteger(seq) && seq > cut);
    const retired = turn?.status === 'interrupted' && merged[scope]?.status === 'running';
    if (moved || retired) merged[scope] = turn;
  }
  return merged;
}

// What the two counting pills are given. Their figures are only true of a
// whole Session, so they are withheld until the whole is known: a count of the
// loaded page is not a smaller truth, it is a wrong one. A ledger counts only
// if it says how far it read — without that, every loaded turn would look like
// one from after the cut, and the page would be shown as the Session. The
// context meter is not given this: current context is a reading of now, not a sum.
export function dockState(state, ledger) {
  if (!state?.hasEarlier) return state;
  if (ledger?.status !== 'ready' || !(Number.isSafeInteger(ledger.lastSeq) && ledger.lastSeq > 0)) return { ...state, turns: {}, compactions: {} };
  const merged = mergeLedgerTurns(ledger.turns, state.turns, ledger.lastSeq);
  return { ...state,
    // A turn the journal left running is over once the owner says it is idle —
    // its stop was lost — exactly as the loaded window already treats it.
    turns: state.running === false ? reconcileRunningTurns(merged, false) : merged,
    compactions: { ...ledger.compactions, ...state.compactions } };
}

// Changes only when a turn starts or settles: a new boundary carries a larger
// sequence than any before it. Loading an older page adds smaller sequences
// and changes nothing, so scrolling does not refetch.
export function turnSignature(turns) {
  let latest = 0;
  for (const turn of Object.values(turns || {})) {
    for (const seq of [turn?.startSeq, turn?.endSeq]) if (Number.isSafeInteger(seq) && seq > latest) latest = seq;
  }
  return latest;
}

// What the transcript's per-turn metadata reads: the loaded turns, with the
// whole-Session ledger's token detail where the ledger has passed a turn's stop.
// A history page can begin in the middle of a long ACP v2 turn, so the
// `token_usage` calls loaded with it are not the whole turn's tokens; the
// ledger is. The turn keeps its loaded status, initiator and wording — only the
// token summary is replaced. A running turn keeps the live reducer's answer;
// turns the ledger has not reached are left as loaded.
export function transcriptTurns(state, ledger) {
  const turns = state?.turns || {};
  const lastSeq = ledger?.lastSeq;
  if (!state?.hasEarlier || ledger?.status !== 'ready' || !Number.isSafeInteger(lastSeq) || lastSeq <= 0) return turns;
  let changed = false;
  const next = { ...turns };
  for (const [scope, turn] of Object.entries(turns)) {
    const record = ledger.turns?.[scope];
    if (!record?.tokens || turn?.status === 'running' || !Number.isSafeInteger(record.endSeq) || record.endSeq > lastSeq) continue;
    // A load that saw this turn end after the ledger's cut has a newer fact; keep it.
    if (Number.isSafeInteger(turn?.endSeq) && turn.endSeq > lastSeq) continue;
    if (turn.tokens === record.tokens) continue;
    next[scope] = { ...turn, tokens: record.tokens };
    changed = true;
  }
  return changed ? next : turns;
}

// What the running line is given. The browser holds one page of a long Session,
// and a turn that began before that page has no start the page knows: the line
// said the app's sentence with no time and no kind for the rest of such a turn
// — an hour and a half, 133,541 records, on the journal this was found on. With
// the ledger at hand the line is given the turns the dock counts, merged the
// same way. Without it — not asked for, not yet answered, unreadable — the line
// keeps the turns the page itself knows: an empty list is never put in their
// place, and no time is shown that the Host did not report.
export function tailState(state, ledger) {
  if (!state?.hasEarlier || ledger?.status !== 'ready' || !(Number.isSafeInteger(ledger.lastSeq) && ledger.lastSeq > 0)) return state;
  // A turn the record left running is over once the owner says it is idle —
  // its stop was lost — as the loaded window already treats its own. Not while
  // the page itself still shows a turn as open: then the Session stopped
  // without a stop — a failure, an idle report — and an open turn keeps the
  // row's slot until its summary takes it (running-tail-model.js), as it does
  // without a record.
  const open = Object.values(state.turns || {}).some(turn => turn?.status === 'running');
  const recorded = state.running === false && !open ? reconcileRunningTurns(ledger.turns, false) : ledger.turns;
  return { ...state, turns: mergeLedgerTurns(recorded, state.turns, ledger.lastSeq) };
}
