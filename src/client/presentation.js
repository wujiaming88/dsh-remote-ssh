// Event presentation helpers: pure, session identity is carried by the model.




export function acpBlockLabels(t) {
  var codeToolbar = {
    codeLabel: t("acp.code"),
    wrapLabel: t("acp.wrap"),
    unwrapLabel: t("acp.unwrap")
  };
  var collapseAria = t("acp.collapseAria");
  var expandAria = function (count) { return t("acp.expandAria", { count: count }); };
  var collapse = t("acp.collapse");
  var expand = function (count) { return t("acp.expand", { count: count }); };
  return {
    markdown: {
      code: {
        copyLabel: t("acp.copy"),
        copiedLabel: t("acp.copied"),
        toolbarLabels: codeToolbar
      },
      footnotes: t("acp.footnotes")
    },
    diff: {
      codeLabel: codeToolbar.codeLabel, wrapLabel: codeToolbar.wrapLabel, unwrapLabel: codeToolbar.unwrapLabel,
      copy: t("acp.copy"), copied: t("acp.copied"),
      collapseAria: collapseAria, expandAria: expandAria,
      collapse: collapse, expand: expand
    },
    read: {
      codeLabel: codeToolbar.codeLabel, wrapLabel: codeToolbar.wrapLabel, unwrapLabel: codeToolbar.unwrapLabel,
      window: function (shown, total) { return t("acp.readWindow", { shown: shown, total: total }); },
      copy: t("acp.copy"), copied: t("acp.copied"),
      collapseAria: collapseAria, expandAria: expandAria,
      collapse: collapse, expand: expand
    },
    terminal: {
      commandLine: function (n) { return t("acp.commandLine", { n: n }); },
      signal: function (signal) { return t("acp.signal", { signal: signal }); },
      exitCode: function (code) { return t("acp.exitCode", { code: code }); },
      noExitCode: t("acp.noExitCode"),
      running: t("acp.running"),
      failed: t("acp.failed"),
      done: t("acp.done"),
      copy: t("acp.copy"), copied: t("acp.copied"),
      noOutput: t("acp.noOutput"),
      collapseAria: collapseAria,
      collapse: collapse,
      expandAria: expandAria,
      expand: expand
    }
  };
}

export function acpShortId(value) {
  var text = String(value == null ? "" : value);
  if (!text) return "";
  if (text.length <= 16) return text;
  return text.slice(0, 8) + "…" + text.slice(-4);
}

export function acpJsonText(value, max) {
  if (value === undefined) return "";
  try {
    var text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    if (!text) return "";
    var limit = max || 4000;
    return text.length > limit ? text.slice(0, limit) + "…" : text;
  } catch (e) {
    return String(value);
  }
}

export function acpNativeName(native) {
  if (typeof native === "string") return native;
  if (native && typeof native === "object") {
    return String(native.sessionUpdate || native.sessionUpdateType || native.type || native.name || "");
  }
  return "";
}

export function acpContentText(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map(acpContentText).filter(Boolean).join("\n\n");
  }
  if (typeof value === "object") {
    if (typeof value.text === "string") return value.text;
    if (value.content !== undefined) return acpContentText(value.content);
    if (value.message !== undefined) return acpContentText(value.message);
    return acpJsonText(value, 4000);
  }
  return String(value);
}

// Codex (and other ACP adapters) wrap MCP calls as {server, tool, arguments},
// while the tool's own input is the nested arguments object. Unwrap only that
// explicit shape; a normal tool input is never searched for guessed fields.
export function acpMcpToolArguments(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput) || rawInput.truncated) return null;
  if (typeof rawInput.server !== 'string' || !rawInput.server || typeof rawInput.tool !== 'string' || !rawInput.tool) return null;
  const args = rawInput.arguments;
  return args && typeof args === 'object' && !Array.isArray(args) && !args.truncated ? args : null;
}

