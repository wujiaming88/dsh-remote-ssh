import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('client-focus-ring.test.mjs');

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

// The focus ring of the plugin's controls when a control is focused with the keyboard: the controls themselves — drawn
// by the real React into a real DOM, with the plugin's style sheets and the installed DSH's own theme — and the ring each
// of them gets, as that theme resolves it.
//
// Why the ring is resolved here and not only read from the page. jsdom's getComputedStyle gives a declaration as its
// sheet wrote it, `var(...)` left in place, and computes no longhand from a shorthand: a ring that names a colour no
// sheet defines reads exactly as non-empty as a sound one. That was the plugin's state on DSH 0.3.0. Seven style sheets
// drew the ring with --dsw-alias-state-info-primary, a colour the 0.3.0 theme does not define, so the browser dropped the
// declaration and a control focused with the keyboard showed no ring at all. So the test reads the ring's declaration
// once the keyboard has focused the control and resolves every var() it names against the theme's own sheets — the
// custom properties the element inherits, a nearer element's over a farther one's, a fallback only where the property is
// defined nowhere — and fails when a name resolves to nothing. The ring as it was written before is resolved the same
// way, to show that this reading tells the two apart.
//
// What runs where. The installation is read with the DSH's own runtime: its packages are inside the app's asar, which
// only that runtime reads. The page test runs there — started from plain node and checked here, as the other page tests
// are — and needs DSH_INSTALL_DIR and DSH_UI_DEPS (a directory whose node_modules hold react, react-dom and jsdom).

// ---- tokens 0.3.0 does not define -------------------------------------------------------------------------------

// Read from the installation with the DSH's runtime: each of these is defined by none of the 8212 css/ts/js files under
// @deepseek-ai in DSH 0.3.0-rc.1. A sheet that names one of them in var() asks for a value that never arrives: a ring
// painted with it disappears, a background painted with it turns transparent.
const UNDEFINED_TOKENS = ['--dsw-alias-state-info-primary', '--dsw-alias-fill-l2', '--dsw-alias-border-brand', '--dsw-alias-bg-primary', '--dsw-font-family-mono', '--dsh-font-mono'];

test('no style sheet or inline style of the page names a token DSH 0.3.0 does not define', () => {
  const client = fileURLToPath(new URL('../src/client/', import.meta.url));
  const files = readdirSync(client).filter(name => /\.(css|js)$/.test(name));
  assert.ok(files.length > 10, 'the page\'s own sources are where this test looks for them');
  for (const file of files) {
    // What a comment names is not what a declaration asks for.
    const code = readFileSync(join(client, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const token of UNDEFINED_TOKENS) assert.doesNotMatch(code, new RegExp(`var\\(\\s*${token}\\s*[),]`), `${file} still asks for ${token}`);
  }
});

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (installed && uiDeps) registerHooks({
  // React and the DOM come from the directory named; DSH's own packages from the installation, as the other page tests do.
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return next(specifier, context);
    if (/^(react|react-dom|scheduler)(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href });
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  },
  // A style sheet has nothing to give a module; the page is given the sheets themselves below.
  load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context); },
});
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

