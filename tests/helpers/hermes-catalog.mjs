// The catalog entry of Hermes, as the contract between the Host and the page states it. The Host adds the entry to
// lib/acp-agents.js at the same time as the page is written against it, so a test that needs it calls `standInHermes()`:
// where the real catalog already has Hermes, the real entry is what is read, as it is; where it has not arrived yet,
// the real catalog is read with this entry put in — never a second catalog of the four.
//
// Call it before any client module is imported: the hooks apply as a module is loaded. `REAL_ACP_AGENTS` is the catalog
// as the file has it, for a test to compare the Host's entry with the contract (`hermesMatchesContract`).
import { registerHooks } from 'node:module';

// Hermes speaks ACP itself (`server`, like TRAE CLI). Its three permissions are the plugin's names for the three modes
// it advertises: `default` (Default — Ask before edits.), `accept_edits` (Accept Edits) and `dont_ask` (Don't Ask).
// `modeScope` says its modes govern file edits only; no other agent has it. These are the fields the page reads.
export const HERMES = Object.freeze({ id: 'hermes', label: 'Hermes',
  permissions: Object.freeze(['default', 'acceptEdits', 'bypass']), defaultPermission: 'default', modeScope: 'edits' });

const added = `
const ACP_AGENTS = Object.hasOwn(REAL_ACP_AGENTS, 'hermes') ? REAL_ACP_AGENTS
  : Object.freeze({ ...REAL_ACP_AGENTS, hermes: Object.freeze(${JSON.stringify(HERMES)}) });
export { ACP_AGENTS };
const ACP_AGENT_IDS = Object.freeze(Object.keys(ACP_AGENTS));
export { ACP_AGENT_IDS };
`;

let standing = false;
export function standInHermes() {
  if (standing) return;
  standing = true;
  registerHooks({
    load(url, context, next) {
      if (!/[/\\]lib[/\\]acp-agents\.js$/.test(url)) return next(url, context);
      const loaded = next(url, context);
      const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString('utf8');
      // The real table keeps its own name; only its declaration and the list of ids made from it are renamed, so that
      // the two declarations added below are the ones every other line of the file reads.
      const rename = (text, pattern, by) => { const next = text.replace(pattern, by); if (next === text) throw new Error(`lib/acp-agents.js no longer has ${pattern}`); return next; };
      const renamed = rename(rename(rename(source, /\bACP_AGENT_IDS\b/g, 'REAL_ACP_AGENT_IDS'),
        /export const ACP_AGENTS\s*=/, 'export const REAL_ACP_AGENTS ='), /Object\.keys\(ACP_AGENTS\)/, 'Object.keys(REAL_ACP_AGENTS)');
      // The real table stays reachable as `REAL_ACP_AGENTS` and its ids as `REAL_ACP_AGENT_IDS`, each by its own `export const`.
      return { ...loaded, format: 'module', source: renamed + added };
    },
  });
}

/** Whether the catalog names Hermes the way the contract does, in the fields the page reads; said plainly when it does not. */
export function hermesMatchesContract(catalog) {
  const entry = catalog.hermes;
  if (!entry) return 'the catalog has no Hermes';
  for (const key of Object.keys(HERMES)) if (JSON.stringify(entry[key]) !== JSON.stringify(HERMES[key])) return `${key}: ${JSON.stringify(entry[key])}`;
  return null;
}