export function acpNormalizeExit(exitStatus) {
  if (exitStatus === undefined || exitStatus === null || exitStatus === "") {
    return { exitCode: undefined, signal: undefined, running: true };
  }
  if (typeof exitStatus === "number") return { exitCode: exitStatus, signal: undefined, running: false };
  if (typeof exitStatus === "string") {
    if (/^\d+$/.test(exitStatus)) return { exitCode: Number(exitStatus), signal: undefined, running: false };
    if (exitStatus === "running") return { exitCode: undefined, signal: undefined, running: true };
    return { exitCode: undefined, signal: exitStatus, running: false };
  }
  if (typeof exitStatus === "object") {
    var code = exitStatus.exitCode !== undefined ? exitStatus.exitCode
      : exitStatus.exit_code !== undefined ? exitStatus.exit_code : exitStatus.code;
    if (code !== undefined && code !== null) {
      return { exitCode: Number(code), signal: exitStatus.signal, running: false };
    }
    if (exitStatus.signal) return { exitCode: undefined, signal: String(exitStatus.signal), running: false };
    return { exitCode: undefined, signal: undefined, running: exitStatus.running === true };
  }
  return {};
}

export function acpNativeState(state) {
  var raw = state;
  if (raw && typeof raw === "object") raw = raw.type || raw.state || raw.status || "";
  var value = String(raw || "").toLowerCase();
  if (value === "running" || value === "in_progress" || value === "working") {
    return { dot: "ongoing", key: "acp.stateRunning", tone: "neutral" };
  }
  if (value === "requires_action" || value === "requires-action" || value === "waiting" || value === "pending") {
    return { dot: "warning", key: "acp.stateRequiresAction", tone: "warning" };
  }
  if (value === "idle" || value === "done" || value === "completed") {
    return { dot: value === "done" || value === "completed" ? "done" : "idle", key: "acp.stateIdle", tone: "neutral" };
  }
  if (value === "failed" || value === "error") {
    return { dot: "warning", key: "acp.toolFailed", tone: "warning" };
  }
  return { dot: "idle", key: "acp.stateUnknown", tone: "neutral" };
}

export function acpIsSubagentTool(tool) {
  if (!tool) return false;
  if (tool.subagent && typeof tool.subagent === "object") return true;
  var name = String(tool.name || tool.title || "").toLowerCase();
  var kind = String(tool.kind || "").toLowerCase();
  if (/^(agent|task|subagent)$/.test(name) || /^agent\s*[:\-]/.test(name)) return true;
  if (/^(agent|task|subagent)$/.test(kind)) return true;
  var raw = tool.rawInput;
  if (raw && typeof raw === "object" && !raw.truncated) {
    if (raw.subagent_type || raw.subagentType || raw.agent_id || raw.agentId || raw.agent) return true;
  }
  return false;
}

export function acpSubagentFromTool(tool) {
  var t = tool || {};
  var raw = t.rawInput && typeof t.rawInput === "object" && !t.rawInput.truncated ? t.rawInput : {};
  var out = t.rawOutput && typeof t.rawOutput === "object" && !t.rawOutput.truncated ? t.rawOutput : {};
  var sub = t.subagent && typeof t.subagent === "object" ? t.subagent : {};
  return {
    toolCallId: String(t.toolCallId || ""),
    agentId: String(sub.agentId || sub.agent || raw.subagent_type || raw.subagentType || raw.agent_id || raw.agentId || raw.agent || ""),
    sessionId: String(sub.sessionId || out.sessionId || raw.sessionId || ""),
    title: String(sub.title || t.title || t.name || ""),
    description: String(sub.description || raw.description || t.title || t.name || ""),
    background: sub.background === true || raw.run_in_background === true || raw.background === true || out.background === true,
    outputFile: String(sub.outputFile || out.outputFile || out.output_file || raw.outputFile || raw.output_file || ""),
    state: sub.state !== undefined ? sub.state : t.status,
    summary: String(sub.summary || (typeof t.output === "string" ? t.output : "")),
    native: sub.native !== undefined ? sub.native : t.native,
    nativeMeta: sub.nativeMeta !== undefined ? sub.nativeMeta : t.nativeMeta
  };
}

export function acpSubagentKey(sub) {
  var s = sub || {};
  return String(s.agentId || s.sessionId || s.taskId || s.toolUseId || s.toolCallId || s.id || "");
}

function acpItemPayload(item) { return item && (item.type === "tool" ? item.tool : item.type === "subagent" ? item.subagent : item) || {}; }
function acpItemSession(item) {
  var data = acpItemPayload(item);
  return String(item && item.sessionId || data.sessionId || "");
}
export function acpItemId(item) {
  if (!item) return "";
  var data = acpItemPayload(item);
  var local = item.type === "tool" ? data.toolCallId || item.key
    : item.type === "subagent" ? item._key || data._key || data.taskId || data.toolUseId || data.agentId || item.key
      : item.key || item.id || item.messageId;
  return local == null || local === "" ? "" : JSON.stringify([acpItemSession(item), String(local)]);
}

