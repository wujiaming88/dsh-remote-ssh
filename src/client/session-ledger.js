// The Host's record of a whole Session's turns, asked for by a conversation page.
import React from 'react';
import { api } from './shared.js';
import { foldTurnBoundaries, turnSignature } from './session-ledger-model.js';

// Whole-Session turns for a conversation whose loaded window is shorter than
// the Session (session-ledger-model.js). Asked for only while the window is
// short, and again whenever a turn starts or settles. An answer for a binding
// no longer on screen is dropped; a failed one leaves the figures out rather
// than partly right; an answer to a request that is no longer current — the
// page asked again, or is gone — is dropped too. `state` is the page's, and
// may be nothing yet.
export function useTurnLedger(state, dshSessionId) {
  const [ledger, setLedger] = React.useState(null);
  const bindingId = state?.binding?.id, boundarySeq = turnSignature(state?.turns);
  React.useEffect(() => {
    if (!bindingId || !state?.hasEarlier) return;
    let current = true;
    // The page's own `api()` never rejects: a call that fails is answered `{ ok: false }` (api.js).
    api('acpTurnBoundaries', { id: bindingId, dshSessionId }).then(result => {
      if (!current) return;
      setLedger(result?.ok && Array.isArray(result.boundaries)
        ? { bindingId, status: 'ready', lastSeq: result.lastSeq, ...foldTurnBoundaries(result.boundaries, state.config) }
        : { bindingId, status: 'failed' });
    });
    return () => { current = false; };
  }, [bindingId, dshSessionId, state?.hasEarlier, boundarySeq]);
  // A ledger kept from another binding is not used.
  return ledger?.bindingId === bindingId ? ledger : null;
}
