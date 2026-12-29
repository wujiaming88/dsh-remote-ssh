/** ACP v2 preview compatibility helpers for the v1-shaped Host runtime. */
import {asObject} from "./acp-core.js";

export function normalizeV2Initialize(response) {
  const i = asObject(response) || {};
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
      sessionCapabilities
    },
    authMethods: Array.isArray(i.authMethods) ? i.authMethods : [],
    _meta: asObject(i._meta) || {}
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
  const out = { ...r, ...(sessionId ? { sessionId: String(sessionId) } : {}), configOptions };
  if (agent === "pi" && availableCommands.length) {
    out._meta = { ...(asObject(r._meta) || {}), pi: { ...(asObject(r._meta?.pi) || {}), commands: availableCommands } };
  }
  return out;
}

/** Convert v2 update semantics into the v1-shaped updates the Host already maps. */
export function normalizeV2Update(update, { announcedTools } = {}) {
  const u = asObject(update);
  if (!u) return null;
  if (u.sessionUpdate === "user_message" || u.sessionUpdate === "user_message_chunk") return null;
  if (u.sessionUpdate === "state_update") return null;
  if (u.sessionUpdate === "tool_call_update" && u.toolCallId != null) {
    const id = String(u.toolCallId);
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
  const toolCall = asObject(subject?.toolCall) || null;
  return {
    sessionId: p.sessionId,
    ...(toolCall ? { toolCall } : {}),
    options: Array.isArray(p.options) ? p.options : [],
    ...(p.title ? { title: p.title } : {})
  };
}

export function v2ConfigValue(value) {
  return typeof value === "boolean" ? { type: "boolean", value } : { type: "id", value: String(value) };
}