// The explicit wire parent only. Resolved child-session ownership is in built.parents.
export function acpItemParent(item) {
  if (!item) return "";
  var data = acpItemPayload(item);
  var parent = item.parentToolCallId || data.parentToolCallId;
  if (!parent) return "";
  return JSON.stringify([String(item.parentSessionId || data.parentSessionId || acpItemSession(item)), String(parent)]);
}

export function acpChildrenFor(item, childMap, ancestors) {
  var id = acpItemId(item);
  if (!id || !childMap) return [];
  var seen = ancestors || [];
  return (childMap[id] || []).filter(function (child) {
    var cid = acpItemId(child);
    return cid && cid !== id && seen.indexOf(cid) < 0;
  });
}

// Pure frontend projection: never mutates events or synthesizes native log records.
// Ambiguous/missing ownership remains visible at root with a source fallback.
// Root assistant prose belongs to the root reply stream, even when protocol
// metadata references a tool. Only actual child-session replies stay nested.
export function acpRootReply(item) {
  if (item?.type !== 'assistant') return false;
  const data = acpItemPayload(item), session = acpItemSession(item), root = item.rootSessionId || data.rootSessionId;
  return !root || String(root) === String(session || '');
}

export function acpBuildChildMap(items) {
  var map = Object.create(null), known = Object.create(null), parents = Object.create(null), fallbacks = Object.create(null);
  var byId = Object.create(null), sessions = Object.create(null), childSources = Object.create(null), owners = Object.create(null);
  function fallback(item, reason) {
    var data = acpItemPayload(item);
    fallbacks[acpItemId(item)] = { reason: reason, sessionId: acpItemSession(item),
      parentToolCallId: String(item.parentToolCallId || data.parentToolCallId || ""),
      rootSessionId: String(item.rootSessionId || data.rootSessionId || "") };
  }
  items.forEach(function (item) {
    var id = acpItemId(item), sid = acpItemSession(item);
    if (!id) return;
    (byId[id] || (byId[id] = [])).push(item);
    if (sid) sessions[sid] = true;
    var data = acpItemPayload(item), root = item.rootSessionId || data.rootSessionId;
    if (sid && root && String(root) !== sid) childSources[sid] = true;
  });
  Object.keys(byId).forEach(function (id) {
    known[id] = byId[id].length === 1;
    if (!known[id]) byId[id].forEach(function (item) { fallback(item, "ambiguous"); });
  });
  items.forEach(function (item) {
    var data = acpItemPayload(item);
    // Only actual declared child sessions, not names, descriptions or keywords.
    var sub = item.type === "subagent" ? data : item.type === "tool" ? data.subagent : null;
    var childSession = sub && sub.sessionId;
    var id = acpItemId(item);
    var actualChild = childSession && (String(childSession) !== acpItemSession(item) || childSources[childSession]);
    if (actualChild && sessions[childSession] && known[id]) {
      var list = owners[childSession] || (owners[childSession] = []);
      if (list.indexOf(id) < 0) list.push(id);
    }
  });
  items.forEach(function (item) {
    var id = acpItemId(item), data = acpItemPayload(item), sid = acpItemSession(item);
    if (!id || !known[id]) return;
    var explicit = acpItemParent(item), root = String(item.rootSessionId || data.rootSessionId || "");
    var parent = explicit;
    // Root scope is a valid explicit source only when no same-session parent exists.
    if (explicit && !byId[explicit] && root && root !== sid && !(item.parentSessionId || data.parentSessionId)) {
      var rootParent = JSON.stringify([root, String(item.parentToolCallId || data.parentToolCallId)]);
      if (byId[rootParent]) parent = rootParent;
    }
    if (explicit) {
      if (parent !== id && known[parent]) parents[id] = parent;
      else fallback(item, parent === id ? "cycle" : byId[parent] ? "ambiguous" : "missing-parent");
      return;
    }
    var candidates = (owners[sid] || []).filter(function (owner) { return owner !== id; });
    if (candidates.length === 1) parents[id] = candidates[0];
    else if (candidates.length > 1) fallback(item, "ambiguous");
    else if (root && root !== sid) fallback(item, "unassigned-session");
  });
  // Cut every cycle edge, not just the first one: all cycle members remain root-visible.
  var visited = Object.create(null);
  Object.keys(parents).forEach(function (start) {
    var path = [], positions = Object.create(null), current = start;
    while (parents[current] && !visited[current]) {
      if (positions[current] !== undefined) {
        path.slice(positions[current]).forEach(function (id) { delete parents[id]; fallback(byId[id][0], "cycle"); });
        break;
      }
      positions[current] = path.length; path.push(current); current = parents[current];
    }
    path.forEach(function (id) { visited[id] = true; });
  });
  items.forEach(function (item) {
    var parent = parents[acpItemId(item)];
    if (parent) (map[parent] || (map[parent] = [])).push(item);
  });
  return { map: map, known: known, parents: parents, fallbacks: fallbacks };
}

