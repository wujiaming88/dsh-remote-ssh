import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Pictures the stylesheet names by their file under src/client/assets/. The running line's whale tail is the app's own
// animation, copied as running-whale@2x.png (THIRD_PARTY_NOTICES.md); Hermes' mark is the official logo of Hermes'
// own site, light and dark, copied as hermes-logo.png and hermes-logo-dark.png (src/client/agent-icon.js says where
// from). Only lib/*.js is published, so the stylesheet keeps each picture's file reference and the build puts the
// picture's bytes in its place: each file is read here, never a second copy.
const pictures = ['running-whale@2x.png', 'hermes-logo.png', 'hermes-logo-dark.png'];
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
  plugins: [inlinePictures],
});
const code = result.outputFiles[0].text;
const publicRuntimeImports = new Set(['react']);
for (const [, name] of code.matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
  if (!publicRuntimeImports.has(name)) throw new Error(`Client must not import unverified runtime packages: ${name}`);
}
const output = `// Generated from src/client/index.js by node build-client.mjs.\n// UI portions Copyright (c) 2026 DeepSeek, MIT. See accompanying THIRD_PARTY_NOTICES.md.\nwindow.__ModuleLoader__.load({\n  id: "@wujiaming88/dsh-remote-ssh",\n  factory: function(require) {\n    var module = {exports: {}};\n    var exports = module.exports;\n${code}\n    return module.exports;\n  }\n});\n`;
await writeFile(new URL('./lib/client.js', import.meta.url), output);
console.log(`Built ${Object.keys(result.metafile.inputs).length} client modules into one factory (${Buffer.byteLength(output)} bytes)`);
