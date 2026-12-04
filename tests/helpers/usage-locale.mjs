// A t() for the usage models that does what the plugin's real one does: look the
// key up in a message table, then interpolate {name}. The table is read from the
// shipped zh block of usage.js, so a wording change there is felt here and the
// two cannot drift apart.
//
// usage.js imports react (an external peer dependency that is not installed in
// this repository), so it cannot be imported; its source is read as text.
import { readFileSync } from 'node:fs';

// This helper lives in tests/helpers/, so the source is two levels up.
const source = readFileSync(new URL('../../src/client/usage.js', import.meta.url), 'utf8');
// The zh block runs from `zh: {` up to its own closing `  },` on a line alone.
const zhBlock = /  zh: \{\n([\s\S]*?)\n  \},\n  en: \{/.exec(source);
if (!zhBlock) throw new Error('zh message block not found in usage.js');
const entries = [...zhBlock[1].matchAll(/'([a-z]+\.[A-Za-z]+)':'([^']*)'/g)].map(match => [match[1], match[2]]);
if (entries.length === 0) throw new Error('no zh message entries scraped from usage.js');

export const zhTable = Object.fromEntries(entries);

// Resolves to the raw key when it is missing, exactly like a real locale lookup
// that has no translation: the test then sees the key and fails visibly.
export const t = (key, params = {}) => (zhTable[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
