// Remote ACP -> copied InputBar seats. No Host stores or inferred capabilities.
// `resolvedModel` is passed through to the model seat's tooltip only; it never
// changes which option reads as selected.
// `editsOnly` is true for an Agent whose modes govern file edits only, which its
// catalog entry says (`modeScope: "edits"`). It is the one whose own account of
// each mode is shown under the mode's name, as it reports it, with one plain
// notice under the choices saying what the modes cover. For every other Agent
// the menu reads as before: the names it reports and nothing else.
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
  return {selectors, permission, modelSelection};
}
