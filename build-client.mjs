import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// The running line's whale tail is the app's own animation, copied as
// src/client/assets/running-whale@2x.png (THIRD_PARTY_NOTICES.md). Only lib/*.js is published, so the stylesheet keeps
// the app's own reference and the build puts the picture's bytes in its place: one file, read here, never a second copy.
const whaleReference = "url('./assets/running-whale@2x.png')";
const whale = await readFile(new URL('./src/client/assets/running-whale@2x.png', import.meta.url));
const inlineWhale = {
  name: 'inline-running-whale',
  setup(builder) {
    builder.onLoad({ filter: /[/\\]src[/\\]client[/\\]styles\.css$/ }, async ({ path }) => {
      const css = await readFile(path, 'utf8');
      if (!css.includes(whaleReference)) throw new Error(`src/client/styles.css no longer references the running whale as ${whaleReference}`);
      return { contents: css.replace(whaleReference, `url("data:image/png;base64,${whale.toString('base64')}")`), loader: 'text' };
    });
  },
};

const result = await build({
  entryPoints: [fileURLToPath(new URL('./src/client/index.js', import.meta.url))],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['react'],
  loader: { '.css': 'text' },
  treeShaking: true,
  legalComments: 'none',
  metafile: true,
  plugins: [inlineWhale],
});
const code = result.outputFiles[0].text;
const publicRuntimeImports = new Set(['react']);
for (const [, name] of code.matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
  if (!publicRuntimeImports.has(name)) throw new Error(`Client must not import unverified runtime packages: ${name}`);
}
const output = `// Generated from src/client/index.js by node build-client.mjs.\n// UI portions Copyright (c) 2026 DeepSeek, MIT. See accompanying THIRD_PARTY_NOTICES.md.\nwindow.__ModuleLoader__.load({\n  id: "@wujiaming88/dsh-remote-ssh",\n  factory: function(require) {\n    var module = {exports: {}};\n    var exports = module.exports;\n${code}\n    return module.exports;\n  }\n});\n`;
await writeFile(new URL('./lib/client.js', import.meta.url), output);
console.log(`Built ${Object.keys(result.metafile.inputs).length} client modules into one factory (${Buffer.byteLength(output)} bytes)`);