if (!installed || !uiDeps) {
  test('a control focused with the keyboard gets a focus ring the installed theme can paint', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs the DSH\'s Electron as the runtime (ELECTRON_RUN_AS_NODE=1), DSH_INSTALL_DIR and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 180000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const { JSDOM } = createRequire(join(uiDeps, 'package.json'))('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'DOMParser']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.CustomEvent = dom.window.CustomEvent;

  // ---- the theme, as the installation holds it ----
  const requireInstall = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const themeDir = dirname(requireInstall.resolve('@deepseek-ai/dsh-client-ui-theme/package.json'));
  const themeSheets = readdirSync(join(themeDir, 'src', 'styles')).filter(name => name.endsWith('.css')).sort();
  const themeCss = themeSheets.map(name => readFileSync(join(themeDir, 'src', 'styles', name), 'utf8')).join('\n');

  /** Every rule of a sheet that declares custom properties, as { selectors, props }; a rule inside @media is taken with its own selectors. */
  function propertyRules(css) {
    const rules = [];
    const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const walk = (block) => {
      let index = 0;
      while (index < block.length) {
        const open = block.indexOf('{', index); if (open < 0) return;
        const prelude = block.slice(index, open).trim();
        let depth = 1, end = open + 1;
        for (; end < block.length && depth > 0; end++) { if (block[end] === '{') depth++; else if (block[end] === '}') depth--; }
        const body = block.slice(open + 1, end - 1);
        if (/^@(media|supports|container|layer)\b/.test(prelude)) walk(body);
        else if (!prelude.startsWith('@')) {
          const props = {};
          for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)) props[name] = value.trim();
          if (Object.keys(props).length) rules.push({ selectors: prelude.split(',').map(selector => selector.trim()), props });
        }
        index = end;
      }
    };
    walk(text);
    return rules;
  }
  const themeRules = propertyRules(themeCss);

  /** The custom properties an element inherits, from the theme: for each element from the root down to it, every rule whose selector that element satisfies. */
  function inheritedBy(element) {
    const inherited = {};
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      for (const { selectors, props } of themeRules) {
        if (selectors.some(selector => node.matches(selector))) Object.assign(inherited, props);
      }
    }
    return inherited;
  }

  /** `value` with every var() replaced by the property's own value, or by its fallback where the property is undefined; names that resolve to nothing are gathered in `missing`. */
  function resolved(value, inherited, missing) {
    let out = '', index = 0;
    while (index < value.length) {
      const at = value.indexOf('var(', index); if (at < 0) return out + value.slice(index);
      out += value.slice(index, at);
      let depth = 0, end = at + 3;
      for (; end < value.length; end++) { if (value[end] === '(') depth++; else if (value[end] === ')') { depth--; if (depth === 0) break; } }
      const inside = value.slice(at + 4, end);
      let comma = -1; depth = 0;
      for (let i = 0; i < inside.length; i++) { if (inside[i] === '(') depth++; else if (inside[i] === ')') depth--; else if (inside[i] === ',' && depth === 0) { comma = i; break; } }
      const name = (comma < 0 ? inside : inside.slice(0, comma)).trim(), fallback = comma < 0 ? null : inside.slice(comma + 1).trim();
      if (Object.hasOwn(inherited, name)) out += resolved(inherited[name], inherited, missing);
      else if (fallback !== null) out += resolved(fallback, inherited, missing);
      else missing.push(name);
      index = end + 1;
    }
    return out;
  }

  const ringOf = (outline, inherited) => {
    const missing = [];
    const value = resolved(outline, inherited, missing).trim().replace(/\s+/g, ' ');
    const [, width, style, colour] = /^(?:center\s+)?(\S+)\s+(\S+)\s+(.+)$/.exec(value) || [];
    return { value, missing, width, style, colour };
  };

  // ---- the page ----
  const React = await import('react');
  const { act } = React, { createRoot } = await import('react-dom/client');
  const { h, NativeIcon } = await import('../src/client/shared.js');
  const { AcpThought } = await import('../src/client/thought.js');
  const { ownedDisclosure } = await import('../src/client/disclosure.js');
  const { AcpSourceFallback } = await import('../src/client/cards.js');
  const { NativeTurnSummary } = await import('../src/client/turn-summary-view.js');
  const { NativeToolRow } = await import('../src/client/native-tool-row.js');
  const { AttachmentList } = await import('../src/client/attachments.js');
  const { NativeSentFile } = await import('../src/client/native-attachment-view.js');
  const { ConnectionStatusBar } = await import('../src/client/connection-status.js');

  // The page's own style sheets, as the app gives the page each of them. (The theme is not put into this DOM: jsdom
  // resolves no var(), so it would tell nothing here; the theme is read from its sheets, above.)
  for (const name of readdirSync(fileURLToPath(new URL('../src/client/', import.meta.url))).filter(name => name.endsWith('.css')).sort()) {
    const style = document.createElement('style'); style.textContent = readFileSync(new URL('../src/client/' + name, import.meta.url), 'utf8'); document.head.append(style);
  }
  // The ring as the plugin wrote it before (3.0.0-rc.143 and earlier): the reading below must tell it from a sound ring.
  const before = document.createElement('style'); before.textContent = '.probe-before:focus-visible { outline: 2px solid var(--dsw-alias-state-info-primary); outline-offset: 2px; }'; document.head.append(before);

  const t = (key, params = {}) => String(key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  function Group() {
    // A bounded process group as the transcript opens one (transcript.js), open and still running, whose body holds raw
    // diagnostics: three focusable controls of its own.
    return ownedDisclosure({ className: 'rssh-process-disclosure', title: 'Read', summary: 'docs/KERBEROS.md', status: 'Running', running: true, scrollBody: true, defaultOpen: true,
      children: h(AcpSourceFallback, { fallback: { reason: 'The source is no longer listed.' }, t }) });
  }
  const noop = () => {};
  const root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h('div', null,
    h(AcpThought, { item: { text: 'The user wants the install steps documented.' }, t, running: true }),
    h(Group),
    h(NativeTurnSummary, { summary: { status: 'completed', seconds: 42 }, t, open: false, collapsible: true, controls: 'process', onToggle: noop }),
    h(NativeToolRow, { title: 'Read', summary: 'src/a.ts:3', path: 'src/a.ts', pathLabel: 'src/a.ts:3', line: 3, onOpenOutput: noop, open: true, running: true, toggle: noop }),
    h(ConnectionStatusBar, { presentation: { kind: 'error', titleKey: 'connection.lost', detail: 'ssh: connect to host devbox port 22: Connection timed out' }, onRetry: noop, t }),
    h(AttachmentList, { attachments: [{ id: 'f1', type: 'file', name: 'notes.md', size: 2048 }], onRemove: noop, t }),
    h(NativeSentFile, { name: 'report.pdf', meta: '128 KB', onOpen: noop }),
    // Five controls with the element its component gives it, where drawing the component itself needs a page of its own
    // (a tool card, a session row, a selection toolbar) or, for the draft image's two buttons, a decoded picture
    // (attachments.js:55 and :61, as they are once the picture has loaded): cards.js, session-actions.js and chat.js.
    h('div', { className: 'rssh-native-draft-imageItem' },
      h('button', { type: 'button', className: 'rssh-native-draft-thumbnail', 'aria-label': 'Preview image: image.png' }, h('img', { src: 'data:image/png;base64,aGVsbG8=', alt: 'image.png', 'data-loaded': '' })),
      h('button', { type: 'button', className: 'rssh-native-draft-remove', 'aria-label': 'Remove attachment: image.png' }, h(NativeIcon, { name: 'attachment-remove', size: 12 }))),
    h('div', { className: 'rssh-native-tool-io-card' }, h('div', { className: 'rssh-native-tool-io-section', tabIndex: 0 }, h('span', { className: 'rssh-native-tool-io-label' }, 'IN'), h('span', { className: 'rssh-native-tool-io-text' }, 'sed -n 1,80p docs/KERBEROS.md'))),
    h('button', { type: 'button', className: 'rssh-session-fork-status' }, h('span', null, '3 / 7')),
    h('button', { type: 'button', className: 'rssh-quote-selectionAction' }, 'Quote'),
    h('button', { type: 'button', className: 'probe-before' }, 'before'))); });

  // Every control whose ring a sheet of the page draws, by the selector its sheet uses.
  const CONTROLS = [
    ['a process group’s toggle', '.rssh-flow-toggle'],
    ['a bounded process body', '.rssh-flow-body[role="region"]'],
    ['raw diagnostics’ summary', '.rssh-flow-raw > summary'],
    ['a thought’s toggle', '.rssh-thought-toggle'],
    ['a turn’s summary', 'button.rssh-turn-summary'],
    ['a tool row', '.rssh-native-tool-row'],
    ['a tool row’s file link', '.rssh-native-tool-file-link'],
    ['a tool card’s input section', '.rssh-native-tool-io-section'],
    ['a connection bar’s details', '.rssh-connection-more > summary'],
    ['a draft attachment’s thumbnail', '.rssh-native-draft-thumbnail'],
    ['a draft attachment’s remove button', '.rssh-native-draft-remove'],
    ['a file card’s remove button', '.rssh-native-file-remove'],
    ['a sent file’s preview', 'button.rssh-native-sent-filePreview'],
    ['a session’s fork status', 'button.rssh-session-fork-status'],
    ['a selection toolbar’s action', 'button.rssh-quote-selectionAction'],
  ];

  test('a control focused with the keyboard gets a focus ring the installed theme can paint', async (context) => {
    assert.ok(themeSheets.includes('focus.css') && themeSheets.includes('design-platform.css'), 'the theme\'s own sheets are where the installation keeps them');
    for (const dark of [false, true]) {
      document.body.toggleAttribute('data-ds-dark-theme', dark);
      for (const [name, selector] of CONTROLS) {
        const element = document.querySelector(selector);
        assert.ok(element, `${selector} is drawn`);
        // The keyboard moves to the control: a Tab key is pressed, then the control is focused.
        await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); element.focus(); });
        assert.equal(document.activeElement, element, `${name} takes the focus`);
        assert.equal(element.matches(':focus-visible'), true, `${name} is focused as a keyboard focuses it`);
        const declared = getComputedStyle(element).outline;
        assert.ok(declared, `${name} has a ring declared`);
        const ring = ringOf(declared, inheritedBy(element));
        assert.deepEqual(ring.missing, [], `${name}’s ring names only colours the ${dark ? 'dark' : 'light'} theme defines: ${declared}`);
        assert.doesNotMatch(ring.value, /var\(/, `${name}’s ring is resolved to its value: ${ring.value}`);
        const inherited = inheritedBy(element);
        assert.equal(ring.width, resolved('var(--dsw-focus-ring-width)', inherited, []), `${name}’s ring takes the theme’s ring width`);
        assert.equal(ring.style, 'solid', `${name}’s ring is a line`);
        assert.equal(ring.colour, resolved('var(--dsw-alias-state-business-primary)', inherited, []), `${name}’s ring is the theme’s blue`);
        assert.notEqual(ring.colour, 'transparent', `${name}’s ring is painted for the keyboard`);
        await act(async () => { element.blur(); });
      }
    }
    document.body.toggleAttribute('data-ds-dark-theme', false);
    context.diagnostic(`${CONTROLS.length} controls × light and dark: ring resolved from ${themeSheets.length} theme sheets`);
  });

  test('the ring as it was written before resolves to nothing against this theme, which is why it painted nothing', async () => {
    const element = document.querySelector('.probe-before');
    await act(async () => { element.focus(); });
    assert.equal(element.matches(':focus-visible'), true);
    const declared = getComputedStyle(element).outline;
    assert.ok(declared, 'the declaration is there to be read, as it was in the page before');
    assert.deepEqual(ringOf(declared, inheritedBy(element)).missing, ['--dsw-alias-state-info-primary'], 'its colour is defined by no sheet of the theme');
    await act(async () => { element.blur(); });
  });

  test('a ring follows the app’s own rule for the pointer: the host marks pointer input, and the ring’s colour turns transparent', async () => {
    const element = document.querySelector('.rssh-flow-toggle');
    await act(async () => { element.focus(); });
    // focus.css: `html[data-input-modality='pointer'] body :focus-visible:not(:read-write) { --dsw-focus-ring-color: transparent }`.
    document.documentElement.setAttribute('data-input-modality', 'pointer');
    try {
      const ring = ringOf(getComputedStyle(element).outline, inheritedBy(element));
      assert.deepEqual(ring.missing, []);
      assert.equal(ring.colour, 'transparent', 'the same suppression the app\'s own rings take, because the ring names the app\'s ring colour');
      assert.equal(ring.width, '2px', 'the ring keeps the theme’s width; only its paint is suppressed');
    } finally {
      document.documentElement.removeAttribute('data-input-modality');
      await act(async () => { element.blur(); });
    }
  });

  // The page is taken down once its tests have run; code at the top of this file runs before they do.
  after(async () => { await act(async () => { root.unmount(); }); });
}
