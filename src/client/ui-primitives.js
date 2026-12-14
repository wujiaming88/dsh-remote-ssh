// The app's own interface primitives — `@deepseek-ai/dsh-client-ui-primitives/client`: MarkdownText, CodeBlock and the
// rest — as the running DSH gives them to every bundle through its module table.
//
// Asked for by name while the page runs, never imported. The build leaves the name to the table (build-client.mjs), and
// the request is made inside a try: a DSH whose table has no such module, or whose module throws as it is loaded, leaves
// the plugin on its own renderer instead of taking the whole bundle down with it. What it gives is the module's exports,
// or null when there is none; asking again is a lookup of a module the table already holds. What the exports hold is for
// the caller to look at before it uses them: a DSH may have the module and not every component.
//
// In the bundle, `require` is the table's. Loaded as plain ESM, as the tests load this file, a bare `require` is whatever
// globalThis.require is: the stand-in of tests/helpers/client-standins.mjs and the real table of
// tests/helpers/ui-primitives.mjs each give the tests one that answers this name.
const PRIMITIVES = '@deepseek-ai/dsh-client-ui-primitives/client';

/** The app's interface primitives, or null when this DSH does not provide them. */
export function uiPrimitives() {
  try { return require(PRIMITIVES) || null; } catch { return null; }
}
