/** Remote bootstrap, explicit preparation, and SDK 2.16.1 SSH stdio transport. */
import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { PassThrough, Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { client, ndJsonStream } from "@agentclientprotocol/sdk";
import { client as clientV2, methods as methodsV2, ndJsonStream as ndJsonStreamV2 } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { AcpError, ACP_AGENTS, ACP_CLIENT_CAPABILITIES, ACP_SSH_HOST_KEY_POLICY, PROTOCOL_VERSION, DEFAULT_CLOSE_TIMEOUT_MS, asObject, normalizeAgent, deferred, withTimeout } from "./acp-core.js";
import { cancelledOutcome } from "./acp-requests.js";
import { normalizeV2Initialize, normalizeV2SessionResponse, normalizeV2Update, normalizeV2ConfigOptions, normalizeV2Commands, v2PermissionRequest, v2ConfigValue } from "./acp-v2.js";

function posixQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

/** Private remote prefix; installation happens only through explicit prepare. */
export const REMOTE_ACP_RUNTIME_DIR = "~/.local/share/dsh-remote-acp/v1";
export const REMOTE_ACP_PACKAGES = Object.freeze({
  "@agentclientprotocol/sdk": "2.16.1",
  "@agentclientprotocol/claude-agent-acp": "0.120.1",
  "@agentclientprotocol/codex-acp": "2.18.0",
  "@wujiaming88/pi-agent-acp": "0.6.0"
});
export const REMOTE_ACP_INSTALL_SPECS = Object.freeze({
  "@wujiaming88/pi-agent-acp": "github:wujiaming88/pi-agent-acp#v0.6.0"
});
const REMOTE_RUNTIME_MARKER = "[dsh-acp-runtime] ";

// The v2 client capabilities this Host declares on every connection. The
// standard session capabilities let the Agent predict follow-ups and report
// per-call token usage. `subagents` opts in to the ACP subagent-session RFD:
// Claude's v2 adapter announces its child sessions only to a client that
// declares it; Codex's v2 adapter selects the standard contract without
// negotiation and ignores the field, and Pi ignores capabilities it has no use
// for. `sessionIndex` is the AIR extension that enables the
// session-list subscription and the AIR metadata both pinned adapters use.
// `tokenUsage` is Codex's extension field; other Agents ignore unknown fields.
const V2_CLIENT_CAPABILITIES = Object.freeze({
  elicitation: { form: {} },
  subagents: {},
  session: { promptSuggestions: {}, tokenUsage: {} },
  _meta: { jetbrains: { air: { version: 1, capabilities: ["sessionIndex"] } } }
});

// Agent-to-client notifications this Host consumes outside `session/update`.
const CONTROL_NOTIFICATION_METHODS = Object.freeze([
  "auth/status_update",
  "_auth/status_update",
  "quota/status_update",
  "_session/list/changes"
]);

/**
 * The pinned Claude adapter defaults a steered message to `next` (the next
 * tool boundary) and reserves `later`/`now` for open requests and an internal
 * interrupt. The Host's own wire contract names the two choices `later` (wait
 * for the current tool) and `now` (preempt the running work). Expose those
 * choices through a small, exact, idempotent source patch: `later` maps to
 * `next` unless a permission/elicitation is open, and `now` maps to `now`.
 * Any mismatch leaves the adapter untouched and the Host falls back to
 * turn-boundary queueing.
 */
export function patchClaudeSteeringSource(source) {
  const MARKER = "/* dsh-steering-priorities */";
  const input = String(source || "");
  if (input.includes(MARKER)) return { source: input, patched: true };
  const priority = /userMessage\.priority\s*=\s*\n?\s*steeringPriority\(\(session\.openUserInputs\?\.size \?\? 0\) > 0,\s*options\.interrupt\);/g;
  const capability = /steering:\s*\{\s*\n?\s*supported:\s*true,\s*\n?\s*\}/g;
  const priorityMatches = [...input.matchAll(priority)], capabilityMatches = [...input.matchAll(capability)];
  if (priorityMatches.length !== 1 || capabilityMatches.length !== 1) throw Object.assign(new Error("Pinned Claude ACP adapter layout changed; steering priority patch was not applied"), { code: "steering_patch_unavailable" });
  let output = input.replace(priority, `userMessage.priority = params._meta?.steering?.priority === "now" ? "now" : params._meta?.steering?.priority === "later" ? ((session.openUserInputs?.size ?? 0) > 0 ? "later" : "next") : steeringPriority((session.openUserInputs?.size ?? 0) > 0, options.interrupt); ${MARKER}`);
  output = output.replace(capability, `steering: { supported: true, priorities: ["now", "later"] } ${MARKER}`);
  return { source: output, patched: true };
}

// Serialized into `node -e` on the remote host. No local module, filesystem,
// credentials or MCP process crosses this transport boundary.
function remoteBootstrap(patchClaudeSteeringSource) {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const { createRequire } = require("node:module");
  const { pathToFileURL } = require("node:url");
  const { spawn, spawnSync } = require("node:child_process");
  const marker = "[dsh-acp-runtime] ";
  const spec = JSON.parse(Buffer.from(process.argv[1], "base64").toString("utf8"));
  function fail(code, message) {
    const error = { type: "error", code, message, prepareRequired: code === "remote_prepare_required" };
    process.stderr.write(marker + JSON.stringify(error) + "\n");
    if (spec.action !== "start") process.stdout.write(JSON.stringify({ ok: false, error }) + "\n");
    process.exitCode = 2;
  }
  function expand(value) {
    return value === "~" ? os.homedir() : value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
  }
  function executable(value) {
    const expanded = expand(value);
    const candidates = expanded.includes("/") ? [expanded] : (process.env.PATH || "").split(path.delimiter).map(dir => path.join(dir, expanded));
    return candidates.find(file => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } });
  }
  (async () => {
    if (Number(process.versions.node.split(".")[0]) < 22) throw Object.assign(new Error("Remote ACP requires Node.js >=22; install/activate Node 22+ in the remote login shell, then retry"), { code: "remote_node_unsupported" });
    const root = expand(spec.runtimeDir);
    if (!path.isAbsolute(root)) throw Object.assign(new Error("remoteRuntimeDir must be absolute or ~/relative"), { code: "bad_remote_runtime_dir" });
    if (spec.action === "prepare") {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      // An agent that speaks ACP itself needs only this private directory.
      if (Object.keys(spec.packages).length) {
        const npm = executable("npm");
        if (!npm) throw Object.assign(new Error("Remote npm is missing; install npm for Node 22+ before preparing ACP"), { code: "remote_npm_missing" });
        const packages = Object.entries(spec.packages).map(([name, version]) => name + "@" + (spec.installSpecs?.[name] || version));
        // Optional native CLI packages are required. Lifecycle scripts remain
        // disabled; no shell interpolation or automatic global installation.
        const installation = spawnSync(npm, ["install", "--prefix", root, "--ignore-scripts", "--include=optional", "--no-audit", "--no-fund", "--save-exact", ...packages], { stdio: ["ignore", 2, 2], timeout: 300000, env: process.env });
        if (installation.error || installation.status !== 0) throw Object.assign(new Error("Remote npm installation failed: " + (installation.error?.message || installation.status)), { code: "remote_prepare_failed" });
      }
    }
    // `server`: the agent's own executable speaks ACP, so there is no adapter
    // package to check and the executable itself is what gets started.
    const server = spec.server && typeof spec.server.command === "string" && Array.isArray(spec.server.args) ? spec.server : null;
    const adapterDir = path.join(root, "node_modules", spec.adapterPackage || "");
    const adapterEntry = path.join(adapterDir, spec.adapterEntry || "dist/index.js");
    const versions = {};
    for (const name of server ? [] : ["@agentclientprotocol/sdk", spec.adapterPackage]) {
      let manifest;
      try { manifest = JSON.parse(fs.readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8")); }
      catch { throw Object.assign(new Error("Missing remote " + name + "; explicitly prepare the remote ACP runtime before starting"), { code: "remote_prepare_required" }); }
      versions[name] = manifest.version;
      if (manifest.version !== spec.packages[name]) throw Object.assign(new Error("Remote " + name + " must be " + spec.packages[name] + " (found " + manifest.version + "); explicitly prepare/update the remote ACP runtime"), { code: "remote_prepare_required" });
    }
    if (!server && !fs.existsSync(adapterEntry)) throw Object.assign(new Error("Remote adapter entry missing; prepare the remote ACP runtime"), { code: "remote_prepare_required" });
    let steeringPriorities = [];
    if (!server && spec.agent === "claude") {
      try {
        const file = path.join(adapterDir, "dist/v1/acp-agent.js");
        const before = fs.readFileSync(file, "utf8");
        const result = patchClaudeSteeringSource(before);
        if (result.source !== before) {
          const temporary = file + ".dsh-" + process.pid;
          fs.writeFileSync(temporary, result.source, { mode: fs.statSync(file).mode & 0o777 });
          fs.renameSync(temporary, file);
        }
        steeringPriorities = ["now", "later"];
      } catch (error) {
        process.stderr.write(marker + JSON.stringify({ type: "warning", code: "steering_patch_unavailable", message: String(error.message || error) }) + "\n");
      }
    }
    const cwd = fs.realpathSync(expand(spec.remotePath));
    if (!fs.statSync(cwd).isDirectory()) throw Object.assign(new Error("Remote workspace is not a directory"), { code: "remote_cwd_missing" });
    process.chdir(cwd);
    if (spec.hostMcp) {
      // The adapters bridge MCP-over-ACP servers through a loopback HTTP listener. A
      // remote shell may export a corporate HTTP proxy; keep loopback traffic direct.
      for (const name of ["NO_PROXY", "no_proxy"]) {
        const parts = new Set(String(process.env[name] || "").split(",").map(value => value.trim()).filter(Boolean));
        for (const host of ["127.0.0.1", "localhost", "::1"]) parts.add(host);
        process.env[name] = [...parts].join(",");
      }
    }
    // Agent executable overrides come only from this validated launch request.
    delete process.env.CLAUDE_CODE_EXECUTABLE;
    delete process.env.CODEX_PATH;
    delete process.env.PI_ACP_PI_BIN;
    let serverCommand = null;
    if (spec.agentPath) {
      const cli = executable(spec.agentPath);
      if (!cli) throw Object.assign(new Error("Remote agent executable not found: " + spec.agentPath), { code: "remote_agent_missing" });
      if (spec.envVar) process.env[spec.envVar] = cli;
      serverCommand = server ? cli : null;
    } else if (server) {
      // A non-interactive login shell does not always put a user's own bin
      // directory on PATH, so the agent's known locations are tried as well.
      serverCommand = executable(server.command) || (server.searchPaths || []).map(dir => path.join(os.homedir(), dir, server.command)).find(file => executable(file)) || null;
      if (!serverCommand) throw Object.assign(new Error("Remote " + server.command + " is not installed or not on the remote PATH; install it on the remote host or set its path"), { code: "remote_agent_missing" });
    } else if (spec.agent === "claude") {
      try {
        const helper = await import(pathToFileURL(path.join(adapterDir, "dist/claude-cli.js")).href);
        const cli = await helper.claudeCliPath();
        fs.accessSync(cli, fs.constants.X_OK);
      } catch (error) { throw Object.assign(new Error("Remote Claude native CLI missing; prepare with optional dependencies: " + error.message), { code: "remote_prepare_required" }); }
    } else if (spec.agent === "pi") {
      const cli = executable("pi");
      if (!cli) throw Object.assign(new Error("Remote Pi CLI is missing; install Pi 1.6.1+ on the remote host"), { code: "remote_prepare_required" });
      process.env.PI_ACP_PI_BIN = cli;
    } else {
      try { createRequire(adapterEntry).resolve("@openai/codex/bin/codex.js"); }
      catch { throw Object.assign(new Error("Remote Codex CLI dependency missing; prepare with optional dependencies"), { code: "remote_prepare_required" }); }
    }
    if (spec.agent === "codex") process.env.NO_BROWSER = "1";
    const ready = { type: "ready", runtimeTransport: "remote", cwd, runtimeDir: root, nodeVersion: process.versions.node, versions, agent: spec.agent, adapterEntry: server ? null : adapterEntry, steeringPriorities };
    if (spec.action !== "start") { process.stdout.write(JSON.stringify({ ok: true, ...ready }) + "\n"); return; }
    process.stderr.write(marker + JSON.stringify(ready) + "\n");
    if (spec.hostMcp) {
      // Host Runtime only: the Host is the sole ACP client. When the SSH channel
      // closes (Host exit, sleep or network loss), stop the adapter and its CLI
      // descendants so a later session/resume can acquire the same remote
      // conversation. Durable owners keep their process and never reach this.
      const watch = "host-runtime:" + process.pid + ":" + Date.now();
      process.env.DSH_HOST_RUNTIME_WATCH = watch;
      const children = new Map(), marked = new Set();
      const scan = () => {
        children.clear(); marked.clear();
        try {
          for (const name of fs.readdirSync("/proc")) {
            if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
            const pid = Number(name);
            try {
              const stat = fs.readFileSync("/proc/" + name + "/stat", "utf8");
              const fields = stat.slice(stat.lastIndexOf(") ") + 2).trim().split(/ +/);
              const parent = Number(fields[1]);
              if (Number.isSafeInteger(parent)) { if (!children.has(parent)) children.set(parent, []); children.get(parent).push(pid); }
            } catch {}
            try { if (fs.readFileSync("/proc/" + name + "/environ", "latin1").split("\0").includes("DSH_HOST_RUNTIME_WATCH=" + watch)) marked.add(pid); } catch {}
          }
        } catch {}
        const queue = [process.pid], seen = new Set(queue);
        for (let at = 0; at < queue.length; at++) for (const child of children.get(queue[at]) || []) if (!seen.has(child)) { seen.add(child); marked.add(child); queue.push(child); }
        return [...marked];
      };
      let stopping = false;
      const stop = () => {
        if (stopping) return; stopping = true;
        const signalAll = signal => { for (const pid of scan()) { try { process.kill(pid, signal); } catch {} } };
        setTimeout(() => { signalAll("SIGTERM"); setTimeout(() => { signalAll("SIGKILL"); process.exit(1); }, 700); }, 150);
      };
      process.stdin.on("end", stop); process.stdin.on("close", stop); process.on("SIGHUP", stop);
    }
    if (server) {
      // The server owns the protocol streams from here. This process only
      // follows it out, so a lost connection or a stop still ends the agent.
      await new Promise((resolve, reject) => {
        const child = spawn(serverCommand, server.args, { stdio: spec.hostMcp ? ["pipe", "inherit", "inherit"] : "inherit", env: process.env });
        if (spec.hostMcp) process.stdin.pipe(child.stdin);
        const stop = signal => { child.kill(signal); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); };
        for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => stop(signal));
        child.on("error", reject);
        child.on("exit", code => { process.exitCode = code == null ? 1 : code; resolve(); });
      });
      return;
    }
    process.argv = [process.execPath, adapterEntry];
    await import(pathToFileURL(adapterEntry).href);
  // Only this bootstrap's own refusals cross the wire by name; anything else
  // (an fs error code, for example) is reported as a failed preflight.
  })().catch(error => fail(error.code && (String(error.code).startsWith("remote_") || error.code === "bad_remote_runtime_dir") ? error.code : "remote_preflight_failed", String(error.message || error)));
}

