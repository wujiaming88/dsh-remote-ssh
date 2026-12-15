import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parse} from 'acorn';

const source = await readFile(new URL('../src/client/native-controls.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/client/native-controls.css', import.meta.url), 'utf8');
const clock = await readFile(new URL('../src/client/ongoing-loader-clock.js', import.meta.url), 'utf8');
const ast = parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
// Evaluate only the pure adapters selected by AST; never load React, the browser
// entry, or a renderer. No simulated DOM/component execution is involved.
const pureNames = ['buttonControlProps', 'inputControlProps', 'stateDotSize'];
const pureDeclarations = ast.body.flatMap(node => node.type === 'ExportNamedDeclaration' &&
  pureNames.includes(node.declaration?.id?.name) ? [node.declaration] : []);
const joinDeclaration = ast.body.find(node => node.type === 'VariableDeclaration' && node.declarations[0]?.id.name === 'join');
const {buttonControlProps, inputControlProps, stateDotSize} = new Function(
  [joinDeclaration, ...pureDeclarations].map(node => source.slice(node.start, node.end)).join('\n') +
  `\nreturn {${pureNames.join(',')}};`)();
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (node.type) visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object') walk(value, visit);
  }
}

test('copied control factory exposes six native copies and a local select-shell adapter', () => {
  // The icons, and the loader's clock copied whole from the app (ongoingLoaderClock.ts); nothing of the app is loaded at runtime.
  assert.deepEqual(ast.body.filter(node => node.type === 'ImportDeclaration').map(node => node.source.value), ['./native-icons.js', './ongoing-loader-clock.js']);
  let members;
  walk(ast, node => {
    if (node.type === 'ReturnStatement' && node.argument?.type === 'ObjectExpression' &&
        node.argument.properties.some(property => property.key?.name === 'Button')) {
      members = node.argument.properties.map(property => property.key.name);
    }
  });
  assert.deepEqual(members, ['Button', 'Input', 'SelectField', 'Checkbox', 'Tag', 'StateDot', 'Switch']);
  assert.doesNotMatch(source, /(?:require\(|import\(|document\.|querySelector|innerHTML)/);
  assert.match(source, /Original symbols: Button Pi, Input DH, Checkbox cb, Tag Ep, StateDot zd/);
  // Every copy follows DSH 0.3.0-rc.1's own source; the 0.2.2-rc.5 bundle it was first read from is named only as history.
  assert.match(source, /Checkbox, StateDot, Input, Button, Tag and Switch follow the source of DSH 0\.3\.0-rc\.1, dsh-client-ui-primitives\/src\/client\//);
  // The Switch was copied in 3.0.0-rc.151 for the settings' boolean rows, from the app's own Switch, with both its files named.
  assert.match(source, /Switch\.tsx\s+\(aba5d3768581ddb095c46067ee413b7db08c292e8c7a82568f9c50ce4f9626ac\) with Switch\.module\.css\s+[/*\s]+\(74229d867e805e0bb52e921bce35049e94b34a3ebb8997aaf2de9e6a1fcd456b\)/);
  assert.match(css, /Switch\.module\.css 74229d867e805e0bb52e921bce35049e94b34a3ebb8997aaf2de9e6a1fcd456b/,'the sheet names its source too');
  // Switch.module.css, by value: a 36×20 track with a 16px thumb that moves 16px when checked; the look keys off aria-checked.
  assert.match(css,/\.rssh-native-switch \{[^}]*width: 36px;[^}]*height: 20px;[^}]*padding: 2px;[^}]*border-radius: 999px;[^}]*background: var\(--dsw-alias-border-l3\)/);
  assert.match(css,/\.rssh-native-switch\[aria-checked='true'\] \{\s*background: var\(--dsw-alias-brand-primary\);/);
  assert.match(css,/\.rssh-native-switch-thumb \{[^}]*width: 16px;[^}]*height: 16px;[^}]*border-radius: 50%;[^}]*transition: transform 120ms ease;/);
  assert.match(css,/\.rssh-native-switch\[aria-checked='true'\] \.rssh-native-switch-thumb \{\s*transform: translateX\(16px\);/);
  assert.match(css,/\.rssh-native-switch:disabled \{\s*cursor: default;\s*opacity: 0\.5;/);
  assert.match(source, /Button\.module\.css\s+[\/*\s]+\(90183bb1a427e52cecbf08981e51177f12b3a97d61bb5f50446be49c1975ed3d\)/);
  assert.match(source, /Tag\.module\.css\s+[\/*\s]+\(ac135f028674d5bce37a2617902c86d5934b299742536056a2abc5e99583764e\)/);
  assert.doesNotMatch(source, /have\s+not been re-read against 0\.3\.0/);
  assert.match(clock, /COPY: DSH 0\.3\.0-rc\.1 dsh-client-ui-primitives\/src\/client\/ongoingLoaderClock\.ts/);
  assert.doesNotMatch(clock, /^import /m);
});

test('button adapter preserves loading, event, form and legacy default contracts', () => {
  const click = () => {};
  const props = buttonControlProps({loading: true, disabled: false, icon: 'x', children: 'Save',
    iconOnly: true, block: true, style: {color: 'inherit'}, className: 'extra', onClick: click,
    type: 'submit', 'aria-label': 'Save'});
  assert.equal(props.type, 'submit');
  assert.equal(props.disabled, true);
  assert.equal(props['aria-busy'], true);
  assert.equal(props.onClick, click);
  assert.equal(props['aria-label'], 'Save');
  assert.equal(props.className, 'rssh-native-button rssh-native-button-outline rssh-native-button-md extra');
  assert.deepEqual(props.style, {width: '100%', color: 'inherit'});
  for (const key of ['loading', 'icon', 'children', 'iconOnly', 'block']) assert.equal(key in props, false);
  assert.equal(buttonControlProps({disabled: true}).disabled, true);
  assert.equal(buttonControlProps({'aria-busy': true})['aria-busy'], true);
});

test('input adapter retains actual input attributes without leaking custom props', () => {
  const onChange = () => {};
  const props = inputControlProps({className: 'layout', icon: 'icon', prefix: 'prefix', suffix: 'suffix',
    size: 'sm', error: true, value: '', disabled: true, onChange, 'data-modal-autofocus': 'true'});
  assert.equal(props.className, 'rssh-native-input');
  assert.equal(props.type, 'text');
  assert.equal(props.size, undefined);
  assert.equal(props['aria-invalid'], true);
  assert.equal(props.disabled, true);
  assert.equal(props.onChange, onChange);
  assert.equal(props['data-modal-autofocus'], 'true');
  for (const key of ['icon', 'prefix', 'suffix', 'error']) assert.equal(key in props, false);
  assert.equal(inputControlProps({size: 20, type: 'number'}).size, 20);
  assert.equal(inputControlProps({'aria-invalid': true})['aria-invalid'], true);
});

test('checkbox draws its own check and dash around the native input, keeping the checked callback and the label', () => {
  const checkbox = source.slice(source.indexOf('function Checkbox('), source.indexOf('function Tag('));
  assert.match(checkbox, /h\('label'/);
  assert.match(checkbox, /h\('input'/);
  assert.match(checkbox, /type: 'checkbox', checked, disabled/);
  assert.match(checkbox, /onChange\?\.\(event\.target\.checked\)/);
  assert.match(checkbox, /h\('span', null, label == null \? children : label\)/);
  // DSH 0.3.0-rc.1, Checkbox.tsx: a control holds the input, a 12px check and a dash; the input's own
  // indeterminate state — the mixed state of a group toggle — shows the dash instead of the check.
  assert.match(checkbox, /h\('span', \{className: 'rssh-native-control'\},\s*h\('input', \{...props, type: 'checkbox', checked, disabled,\s*ref: element => \{ if \(element !== null\) element\.indeterminate = indeterminate; \},/);
  assert.match(checkbox, /h\('span', \{className: 'rssh-native-mark', 'aria-hidden': 'true'\}, h\(NativeIcon, \{name: 'check-outline', size: 12\}\)\),\s*h\('span', \{className: 'rssh-native-dash', 'aria-hidden': 'true'\}\)\)/);
  // The checked box is filled with the primary fill, not an accent colour, and the check is the app's own outline check.
  assert.match(css, /\.rssh-native-checkbox input\s*\{\s*appearance: none;[^}]*width: 16px;[^}]*border: 0\.5px solid var\(--dsw-alias-border-l4\);[^}]*border-radius: var\(--dsw-radius-xs\);[^}]*background: var\(--dsw-alias-bg-layer-1\);/);
  assert.match(css, /\.rssh-native-checkbox input:checked,\s*\.rssh-native-checkbox input:indeterminate \{\s*border-color: var\(--dsw-alias-button-primary-fill\);\s*background: var\(--dsw-alias-button-primary-fill\);/);
  assert.match(css, /\.rssh-native-mark \{[^}]*width: 12px;[^}]*height: 12px;[^}]*visibility: hidden;/);
  assert.match(css, /\.rssh-native-checkbox input:checked:not\(:indeterminate\) \+ \.rssh-native-mark \{\s*visibility: visible;/);
  assert.match(css, /\.rssh-native-dash \{[^}]*width: 8px;[^}]*height: 2px;/);
  assert.match(css, /\.rssh-native-checkbox input:indeterminate ~ \.rssh-native-dash \{\s*visibility: visible;/);
  assert.match(css, /\.rssh-native-checkbox input:focus-visible \{\s*outline: var\(--dsw-focus-ring-width\) solid var\(--dsw-focus-ring-color, var\(--dsw-alias-state-business-primary\)\);/);
  assert.doesNotMatch(css, /accent-color/);
});

test('StateDot draws ongoing as the source\'s CSS loader on a shared clock, other states as dots, and keeps the plugin\'s label', () => {
  assert.equal(stateDotSize('ongoing'), 14);
  assert.equal(stateDotSize('done'), 10);
  assert.equal(stateDotSize('error', 20), 20);
  const loader = source.slice(source.indexOf('function OngoingLoader('), source.indexOf('const Button ='));
  // DSH 0.3.0-rc.1, StateDot.tsx (OngoingLoader): a track, and a rotor of two half-width clip windows each holding an arc.
  assert.match(loader, /h\('span', \{className: 'rssh-native-spinner-track'\}\),\s*h\('span', \{className: 'rssh-native-spinner-rotor'\},\s*h\('span', \{className: 'rssh-native-spinner-clip', 'data-side': 'left'\}, h\('span', \{className: 'rssh-native-spinner-arc'\}\)\),\s*h\('span', \{className: 'rssh-native-spinner-clip', 'data-side': 'right'\}, h\('span', \{className: 'rssh-native-spinner-arc'\}\)\)\)\);/);
  // The stroke and the inset keep the spinner SVG's proportions: 2 and 10.5 of 24 units.
  assert.match(loader, /'--rssh-state-dot-stroke': `\$\{edge \/ 12\}px`, '--rssh-state-dot-inset': `\$\{edge \/ 16\}px`/);
  assert.match(loader, /className: join\('rssh-native-spinner', className\),\s*'data-state': 'ongoing'/);
  // useOngoingLoaderClock.ts: one clock per loader, started when its root is attached and stopped when it goes.
  assert.match(loader, /useOngoingLoaderClock\(root\)/);
  assert.match(source, /const clock = new OngoingLoaderClock\(element\);\s*clock\.start\(\);\s*return \(\) => \{ clock\.stop\(\); \};/);
  assert.match(source, /if \(state === 'ongoing'\) return h\(OngoingLoader, \{edge: pixels, className, style, accessible, title\}\);/);
  // The plugin's label gives the dot a name; without one it is hidden from assistive technology, as the app's is.
  assert.match(source, /'aria-hidden': label \? undefined : true, 'aria-label': label/);
  assert.match(source, /role: label \? 'img' : undefined/);
  assert.match(source, /appearance === 'step' \? 'rssh-native-step' : 'rssh-native-dot'/);
  assert.doesNotMatch(source, /viewBox|getAnimations|animation\.startTime/);
  // The clock's own names are the plugin's; nothing else of it changed on the way from the source.
  assert.match(clock, /const PHASE_PROPERTY = '--rssh-state-dot-phase';/);
  assert.match(clock, /const RESTART_ATTRIBUTE = 'data-state-dot-restart';/);
  assert.match(clock, /const LOADER_PERIOD_MS = 1500/);
  // StateDot.module.css: the ring's layers, their phase, the restart suspension, forced colors and reduced motion.
  assert.match(css, /\.rssh-native-spinner \{\s*display: inline-block;\s*flex: none;\s*color: var\(--dsw-alias-label-tertiary\);/);
  assert.match(css, /:where\(\.rssh-native-spinner\) \{\s*position: relative;/);
  assert.match(css, /\.rssh-native-spinner-track,\s*\.rssh-native-spinner-arc \{[^}]*border: var\(--rssh-state-dot-stroke\) solid currentColor;/);
  assert.match(css, /\.rssh-native-spinner-track \{\s*inset: var\(--rssh-state-dot-inset\);\s*opacity: 0\.25;/);
  assert.match(css, /\.rssh-native-spinner-rotor \{\s*position: absolute;\s*inset: 0;\s*animation: rssh-native-state-dot-rotate 1\.5s linear infinite;\s*animation-delay: var\(--rssh-state-dot-phase, 0ms\);/);
  assert.match(css, /\.rssh-native-spinner-arc \{\s*top: var\(--rssh-state-dot-inset\);\s*width: calc\(200% - 2 \* var\(--rssh-state-dot-inset\)\);/);
  assert.match(css, /@keyframes rssh-native-state-dot-breathe-left \{\s*0%, 100% \{ transform: rotate\(99deg\); \}\s*50% \{ transform: rotate\(62\.5deg\); \}\s*\}/);
  assert.match(css, /@keyframes rssh-native-state-dot-breathe-right \{\s*0%, 100% \{ transform: rotate\(-99deg\); \}\s*50% \{ transform: rotate\(-62\.5deg\); \}\s*\}/);
  assert.match(css, /\.rssh-native-spinner\[data-state-dot-restart\] \.rssh-native-spinner-rotor,\s*\.rssh-native-spinner\[data-state-dot-restart\] \.rssh-native-spinner-arc \{\s*animation-name: none;/);
  assert.match(css, /@media \(forced-colors: active\) \{[^@]*\.rssh-native-spinner-clip\[data-side=left\] \.rssh-native-spinner-arc \{\s*border-color: CanvasText transparent transparent CanvasText;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.rssh-native-spinner-rotor,\s*\.rssh-native-spinner-clip\[data-side=left\] \.rssh-native-spinner-arc,\s*\.rssh-native-spinner-clip\[data-side=right\] \.rssh-native-spinner-arc \{\s*animation: none;\s*will-change: auto;/);
  assert.doesNotMatch(css, /stroke-dasharray|<svg/);
});

test('copied CSS is namespaced, theme-based and retains original control geometry', () => {
  assert.doesNotMatch(css, /\._\w|var\(--dsh-(?!hairline-width, 0\.5px\))|#[0-9a-f]{3,8}\b|rgba?\(/i);
  // Theme tokens; the loader's own three variables, which the component sets on its own element (native-controls.js);
  // and the one variable of the app the outline button's stroke reads, always with the value the app falls back to.
  const own = ['--rssh-state-dot-stroke', '--rssh-state-dot-inset', '--rssh-state-dot-phase', '--dsh-hairline-width'];
  for (const token of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(token[1].startsWith('--dsw-') || own.includes(token[1]), token[1]);
  assert.equal((css.replace(/\/\*[\s\S]*?\*\//g, '').match(/--dsh-hairline-width/g) || []).length, 1, 'the app\u2019s hairline width is read in one place only');
  // Button.module.css .outline: the stroke is the hairline the theme publishes for the document, in the outline colour, each with the app's fallback.
  assert.match(css, /\.rssh-native-button-outline \{\s*border: \.5px solid transparent;\s*background: transparent;\s*box-shadow: inset 0 0 0 var\(--dsh-hairline-width, 0\.5px\) var\(--dsw-button-outline-color, var\(--dsw-alias-border-l3\)\);\s*\}/);
  assert.doesNotMatch(css, /inset 0 0 0 \.5px var\(--dsw-alias-border-l3\)/, 'no fixed half-pixel stroke: on a 1× screen the app\u2019s outline is a whole pixel');
  assert.match(css, /\.rssh-native-button-md\s*\{\s*height: 36px/);
  assert.match(css, /\.rssh-native-button-sm\s*\{\s*height: 28px/);
  assert.match(css, /\.rssh-native-input-wrap\s*\{[^}]*height: 32px/);
    assert.match(css, /\.rssh-native-input-wrap\s*\{[^}]*box-sizing: border-box/);
    assert.match(css, /\.rssh-native-select\s*\{[^}]*width: 100%;[^}]*height: 100%/);
    assert.match(css, /\.rssh-native-select-chevron\s*\{[^}]*position: absolute;[^}]*pointer-events: none/);
  assert.match(css, /\.rssh-native-checkbox input\s*\{[^}]*width: 16px/);
  assert.match(css, /\.rssh-native-checkbox\s*\{[^}]*gap: 8px/);
  // Input.module.css: the placeholder reads as tertiary text, and a coarse pointer gets 16px.
  assert.match(css, /\.rssh-native-input::placeholder\s*\{\s*color: var\(--dsw-alias-label-tertiary\);/);
  assert.match(css, /@media \(pointer: coarse\) \{\s*\.rssh-native-input \{\s*font-size: 16px;/);
  for (const tone of ['outline', 'solid', 'neutral', 'quiet', 'success', 'info', 'warning', 'danger']) {
    assert.ok(css.includes(`.rssh-native-tag[data-tone=${tone}]`));
  }
  // Tag.tsx: the read-only default is the hairline outline; the plugin's two tags that name no tone say they are neutral facts.
  assert.match(source, /function Tag\(\{tone = 'outline', className, children, \.\.\.props\}\)/);
});

test('the plugin\u2019s two tags that once took the default now say they are neutral facts', async () => {
  for (const [file, source] of [['settings.js', 'rssh.settings.kerberos'], ['forwards.js', 'fw.reverse']]) {
    const code = await readFile(new URL('../src/client/' + file, import.meta.url), 'utf8');
    assert.match(code, new RegExp("h\\(ui\\.Tag, ?\\{ ?tone: ?'neutral' ?\\}, ?t\\([^)]*'" + source));
    assert.doesNotMatch(code, /h\(ui\.Tag, ?null,/, file + ': no tag left to the default');
  }
});
