import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtimeImports, buildClient, publicRuntimeImports, external } from '../build-client.mjs';

// The build's gate on what the page may ask of the app's module table while it runs, read from the built code and not
// taken from the source: React and the app's own interface primitives, by whichever way they are written, and nothing
// else — not another package, and not a request in a form the gate cannot read. The primitives are asked for by name
// at run time so that a DSH whose table has none leaves the plugin on its own renderer; the gate has to keep holding
// when the name is not written inside the `require(...)` itself.

// A bundle that asks by name, as src/client/ui-primitives.js does: the name in a constant of the bundle's top level.
const byName = 'const PRIMITIVES = "@deepseek-ai/dsh-client-ui-primitives/client";\nlet loaded;\nexport function uiPrimitives() { if (loaded === undefined) { try { loaded = require(PRIMITIVES) || null; } catch (error) { loaded = null; } } return loaded; }\n';

test('a request of the module table is read whether its name is written out, held in a constant, or reached through a name bound to require', () => {
  assert.deepEqual(runtimeImports('var import_react = require("react");\nmodule.exports = import_react;'), ['react']);
  assert.deepEqual(runtimeImports('var PRIMITIVES = "@deepseek-ai/dsh-client-ui-primitives/client";\nloaded = require(PRIMITIVES) || null;'), ['@deepseek-ai/dsh-client-ui-primitives/client'], 'the name is followed to the constant, as the module table will see it');
  assert.deepEqual(runtimeImports('var ask = require;\nmodule.exports = ask("react") && ask("react");'), ['react', 'react'], 'a name the top level binds to require is read as require');
  assert.deepEqual(runtimeImports('// nothing is asked\nvar x = 1, text = "react";\n'), []);
  // A parameter called `require` is read like the table's own: the gate does not guess which one a call reaches.
  assert.throws(() => runtimeImports('var x = 1;\nfunction f(require) { return require(x); }\n'), /this check (does not|cannot) read \(line 2\)/);
});

test('a request the gate cannot read is refused rather than passed over: an argument it cannot read, require used otherwise, or a dynamic import', () => {
  for (const code of ['require(name);', 'require();', 'require("react", "x");', 'require(["react"]);', 'require(`react`);', 'require(...names);', 'var A = "react", B = A; require(B);', 'function f() { const r = require; return r("react"); }', 'require.async("./client.python.js");', 'require.resolve("react");', 'import("react");', 'import(name);']) {
    assert.throws(() => runtimeImports(code), /Client (must not|uses) /, code);
  }
  assert.throws(() => runtimeImports('import("react")'), /must not load a module with import\(\) at runtime/, 'a dynamic import cannot resolve a bare name in the app\u2019s classic script');
  assert.throws(() => runtimeImports('require.async("./client.python.js")'), /uses require in a form this check does not read \(line 1\)/);
  assert.throws(() => runtimeImports('require(name);'), /through a name this check cannot read \(line 1\)/);
});

test('the bundle is let through for React and the app\u2019s primitives, by either way of asking, and refused for any other package', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'build-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = (body) => { const file = join(dir, 'entry.js'); writeFileSync(file, body); return file; };
  assert.deepEqual([...publicRuntimeImports], ['react', '@deepseek-ai/dsh-client-ui-primitives/client']);
  assert.deepEqual(external, [...publicRuntimeImports], 'what is left to the module table is exactly what may be asked of it');

  const named = await buildClient({ entry: entry(byName) });
  assert.equal(named.modules, 1);
  assert.match(named.output, /var PRIMITIVES = "@deepseek-ai\/dsh-client-ui-primitives\/client";/);
  assert.match(named.output, /try \{\n\s+loaded = require\(PRIMITIVES\) \|\| null;\n\s+\} catch/, 'the table is asked at run time, inside the try that gives nothing for a miss');
  assert.match(named.output, /\n  factory: function\(require\) \{\n/, 'one factory, given the table\u2019s require, as the app loads it');

  // Written out in the require itself: the shape the app's own bundles have.
  const written = await buildClient({ entry: entry('export const primitives = require("@deepseek-ai/dsh-client-ui-primitives/client");\nexport const React = require("react");\n') });
  assert.match(written.output, /require\("@deepseek-ai\/dsh-client-ui-primitives\/client"\)/);
  assert.match(written.output, /require\("react"\)/);

  // Any other package, by either way the gate can see, is refused by name. (A package written out at the top level of
  // a module is refused sooner: esbuild cannot resolve it from this repository and stops the build.)
  for (const [body, name] of [['export const store = () => { try { return require("@deepseek-ai/dsh-client-store"); } catch (error) { return null; } };\n', '@deepseek-ai/dsh-client-store'],
    ['const NAME = "@deepseek-ai/dsh-client-ui-react";\nexport const r = () => require(NAME);\n', '@deepseek-ai/dsh-client-ui-react'],
    ['export const z = () => { try { return require("zod"); } catch (error) { return null; } };\n', 'zod']]) {
    await assert.rejects(buildClient({ entry: entry(body) }), (error) => { assert.equal(error.message, `Client must not import unverified runtime packages: ${name}`); return true; }, body);
  }
  await assert.rejects(buildClient({ entry: entry('export const store = require("@deepseek-ai/dsh-client-store");\n') }), /Could not resolve "@deepseek-ai\/dsh-client-store"/);
  await assert.rejects(buildClient({ entry: entry('export const m = () => import("@deepseek-ai/dsh-client-ui-primitives/client");\n') }), /must not load a module with import\(\) at runtime/);
});

test('the committed lib/client.js is what the sources build to, and is written where the build is told', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'build-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const built = await buildClient();
  assert.ok(built.modules > 100, `the page's modules are all in the one factory (${built.modules})`);
  assert.equal(built.output, readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), 'what the tests read is what is published');
  assert.equal((built.output.match(/\brequire\("([^"]+)"\)/g) || []).every((call) => call === 'require("react")'), true, 'and until the page asks for the primitives, React is all it asks for');
  const to = join(dir, 'client.js');
  const written = await buildClient({ to });
  assert.equal(readFileSync(to, 'utf8'), written.output);
});
