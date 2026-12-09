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

/** How long to wait before the Host is asked again, each time it has not answered: about a minute in all. */
export const ASK_AGAIN_AFTER_MS = [500, 1000, 2000, 4000, 8000, 15000, 30000];

/**
 * A failure that is no answer: the request did not reach the Host, or the app
 * would not let it through, or answered for the Host that it is not there — as
 * while the plugin is being loaded again. What the Host itself answered stands,
 * with one exception: that the DSH Session is not there, which is also what it
 * says while the app has not loaded that Session again yet.
 */
export const isNoAnswer = code => code === 'network_error' || code === 'unauthenticated' || /^http_/.test(String(code || ''));
/** How many times the Host is asked again about a DSH Session it says is not there: a few, and not for long. */
export const NOT_FOUND_ASKS = 3;

/**
 * The Session the plugin's view is about: the app's current one — unless the
 * app is showing another one through this view still.
 *
 * `uiSession` keeps naming a Session only while a main view retains it, and
 * otherwise names the first Session any main view retains. A remote
 * conversation stops being retained a few seconds after it is opened while
 * another Session is active (measured: 6 s, with another Session running),
 * and the app's current Session then names that other one — while the remote
 * conversation stays on screen. Following the app's current Session there
 * would take the plugin's view off a conversation that is still being looked
 * at, and leave it to the app's native view, without the Agent's replies.
 * @param currentKey what the app names as current
 * @param shown      the Sessions the app is showing through the plugin's view now
 */
export function displayedSession(currentKey, shown) {
  const key = String(currentKey || '');
  return !shown?.size || shown.has(key) ? key : [...shown][0];
}

export function createBackendRouter({ load, show, later = setTimeout, cancelTimer = clearTimeout, askAgainAfter = ASK_AGAIN_AFTER_MS, notFoundAsks = NOT_FOUND_ASKS }) {
  let state = { phase: 'native', sessionId: '', value: null, error: '' };
  let currentId = '', generation = 0, disposed = false, asking = null;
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
    cancelTimer(asking); asking = null;
    if (!sessionId) { publish({ phase: 'native', sessionId, value: null, error: '' }); return; }
    if (known && known !== retained) publish({ phase: phaseOf(known), ownsRemote: isSelection(known), sessionId, value: known, error: '' });
    else if (!known) publish({ phase: 'loading', sessionId, value: null, ownsRemote: ownsPlaceholder, error: '' });
    let unanswered = 0;
    const ask = () => Promise.resolve().then(() => load(sessionId)).then(result => {
      if (disposed || generation !== request) return;
      if (!result?.ok || result.sessionId !== sessionId) throw Object.assign(new Error(formatError(result)), { code: result?.code });
      const remote = isRemote(result), selection = isSelection(result);
      if (facts.recorded === true && !remote) throw new Error('The recorded remote conversation is currently unavailable');
      if (remote || selection) remembered.set(sessionId, result);
      publish({ phase: selection ? 'selection' : remote ? 'remote' : 'native', ownsRemote: !!selection, sessionId, value: result, error: '' });
    }).catch(error => {
      if (disposed || generation !== request) return;
      // No answer is not an answer. The conversation that is open when the plugin is loaded again would otherwise be
      // left to the app's own view for good, whatever the Host would have said a moment later. Nothing changes on
      // screen while it is asked again: what is shown stays as it was.
      const limit = error.code === 'session_not_found' ? Math.min(notFoundAsks, askAgainAfter.length) : askAgainAfter.length;
      if ((isNoAnswer(error.code) || error.code === 'session_not_found') && unanswered < limit) { asking = later(ask, askAgainAfter[unanswered++]); return; }
      publish({ phase: 'error', sessionId, value: known, ownsRemote: !!known || ownsPlaceholder, error: error.message });
    });
    ask();
  }
  return {
    getSnapshot: () => state,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    select,
    refresh: () => select(currentId, true),
    dispose: () => { disposed = true; generation++; cancelTimer(asking); asking = null; listeners.clear(); show(false); },
  };
}
