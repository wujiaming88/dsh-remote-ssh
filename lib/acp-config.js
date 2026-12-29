/** Advertised adapter configuration and explicit permission-mode mappings. */
import { asObject } from "./acp-core.js";
import { ACP_AGENTS } from "./acp-agents.js";

export function flattenSelectOptions(options) {
  const out = [];
  for (const item of Array.isArray(options) ? options : []) {
    if (!item || typeof item !== "object") continue;
    if (Array.isArray(item.options)) {
      const group = String(item.name || item.group || "");
      for (const o of item.options) {
        if (!o || typeof o !== "object" || o.value === undefined) continue;
        out.push({ value: String(o.value), name: String(o.name || o.value), description: String(o.description || ""), group });
      }
    } else if (item.value !== undefined) {
      out.push({ value: String(item.value), name: String(item.name || item.value), description: String(item.description || ""), group: "" });
    }
  }
  return out;
}

export function findConfigOption(configOptions, category, ids) {
  const list = Array.isArray(configOptions) ? configOptions : [];
  const byCategory = category ? list.find(function (o) { return o && o.category === category; }) : null;
  if (byCategory) return byCategory;
  return list.find(function (o) { return o && ids.indexOf(String(o.id || "")) >= 0; }) || null;
}

function describeSelectOption(option) {
  if (!option) return null;
  const out = {
    configId: String(option.id || ""),
    name: String(option.name || ""),
    category: option.category == null ? null : String(option.category),
    type: String(option.type || "select"),
    currentValue: option.currentValue,
    options: flattenSelectOptions(option.options)
  };
  if (option.description != null) out.description = String(option.description);
  return out;
}

const MODEL_IDS = ["model"];
// Hermes names its reasoning option `reasoning_effort`; the other names are kept.
const REASONING_IDS = ["effort", "thought_level", "reasoning_effort"];

/** session/new / session/resume 的响应 → 归一化配置快照（Host 与 UI 都以它为准）。 */
export function normalizeSessionConfig(sessionResponse) {
  const r = asObject(sessionResponse) || {};
  const configOptions = Array.isArray(r.configOptions) ? r.configOptions : [];
  let modes = asObject(r.modes);
  const modeOption = findConfigOption(configOptions, "mode", ["mode", "permission_mode"]);
  if (!modes && modeOption) modes = { currentModeId: modeOption.currentValue, availableModes: flattenSelectOptions(modeOption.options).map(o => ({ id: o.value, name: o.name, description: o.description })) };

  const modelOption = findConfigOption(configOptions, "model", MODEL_IDS);
  const reasoningOption = findConfigOption(configOptions, "thought_level", REASONING_IDS);

  const models = describeSelectOption(modelOption);

  let normalizedModes = null;
  if (modes) {
    normalizedModes = {
      currentModeId: String(modes.currentModeId || ""),
      availableModes: (Array.isArray(modes.availableModes) ? modes.availableModes : []).map(function (m) {
        const x = asObject(m) || {};
        return { id: String(x.id || ""), name: String(x.name || x.id || ""), description: x.description == null ? "" : String(x.description) };
      })
    };
  }

  return {
    sessionId: String(r.sessionId || ""),
    modes: normalizedModes,
    models,
    reasoning: describeSelectOption(reasoningOption),
    configOptions,
    model: models ? models.currentValue : null,
    mode: normalizedModes ? normalizedModes.currentModeId : null,
    reasoningEffort: reasoningOption ? reasoningOption.currentValue : null,
    meta: r._meta || null
  };
}

/**
 * config_option_update / set_config_option 响应 → 新的配置快照。
 *
 * A config response carries the full set of options (ACP contract). Models and
 * reasoning effort are therefore read from that set alone: an option the Agent
 * left out was withdrawn and is not carried over. `modes` is different — an
 * Agent may report it only in the top-level `modes` field of session/new or
 * session/resume, which a config response never repeats — so the previously
 * reported mode list is kept.
 */
export function mergeConfigOptions(previous, configOptions, sessionId) {
  const prev = asObject(previous) || {};
  return normalizeSessionConfig({
    sessionId: sessionId || prev.sessionId || "",
    modes: prev.modes ? { currentModeId: prev.modes.currentModeId, availableModes: prev.modes.availableModes } : null,
    configOptions: Array.isArray(configOptions) ? configOptions : prev.configOptions || []
  });
}

export const PERMISSION_MODES = {
  plan: ["plan", "read-only"],
  acceptEdits: ["acceptEdits", "workspace-write", "accept_edits"],
  // Each name is an agent's own id for the same permission.
  bypass: ["bypassPermissions", "bypass_permissions", "agent-full-access", "dont_ask"]
};

export function resolvePermissionMode(permission, modes) {
  const available = (modes && modes.availableModes) || [];
  const aliases = PERMISSION_MODES[permission] || [permission];
  return aliases.find(id => available.some(mode => mode.id === id)) || null;
}

/**
 * Resolve a model id saved in a session record against the options the Agent advertises now.
 * An exact value wins, then a unique case-insensitive value or name, then an Agent already on
 * that model. Returns null when the Agent no longer offers it; startup then keeps the Agent's
 * current default and tells the reader instead of refusing to start the session.
 */
export function resolveAdvertisedModel(requested, models) {
  const wanted = String(requested ?? "").trim();
  if (!wanted) return null;
  const options = Array.isArray(models && models.options) ? models.options : [];
  const exact = options.find(option => String(option && option.value != null ? option.value : "") === wanted);
  if (exact) return { value: String(exact.value), set: true };
  const lower = wanted.toLowerCase();
  const byValue = options.filter(option => String(option && option.value != null ? option.value : "").trim().toLowerCase() === lower);
  if (byValue.length === 1) return { value: String(byValue[0].value), set: true };
  const byName = options.filter(option => String(option && option.name != null ? option.name : "").trim().toLowerCase() === lower);
  if (byName.length === 1) return { value: String(byName[0].value), set: true };
  const current = models && models.currentValue != null ? String(models.currentValue) : "";
  if (current && current.trim().toLowerCase() === lower) return { value: current, set: false };
  return null;
}

export function emptyConfig(sessionId) {
  return {
    sessionId: sessionId || "",
    modes: null,
    models: null,
    reasoning: null,
    configOptions: [],
    model: null,
    mode: null,
    reasoningEffort: null,
    meta: null
  };
}

/** Initial v2 config options for the values a person chose before the session started. */
export function initialConfigOptions(agent, { model, reasoningEffort, modeId, permission } = {}) {
  const def = ACP_AGENTS[agent];
  if (!def) return [];
  const out = [], seen = new Set();
  const add = (configId, value) => {
    if (typeof configId !== "string" || !configId || typeof value !== "string" || !value || seen.has(configId)) return;
    seen.add(configId);
    out.push({ configId, type: "id", value });
  };
  add("model", model);
  if (def.reasoningConfigId) add(def.reasoningConfigId, reasoningEffort);
  if (def.modeConfigId) add(def.modeConfigId, modeId || def.permissionModes?.[permission]);
  return out;
}
