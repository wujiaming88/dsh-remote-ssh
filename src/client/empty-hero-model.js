// What the block of a conversation without a message yet states, worked out here from what was settled when the
// conversation was started and from what its Agent reports — and from nothing else. Each part is null when nothing
// settled it, and the block draws nothing for it then: no placeholder, no guess.

import { ACP_AGENTS, agentPermissions } from '../../lib/acp-agents.js';
import { agentMark } from './agent-icon.js';
import { permissionMessageKey } from './session-setup-model.js';

/**
 * The facts of a conversation that are known before its first message: the Agent it runs, the directory it works
 * in, and the permission it runs with.
 * - The Agent is the one its Session record names (the catalog's label and mark); a record that names none, or
 *   one the catalog does not know, gives no Agent.
 * - The directory is the remote path of the Session's workspace, as the start form showed it.
 * - The permission is the mode the Agent says it is in, by the name the Agent gave that mode — the same words the
 *   composer's mode seat shows, so the two cannot disagree, and current whenever the Agent changes mode. An Agent
 *   that reports no mode keeps a policy of its own: that is named as the start form named the permission chosen
 *   for it (`permissionMessageKey`), from what the Host says is in effect, or from what was chosen when nothing
 *   has been said yet. A permission the catalog does not list for that Agent gives no words.
 * @param backend  the Session as the app's router hands it to the page
 * @param state    what the Host and the Agent reported, as the conversation shows it
 * @param t        the words
 * @returns `{ agent, agentLabel, mark, remotePath, permissionLabel }`, each null when it is not known
 */
export function heroFacts({ backend, state } = {}, t) {
  const type = backend?.backend?.type;
  const agent = typeof type === 'string' && Object.hasOwn(ACP_AGENTS, type) ? type : null;
  const modes = state?.config?.modes;
  const current = Array.isArray(modes?.availableModes) ? modes.availableModes.find(mode => mode?.id === modes.currentModeId) : null;
  const chosen = state?.binding?.permission ?? backend?.backend?.permission;
  const permissionLabel = current ? (current.name || current.id || null)
    : agent && agentPermissions(agent).includes(chosen) ? t(permissionMessageKey(agent, chosen)) : null;
  return {
    agent,
    agentLabel: agent ? ACP_AGENTS[agent].label : null,
    mark: agent ? agentMark(agent) : '',
    remotePath: backend?.workspace?.remotePath || backend?.canonicalRemotePath || null,
    permissionLabel,
  };
}