export function acpCommandName(command) {
  return String((command && command.name) || "").replace(/^\/+/, "");
}

// What an agent calls a skill, read from the one thing every agent puts on
// the wire: the name it asks the reader to type. Each agent has its own idea of
// what a "command" is, and the ACP Command carries only name, description and
// input — no group, no kind, no icon (25 Sessions across three agents). So the
// split follows each agent's own vocabulary rather than one imposed on all.
//
//   codex   built-ins are bare (plan, mcp); skills are "$name". Verified on 10
//           Sessions: 11 bare, 99 with "$", no exception.
//   pi      files skills under source "skill" and names them "skill:name"; its
//           other two sources, "extension" and "prompt", arrive bare and cannot
//           be told apart here (pi-coding-agent 1.7.0, core/agent-session.js,
//           getCommands). Verified on 6 Sessions.
//   Claude  does NOT split. Its own menu is one flat alphabetical list, and on
//           the wire a built-in, a skill filed under project/local/org and a
//           plugin's sub-command all arrive bare and look identical. Only
//           "user"-scope skills carry a tag in the description, and cutting the
//           list on that one tag would show a section that is wrong by
//           construction. So Claude gets one unsectioned list, exactly as it
//           presents itself, and nothing in its descriptions is altered.
//
// Other agents: one unsectioned list too. Nothing is known about them, and a
// guess is not a section.
var SKILL_PREFIXES = { codex: /^\$/, pi: /^skill:/ };

// Whether the menu is sectioned for this agent at all. hasOwnProperty, not a
// plain lookup: "constructor" and "toString" are names an agent could carry,
// and they resolve on any object.
export function acpCommandSectioned(agent) {
  return Object.prototype.hasOwnProperty.call(SKILL_PREFIXES, agent);
}

// Whether the agent itself names this command a skill.
export function acpCommandIsSkill(command, agent) {
  return acpCommandSectioned(agent) && SKILL_PREFIXES[agent].test(acpCommandName(command));
}

// What one row shows, as the native menu does: a name, the full command name as
// a grey alias when the two differ, and the description right-aligned. The
// alias is the name without the agent's skill prefix: "$" and "skill:" are
// spelling the reader must type but does not need to read.
// `acpCommandName` is deliberately untouched: it is what gets typed into the
// composer, and it must stay the exact command the agent will receive.
export function acpCommandFace(command, agent) {
  var full = acpCommandName(command);
  var skill = acpCommandIsSkill(command, agent);
  var name = skill ? full.replace(SKILL_PREFIXES[agent], "") : full;
  return {
    skill: skill,
    name: name || full,
    // shown only when it says something the name does not
    alias: full.toLowerCase() !== (name || full).toLowerCase() ? full : null,
    description: String((command && command.description) || ""),
  };
}
// Codex, TRAE and Hermes report a command's input explicitly: an omitted or
// null input means the command takes no arguments. Claude derives its input
// from the optional argumentHint, so a skill that accepts arguments without a
// hint is reported as null; Pi reports no input metadata at all. Those two
// keep the old insertion rule rather than risking a false refusal.
var COMMAND_INPUT_AGENTS = new Set(['codex', 'traecli', 'hermes']);
export function acpCommandTakesNoInput(command, agent) {
  return !!command && COMMAND_INPUT_AGENTS.has(agent) && !acpCommandIsSkill(command, agent) && (command.input === null || command.input === undefined);
}
/** The command name when a submitted line gives arguments to a no-input command, otherwise null. */
export function acpNoInputCommandWithArguments(text, commands, agent) {
  var value = String(text || '').trim();
  if (!value || value.charAt(0) !== '/') return null;
  var match = /^\/(\S+)([\s\S]*)$/.exec(value);
  if (!match || !match[2].trim()) return null;
  var wanted = match[1].toLowerCase();
  var command = (Array.isArray(commands) ? commands : []).find(function (candidate) {
    return acpCommandName(candidate).toLowerCase() === wanted;
  });
  return command && acpCommandTakesNoInput(command, agent) ? acpCommandName(command) : null;
}