/** Pure command construction. It never connects or installs anything. */
export function buildRemoteAcpLaunchSpec(opts = {}) {
  const profile = asObject(opts.profile) || {};
  const agent = normalizeAgent(opts.agent || "claude");
  const def = ACP_AGENTS[agent];
  if (!def) throw new AcpError("Unsupported ACP agent", "unsupported_agent");
  const auth = String(profile.authMethod || (profile.keyPath ? "key" : "kerberos"));
  if (auth === "password") throw new AcpError("Remote ACP requires SSH key or Kerberos authentication", "password_unsupported");
  if (!["key", "kerberos"].includes(auth)) throw new AcpError("Unsupported SSH authentication", "bad_profile");
  if (!profile.host || !profile.user || /[\r\n\0]/.test(String(profile.host) + String(profile.user)) || String(profile.host).startsWith("-")) throw new AcpError("Invalid SSH host/user", "bad_profile");
  const port = Number(profile.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AcpError("Invalid SSH port", "bad_profile");
  const action = opts.action || "start";
  if (!["start", "probe", "prepare"].includes(action)) throw new AcpError("Invalid remote runtime action", "bad_request");
  const remotePath = String(opts.remotePath || "~");
  const runtimeDir = String(opts.remoteRuntimeDir || REMOTE_ACP_RUNTIME_DIR);
  if (![remotePath, runtimeDir].every(value => (value.startsWith("/") || value === "~" || value.startsWith("~/")) && !/[\0\r\n]/.test(value))) throw new AcpError("Remote paths must be absolute or ~/relative", "bad_remote_path");
  const server = def.server ? { command: def.cmd, args: def.server.args, searchPaths: def.server.searchPaths || [] } : null;
  const payload = { action, agent, remotePath, runtimeDir, agentPath: String(opts.agentPath || ""), adapterPackage: def.adapterPackage, adapterEntry: def.adapterEntry || "dist/index.js", envVar: def.envVar, ...(opts.hostMcp === true ? { hostMcp: true } : {}), ...(server ? { server } : {}), packages: server ? {} : REMOTE_ACP_PACKAGES, installSpecs: REMOTE_ACP_INSTALL_SPECS };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64");
  const source = "const patchClaudeSteeringSource=(" + patchClaudeSteeringSource.toString() + ");(" + remoteBootstrap.toString() + ")(patchClaudeSteeringSource)";
  const missingNode = REMOTE_RUNTIME_MARKER + JSON.stringify({ type: "error", code: "remote_node_missing", message: "Remote Node.js is missing; activate Node.js >=22 in the remote login shell, then explicitly prepare ACP" });
  // fd3 preserves protocol stdout; bash startup chatter is redirected to stderr.
  const script = "command -v node >/dev/null 2>&1 || { printf '%s\\n' " + posixQuote(missingNode) + " >&2; exit 127; }; exec 1>&3 3>&-; exec node -e " + posixQuote(source) + " " + posixQuote(encoded);
  const remoteCommand = "exec /bin/bash -ic " + posixQuote(script) + " 3>&1 1>&2";
  const args = ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=" + ACP_SSH_HOST_KEY_POLICY, "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3"];
  if (profile.proxyJump) args.push("-J", String(profile.proxyJump));
  args.push("-p", String(port));
  if (auth === "kerberos") args.push("-o", "GSSAPIAuthentication=yes", "-o", "PreferredAuthentications=gssapi-with-mic");
  else if (profile.keyPath) args.push("-i", String(profile.keyPath));
  args.push("--", String(profile.user) + "@" + String(profile.host), remoteCommand);
  return { command: opts.sshPath || "ssh", args, remoteCommand, runtimeTransport: "remote", action, payload, bootstrapSource: source };
}

export function remoteAcpPreparationPlan(opts = {}) {
  const launch = buildRemoteAcpLaunchSpec({ ...opts, action: "prepare" });
  if (launch.payload.server) return { ...launch, requiresConfirmation: true, nodeRequirement: ">=22", installScripts: false, packages: [], description: "Create the private remote runtime directory. " + ACP_AGENTS[normalizeAgent(opts.agent || "claude")].label + " speaks ACP itself, so nothing is downloaded or installed. Its login stays on the remote host." };
  return { ...launch, requiresConfirmation: true, nodeRequirement: ">=22", installScripts: false, packages: Object.entries(REMOTE_ACP_PACKAGES).map(([name, version]) => name + "@" + (REMOTE_ACP_INSTALL_SPECS[name] || version)), description: "Install fixed ACP adapters in a private remote directory; npm network access is required. Agent credentials remain on the remote host." };
}

async function runRemoteAcpAction(opts, action) {
  if (opts.signal?.aborted) throw new AcpError("Remote ACP operation cancelled", "remote_cancelled");
  const launch = buildRemoteAcpLaunchSpec({ ...opts, action });
  if (opts.profile?.authMethod === "kerberos" && opts.beforeSsh) {
    try { await opts.beforeSsh(opts.profile, opts.signal); }
    catch (error) { if (opts.signal?.aborted || error.code === "ssh_cancelled") throw new AcpError("Remote ACP operation cancelled", "remote_cancelled"); }
  }
  if (opts.signal?.aborted) throw new AcpError("Remote ACP operation cancelled", "remote_cancelled");
  // This is a connection of its own to the host, outside the executor: it waits for one of the host's `connect` places
  // (lib/scheduler.js) like any other, and holds it until the host has answered with a byte or the connection has ended.
  let gate = null;
  if (opts.connectGate) {
    try { gate = await opts.connectGate(opts.profile, opts.signal); }
    catch (error) { throw new AcpError(opts.signal?.aborted ? "Remote ACP operation cancelled" : String(error.message || error), opts.signal?.aborted ? "remote_cancelled" : error.code || "remote_transport_error"); }
    if (opts.signal?.aborted) { gate?.release(); throw new AcpError("Remote ACP operation cancelled", "remote_cancelled"); }
  }
  const began = Date.now(); let answeredAfter = null;
  const answered = () => { answeredAfter ??= Date.now() - began; if (gate) { gate.release(); gate = null; } };
  const child = (opts.spawn || nodeSpawn)(launch.command, launch.args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", data => { answered(); stdout = (stdout + data).slice(-65536); });
  child.stderr.on("data", data => { answered(); stderr = (stderr + data).slice(-65536); });
  child.on("close", () => answered());
  // The whole process group goes first (ssh and anything it started here); a group that cannot be signalled must not
  // leave ssh alive, so the process itself is killed as well.
  function kill() {
    try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch {}
    try { child.kill("SIGKILL"); } catch {}
  }
  const cancelled = deferred();
  const onAbort = () => { kill(); cancelled.reject(new AcpError("Remote ACP operation cancelled", "remote_cancelled")); };
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  if (opts.signal?.aborted) onAbort();
  const operation = new Promise((resolve, reject) => {
    child.on("error", error => reject(new AcpError(String(error.message || error), "remote_transport_error")));
    child.on("close", code => {
      const results = stdout.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
      const result = results.at(-1);
      if (code === 0 && result?.ok === true) resolve(result);
      else {
        const detail = parseRemoteRuntimeMessage(stderr, "error") || result?.error;
        const error = new AcpError(detail?.message || "Remote ACP " + action + " failed (exit " + code + "): " + stderr.slice(-2000), detail?.code || "remote_transport_error");
        error.prepareRequired = !!detail?.prepareRequired;
        reject(error);
      }
    });
  });
  const limit = opts.timeoutMs || (action === "prepare" ? 330000 : 30000);
  try { return await withTimeout(Promise.race([operation, cancelled.promise]), limit, "Remote ACP " + action, kill); }
  catch (error) {
    // A timeout says what was waited for: a host that never answered, or one that answered and did not finish.
    if (error?.code === "timeout" && answeredAfter !== null) error.message += "（the host answered after " + answeredAfter + " ms, but did not finish）";
    else if (error?.code === "timeout") error.message += "（no byte from the host in that time）";
    throw error;
  } finally { gate?.release(); opts.signal?.removeEventListener("abort", onAbort); }
}

function parseRemoteRuntimeMessage(text, type) {
  for (const line of String(text).split(/\r?\n/).reverse()) {
    const offset = line.indexOf(REMOTE_RUNTIME_MARKER);
    if (offset < 0) continue;
    try { const value = JSON.parse(line.slice(offset + REMOTE_RUNTIME_MARKER.length)); if (value.type === type) return value; } catch {}
  }
  return null;
}

export function probeRemoteAcp(opts = {}) { return runRemoteAcpAction(opts, "probe"); }
export function prepareRemoteAcp(opts = {}, approval = {}) {
  if (approval.confirmed !== true) throw new AcpError("Remote installation requires explicit user confirmation", "confirmation_required");
  return runRemoteAcpAction(opts, "prepare");
}

/** Run one metadata/control request on a short-lived ACP v2 connection, without creating a session. */
export async function requestRemoteAcp(opts = {}, control = {}) {
  const agentId = normalizeAgent(opts.agent || "claude");
  const def = ACP_AGENTS[agentId];
  if (!def) throw new AcpError("Unsupported ACP agent", "unsupported_agent");
  if (def.acpVersion !== 2 && control.method !== "session/list" && control.method !== "capabilities") {
    throw new AcpError((def.label || agentId) + " uses ACP v1 and does not support " + String(control.method || "this request"), "acp_v2_required");
  }
  const launchSpec = buildRemoteAcpLaunchSpec({ ...opts, agent: agentId, action: "start" });
  const frames = control.method === "_session/read" ? [] : null;
  const controller = await connectAcp({ ...opts, agent: agentId, launchSpec, control, spawn: opts.spawn || nodeSpawn, env: { ...process.env, ...(opts.env || {}) },
    ...(frames ? { onUpdate: (_update, notification) => { if (notification && typeof notification === "object") frames.push(notification); } } : {}) });
  try {
    const ready = await controller.ready;
    // `_session/read` sends its frames as session/update notifications before
    // its response. Notification handlers run on their own turns, so let the
    // already-received frames drain before the control connection is closed.
    if (frames) await new Promise(resolve => setImmediate(resolve));
    return { ...(ready.control || {}), ...(frames ? { frames } : {}), capabilities: ready.capabilities, initialize: ready.initialize };
  }
  finally { try { await controller.close(); } catch {} }
}

/** Open one long-lived metadata/control ACP v2 connection without creating a session. */
export async function openRemoteAcpWatch(opts = {}, options = {}) {
  const agentId = normalizeAgent(opts.agent || "claude");
  const def = ACP_AGENTS[agentId];
  if (!def) throw new AcpError("Unsupported ACP agent", "unsupported_agent");
  if (def.acpVersion !== 2) throw new AcpError((def.label || agentId) + " uses ACP v1 and does not support live control updates", "acp_v2_required");
  const launchSpec = buildRemoteAcpLaunchSpec({ ...opts, agent: agentId, action: "start" });
  const controller = await connectAcp({ ...opts, agent: agentId, launchSpec, control: { watch: true },
    spawn: opts.spawn || nodeSpawn, env: { ...process.env, ...(opts.env || {}) },
    ...(options.capabilities ? { v2Capabilities: options.capabilities } : {}),
    ...(options.onNotification ? { onControlNotification: options.onNotification } : {}) });
  try {
    const ready = await controller.ready;
    return { controller, ready };
  } catch (error) {
    try { await controller.close(); } catch {}
    throw error;
  }
}

export function supportsSessionAction(capabilities, action) {
  const value = capabilities?.agentCapabilities?.sessionCapabilities?.[action];
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeCapabilities(init) {
  const i = asObject(init) || {};
  const meta = asObject(i._meta) || {};
  const steeringMeta = asObject(meta.steering) || {};
  const priorities = Array.isArray(steeringMeta.priorities)
    ? [...new Set(steeringMeta.priorities.filter(value => value === "now" || value === "later"))] : [];
  return {
    protocolVersion: i.protocolVersion == null ? null : i.protocolVersion,
    agentCapabilities: asObject(i.agentCapabilities) || {},
    promptCapabilities: asObject(i.agentCapabilities?.promptCapabilities) || {},
    authMethods: Array.isArray(i.authMethods) ? i.authMethods : [],
    steering: { supported: steeringMeta.supported === true, protocol: steeringMeta.supported === true ? (steeringMeta.protocol === "session/prompt" ? "session/prompt" : "_session/steering") : null,
      ...(priorities.length ? { priorities } : {}) },
    meta
  };
}

// Only for a detached adapter launched on this machine by the durable owner.
// A ChildProcess exit/close event or a successful kill is not a group-exit
// receipt. Require both reaping the direct child and ESRCH from the kernel.
// No claim is made about descendants that changed process group/session.
async function releaseManagedAdapterGroup(pid, hasExited) {
  if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 0) {
    throw new AcpError("No owned POSIX adapter process group to verify", "adapter_release_unavailable");
  }
  let groupGone = false;
  function signalGroup(signal) {
    // Never signal this numeric group ID again once it was observed absent.
    if (groupGone) return;
    try { process.kill(-pid, signal); }
    catch (error) {
      if (error.code !== "ESRCH") throw new AcpError("Could not verify or release the owned adapter process group (" + (error.code || "unknown") + ")", "adapter_release_unavailable");
      groupGone = true;
    }
  }
  async function waitForExit() {
    const deadline = performance.now() + 2000;
    for (;;) {
      signalGroup(0);
      if (groupGone && hasExited()) return true;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return false;
      await delay(Math.min(25, remaining));
    }
  }
  signalGroup("SIGTERM");
  if (await waitForExit()) return;
  signalGroup("SIGKILL");
  if (await waitForExit()) return;
  throw new AcpError("Timed out waiting for the owned adapter process group to exit", "adapter_release_timeout");
}

/**
 * 建立一条 ACP 连接。
 *
 * 返回 controller（在 adapter 启动后立即返回，连接生命周期在后台跑）：
 *   ready / prompt / steer / cancel / close / setConfig / setMode
 *
 * 可注入 `opts.connectImpl` 供纯单元测试替换（不启动子进程 / 不加载 SDK）。
 */
export async function connectAcp(opts) {
  if (opts.connectImpl) return await opts.connectImpl(opts);

  const sdk = opts.sdk || { client, ndJsonStream };
  const launch = opts.launchSpec;
  // The durable worker launches the adapter itself and its embedded launch has no payload; it names the Agent on the
  // connection instead. Without this the v2 lookup by Agent id missed and every durable owner negotiated ACP v1.
  const agentId = opts.agent || launch?.payload?.agent;
  const v2 = opts.protocol === 1 || opts.protocol === "v1" ? false
    : opts.protocol === 2 || opts.protocol === "v2" || ACP_AGENTS[agentId]?.acpVersion === 2;
  const sdkV2 = opts.sdkV2 || { client: clientV2, methods: methodsV2, ndJsonStream: ndJsonStreamV2 };
  if (opts.profile?.authMethod === "kerberos" && opts.beforeSsh) {
    try { await opts.beforeSsh(opts.profile, opts.signal); }
    catch (error) { if (opts.signal?.aborted || error.code === "ssh_cancelled") throw new AcpError("Remote ACP operation cancelled", "remote_cancelled"); }
  }
  if (opts.signal?.aborted) throw new AcpError("Remote ACP operation cancelled", "remote_cancelled");
  const transportReady = deferred();
  transportReady.promise.catch(() => {});
  let protocolCwd;
  const adapter = opts.spawn(launch.command, launch.args, {
    env: opts.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32"
  });

  const ready = deferred();
  const closeGate = deferred();
  const managedRelease = opts.managedAdapter === true ? deferred() : null;
  managedRelease?.promise.catch(() => {});
  let adapterExited = false;
  const turns = [];
  let pendingTurn = null;
  const announcedTools = new Set();
  const toolStreams = new Map();
  let initialSessionResponse = null;
  let active = null;
  let context = null;
  let closing = false;
  let initialized = null;
  let initializeFailed = false;
  let initializeError = null;
  let stderrTail = "";

  function killAdapter(signal) {
    // Reclaim the owned SSH process group; remote adapters handle stdio EOF.
    if (process.platform !== "win32" && Number.isInteger(adapter.pid) && adapter.pid > 0) {
      try { process.kill(-adapter.pid, signal); return; } catch (e) { if (e.code === "ESRCH") return; }
    }
    try { adapter.kill(signal); } catch {}
  }

  function failAll(err) {
    while (turns.length) {
      const t = turns.shift();
      if (!t.settled) {
        t.settled = true;
        t.reject(err);
      }
    }
    if (pendingTurn && !pendingTurn.settled) {
      const turn = pendingTurn;
      pendingTurn = null;
      turn.settled = true;
      turn.reject(err);
    }
  }

  adapter.stderr.setEncoding("utf8");
  adapter.stderr.on("data", function (chunk) {
    stderrTail = (stderrTail + String(chunk)).slice(-16384);
    const message = parseRemoteRuntimeMessage(stderrTail, "ready");
    if (message && typeof message.cwd === "string" && message.cwd.startsWith("/")) {
      protocolCwd = message.cwd;
      transportReady.resolve(message);
    }
    const failure = parseRemoteRuntimeMessage(stderrTail, "error");
    if (failure) {
      const error = new AcpError(failure.message, failure.code || "remote_preflight_failed");
      error.prepareRequired = !!failure.prepareRequired;
      transportReady.reject(error); ready.reject(error);
    }
    try { if (opts.onStderr) opts.onStderr(String(chunk)); } catch (e) {}
  });
  adapter.on("error", function (err) {
    const e = new AcpError("ACP adapter 启动失败: " + String(err && err.message ? err.message : err) + (stderrTail ? " | stderr: " + stderrTail.slice(-1200) : ""), "adapter_spawn");
    transportReady.reject(e);
    ready.reject(e);
    failAll(e);
    try { opts.onFatal && opts.onFatal(e); } catch (e2) {}
  });
  adapter.on("exit", function (code, signal) {
    adapterExited = true;
    if (closing) return;
    const e = new AcpError(
      "ACP adapter 退出（code=" + code + ", signal=" + signal + "）" + (stderrTail ? " | stderr: " + stderrTail.slice(-1600) : ""),
      "adapter_exit"
    );
    transportReady.reject(e);
    ready.reject(e);
    failAll(e);
    try { opts.onFatal && opts.onFatal(e); } catch (e2) {}
  });

  const clientFactory = v2 ? sdkV2.client : sdk.client;
  const permissionMethod = v2 ? sdkV2.methods.client.session.requestPermission : "session/request_permission";
  const elicitationMethod = v2 ? sdkV2.methods.client.elicitation.create : "elicitation/create";
  const updateMethod = v2 ? sdkV2.methods.client.session.update : "session/update";
  if (opts.hostMcp && !v2) throw new AcpError("MCP over ACP requires ACP v2", "acp_v2_required");
  const hostMcp = v2 && opts.hostMcp ? opts.hostMcp.createHostMcp(opts.hostMcp) : null;
  let app = clientFactory({ name: "dsh-remote-ssh" })
    .onRequest(permissionMethod, async function (ctx) {
      const { params, requestId } = ctx;
      if (!opts.onPermission) return cancelledOutcome();
      return await opts.onPermission(v2 ? v2PermissionRequest(params) : params, requestId, ctx.signal);
    })
    .onRequest(elicitationMethod, async function (ctx) {
      if (!opts.onElicitation) return { action: "decline" };
      return await opts.onElicitation(ctx.params, ctx.requestId, ctx.signal);
    });
  if (hostMcp) app = app.onRequest(sdkV2.methods.client.mcp.message, async function (ctx) {
    return await hostMcp.provider.handleRequest(ctx);
  });
  app = app
    .onRequest("*", async function (ctx) {
      const method = ctx && ctx.method ? ctx.method : "unknown";
      try { opts.onClientRequest && opts.onClientRequest(method, ctx && ctx.params); } catch (e) {}
      throw new AcpError("unsupported ACP client request: " + method, "unsupported_client_request");
    })
    .onNotification(updateMethod, function (ctx) {
      const notification = ctx.params;
      if (closing || !notification?.update) return;
      if (v2) {
        const update = notification.update;
        if (update.sessionUpdate === "state_update") {
          if (update.state === "idle" && pendingTurn && !pendingTurn.settled) {
            const turn = pendingTurn;
            pendingTurn = null;
            turn.settled = true;
            if (update.stopReason === "error") {
              turn.reject(new AcpError(update.error?.message || "Agent reported an error", "agent_error"));
            } else {
              turn.resolve({ stopReason: update.stopReason || "end_turn", response: { messageId: turn.messageId ?? null, stopReason: update.stopReason || "end_turn" } });
            }
          }
          const normalized = normalizeV2Update(update, { announcedTools, toolStreams });
          if (normalized) opts.onUpdate?.(normalized, notification);
          return;
        }
        const normalized = normalizeV2Update(update, { announcedTools, toolStreams });
        if (normalized) opts.onUpdate?.(normalized, notification);
        return;
      }
      opts.onUpdate?.(notification.update, notification);
    });
  if (v2 && opts.onControlNotification) {
    for (const method of CONTROL_NOTIFICATION_METHODS) {
      const handler = function (ctx) {
        if (closing) return;
        try { opts.onControlNotification(method, ctx.params); } catch (e) {}
      };
      // Extension methods need an explicit params parser; standard v2 methods
      // already have one in the SDK.
      if (method === "_auth/status_update" || method === "_session/list/changes") app.onNotification(method, params => params, handler);
      else app.onNotification(method, handler);
    }
  }

  // 可选协议日志（DSH_ACP_DEBUG=1）：排查 adapter 卡住/未知 client 请求时使用。
  const debug = !!(opts.debug || process.env.DSH_ACP_DEBUG === "1");
  const stdinTee = new PassThrough();
  const stdoutTee = new PassThrough();
  stdinTee.pipe(adapter.stdin);
  adapter.stdout.pipe(stdoutTee);
  if (debug) {
    stdinTee.on("data", function (chunk) {
      for (const line of String(chunk).split("\n")) if (line.trim()) process.stderr.write("[acp>>] " + line + "\n");
    });
    stdoutTee.on("data", function (chunk) {
      for (const line of String(chunk).split("\n")) if (line.trim()) process.stderr.write("[acp<<] " + line + "\n");
    });
  }
  const stream = v2 ? sdkV2.ndJsonStream(Writable.toWeb(stdinTee), Readable.toWeb(stdoutTee)) : sdk.ndJsonStream(Writable.toWeb(stdinTee), Readable.toWeb(stdoutTee));

  const run = app.connectWith(stream, async function (ctx) {
    context = ctx;
    await transportReady.promise;
    try {
      initialized = v2
        ? normalizeV2Initialize(await ctx.request("initialize", {
            protocolVersion: 2,
            info: { name: "dsh-remote-ssh", version: "unknown" },
            capabilities: opts.v2Capabilities || V2_CLIENT_CAPABILITIES
          }))
        : await ctx.request("initialize", {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: opts.clientCapabilities || ACP_CLIENT_CAPABILITIES
          });
    } catch (error) {
      initializeFailed = true;
      initializeError = error instanceof AcpError ? error : new AcpError("ACP initialize failed: " + String(error?.message || error), "initialize_failed");
      throw initializeError;
    }

    if (opts.control) {
      const method = String(opts.control.method || "");
      if (opts.control.watch === true || method === "_watch") {
        ready.resolve({ sessionId: null, control: {}, sessionResponse: {}, initialize: initialized, capabilities: normalizeCapabilities(initialized), protocolCwd });
        await closeGate.promise;
        return;
      }
      const capabilitiesProbe = method === "capabilities";
      const v1List = !v2 && method === "session/list";
      if (!v2 && !v1List && !capabilitiesProbe) throw new AcpError("ACP v1 adapter does not support " + (method || "this request"), "acp_v2_required");
      if (capabilitiesProbe) {
        ready.resolve({ sessionId: null, control: {}, sessionResponse: {}, initialize: initialized, capabilities: normalizeCapabilities(initialized), protocolCwd });
        await closeGate.promise;
        return;
      }
      if (method === "session/options" && !supportsSessionAction(initialized, "options")) throw new AcpError("Adapter does not advertise session options", "options_unsupported");
      if (method === "session/delete" && !supportsSessionAction(initialized, "delete")) throw new AcpError("Adapter does not advertise session delete", "delete_unsupported");
      if (method === "session/list" && !supportsSessionAction(initialized, "list")) throw new AcpError("Adapter does not advertise session list", "list_unsupported");
      if (method === "session/status" && !supportsSessionAction(initialized, "status")) throw new AcpError("Adapter does not advertise session status", "status_unsupported");
      if (method === "providers/list" && !initialized.agentCapabilities?.providers) throw new AcpError("Adapter does not advertise providers", "providers_unsupported");
      if (method === "auth/status" && !initialized.agentCapabilities?.auth?.status) throw new AcpError("Adapter does not advertise auth status", "auth_status_unsupported");
      if (method === "quota/status" && !initialized.agentCapabilities?.quota) throw new AcpError("Adapter does not advertise quota status", "quota_unsupported");
      if (method === "_session/read" && initialized._meta?.sessionRead?.supported !== true) throw new AcpError("Adapter does not advertise session read", "session_read_unsupported");
      const params = typeof opts.control.params === "function" ? opts.control.params(protocolCwd)
        : opts.control.params || (opts.control.useCwd ? { cwd: protocolCwd } : {});
      const response = await ctx.request(method, params);
      const normalized = method === "session/options" ? {
        configOptions: normalizeV2ConfigOptions(response?.configOptions),
        availableCommands: normalizeV2Commands(response?.availableCommands)
      } : response;
      ready.resolve({ sessionId: null, control: normalized, sessionResponse: normalized, initialize: initialized, capabilities: normalizeCapabilities(initialized), protocolCwd });
      await closeGate.promise;
      return;
    }

    const sessionExtras = {};
    const spCap = initialized.agentCapabilities?.sessionCapabilities?.systemPrompt;
    if (typeof opts.systemPrompt === "string" && opts.systemPrompt.trim()) {
      if (!spCap) throw new AcpError("Adapter does not advertise systemPrompt", "system_prompt_unsupported");
      const mode = opts.systemPromptMode === "override" ? "override" : "append";
      if (mode === "override" && !spCap?.mode?.override) throw new AcpError("Adapter does not support systemPrompt override", "system_prompt_override_unsupported");
      sessionExtras.systemPrompt = { mode, content: [{ type: "text", text: opts.systemPrompt }] };
    }
    if (Array.isArray(opts.additionalDirectories) && opts.additionalDirectories.length) {
      if (!supportsSessionAction(initialized, "additionalDirectories")) throw new AcpError("Adapter does not advertise additionalDirectories", "additional_directories_unsupported");
      sessionExtras.additionalDirectories = opts.additionalDirectories.map(String);
    }
    let hostMcpRegistration = null;
    if (hostMcp) {
      if (!initialized.agentCapabilities?.sessionCapabilities?.mcp?.acp) throw new AcpError("Adapter does not advertise MCP over ACP", "mcp_over_acp_unsupported");
      hostMcpRegistration = hostMcp.register(ctx);
    }
    let sessionMcpServers = hostMcpRegistration ? [hostMcpRegistration.declaration] : [];
    if (Array.isArray(opts.mcpServers) && opts.mcpServers.length) {
      if (v2) {
        if (!supportsSessionAction(initialized, "mcp")) throw new AcpError("Adapter does not advertise MCP servers", "mcp_unsupported");
        const mcp = initialized.agentCapabilities?.sessionCapabilities?.mcp || {};
        const selectedMcpServers = opts.mcpServers.filter(server => server.type === "http" ? mcp.http != null : server.type === "stdio" ? mcp.stdio != null : server.type === "acp" ? mcp.acp != null : false);
        if (selectedMcpServers.length !== opts.mcpServers.length) throw new AcpError("Adapter does not support the configured MCP transport", "mcp_transport_unsupported");
        sessionMcpServers = [...sessionMcpServers, ...selectedMcpServers];
      } else {
        const mcp = initialized.agentCapabilities?.mcpCapabilities || {};
        // Untyped legacy entries are passed through as before; typed entries
        // must be a transport the v1 adapter advertises.
        const selectedMcpServers = opts.mcpServers.filter(server => !server.type || (server.type === "http" ? mcp.http === true : server.type === "stdio" ? mcp.stdio === true : false))
          .map(server => server.type === "http" ? { ...server, headers: Array.isArray(server.headers) ? server.headers : [] }
            : server.type === "stdio" ? { ...server, args: Array.isArray(server.args) ? server.args : [], env: Array.isArray(server.env) ? server.env : [] } : server);
        if (selectedMcpServers.length !== opts.mcpServers.length) throw new AcpError("Adapter does not support the configured MCP transport", "mcp_transport_unsupported");
        sessionMcpServers = [...sessionMcpServers, ...selectedMcpServers];
      }
    }
    if (v2 && Array.isArray(opts.initialConfigOptions) && opts.initialConfigOptions.length) {
      sessionExtras.configOptions = opts.initialConfigOptions;
    }

    let sessionResponse;
    if (opts.titleSessionId) {
      if (!supportsSessionAction(initialized, "title")) throw new AcpError("Adapter does not advertise session title", "title_unsupported");
      // Metadata-only connection: never create/resume the target or replay its
      // history. The owner must dispose this transport (not close the session).
      sessionResponse = { sessionId: String(opts.titleSessionId) };
    } else if (opts.forkSessionId) {
      if (!supportsSessionAction(initialized, "fork")) throw new AcpError("Adapter does not advertise session fork", "fork_unsupported");
      opts.onForkSubmitted?.();
      sessionResponse = await ctx.request("session/fork", { sessionId: String(opts.forkSessionId), cwd: protocolCwd, mcpServers: sessionMcpServers, ...sessionExtras });
      if (v2) sessionResponse = normalizeV2SessionResponse(sessionResponse, { sessionId: sessionResponse?.sessionId, agent: agentId });
      opts.onForkResponse?.(sessionResponse);
      if (typeof sessionResponse?.sessionId !== "string" || !sessionResponse.sessionId || sessionResponse.sessionId === String(opts.forkSessionId)) throw new AcpError("Fork must return a distinct real remote sessionId", "fork_invalid_response");
    } else if (opts.resumeSessionId) {
      const requestedSessionId = String(opts.resumeSessionId);
      const resumeParams = { sessionId: requestedSessionId, cwd: protocolCwd, mcpServers: sessionMcpServers, ...sessionExtras };
      sessionResponse = await ctx.request("session/resume", resumeParams);
      if (v2) sessionResponse = normalizeV2SessionResponse(sessionResponse, { sessionId: requestedSessionId, agent: agentId });
      // An Agent may answer a missing session by starting a new one under another id.
      // Never rewrite its answer into the id we asked for: the Host must see that the
      // old context was not restored.
      const reported = [sessionResponse?.sessionId, sessionResponse?._meta?.pi?.sessionId,
        sessionResponse?._meta?.hermes?.sessionProvenance?.acpSessionId].filter(value => value !== undefined && value !== null);
      if (reported.some(value => String(value) !== requestedSessionId)) {
        throw new AcpError("Adapter resumed a different Agent session", "resume_identity_mismatch");
      }
      sessionResponse = { ...(sessionResponse || {}), sessionId: requestedSessionId };
    } else {
      sessionResponse = await ctx.request("session/new", { cwd: protocolCwd, mcpServers: sessionMcpServers, ...sessionExtras });
      if (v2) sessionResponse = normalizeV2SessionResponse(sessionResponse, { sessionId: sessionResponse?.sessionId, agent: agentId });
    }
    if (!sessionResponse?.sessionId) throw new AcpError("Adapter omitted sessionId", "protocol_error");
    initialSessionResponse = sessionResponse;
    active = { sessionId: String(sessionResponse.sessionId) };

    const capabilities = normalizeCapabilities(initialized);
    ready.resolve({ sessionId: active.sessionId, sessionResponse, initialize: initialized, capabilities, protocolCwd });
    await closeGate.promise;
  });

  run.catch(function (err) {
    ready.reject(initializeError || err);
    failAll(err);
    if (!closing && !initializeFailed) {
      try { opts.onFatal && opts.onFatal(err); } catch (e) {}
    }
  });

  const exited = deferred();
  exited.promise.catch(() => {});
  run.then(function () { exited.resolve(); }, function (err) { exited.resolve(err); });

  const controller = {
    adapter,
    ready: ready.promise,
    exited: exited.promise,
    get initialize() { return initialized; },
    async request(method, params, options) {
      if (closing) throw new AcpError("ACP transport closed", "closed");
      if (!context) throw new AcpError("ACP transport is not ready", "not_ready");
      return await context.request(method, params, options);
    },
    async prompt(text, options = {}) {
      if (closing) throw new AcpError("ACP 会话已关闭", "closed");
      const prompt = typeof text === "string" ? [{ type: "text", text }] : text;
      if (v2) {
        if (!context || !active) throw new AcpError("ACP 会话尚未就绪", "not_ready");
        if (pendingTurn) throw new AcpError("An ACP turn is already running; wait for it to finish", "session_busy");
        const turn = deferred();
        turn.promise.catch(() => {});
        turn.settled = false;
        turn.messageId = null;
        const abort = new AbortController();
        turn.abort = abort;
        pendingTurn = turn;
        const params = { sessionId: active.sessionId, prompt };
        params.idempotencyKey = typeof options?.idempotencyKey === "string" && options.idempotencyKey.length >= 1 && options.idempotencyKey.length <= 255 ? options.idempotencyKey : randomUUID();
        Promise.resolve(context.request("session/prompt", params, { cancellationSignal: abort.signal, stopWaitingOnCancel: true })).then(function (res) {
          turn.messageId = res && res.messageId != null ? res.messageId : null;
        }, function (err) {
          if (pendingTurn === turn && !turn.settled) {
            pendingTurn = null;
            turn.settled = true;
            turn.reject(err);
          }
        });
        return await turn.promise;
      }
      const turn = deferred();
      turn.promise.catch(() => {});
      turns.push(turn);
      const response = Promise.resolve(context.request("session/prompt", { sessionId: active.sessionId, prompt }));
      response.then(function (res) {
        // JSON-RPC response is the sole completion authority for this request.
        if (!turn.settled) {
          turn.settled = true;
          turn.resolve({ stopReason: res && res.stopReason, response: res });
          const i = turns.indexOf(turn);
          if (i >= 0) turns.splice(i, 1);
        }
      }, function (err) {
        if (!turn.settled) {
          turn.settled = true;
          turn.reject(err);
        }
        const i = turns.indexOf(turn);
        if (i >= 0) turns.splice(i, 1);
      });
      return await turn.promise;
    },
    cancelPromptRequest() {
      if (!v2 || !pendingTurn?.abort || pendingTurn.settled) return false;
      pendingTurn.abort.abort(new AcpError("Prompt request cancelled", "cancelled"));
      return true;
    },
    async steer(text, options = {}) {
      if (closing) throw new AcpError("ACP 会话已关闭", "closed");
      if (!context || !active) throw new AcpError("ACP 会话尚未就绪", "not_ready");
      if (normalizeCapabilities(initialized).steering.supported !== true) throw new AcpError("Adapter does not advertise native steering", "steering_unsupported");
      const prompt = typeof text === "string" ? [{ type: "text", text }] : text;
      if (!Array.isArray(prompt) || prompt.length === 0) throw new AcpError("Steering requires non-empty prompt content", "bad_prompt");
      const priority = options?.priority === "later" || options?.priority === "now" ? options.priority : null;
      if (agentId === "claude") {
        // Claude's v2 adapter steers a busy prompt by accepting another
        // session/prompt and injecting it at the next tool boundary.
        if (!pendingTurn) return { outcome: "promptRequired" };
        const params = { sessionId: active.sessionId, prompt };
        params.idempotencyKey = typeof options?.idempotencyKey === "string" && options.idempotencyKey.length >= 1 && options.idempotencyKey.length <= 255 ? options.idempotencyKey : randomUUID();
        const response = await context.request("session/prompt", params);
        return response?.messageId ? { outcome: "injected" } : { outcome: "failed" };
      }
      // This is an independent acceptance request, not another prompt lifecycle.
      // Keep content blocks intact and leave idle-race content owned by the Host.
      return await context.request("_session/steering", {
        sessionId: active.sessionId,
        prompt,
        _meta: { steering: { idleBehavior: "promptRequired", ...(priority ? { priority } : {}) } }
      });
    },
    async cancel() {
      if (!context || !active) return false;
      await context.notify("session/cancel", { sessionId: active.sessionId });
      return true;
    },
    async setTitle(title) {
      if (closing || !context || !active) throw new AcpError("ACP session is not ready", "not_ready");
      if (!supportsSessionAction(initialized, "title")) throw new AcpError("Adapter does not advertise session title", "title_unsupported");
      return await context.request("session/set_title", { sessionId: active.sessionId, title });
    },
    async setConfig(configId, value) {
      if (!context || !active) throw new AcpError("ACP 会话尚未就绪", "not_ready");
      if (v2) {
        const response = await context.request("session/set_config_option", {
          sessionId: active.sessionId,
          configId: String(configId),
          ...v2ConfigValue(value)
        });
        const configOptions = normalizeV2ConfigOptions(response?.configOptions);
        if (Array.isArray(configOptions)) initialSessionResponse = { ...(initialSessionResponse || {}), configOptions };
        return { ...response, configOptions };
      }
      return await context.request("session/set_config_option", {
        sessionId: active.sessionId,
        configId: String(configId),
        value
      });
    },
    async setMode(modeId) {
      if (!context || !active) throw new AcpError("ACP 会话尚未就绪", "not_ready");
      if (v2) {
        const options = Array.isArray(initialSessionResponse?.configOptions) ? initialSessionResponse.configOptions : [];
        const modeOption = options.find(option => option?.category === "mode" || ["mode", "permission_mode"].includes(String(option?.id ?? option?.configId ?? "")));
        if (!modeOption) throw new AcpError("Adapter does not advertise mode: " + String(modeId), "mode_unsupported");
        const response = await context.request("session/set_config_option", {
          sessionId: active.sessionId,
          configId: String(modeOption.id ?? modeOption.configId),
          type: "id",
          value: String(modeId)
        });
        const configOptions = normalizeV2ConfigOptions(response?.configOptions);
        if (Array.isArray(configOptions)) initialSessionResponse = { ...(initialSessionResponse || {}), configOptions };
        return { ...response, configOptions };
      }
      return await context.request("session/set_mode", { sessionId: active.sessionId, modeId: String(modeId) });
    },
    async dispose() { return await this.close({ preserve: true }); },
    // Separate from best-effort dispose(): callers issuing durable receipts
    // must also wait for verified exit, and must not use it for SSH transports.
    async waitForManagedAdapterExit() {
      if (!managedRelease || !closing) throw new AcpError("Managed adapter disposal is not underway", "adapter_release_unavailable");
      await managedRelease.promise;
    },
    async close(options) {
      if (closing) return;
      closing = true;
      transportReady.reject(new AcpError("ACP transport closed", "closed"));
      failAll(new AcpError("ACP transport closed", "closed"));
      if (!opts.titleSessionId && !(options && options.preserve) && context && active) {
        try {
          await withTimeout(
            context.request("session/close", { sessionId: active.sessionId }),
            DEFAULT_CLOSE_TIMEOUT_MS,
            "session/close"
          );
        } catch (e) { /* Always continue reclaiming the transport after a close error. */ }
      }
      closeGate.resolve();
      try { await hostMcp?.close(); } catch (e) {}
      try { adapter.stdin.end(); } catch (e) {}
      try { await withTimeout(run, DEFAULT_CLOSE_TIMEOUT_MS, "adapter close"); } catch (e) {}
      if (managedRelease) {
        void releaseManagedAdapterGroup(adapter.pid, () => adapterExited).then(managedRelease.resolve, managedRelease.reject);
        if (process.platform !== "win32") return;
      }
      killAdapter("SIGTERM");
      const killTimer = setTimeout(function () { killAdapter("SIGKILL"); }, 2000);
      if (killTimer.unref) killTimer.unref();
    }
  };
  return controller;
}
