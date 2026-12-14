// The app's own interface primitives — `@deepseek-ai/dsh-client-ui-primitives/client` — as the real package, for a page test: the
// real MarkdownText, CodeBlock and the rest, drawn by the real React into the real DOM. The package is not a module node can load: its
// lib/client.js is a registration script (`window.__ModuleLoader__.load({...})`) for the app's module table, which materializes it in
// the page with a `require` of the table's own. This mirrors that half of @deepseek-ai/dsh-client-modules (src/client/system.ts:
// resolveModuleId, makeRequire, materialize) well enough for the package to run under jsdom:
//   - `@deepseek-ai/dsh-client-ui-primitives` and `…/client` are one module (the table strips the suffix), answered from the package's
//     directory under DSH_INSTALL_DIR (readable under the app's Electron, which reads app.asar), loaded on the first request and kept.
//   - The package's `require` is answered as the table answers it: a `./client.<name>.js` chunk of the same package (the four the entry
//     names are registered by the same script; a language chunk asked for with `require.async` is read from lib/ when first asked);
//     `react`, `react/jsx-runtime`, `react-dom` and `react-dom/client` from DSH_UI_DEPS — the same files the test's own `import('react')`
//     loads, so there is one React; `@deepseek-ai/dsh-client-store`, which is not a package on disk but a row of the shell's static table
//     (createSnapshotStore, defineStore, notifySubscribers, shallowEqual; the package calls only the first), from a stand-in of that shape.
//   - The exports are handed to node as an ES module: `export const Name = m.Name` for each.
// The page asks for the package with a bare `require(...)` (src/client/ui-primitives.js), which under plain ESM is globalThis.require:
// one is given that answers that name through these hooks. Nothing happens until a module asks.
//
// Call installUiPrimitives() where a page test registers its hooks (after them: a hook registered later runs first, and this one must
// answer the package before the test's own hook sends `@deepseek-ai/*` to the installation, where `./client` is that registration script).
// `installUiPrimitivesStyles(document)` then puts the package's 51 style sheets into the page as the app's renderer does; the package
// does not insert them itself.
//
// What jsdom does not have, and how a test waits for what the package does with it:
//   - IntersectionObserver: absent, so a code fence is highlighted as soon as it is drawn (in a browser: once it is in the viewport).
//   - The grammar engine is warmed in a `setTimeout(0)` the package sets as it loads, and a language beyond TypeScript, shell and JSON is a
//     chunk that arrives through `require.async` — a promise. A fence of such a language is plain text when first drawn and highlighted
//     after a turn of the event loop: wait inside the React scope, `await act(async () => { await new Promise(resolve => setImmediate(resolve)); })`,
//     before asking for `pre.shiki`.
//   - Formulas need DOMParser, which a page test's list of globals does not have unless it names it: `new DOMParser()` is called directly.
//   - Nothing is laid out: sizes and positions are what the test gives its elements.
import { registerHooks, createRequire } from 'node:module';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

export const UI_PRIMITIVES = '@deepseek-ai/dsh-client-ui-primitives';
export const UI_PRIMITIVES_SPECIFIERS = [UI_PRIMITIVES, `${UI_PRIMITIVES}/client`];
const TABLE = '__dshUiPrimitives';
const CHUNK_FILE = /^client\.[a-z0-9-]+\.js$/;

/** The table's row for `@deepseek-ai/dsh-client-store`, in the shape the shell's static table gives it. */
export function createClientStoreStandIn() {
  const shallowEqual = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
  };
  function createSnapshotStore(initial) {
    let snapshot = initial;
    const listeners = new Set();
    return {
      getSnapshot: () => snapshot,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      set(next) { if (shallowEqual(snapshot, next)) return; snapshot = next; for (const listener of listeners) listener(); },
    };
  }
  return { createSnapshotStore, defineStore: (define) => define, notifySubscribers: (listeners) => { for (const listener of listeners) listener(); }, shallowEqual };
}

/**
 * Registers the hooks and the `require` the page asks with. Options, all for a test's own use: `installDir` (DSH_INSTALL_DIR),
 * `uiDeps` (DSH_UI_DEPS), `store` (the client-store row), `pkgs` (packages to answer, each with a lib/client.js registration script).
 */