// The sections for one agent, each in the order the agent listed them — the
// native groupOptions sorts neither groups nor rows, and an agent's order is
// its own idea of relevance. A section is a key, not a label: the view
// translates it, so no locale is baked in here. Agents that are not sectioned
// get a single section, so the view has one shape to render.
export var ACP_COMMAND_SECTIONS = { codex: ["builtin", "skill"], pi: ["builtin", "skill"] };
export function acpCommandSection(command, agent) {
  return acpCommandIsSkill(command, agent) ? "skill" : "builtin";
}

export function acpCommandGroups(commands, query, agent) {
  var needle = String(query || "").trim().toLowerCase();
  var sectioned = acpCommandSectioned(agent);
  var order = sectioned ? ACP_COMMAND_SECTIONS[agent] : ["all"];
  var buckets = {};
  for (var i = 0; i < commands.length; i++) {
    var command = commands[i] || {};
    var full = acpCommandName(command);
    // A row with no name cannot be searched, shown or typed. Only the check
    // trims; acpCommandName does not, because it is what gets typed.
    if (!full || !full.trim()) continue;
    var hint = command.input && command.input.hint ? String(command.input.hint) : "";
    // Search what the reader can see, plus the hint: the short name, the full
    // name it is typed as, and the description.
    var face = acpCommandFace(command, agent);
    var haystack = (full + " " + face.name + " " + face.description + " " + hint).toLowerCase();
    if (needle && haystack.indexOf(needle) < 0) continue;
    var section = sectioned ? acpCommandSection(command, agent) : "all";
    (buckets[section] || (buckets[section] = [])).push(command);
  }
  return order
    .filter(function (section) { return buckets[section] && buckets[section].length > 0; })
    .map(function (section) { return { kind: section, items: buckets[section] }; });
}

export function acpQuestionField(input) {
  var field = Object.assign({}, input || {});
  var choices = field.oneOf || field.anyOf;
  if (!field.enum && Array.isArray(choices) && choices.every(function (choice) { return choice.const !== undefined; })) {
    field.enum = choices.map(function (choice) { return choice.const; });
    field.enumNames = choices.map(function (choice) { return choice.title || String(choice.const); });
    field.enumDescriptions = choices.map(function (choice) { return choice.description || ""; });
  }
  if (!field.type && Array.isArray(field.enum) && field.enum.length) {
    var inferred = typeof field.enum[0];
    if (field.enum.every(function (value) { return typeof value === inferred; })) field.type = inferred;
  }
  if (field.type === "array" && field.items) field.items = acpQuestionField(field.items);
  return field;
}

export function acpQuestionAnswersValid(schema, answers) {
  var fields = schema.properties || {};
  if ((schema.required || []).some(function (key) { return answers[key] === undefined || answers[key] === ""; })) return false;
  return Object.keys(answers).every(function (key) {
    var field = acpQuestionField(fields[key]); var value = answers[key];
    if (value === undefined) return true;
    if (field.enum && field.enum.indexOf(value) < 0) return false;
    if (field.type === "boolean") return typeof value === "boolean";
    if (field.type === "string") return typeof value === "string" &&
      (field.minLength == null || value.length >= field.minLength) && (field.maxLength == null || value.length <= field.maxLength);
    if (field.type === "integer" || field.type === "number") return typeof value === "number" && Number.isFinite(value) &&
      (field.type !== "integer" || Number.isInteger(value)) &&
      (field.minimum == null || value >= field.minimum) && (field.maximum == null || value <= field.maximum);
    if (field.type === "array") return Array.isArray(value) &&
      (field.minItems == null || value.length >= field.minItems) && (field.maxItems == null || value.length <= field.maxItems) &&
      (!field.uniqueItems || new Set(value).size === value.length) &&
      !!field.items && Array.isArray(field.items.enum) && value.every(function (item) { return field.items.enum.indexOf(item) >= 0; });
    return false;
  });
}
