/**
 * The agents a remote workspace can run. This table is the only place an agent
 * is added; the Host and the reader both derive their lists from it, so none of
 * them can name an agent the others do not know.
 *
 * It has no imports on purpose: the reader's bundle ships it next to the Host.
 *
 * How an agent is started on the remote host is one of two kinds:
 *  - `adapterPackage`: a Node package, installed into the private remote
 *    runtime directory, that speaks ACP on behalf of the CLI named by `cmd`.
 *  - `server`: the agent's own executable speaks ACP. `args` start it and
 *    `searchPaths` are home-relative directories tried when `cmd` is not on
 *    the remote PATH. Nothing is installed for it.
 *
 * `permissions` are the permissions this agent can honour, in this plugin's
 * vocabulary, and `defaultPermission` is the one a new session starts with. A
 * permission the agent has no real equivalent for is left out rather than
 * approximated with a mode that behaves differently.
 *
 * `ownPolicy` names where the agent's own approval policy stays in charge, so
 * no mode is ever set on its behalf: `always`, or only for its `default`
 * permission. Setting a mode can itself change what an agent asks: TRAE CLI
 * asks before a change until a client selects one of its modes, and then stops
 * asking, even outside the workspace.
 */

const claude = { id: "claude", label: "Claude Code", cmd: "claude",
  adapterPackage: "@agentclientprotocol/claude-agent-acp", envVar: "CLAUDE_CODE_EXECUTABLE",
  permissions: ["plan", "acceptEdits", "bypass"], defaultPermission: "acceptEdits", nativeSteering: true };
const codex = { id: "codex", label: "Codex", cmd: "codex",
  adapterPackage: "@agentclientprotocol/codex-acp", envVar: "CODEX_PATH",
  permissions: ["plan", "acceptEdits", "bypass"], defaultPermission: "acceptEdits" };
const pi = { id: "pi", label: "Pi", cmd: "pi",
  adapterPackage: "@wujiaming88/pi-agent-acp", envVar: "PI_ACP_PI_BIN", adapterEntry: "src/index.js",
  permissions: ["default"], defaultPermission: "default", nativeSteering: true, ownPolicy: "always" };
// TRAE CLI reports four modes of its own: Workspace Edit (asks before each
// change), Plan, Auto (a reviewer answers the requests) and Full Access. Only
// the ones with a counterpart here are offered; the others stay reachable
// through the mode control, which lists what the agent reports.
const traecli = { id: "traecli", label: "TRAE CLI", cmd: "traecli",
  server: { args: ["acp", "serve"], searchPaths: [".local/bin"] },
  permissions: ["default", "plan", "bypass"], defaultPermission: "default", nativeSteering: true, ownPolicy: "default" };

export const ACP_AGENTS = Object.freeze({ claude: Object.freeze(claude), codex: Object.freeze(codex), pi: Object.freeze(pi), traecli: Object.freeze(traecli) });
export const ACP_AGENT_IDS = Object.freeze(Object.keys(ACP_AGENTS));

export function isAcpAgent(agent) { return typeof agent === "string" && Object.hasOwn(ACP_AGENTS, agent); }
/** The permissions an agent can honour; unknown agents honour none. */
export function agentPermissions(agent) { const def = ACP_AGENTS[agent]; return def ? def.permissions : []; }
