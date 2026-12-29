// Remote ACP -> copied InputBar seats. No Host stores or inferred capabilities.
// `resolvedModel` is passed through to the model seat's tooltip only; it never
// changes which option reads as selected.
// `editsOnly` is true for an Agent whose modes govern file edits only, which its
// catalog entry says (`modeScope: "edits"`). It is the one whose own account of
// each mode is shown under the mode's name, as it reports it, with one plain
// notice under the choices saying what the modes cover. For every other Agent
// the menu reads as before: the names it reports and nothing else.
function flattenOptions(options) {
  const out = [];
  for (const item of Array.isArray(options) ? options : []) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      for (const entry of item.options) if (entry && entry.value !== undefined) out.push({ value: String(entry.value), name: String(entry.name || entry.value), description: String(entry.description || '') });
    } else if (item.value !== undefined) out.push({ value: String(item.value), name: String(item.name || item.value), description: String(item.description || '') });
  }
  return out;
}

// Model, reasoning and permission mode have their own seats (or are mapped by
// the Host's permission selector). Every other advertised config option is
// shown beside them as it is: a boolean as On/Off, a select as its own choices.
const RESERVED_CONFIG_IDS = new Set(['model', 'effort', 'thought_level', 'reasoning_effort', 'mode', 'permission_mode']);
const RESERVED_CATEGORIES = new Set(['model', 'thought_level', 'mode']);
function extraConfigSelectors(config, t, locked) {
  const options = Array.isArray(config.configOptions) ? config.configOptions : [];
  return options.flatMap(option => {
    const id = String(option?.id ?? option?.configId ?? '');
    if (!id || RESERVED_CONFIG_IDS.has(id) || RESERVED_CATEGORIES.has(option?.category)) return [];
    const label = String(option.name || option.title || id);
    const description = typeof option.description === 'string' && option.description.trim() ? option.description.trim() : '';
    if (option.type === 'boolean') {
      return [{ key: 'config:' + id, configId: id, label, boolean: true,
        showLabel: true, ...(description ? { note: description } : {}),
        value: String(option.currentValue === true), disabled: locked,
        options: [{ id: 'true', label: t('acp.on') }, { id: 'false', label: t('acp.off') }] }];
    }
    if (option.type === 'select') {
      const choices = flattenOptions(option.options).map(entry => ({ id: entry.value, label: entry.name || entry.value,
        ...(entry.description ? { menuLabel: `${entry.name || entry.value} — ${entry.description}` } : {}) }));
      if (!choices.length) return [];
      return [{ key: 'config:' + id, configId: id, label, showLabel: true, ...(description ? { note: description } : {}),
        value: String(option.currentValue ?? ''), disabled: locked, options: choices }];
    }
    return [];
  });
}
export function composerConfiguration(config = {}, t, locked = false, resolvedModel = null, editsOnly = false) {
  const values = ['models', 'reasoning'].flatMap(name => {
    const value = config[name];
    if (!value?.options?.length) return [];
    return [{key: name, configId: value.configId, label: t(name === 'models' ? 'acp.model' : 'acp.reasoning'),
      value: String(value.currentValue ?? ''), disabled: locked,
      options: value.options.map(option => ({id: String(option.value), label: option.name || String(option.value)}))}];
  });
  const models=values.find(value=>value.key==='models'),reasoning=values.find(value=>value.key==='reasoning');
  const modelSelection=models?{...models,reasoning:reasoning||null,resolvedModel}:null;
  const selectors=modelSelection?values.filter(value=>value.key!=='models'&&value.key!=='reasoning'):values;
  const modes = config.modes;
  const permission = modes?.availableModes?.length ? {
    label: t('acp.mode'), value: modes.currentModeId, disabled: locked,
    options: modes.availableModes.map(mode => ({id: mode.id, label: mode.name || mode.id,
      ...(editsOnly && mode.description ? {description: mode.description} : {})})),
    // The ids are the ones in `modes`: an Agent that reports its modes a second time, as a config option of
    // category `mode`, has no second switch here — no control is made from that option.
    ...(editsOnly ? {note: t('session.setup.modeScopeEdits')} : {}),
  } : null;
  return {selectors: [...selectors, ...extraConfigSelectors(config, t, locked)], permission, modelSelection};
}
