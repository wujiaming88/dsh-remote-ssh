import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {runInThisContext} from 'node:vm';
import {menuPosition, menuInitialFocus, placeTooltip, pointerModality, text} from '../src/client/ui-pure.js';

const source = readFileSync(new URL('../src/client/native-overlays.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/client/native-overlays.css', import.meta.url), 'utf8');
const ast = parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
Object.assign(globalThis, {text, menuPosition, menuInitialFocus, placeTooltip, pointerModality});
const nativeExecutable = source.replace(/^import .*;$/gm, row => ' '.repeat(row.length)).replace(/^export /gm, '       ') + '\ncreateNativeOverlays;';
const createOverlays = runInThisContext(nativeExecutable, {filename: new URL('../src/client/native-overlays.js', import.meta.url).href});
function collect(node, predicate, result = []) {
  if (!node || typeof node !== 'object') return result;
  if (predicate(node)) result.push(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => collect(child, predicate, result));
    else if (value && typeof value === 'object') collect(value, predicate, result);
  }
  return result;
}
function functionNode(name) {
  return collect(ast, node => node.type === 'FunctionDeclaration' && node.id.name === name)[0];
}
function compile(node, scope) {
  return Function(...Object.keys(scope), 'return (' + source.slice(node.start, node.end) + ')')(...Object.values(scope));
}
function controller(name, scope) { return compile(functionNode(name), scope); }
function propertyFunction(name, owner) {
  return collect(owner || ast, node => node.type === 'Property' && node.key.name === name && node.value.type === 'FunctionExpression');
}
function key(key, extra = {}) {
  return {key, prevented: false, defaultPrevented: false, stopped: false,
    preventDefault() { this.prevented = true; this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra};
}
// These are isolated controller inputs, not a React/DOM renderer. Tests compile
// the actual AST functions and exercise their event/state contracts directly.
function keyboard(role = 'menu') {
  const doc = {activeElement: null}, focused = [], closed = [];
  const nodes = ['Alpha', 'Beta', 'Bravo'].map(textContent => ({textContent,
    focus(options) { doc.activeElement = this; focused.push({node: this, options}); }}));
  doc.activeElement = nodes[0];
  let now = 1000;
  const search = {current: {text: '', time: 0}};
  const current = {current: {role}};
  const run = controller('onKeyDown', {current, candidates: () => nodes, panelRef: {current: {ownerDocument: doc}},
    close: restore => closed.push(restore), search, text, Date: {now: () => now}});
  return {run, nodes, doc, focused, closed, search, current, time(value) { now = value; }};
}

test('overlay API uses only local transforms and injected React/control instances', () => {
  const exported = ast.body.find(node => node.type === 'ExportNamedDeclaration');
  assert.equal(exported.declaration.id.name, 'createNativeOverlays');
  assert.deepEqual(exported.declaration.params[1].properties.map(node => node.key.name), ['Button', 'Icon']);
  assert.deepEqual(ast.body.filter(node => node.type === 'ImportDeclaration').map(node => node.source.value), ['./ui-pure.js']);
  assert.match(source, /return \{Menu, Modal, Tooltip\}/);
  assert.doesNotMatch(source, /require\(|document\.body|createPortal|ReactDOM|appendChild|innerHTML|h\('svg'/);
  assert.match(source, /NOT an instance\/import of a Host control/);
  // Which sources the copies follow: DSH 0.3.0-rc.1's own, read from the installation.
  assert.match(source, /DSH 0\.3\.0-rc\.1, dsh-client-ui-primitives\/src\/client\/: Menu\.tsx \(SHA-256[*\s]+aed56ecc915d604b6b2e43dd976c58b6d2d5591650edc767bb7b68c6550e689a\) with MenuRow\.tsx/);
  assert.match(source, /Modal\.tsx \(93f81657161f56f789771552462dee152004ec70444566101f3988327891220b\) for the dialog/);
  assert.match(source, /Tooltip\.tsx \(SHA-256[*\s]+307694298b234aaf661d2a81372cdb6a48c6444c69d6ed8b098dc3028ebe0556\)/);
  // The bubble leaves the queue panel's clipping by the page's own popover, never by a portal: no react-dom is reachable from the bundle.
  assert.match(source, /popover: 'manual'/);assert.match(source, /typeof el\.showPopover === 'function'/);
  assert.doesNotMatch(source, /0\.2\.2-rc\.5/);
});

test('copied DOM keeps native visual hierarchy and icon sizes', () => {
  const modal = source.slice(functionNode('Modal').start, functionNode('Modal').end);
  for (const part of ['content', 'header', 'title', 'close', 'description', 'body', 'footer']) assert.ok(modal.includes('rssh-native-modal-' + part));
  assert.ok(modal.indexOf('rssh-native-modal-content') < modal.indexOf('rssh-native-modal-header'));
  assert.ok(modal.indexOf('rssh-native-modal-body') < modal.indexOf('rssh-native-modal-footer'));
  assert.match(modal, /props\.actions \? h\('div', \{className: 'rssh-native-modal-actions'\}, props\.actions\) : null/);
  assert.ok(modal.indexOf('rssh-native-modal-actions') < modal.indexOf('rssh-native-modal-close'));
  assert.match(modal, /h\('button', \{type: 'button', className: 'rssh-native-modal-close'/);
  assert.match(modal, /name: 'close', size: 14/);
  for (const part of ['material', 'viewport', 'item-wrap', 'item-icon', 'item-label', 'check']) assert.ok(source.includes('rssh-native-menu-' + part));
  assert.match(source, /name: 'check', size: 14/);
  assert.match(source, /role: selectable \? 'menuitemradio' : 'menuitem'/);
  assert.match(source, /'aria-checked': selectable \? selected : undefined/);
  assert.match(source, /item\.description \|\| item\.detail/);
  assert.match(source, /item\.trailing \? h\('span', \{className: 'rssh-native-menu-item-trailing'/);
  assert.match(source, /'data-menu-item-id': item\.id == null \? undefined : String\(item\.id\)/);
  // MenuRow.tsx: a destructive row carries its danger as a state on the row, beside its id; the sheet does the rest.
  assert.match(source, /'data-danger': item\.danger \? '' : undefined,\s*'data-menu-item-id': item\.id == null \? undefined : String\(item\.id\)/);
  assert.match(source, /\[\!!props\.open, props\.focusKey\]/);
});

test('Modal executes header actions and its native dialog focus lifecycle', () => {
  const refs=[];let refIndex=0,layoutEffect,shows=0,closes=0,restored=0,preferredFocus=0,closeCalls=0;
  const previous={isConnected:true,focus(options){assert.deepEqual(options,{preventScroll:true});restored++;}};
  const preferred={focus(){preferredFocus++;}};
  const dialog={open:false,ownerDocument:{activeElement:previous},showModal(){this.open=true;shows++;},close(){this.open=false;closes++;},
    querySelector(selector){assert.match(selector,/data-modal-autofocus/);return preferred;},getBoundingClientRect(){return {left:0,right:100,top:0,bottom:100};}};
  const React={Fragment:'Fragment',createContext:()=>null,useContext:()=>null,useId:()=> 'modal-id',useRef(initial){const index=refIndex++;if(!(index in refs))refs[index]={current:initial};return refs[index];},
    useLayoutEffect(effect){layoutEffect=effect;},createElement(type,props,...children){if(props?.ref)props.ref.current=dialog;
      return {type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}};}};
  const {Modal}=createOverlays(React,{Button:'Button',Icon:'Icon'});
  const render=props=>{refIndex=0;layoutEffect=null;return Modal(props);};
  const action={type:'button',props:{className:'toolbar-action',children:[]}};
  const tree=render({open:true,title:'Preview',description:'Description',closeLabel:'Close',actions:action,
    onClose(){closeCalls++;},children:{type:'div',props:{children:[]}},footer:{type:'div',props:{children:[]}}});
  const find=(root,className)=>{if(!root||typeof root!=='object')return null;if(Array.isArray(root)){for(const value of root){const found=find(value,className);if(found)return found;}return null;}
    if(root.props?.className?.split(' ').includes(className))return root;return find(root.props?.children,className);};
  const header=find(tree,'rssh-native-modal-header'),parts=header.props.children;
  assert.equal(parts[1].props.className,'rssh-native-modal-actions');assert.equal(parts[1].props.children,action);
  assert.equal(parts[2].props.className,'rssh-native-modal-close');assert.equal(find(tree,'rssh-native-modal-body').type,'div');
  const cleanup=layoutEffect();assert.equal(shows,1);assert.equal(preferredFocus,1);
  const cancel=key('Escape');find(tree,'rssh-native-modal').props.onCancel(cancel);assert.equal(cancel.prevented,true);assert.equal(closeCalls,1);
  parts[2].props.onClick();assert.equal(closeCalls,2);cleanup();assert.equal(closes,1);assert.equal(restored,1);
  const withoutActions=render({open:true,closeLabel:'Close',onClose(){}});assert.equal(find(withoutActions,'rssh-native-modal-actions'),null);
  assert.equal(render({open:false,onClose(){}}),null);assert.equal(layoutEffect(),undefined);
});

test('CSS uses scoped native classes, native theme tokens and the source\'s values', () => {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const classNames = [...clean.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map(match => match[1]);
  assert.ok(classNames.length > 30);
  assert.ok(classNames.every(name => name.startsWith('rssh-native-')));
  assert.doesNotMatch(clean, /#[\da-fA-F]{3,8}\b|\._\w+|\.rsui-/);
  // The theme's tokens; the app's published frame inset with its fallback; and the list's own row height, under the plugin's name.
  const own = ['--rssh-menu-row-height'];
  for (const match of clean.matchAll(/var\((--[\w-]+)/g)) {
    assert.ok(match[1].startsWith('--dsw-') || ['--dsh-frame-overlay-top', '--ds-transition-duration', '--ds-ease-in-out'].includes(match[1]) || own.includes(match[1]), match[1]);
  }
  for (const declaration of ['--rssh-menu-row-height: 34px', 'padding: 6px 8px', 'min-height: var(--rssh-menu-row-height)', 'gap: 6px', 'font-size: 13px',
    'padding: 22px 24px 12px', 'width: min(380px, 100%)', 'gap: 20px', 'height: 28px',
    'background: var(--dsw-menu-surface-fill)', 'backdrop-filter: var(--dsw-menu-backdrop-filter)',
    'border-radius: var(--dsw-radius-panel)', 'box-shadow: var(--dsw-elevation-prominent)']) assert.ok(clean.includes(declaration), declaration);
  // Menu.module.css: the destructive row's text, icon and fills.
  assert.match(clean, /\.rssh-native-menu-item\[data-danger\] \{ color: var\(--dsw-alias-state-error-primary\); \}/);
  assert.match(clean, /\.rssh-native-menu-item\[data-danger\] \.rssh-native-menu-item-icon \{ color: var\(--dsw-alias-state-error-primary\); \}/);
  assert.match(clean, /@media \(hover: hover\) \{\s*\.rssh-native-menu-item\[data-danger\]:hover:not\(:disabled\):not\(\[aria-disabled=true\]\) \{\s*background: var\(--dsw-alias-interactive-bg-hover-danger\);/);
  assert.match(clean, /\.rssh-native-menu-item\[data-danger\]:focus-visible:not\(:disabled\) \{\s*background: var\(--dsw-alias-interactive-bg-hover-danger\);\s*outline: none;/);
  assert.doesNotMatch(clean, /\.rssh-native-menu-danger/);
  // Modal.module.css: the header's controls and the footer's actions share the content column's trailing edge; the close button
  // has no padding of its own; a body that follows the header directly sits 8px under it, where one under a description keeps 20px.
  assert.match(clean, /\.rssh-native-modal-close \{[^}]*height: 28px;\s*padding: 0;/);
  assert.match(clean, /\.rssh-native-modal-body \{[^}]*margin-top: 20px;/);
  assert.match(clean, /\.rssh-native-modal-header \+ \.rssh-native-modal-body \{ margin-top: 8px; \}/);
  assert.match(clean, /\.rssh-native-menu\[hidden\] \{ display: none; \}/);
  assert.match(clean, /\.rssh-native-modal::backdrop/);
});

test('the tooltip popover clears the UA inset, margin and border before placement', () => {
  // HTML popover's UA style sets inset: 0, margin: auto and a border. placeTooltip writes left/top and
  // translate(-50%,-100%); with auto margins still there the bubble is recentred far below its anchor.
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const tooltip = clean.match(/\.rssh-native-tooltip\s*\{([^}]*)\}/)[1];
  for (const declaration of ['inset: auto', 'margin: 0', 'border: 0']) assert.ok(tooltip.includes(declaration), declaration);
});

test('keyboard navigation wraps, handles endpoints and restores focus on Escape/Tab', () => {
  const k = keyboard();
  for (const [name, index] of [['ArrowUp', 2], ['ArrowDown', 0], ['End', 2], ['Home', 0]]) {
    const event = key(name); k.run(event); assert.equal(k.doc.activeElement, k.nodes[index]); assert.equal(event.prevented, true);
  }
  const escape = key('Escape'); k.run(escape);
  assert.equal(escape.prevented, true); assert.equal(escape.stopped, true); assert.deepEqual(k.closed, [true]);
  const tab = key('Tab'); k.run(tab); assert.equal(tab.prevented, false); assert.deepEqual(k.closed, [true, true]);
  assert.ok(k.focused.every(call => call.options.preventScroll));
});

test('a pane-specific key controller runs before native dismissal without hijacking defaults', () => {
  const k = keyboard(); let calls = 0;
  k.current.current.onKeyDown = event => { calls++; event.preventDefault(); };
  const drilled = key('Escape'); k.run(drilled);
  assert.equal(calls, 1); assert.equal(drilled.prevented, true); assert.deepEqual(k.closed, []);
  k.current.current.onKeyDown = () => {};
  const root = key('Escape'); k.run(root); assert.equal(calls, 1); assert.deepEqual(k.closed, [true]);
});

test('typeahead accumulates for 600ms, expires, and ignores modifier/space input', () => {
  const k = keyboard();
  k.run(key('b')); assert.equal(k.doc.activeElement, k.nodes[1]);
  k.time(1100); k.run(key('r')); assert.equal(k.doc.activeElement, k.nodes[2]);
  for (const event of [key('x', {ctrlKey: true}), key('x', {altKey: true}), key('x', {metaKey: true}), key(' ')]) k.run(event);
  assert.equal(k.search.current.text, 'br');
  k.time(1800); k.run(key('a')); assert.equal(k.doc.activeElement, k.nodes[0]); assert.equal(k.search.current.text, 'a');
});

test('informational role=dialog cards keep disclosure keys and Tab but dismiss on Escape', () => {
  const k = keyboard('dialog');
  for (const name of ['Tab', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'a']) {
    const event = key(name); k.run(event); assert.equal(event.prevented, false);
  }
  assert.deepEqual(k.focused, []); assert.deepEqual(k.closed, []);
  k.run(key('Escape')); assert.deepEqual(k.closed, [true]);
  const blur = propertyFunction('onBlurCapture')[0].value;
  let closed = 0;
  const anchor = {contains: target => target === 'inside'};
  const run = compile(blur, {current: {current: {role: 'dialog', open: true}}, anchorRef: {current: anchor}, close: () => closed++});
  run({relatedTarget: 'inside'}); assert.equal(closed, 0);
  run({relatedTarget: 'outside'}); assert.equal(closed, 1);
});

test('menu selection preserves prevented clicks, disabled guards and close/refocus', () => {
  const click = propertyFunction('onClick', functionNode('Menu'))[0].value;
  const calls = [], item = {id: 'one', onClick: () => calls.push('item')};
  const run = compile(click, {item, props: {onSelect: id => calls.push(id)}, close: restore => calls.push(restore)});
  item.disabled = true; run({defaultPrevented: false}); assert.deepEqual(calls, []);
  item.disabled = false; run({defaultPrevented: true}); assert.deepEqual(calls, ['item']);
  calls.length = 0; run({defaultPrevented: false}); assert.deepEqual(calls, ['item', 'one', true]);
});

test('candidate controller excludes hidden and aria-disabled nodes', () => {
  let selector;
  const visible = {getAttribute: () => null}, disabled = {getAttribute: () => 'true'}, hidden = {hidden: true, getAttribute: () => null};
  const run = controller('candidates', {panelRef: {current: {querySelectorAll(value) { selector = value; return [visible, disabled, hidden]; }}}});
  assert.deepEqual(run(), [visible]);
  for (const role of ['menuitem', 'menuitemradio', 'menuitemcheckbox']) assert.ok(selector.includes('[role="' + role + '"]:not(:disabled)'));
  assert.ok(selector.includes('a[href]'));
});

test('outside and toggle controllers only dismiss outside owned refs and respect cleanup', () => {
  const calls = [], suppressToggle = {current: false};
  const outside = controller('outside', {anchor: {contains: value => value === 'anchor'}, panel: {contains: value => value === 'panel'}, close: value => calls.push(value)});
  outside({target: 'anchor'}); outside({target: 'panel'}); assert.deepEqual(calls, []);
  outside({target: 'elsewhere'}); assert.deepEqual(calls, [false]);
  const toggle = controller('onToggle', {suppressToggle, close: value => calls.push(value)});
  toggle({newState: 'open'}); toggle({newState: 'closed'}); assert.deepEqual(calls, [false, false]);
  suppressToggle.current = true; toggle({newState: 'closed'}); assert.deepEqual(calls, [false, false]);
  for (const pattern of [/removeEventListener\('beforetoggle', onToggle\)/, /removeEventListener\('pointerdown', outside\)/,
    /removeEventListener\('resize', position\)/, /removeEventListener\('scroll', position, true\)/, /observer\.disconnect\(\)/,
    /panel\.hidePopover\(\)/, /observer\.observe\(anchor\); observer\.observe\(panel\)/]) assert.match(source, pattern);
});

test('position controller retains viewport flip/clamp/end alignment', () => {
  assert.deepEqual(menuPosition({left: 190, right: 220, top: 140, bottom: 160}, {width: 100, height: 60}, {width: 240, height: 180}, 'end'), {left: 120, top: 76});
  const panel = {style: {}, getBoundingClientRect: () => ({width: 100, height: 60})};
  controller('position', {panel, anchor: {getBoundingClientRect: () => ({left: 2, right: 20, top: 1, bottom: 10})},
    win: {innerWidth: 240, innerHeight: 180}, current: {current: {align: 'start'}}, menuPosition})();
  assert.deepEqual(panel.style, {left: '8px', top: '14px'});
});

test('Modal cancellation/backdrop contracts and focus lifecycle remain controlled', () => {
  let closes = 0;
  const closeRef = {current: () => closes++};
  const cancel = compile(propertyFunction('onCancel')[0].value, {closeRef});
  const event = key('Escape'); cancel(event); assert.equal(event.prevented, true); assert.equal(closes, 1);
  const dialog = {getBoundingClientRect: () => ({left: 10, right: 100, top: 10, bottom: 100})};
  const props = {}, dialogRef = {current: dialog};
  const backdrop = compile(propertyFunction('onClick', functionNode('Modal'))[0].value, {props, dialogRef, closeRef});
  backdrop({target: dialog, clientX: 50, clientY: 50}); assert.equal(closes, 1);
  backdrop({target: {}, clientX: 0, clientY: 0}); assert.equal(closes, 1);
  backdrop({target: dialog, clientX: 0, clientY: 0}); assert.equal(closes, 2);
  props.closeOnBackdrop = false; backdrop({target: dialog, clientX: 0, clientY: 0}); assert.equal(closes, 2);
  for (const pattern of [/dialog\.showModal\(\)/, /if \(dialog\.open\) dialog\.close\(\); restoreFocus\(previous\)/,
    /data-modal-autofocus="true"/, /if \(preferred\) preferred\.focus\(\)/, /node\.isConnected/, /'aria-labelledby'/, /'aria-describedby'/,
    /props\.autoFocus !== false/, /menuInitialFocus\(options, current\.current\.focusItemId\)/]) assert.match(source, pattern);
});
