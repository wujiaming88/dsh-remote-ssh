import { build } from 'esbuild';
import { parse } from 'acorn';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// Pictures the stylesheet names by their file under src/client/assets/. The running line's whale tail is the app's own
// animation, copied as running-whale@2x.png (THIRD_PARTY_NOTICES.md); Hermes' mark is the official logo of Hermes'
// own site, light and dark, copied as hermes-logo.png and hermes-logo-dark.png; Claude's mark is the official Claude
// desktop App icon, copied as claude-mark.png (src/client/agent-icon.js says where each is from). Only lib/*.js is
// published, so the stylesheet keeps each picture's file reference and the build puts the picture's bytes in its place:
// each file is read here, never a second copy.
const pictures = ['running-whale@2x.png', 'hermes-logo.png', 'hermes-logo-dark.png', 'claude-mark.png'];
const inlinePictures = {
  name: 'inline-pictures',
  setup(builder) {
    builder.onLoad({ filter: /[/\\]src[/\\]client[/\\]styles\.css$/ }, async ({ path }) => {
      let css = await readFile(path, 'utf8');
      for (const picture of pictures) {
        const reference = `url('./assets/${picture}')`;
        if (!css.includes(reference)) throw new Error(`src/client/styles.css no longer references ${picture} as ${reference}`);
        const bytes = await readFile(new URL(`./src/client/assets/${picture}`, import.meta.url));
        css = css.replace(reference, `url("data:image/png;base64,${bytes.toString('base64')}")`);
      }
      return { contents: css, loader: 'text' };
    });
  },
};

// What the bundle is built from: the page's entry, and the packages it leaves to the module table — the `require` the
// app gives the factory: React, which every bundle is given, and the app's own interface primitives. The primitives are
// asked for by name while the page runs (src/client/ui-primitives.js), so that a DSH whose table has no such module
// leaves the plugin on its own renderer; a static `import` of them would take the whole bundle down with it.
export const external = ['react', '@deepseek-ai/dsh-client-ui-primitives/client'];
// The only modules the built code may ask the table for. Anything else is a package this plugin has not verified.
export const publicRuntimeImports = new Set(external);

// Reads from built code every request it makes of the module table: each `require(...)`, whether its argument is
// written out or held in a name the bundle's top level binds to a string, and each call through a name the top level
// binds to `require` itself. A request in any other form is an error, never passed over unread: an argument this cannot
// read, `require` standing anywhere else (a `require.async`, an alias made inside a function), or a dynamic `import()`,
// which in the app's classic script cannot resolve a bare name.
export function runtimeImports(code) {
  const names = [], constants = new Map(), aliases = new Set(['require']), bound = new Set(), tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  for (const statement of tree.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const { id, init } of statement.declarations) {
      if (id.type !== 'Identifier') continue;
      if (init?.type === 'Literal' && typeof init.value === 'string') constants.set(id.name, init.value);
      else if (init?.type === 'Identifier' && init.name === 'require') { aliases.add(id.name); bound.add(init); }
    }
  }
  const lineAt = (offset) => code.slice(0, offset).split('\n').length;
  const visit = (node, callee) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (node.type === 'ImportExpression') throw new Error(`Client must not load a module with import() at runtime; the module table is reached through require() (line ${lineAt(node.start)})`);
    if (node.type === 'Identifier' && node.name === 'require' && !callee && !bound.has(node)) throw new Error(`Client uses require in a form this check does not read (line ${lineAt(node.start)})`);
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && aliases.has(node.callee.name)) {
      const [argument, extra] = node.arguments;
      const name = argument?.type === 'Literal' && typeof argument.value === 'string' ? argument.value : argument?.type === 'Identifier' ? constants.get(argument.name) : undefined;
      if (name === undefined || extra) throw new Error(`Client must not import a runtime package through a name this check cannot read (line ${lineAt(node.start)})`);
      names.push(name);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'type' && key !== 'start' && key !== 'end') visit(value, node.type === 'CallExpression' && key === 'callee');
    }
  };
  visit(tree);
  return names;
}

// Builds the page into one factory and checks what it asks of the module table. The built file — lib/client.js, the one
// the app loads — is written when `to` names it; what was built is returned either way. Each module is named in the
// output by its path from the repository, whatever directory the build is started from.
export async function buildClient({ entry = fileURLToPath(new URL('./src/client/index.js', import.meta.url)), to = null } = {}) {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    external,
    loader: { '.css': 'text' },
    treeShaking: true,
    legalComments: 'none',
    metafile: true,
    plugins: [inlinePictures],
  });
  const code = result.outputFiles[0].text;
  for (const name of runtimeImports(code)) {
    if (!publicRuntimeImports.has(name)) throw new Error(`Client must not import unverified runtime packages: ${name}`);
  }
  const output = `// Generated from src/client/index.js by node build-client.mjs.\n// UI portions Copyright (c) 2026 DeepSeek, MIT. See accompanying THIRD_PARTY_NOTICES.md.\nwindow.__ModuleLoader__.load({\n  id: "@wujiaming88/dsh-remote-ssh",\n  factory: function(require) {\n    var module = {exports: {}};\n    var exports = module.exports;\n${code}\n    return module.exports;\n  }\n});\n`;
  if (to) await writeFile(to, output);
  return { output, modules: Object.keys(result.metafile.inputs).length };
}

// Run as a script (`node build-client.mjs`): builds the page into lib/client.js and says what was built.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildClient({ to: fileURLToPath(new URL('./lib/client.js', import.meta.url)) }).then(({ output, modules }) => console.log(`Built ${modules} client modules into one factory (${Buffer.byteLength(output)} bytes)`));
