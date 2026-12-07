import { formatError } from './api.js';
import { ACP_AGENT_IDS } from '../../lib/acp-agents.js';

export function knownRemoteBlank(session, workspaces) {
  if (session?.blank !== true || typeof session.cwd !== 'string' || !Array.isArray(workspaces)) return false;
  const path = session.cwd.replaceAll('\\', '/').replace(/\/$/, '');
  return workspaces.some(workspace => {
    if (typeof workspace?.mirrorPath !== 'string') return false;
    const root = workspace.mirrorPath.replaceAll('\\', '/').replace(/\/$/, '');
    return root.length > 1 && (path === root || path.startsWith(root + '/'));
  });
}

// Metadata evidence may show a remote loading/error placeholder, never start an
// Agent. Only the Host's answer authorizes the active conversation.
const agents = ACP_AGENT_IDS;
const isRemote = result => result.remote === true && result.workspace && agents.includes(result.backend?.type);
const isSelection = result => result.remote === true && result.workspace && result.selectionRequired === true && result.backend === null;
const phaseOf = result => isSelection(result) ? 'selection' : isRemote(result) ? 'remote' : 'native';
export function createBackendRouter({ load, show }) {
  let state = { phase: 'native', sessionId: '', value: null, error: '' };
  let currentId = '', generation = 0, disposed = false;
  let lastEvidence = {};
  // The Host's last answer for each remote Session opened here. Opening that
  // Session again shows it at once, instead of a full-page loader for a round
  // trip whose answer is already known — and the Host is asked again all the
  // same, because what it answers now is what stands.
  const remembered = new Map();
  const listeners = new Set();
  const publish = next => {
    state = next;
    show(next.phase === 'remote' || next.ownsRemote === true);
    for (const listener of listeners) listener();
  };
  function select(id, force = false, evidence) {
    const sessionId = String(id || '');
    if (disposed || (!force && sessionId === currentId)) return;
    if (sessionId !== currentId) lastEvidence = {};
    if (evidence !== undefined) lastEvidence = evidence;
    const facts = { ...lastEvidence };
    const ownsPlaceholder = facts.recorded === true || facts.blankWorkspace === true;
    const retained = state.sessionId === sessionId && (state.phase === 'remote' || state.ownsRemote) ? state.value : null;
    const known = retained || remembered.get(sessionId) || null;
    currentId = sessionId;
    const request = ++generation;
    if (!sessionId) { publish({ phase: 'native', sessionId, value: null, error: '' }); return; }
    if (known && known !== retained) publish({ phase: phaseOf(known), ownsRemote: isSelection(known), sessionId, value: known, error: '' });
    else if (!known) publish({ phase: 'loading', sessionId, value: null, ownsRemote: ownsPlaceholder, error: '' });
    Promise.resolve().then(() => load(sessionId)).then(result => {
      if (disposed || generation !== request) return;
      if (!result?.ok || result.sessionId !== sessionId) throw new Error(formatError(result));
      const remote = isRemote(result), selection = isSelection(result);
      if (facts.recorded === true && !remote) throw new Error('The recorded remote conversation is currently unavailable');
      if (remote || selection) remembered.set(sessionId, result);
      publish({ phase: selection ? 'selection' : remote ? 'remote' : 'native', ownsRemote: !!selection, sessionId, value: result, error: '' });
    }).catch(error => {
      if (!disposed && generation === request) publish({ phase: 'error', sessionId, value: known, ownsRemote: !!known || ownsPlaceholder, error: error.message });
    });
  }
  return {
    getSnapshot: () => state,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    select,
    refresh: () => select(currentId, true),
    dispose: () => { disposed = true; generation++; listeners.clear(); show(false); },
  };
}