export function installUiPrimitives(options = {}) {
  const installDir = options.installDir ?? process.env.DSH_INSTALL_DIR;
  const uiDeps = options.uiDeps ? realpathSync(options.uiDeps) : process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
  const pkgs = options.pkgs ?? [UI_PRIMITIVES];
  const table = globalThis[TABLE] ??= { exports: {}, records: {}, options: { installDir, uiDeps, store: options.store ?? createClientStoreStandIn() } };
  const urlOf = (pkg) => `dsh-module-table:${pkg}`;
  const pkgOf = (url) => pkgs.find((pkg) => url === urlOf(pkg));

  // Reads and runs a registration script: it only registers — the entry's factory runs when the package is first asked for.
  const register = (source, filename, into, pkg) => {
    const hadWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    if (!hadWindow) Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: globalThis });
    const target = globalThis.window, had = Object.getOwnPropertyDescriptor(target, '__ModuleLoader__');
    Object.defineProperty(target, '__ModuleLoader__', { configurable: true, writable: true, value: { load(registration) { into.push(registration); } } });
    try { vm.runInThisContext(source, { filename }); }
    finally {
      if (had) Object.defineProperty(target, '__ModuleLoader__', had); else delete target.__ModuleLoader__;
      if (!hadWindow) delete globalThis.window;
    }
    for (const registration of into) {
      if (registration.id !== pkg) throw new Error(`ui-primitives: ${filename} registered ${JSON.stringify(registration.id)}, not ${JSON.stringify(pkg)}`);
      into.factories.set(registration.chunk === undefined ? registration.id : `${registration.id}/${registration.chunk}`, registration);
    }
    into.length = 0;
  };

  const loadOne = (pkg) => {
    const dir = dirname(createRequire(join(installDir, 'package.json')).resolve(`${pkg}/package.json`)), lib = join(dir, 'lib');
    const entryFile = join(lib, 'client.js'), registrations = Object.assign([], { factories: new Map() });
    const cache = new Map(), materializing = new Set();
    // A chunk of the same package: registered already, or read from lib/ when first asked for (the table's "script arrives").
    const chunk = (spec) => {
      const file = spec.slice(2);
      if (!CHUNK_FILE.test(file)) throw new Error(`ui-primitives: invalid relative chunk request ${JSON.stringify(spec)}`);
      const id = `${pkg}/${file}`;
      if (cache.has(id)) return cache.get(id).exports;
      if (!registrations.factories.has(id)) {
        const before = registrations.factories.size;
        register(readFileSync(join(lib, file), 'utf8'), join(lib, file), registrations, pkg);
        if (registrations.factories.size === before) throw new Error(`ui-primitives: ${file} loaded without registering ${JSON.stringify(id)}`);
      }
      return materialize(id).exports;
    };
    const materialize = (id) => {
      if (materializing.has(id)) throw new Error(`ui-primitives: require cycle through ${JSON.stringify(id)}`);
      const registration = registrations.factories.get(id);
      if (!registration) throw new Error(`ui-primitives: no registered factory for ${JSON.stringify(id)}`);
      materializing.add(id);
      try {
        const record = { id, ownerId: registration.id, exports: null, meta: registration.meta, edges: new Set() };
        record.exports = registration.factory(requireOf(record));
        cache.set(id, record);
        return record;
      } finally { materializing.delete(id); }
    };
    const requireOf = (record) => {
      const require = (spec) => {
        record.edges.add(spec);
        if (spec.startsWith('./')) return chunk(spec);
        const bare = spec.endsWith('/client') ? spec.slice(0, -'/client'.length) : spec;
        if (/^(react|react-dom)(\/|$)/.test(spec)) return createRequire(join(uiDeps, 'package.json'))(spec);
        if (bare === '@deepseek-ai/dsh-client-store') return table.options.store;
        if (pkgs.includes(bare) && table.exports[bare]) return table.exports[bare];
        throw new Error(`require(${JSON.stringify(spec)}) missed the module table — not a materialized module, and no registered package factory`);
      };
      // The table's two more ways: an asset reference is given back as written (no resolver in a test), a lazy chunk is a promise.
      require.asset = (reference) => reference;
      require.async = async (spec, { deps } = {}) => { for (const hint of deps ?? []) { try { chunk(hint); } catch { /* a prefetch hint */ } } return chunk(spec); };
      return require;
    };
    const entryFileText = readFileSync(entryFile, 'utf8');
    register(entryFileText, entryFile, registrations, pkg);
    const entry = materialize(pkg);
    // `require` is the entry's own module-table require, kept for a test of how the table refuses what it has not (the package's own
    // factories are the only ones that reach it otherwise).
    table.records[pkg] = { entry, factories: registrations.factories, cache, dir, require: requireOf(entry) };
    table.exports[pkg] = entry.exports;
    return table.records[pkg];
  };

  registerHooks({
    resolve(specifier, context, next) {
      const bare = specifier.endsWith('/client') ? specifier.slice(0, -'/client'.length) : specifier;
      return pkgs.includes(bare) ? { url: urlOf(bare), format: 'module', shortCircuit: true } : next(specifier, context);
    },
    load(url, context, next) {
      // Also taken when another hook has already resolved the name to the package's registration script on disk.
      const pkg = pkgOf(url) ?? pkgs.find((name) => url.endsWith(`/${name}/lib/client.js`));
      if (!pkg) return next(url, context);
      const exports = (table.records[pkg] ?? loadOne(pkg)).entry.exports;
      const names = Object.keys(exports).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
      return { format: 'module', shortCircuit: true, source: `const m = globalThis.${TABLE}.exports[${JSON.stringify(pkg)}];\n${names.map((name) => `export const ${name} = m[${JSON.stringify(name)}];`).join('\n')}\n` };
    },
  });
  // The page's bare `require(...)`, which in the bundle is the table's: here it reaches these hooks through node's own require.
  const fromHere = createRequire(import.meta.url);
  globalThis.require ??= (name) => fromHere(name);
  return table;
}

/**
 * Puts a package's style sheets into the page as the app's renderer does (dsh-client-ui-renderer document-styles.ts): each sheet the
 * entry's `meta()` names, its text as the package gives it, as `<style data-plugin="<owner>" data-path="<path>">`. Returns them.
 */
export function installUiPrimitivesStyles(document, pkg = UI_PRIMITIVES) {
  const record = globalThis[TABLE]?.records[pkg]?.entry;
  if (!record) throw new Error('ui-primitives: the package has not been asked for yet; ask for it before installing its styles');
  const installed = [];
  for (const [path, descriptor] of Object.entries(record.meta().stylesheets ?? {})) {
    const element = document.createElement('style');
    element.setAttribute('data-plugin', record.ownerId);
    element.setAttribute('data-path', path);
    element.textContent = descriptor.text({ asset: (reference) => reference });
    document.head.appendChild(element);
    installed.push({ path, css: element.textContent, element });
  }
  return installed;
}
