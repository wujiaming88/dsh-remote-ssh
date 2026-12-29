/** ACP v2 preview compatibility helpers for the v1-shaped Host runtime. */
import {asObject} from "./acp-core.js";

export function normalizeV2Initialize(response) {
  const i = asObject(response) || {};
  const info = asObject(i.info) || {};
  const meta = asObject(i._meta) || {};
  // Claude's v2 adapter does not advertise `_meta.steering`; its source shows
  // a busy session/prompt is injected at the next tool boundary (priority
  // `next`, or `later` while a permission/elicitation is open). Expose that
  // known v2 steering behaviour so the Host can steer instead of only queueing.
  const claudeV2Steering = String(info.name || "").includes("claude-agent-acp") && !meta.steering
    ? { supported: true, priorities: ["later"], protocol: "session/prompt" } : null;
  const capabilities = asObject(i.capabilities) || {};
  const session = asObject(capabilities.session);
  const prompt = asObject(session?.prompt) || {};
  const sessionCapabilities = {};
  if (session) {
    sessionCapabilities.resume = {};
    sessionCapabilities.close = {};
    sessionCapabilities.list = {};
    if (session.title) sessionCapabilities.title = {};
    if (session.fork) sessionCapabilities.fork = {};
    if (session.delete) sessionCapabilities.delete = {};
    if (session.options) sessionCapabilities.options = {};
    if (session.additionalDirectories) sessionCapabilities.additionalDirectories = {};
    if (session.systemPrompt) sessionCapabilities.systemPrompt = session.systemPrompt;
    if (session.mcp) sessionCapabilities.mcp = session.mcp;
    if (session.status) sessionCapabilities.status = {};
  }
  return {
    protocolVersion: i.protocolVersion,
    agentInfo: asObject(i.info) || {},
    agentCapabilities: {
      loadSession: false,
      promptCapabilities: {
        image: !!prompt.image,
        audio: !!prompt.audio,
        embeddedContext: !!prompt.embeddedContext
      },
      sessionCapabilities,
      ...(session?._meta ? {sessionMeta: session._meta} : {}),
      ...(capabilities.providers ? {providers: capabilities.providers} : {}),
      ...(capabilities.auth ? {auth: capabilities.auth} : {}),
      ...(capabilities.quota ? {quota: capabilities.quota} : {})
    },
    authMethods: Array.isArray(i.authMethods) ? i.authMethods : [],
    _meta: { ...meta, ...(claudeV2Steering ? { steering: claudeV2Steering } : {}) }
  };
}

export function normalizeV2ConfigOptions(options) {
  return (Array.isArray(options) ? options : []).map(function (option) {
    const o = asObject(option) || {};
    return { ...o, id: o.id ?? o.configId };
  });
}

export function normalizeV2Commands(commands) {
  return (Array.isArray(commands) ? commands : []).map(function (command) {
    const c = asObject(command) || {};
    return {
      name: c.name,
      description: c.description,
      ...(c.input && typeof c.input === "object" ? { input: { hint: String(c.input.hint || "") } } : {})
    };
  });
}

export function normalizeV2SessionResponse(response, { sessionId, agent } = {}) {
  const r = asObject(response) || {};
  const configOptions = normalizeV2ConfigOptions(r.configOptions);
  const availableCommands = normalizeV2Commands(r.availableCommands);
  const out = { ...r, ...(sessionId ? { sessionId: String(sessionId) } : {}), configOptions, availableCommands };
  if (agent === "pi" && availableCommands.length) {
    out._meta = { ...(asObject(r._meta) || {}), pi: { ...(asObject(r._meta?.pi) || {}), commands: availableCommands } };
  }
  return out;
}

/** Convert v2 update semantics into the v1-shaped updates the Host already maps. */
export function normalizeV2Update(update, { announcedTools, toolStreams } = {}) {
  const u = asObject(update);
  if (!u) return null;
  if (u.sessionUpdate === "user_message" || u.sessionUpdate === "user_message_chunk") return null;
  if (u.sessionUpdate === "state_update") return { ...u };
  if (u.sessionUpdate === "tool_call_content_chunk") {
    if (u.toolCallId == null) return null;
    const id = String(u.toolCallId);
    const content = asObject(u.content);
    const text = content?.type === "content" && asObject(content.content)?.type === "text"
      ? String(asObject(content.content).text || "") : null;
    let next;
    if (text !== null) {
      const cumulative = (toolStreams?.get(id) || "") + text;
      toolStreams?.set(id, cumulative);
      next = { ...u, sessionUpdate: "tool_call_update", content: [{ type: "content", content: { type: "text", text: cumulative } }] };
    } else {
      next = { ...u, sessionUpdate: "tool_call_update" };
    }
    if (announcedTools && !announcedTools.has(id)) {
      announcedTools.add(id);
      next = { ...next, sessionUpdate: "tool_call" };
    }
    return next;
  }
  if (u.sessionUpdate === "tool_call_update" && u.toolCallId != null) {
    const id = String(u.toolCallId);
    if (Array.isArray(u.content) && toolStreams) {
      const text = u.content.map(item => item?.type === "content" && item.content?.type === "text" ? String(item.content.text || "") : "").join("");
      toolStreams.set(id, text);
    }
    if (announcedTools && !announcedTools.has(id)) {
      announcedTools.add(id);
      return { ...u, sessionUpdate: "tool_call" };
    }
  }
  if (u.sessionUpdate === "config_option_update") {
    return { ...u, configOptions: normalizeV2ConfigOptions(u.configOptions) };
  }
  if (u.sessionUpdate === "available_commands_update") {
    return { ...u, availableCommands: normalizeV2Commands(u.availableCommands) };
  }
  return u;
}

export function v2PermissionRequest(params) {
  const p = asObject(params) || {};
  const subject = asObject(p.subject);
  let toolCall = asObject(subject?.toolCall) || null;
  if (!toolCall && subject && (subject.type === "command" || typeof subject.command === "string")) {
    toolCall = {
      toolCallId: subject.toolCallId != null ? String(subject.toolCallId) : `command-${String(p.sessionId || "session")}`,
      title: p.title || String(subject.command || "Command"),
      kind: "execute",
      status: "pending",
      rawInput: { command: subject.command, cwd: subject.cwd },
      ...(subject.terminalId ? { terminalId: String(subject.terminalId) } : {})
    };
  }
  if (toolCall && !toolCall.title && p.title) toolCall = { ...toolCall, title: p.title };
  return {
    sessionId: p.sessionId,
    ...(toolCall ? { toolCall } : {}),
    options: Array.isArray(p.options) ? p.options : [],
    ...(p.title ? { title: p.title } : {}),
    ...(p.description ? { description: p.description } : {}),
    ...(p._meta ? { _meta: p._meta } : {})
  };
}

export function v2ConfigValue(value) {
  return typeof value === "boolean" ? { type: "boolean", value } : { type: "id", value: String(value) };
}
