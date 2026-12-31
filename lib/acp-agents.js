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
 * asks before a change while it is starting and in its default mode; once its
 * Workspace Edit mode is selected it asks only outside the workspace, and only
 * its Full Access mode stops asking altogether (measured on the real host,
 * notes/remote-architecture-impl/06-agent-matrix-evidence.md).
 *
 * Three more facts an agent may declare:
 *  - `modeScope: "edits"`: its modes govern file edits only. Terminal commands
 *    and code execution run without asking in every one of them.
 *  - `keepAdvertisedModes: true`: it reports its modes twice, in `modes` and
 *    as a mode-category config option whose values are other ids for the same
 *    modes. Only the ids in `modes` are the ones `session/set_mode` takes, so a
 *    configuration update never replaces them.
 *  - `startTimeoutMs`: how long a start may take, in place of the default.
 */

const claude = { id: "claude", label: "Claude Code", cmd: "claude",
  adapterPackage: "@agentclientprotocol/claude-agent-acp", envVar: "CLAUDE_CODE_EXECUTABLE",
  permissions: ["plan", "acceptEdits", "bypass"], defaultPermission: "acceptEdits", nativeSteering: true,
  acpVersion: 2, modeConfigId: "mode", reasoningConfigId: "effort",
  permissionModes: { plan: "plan", acceptEdits: "acceptEdits", bypass: "bypassPermissions" } };
const codex = { id: "codex", label: "Codex", cmd: "codex",
  adapterPackage: "@agentclientprotocol/codex-acp", envVar: "CODEX_PATH",
  permissions: ["plan", "acceptEdits", "bypass"], defaultPermission: "acceptEdits",
  acpVersion: 2, modeConfigId: "mode", reasoningConfigId: "reasoning_effort",
  permissionModes: { plan: "read-only", acceptEdits: "workspace-write", bypass: "agent-full-access" } };
const pi = { id: "pi", label: "Pi", cmd: "pi",
  adapterPackage: "@wujiaming88/pi-agent-acp", envVar: "PI_ACP_PI_BIN", adapterEntry: "src/index.js",
  permissions: ["default"], defaultPermission: "default", nativeSteering: true, ownPolicy: "always", acpVersion: 2,
  reasoningConfigId: "thought_level" };
// TRAE CLI reports four modes of its own: Workspace Edit (asks before each
// change), Plan, Auto (a reviewer answers the requests) and Full Access. Only
// the ones with a counterpart here are offered; the others stay reachable
// through the mode control, which lists what the agent reports.
const traecli = { id: "traecli", label: "TRAE", cmd: "traecli",
  server: { args: ["acp", "serve"], searchPaths: [".local/bin"] },
  permissions: ["default", "plan", "bypass"], defaultPermission: "default", nativeSteering: true, ownPolicy: "default",
  v1Capabilities: { additionalDirectories: true, systemPrompt: true, mcpHttp: true, list: true, resume: true },
  // TRAE numbers its message and thought ids per turn (msg_0, rs_0). After a resume a new turn
  // can reuse an id the Host journal already holds, so those ids cannot identify replayed history.
  messageIdsPerTurn: true };

// Hermes reports three modes, each offered under its counterpart here. They
// differ in what they ask before a file is edited and in nothing else: measured
// on the host, terminal commands and code execution ran without a question in
// all three. A first `session/new` starts a service of Hermes' own on the host
// and takes 13 to 22 s; where Hermes has not run before it can take minutes.
const hermes = { id: "hermes", label: "Hermes", cmd: "hermes",
  server: { args: ["acp"], searchPaths: [".local/bin"] },
  permissions: ["default", "acceptEdits", "bypass"], defaultPermission: "default", nativeSteering: false,
  modeScope: "edits", keepAdvertisedModes: true, startTimeoutMs: 600000,
  v1Capabilities: { list: true, resume: true } };

export const ACP_AGENTS = Object.freeze({ claude: Object.freeze(claude), codex: Object.freeze(codex), pi: Object.freeze(pi), traecli: Object.freeze(traecli), hermes: Object.freeze(hermes) });
export const ACP_AGENT_IDS = Object.freeze(Object.keys(ACP_AGENTS));
/** Host Runtime runs only the two ACP v2 adapters that bridge MCP over ACP. */
export const HOST_RUNTIME_AGENT_IDS = Object.freeze(['claude', 'codex']);

export function isAcpAgent(agent) { return typeof agent === "string" && Object.hasOwn(ACP_AGENTS, agent); }
/** The permissions an agent can honour; unknown agents honour none. */
export function agentPermissions(agent) { const def = ACP_AGENTS[agent]; return def ? def.permissions : []; }
