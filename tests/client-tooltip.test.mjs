import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { placeTooltip } from '../src/client/ui-pure.js';

// The plugin's copy of the app's Tooltip (src/client/native-overlays.js), as DSH 0.3.0-rc.1 draws it (dsh-client-ui-primitives/src/client/
// Tooltip.tsx with tooltip-placement.ts): where the bubble goes, worked out from measured boxes, and the bubble itself in a real DOM — raised
// by a hover after its delay or by a focus that came from the keyboard, kept while either lasts, dismissed by a click, a blur or a disabling,
// and never raised by a touch or over a disabled anchor. jsdom has no popover and no layout: the page here gives the bubble its size through
// the resize observer and the anchor its place, as a browser would.
// Opt in with DSH_UI_DEPS, a directory whose node_modules hold react, react-dom and jsdom.

const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (uiDeps) registerHooks({
  resolve(specifier, context, next) {
    return /^(react|react-dom|scheduler)(\/|$)/.test(specifier) ? next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href }) : next(specifier, context);
  },
  load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context); },
});
const needs = uiDeps ? {} : { skip: 'needs DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' };

const anchor = { left: 400, right: 428, top: 300, bottom: 328 };

test('a bubble goes beside its anchor on the side asked for, then on the opposite side, then on a perpendicular one, and never past the viewport', () => {
  // tooltip-placement.ts: the asked side first, 8px under a vertical anchor and centred on it.
  assert.deepEqual(placeTooltip({ anchor, width: 120, height: 26, viewportWidth: 1000, viewportHeight: 800, side: 'bottom', align: 'center', gap: 8 }),
    { left: 354, top: 336, side: 'bottom', width: 120, height: 26, overflow: false });
  // With `end`, the bubble's right edge is the anchor's.
  assert.equal(placeTooltip({ anchor, width: 120, height: 26, viewportWidth: 1000, viewportHeight: 800, side: 'bottom', align: 'end', gap: 8 }).left, 308);
  // Too low for a bubble under the anchor: it goes above.
  const low = { ...anchor, top: 780, bottom: 808 };
  assert.equal(placeTooltip({ anchor: low, width: 120, height: 26, viewportWidth: 1000, viewportHeight: 800, side: 'bottom', align: 'center', gap: 8 }).side, 'top');
  // A horizontal ask: 10px to the right, centred; a side that does not fit gives way to its opposite, then to the vertical sides.
  const right = placeTooltip({ anchor, width: 120, height: 26, viewportWidth: 1000, viewportHeight: 800, side: 'right', align: 'center', gap: 8 });
  assert.deepEqual([right.left, right.top, right.side], [438, 301, 'right']);
  const nearEdge = { left: 990, right: 998, top: 300, bottom: 308 };
  assert.equal(placeTooltip({ anchor: nearEdge, width: 120, height: 26, viewportWidth: 1000, viewportHeight: 800, side: 'right', align: 'center', gap: 8 }).side, 'left');
  // Nothing fits: the asked side, bounded by the viewport's 12px margins, with the size capped.
  const tall = placeTooltip({ anchor, width: 2000, height: 900, viewportWidth: 1000, viewportHeight: 800, side: 'bottom', align: 'center', gap: 8 });
  assert.deepEqual(tall, { left: 12, top: 12, side: 'bottom', width: 976, height: 776, overflow: true });
  assert.equal(placeTooltip({ anchor, width: 0, height: 0, viewportWidth: 0, viewportHeight: 0, side: 'top', align: 'center', gap: 8 }).overflow, true, 'and in no viewport at all');
});

test('the bubble is raised by a hover after its delay or by a keyboard focus, kept while either lasts, and dismissed by a click, a blur, a disabling or a touch', needs, async t => {
  const { JSDOM } = createRequire(join(uiDeps, 'package.json'))('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1/' });
  // jsdom has no pointer event; the page's own stands in, carrying what React reads of it.
  dom.window.PointerEvent = class PointerEvent extends dom.window.MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; } };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'FocusEvent']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The page's popover, which jsdom has not: shown and hidden as a browser would, and recorded.
  const raised = [];
  dom.window.HTMLElement.prototype.showPopover = function () { raised.push(['show', this]); };
  dom.window.HTMLElement.prototype.hidePopover = function () { raised.push(['hide', this]); };
  // The bubble's size, as the resize observer would measure it; the anchor's place, as the page would lay it out.
  const observers = [];
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; observers.push(this); } observe(target) { this.target = target; } disconnect() { this.disconnected = true; } };
  let box = { ...anchor };
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () { return { ...box, width: box.right - box.left, height: box.bottom - box.top, x: box.left, y: box.top }; };
  Object.defineProperty(dom.window, 'innerWidth', { value: 1000, configurable: true }); Object.defineProperty(dom.window, 'innerHeight', { value: 800, configurable: true });
  const React = await import('react');
  const { act } = React, { createRoot } = await import('react-dom/client');
  const { h, ui } = await import('../src/client/shared.js');
  // The bubble's delay is the anchor's own prop (40 ms here) and the time is real: the page waits outside React's act, and the next act
  // draws what the timer asked for.
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  const clicks = [], enters = [];
  const ownRef = React.createRef();
  const render = (props, extra) => act(async () => { root.render(h(ui.Tooltip, { label: '删除排队消息', side: 'bottom', delayMs: 40, ...props, children: h('button', { ref: ownRef, type: 'button', 'aria-label': '删除排队消息',
    onClick: () => clicks.push(1), onPointerEnter: () => enters.push(1), ...extra }) })); });
  const button = () => container.querySelector('button');
  const bubble = () => container.querySelector('[role="tooltip"]');
  // React hears a hover as the pointer's over and out of the anchor, and a focus as the document's focusin and focusout.
  const pointer = (type, pointerType) => act(async () => { button().dispatchEvent(new dom.window.PointerEvent(type, { bubbles: true, pointerType })); });
  const hover = () => pointer('pointerover', 'mouse');
  // The delay passes, and the page draws what the timer asked for.
  const settle = () => act(async () => { await pause(70); });
  try {
    await render({});
    assert.equal(ownRef.current, button(), "the anchor's own ref reaches the anchor");
    assert.ok(bubble() === null, 'nothing is raised while the anchor is only drawn');
    // A hover raises nothing before its delay, then the bubble — under the anchor, centred, made visible once its size is known.
    await hover();
    assert.ok(bubble() === null, 'not before the delay has passed');
    assert.deepEqual(enters, [1], "the anchor's own handler ran first");
    await settle();
    let el = bubble();
    assert.ok(el, 'then the bubble'); assert.equal(el.getAttribute('role'), 'tooltip'); assert.equal(el.textContent, '删除排队消息');
    assert.equal(el.getAttribute('popover'), 'manual'); assert.equal(el.getAttribute('data-side'), 'bottom');
    assert.equal(el.style.visibility, 'hidden', 'kept invisible until the observer has given its size');
    // Compared one by one: a deep comparison of a DOM node walks the whole page.
    assert.equal(raised.length, 1, 'raised once'); assert.equal(raised[0][0], 'show', 'and raised into the top layer, in place of the app\u2019s portal'); assert.equal(raised[0][1], el);
    await act(async () => { observers.at(-1).callback([{ borderBoxSize: [{ inlineSize: 120, blockSize: 26 }] }]); });
    // As the app places it: the bubble's centre under the anchor's centre (the sheet's translateX(-50%) takes half its width back), its top 8px under the anchor.
    assert.equal(el.style.visibility, 'visible'); assert.equal(el.style.left, '414px', 'the anchor\u2019s centre'); assert.equal(el.style.top, '336px', '8px under the anchor');
    // A hover that leaves takes it away at once.
    await pointer('pointerout', 'mouse');
    assert.equal(bubble(), null); assert.ok(raised.at(-1)[0] === 'hide' && raised.at(-1)[1] === el, 'and lowers it');
    // A touch raises nothing.
    await pointer('pointerover', 'touch'); await pause(80); await act(async () => {});
    assert.ok(bubble() === null, 'a touch is not a hover');
    await pointer('pointerout', 'touch');
    // A touch's press on the anchor, while a bubble is shown for another reason, takes it away — the app's own guard for a tap.
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
    await act(async () => { observers.at(-1).callback([{ borderBoxSize: [{ inlineSize: 120, blockSize: 26 }] }]); });
    assert.equal(bubble().style.visibility, 'visible');
    await act(async () => { button().dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })); });
    assert.ok(bubble() === null, 'a touch\u2019s press takes the bubble away');
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab' })); });
    // The page's resize places the bubble again from the anchor's new place, as the app's does.
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
    await act(async () => { observers.at(-1).callback([{ borderBoxSize: [{ inlineSize: 120, blockSize: 26 }] }]); });
    assert.equal(bubble().style.visibility, 'visible');
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('resize')); });
    assert.equal(bubble().style.visibility, 'visible', 'a resize keeps it shown, placed again');
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); });
    assert.ok(bubble() === null);
    // A focus that came from the keyboard raises it without a delay; one that came from the pointer does not.
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
    assert.ok(bubble(), 'a keyboard focus raises the bubble');
    await act(async () => { observers.at(-1).callback([{ borderBoxSize: [{ inlineSize: 120, blockSize: 26 }] }]); });
    assert.equal(bubble().style.visibility, 'visible');
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); });
    assert.ok(bubble() === null, 'a blur takes it away when nothing else holds it');
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('pointerdown')); });
    // jsdom's Event carries no pointerType; the modality reads it as undefined, which is still "a pointer was pressed".
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
    assert.ok(bubble() === null, 'a focus that follows a pointer\u2019s press raises nothing: the person is not reading names');
    await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab' })); });
    // Hovering and focused at once: the bubble stays until both are gone.
    await hover(); await settle(); await act(async () => { button().dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
    assert.ok(bubble());
    await pointer('pointerout', 'mouse');
    assert.ok(bubble() === null, 'a pointer leaving withdraws it even while the anchor is focused, as in the app');
    // A click runs the anchor's own action and dismisses the bubble; the click's focus raises nothing.
    await hover(); await settle();
    assert.ok(bubble());
    await act(async () => { button().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    assert.deepEqual(clicks, [1]); assert.ok(bubble() === null, 'the click dismisses the bubble');
    // Disabling while hovered drops a bubble already shown, and a disabled anchor raises nothing; its own hint stays a `title`.
    await hover(); await settle();
    assert.ok(bubble());
    await render({ disabled: true }, { title: '包含非文本内容，暂不支持编辑' });
    assert.ok(bubble() === null, 'disabling drops the bubble without a pointer leaving');
    await pointer('pointerout', 'mouse'); await hover(); await settle();
    assert.ok(bubble() === null, 'and a disabled anchor raises none');
    assert.equal(button().title, '包含非文本内容，暂不支持编辑', 'the hint of a button that cannot be used is its title, as in the app');
    // Enabled again, the bubble comes back; and a pending show is cancelled when the pointer leaves before the delay.
    await pointer('pointerout', 'mouse');
    await render({ disabled: false }, { title: undefined });
    await pointer('pointerover', 'mouse'); await pause(10); await pointer('pointerout', 'mouse'); await pause(60); await act(async () => {});
    assert.ok(bubble() === null, 'a hover shorter than the delay raises nothing after it');
    // An anchor that leaves no room below has its bubble above.
    box = { left: 400, right: 428, top: 780, bottom: 808 };
    await hover(); await settle();
    await act(async () => { observers.at(-1).callback([{ borderBoxSize: [{ inlineSize: 120, blockSize: 26 }] }]); });
    assert.equal(bubble().dataset.side, 'top', 'placed above the anchor'); assert.equal(bubble().style.top, '772px', 'its bottom edge 8px above the anchor (the sheet lifts it by its height)');
    box = { ...anchor };
    // Unmounting lowers what it raised.
    const last = bubble();
    await act(async () => { root.render(null); });
    assert.equal(bubble(), null); assert.equal(raised.at(-1)[0], 'hide'); assert.equal(raised.at(-1)[1], last);
  } finally {
    await act(async () => { root.unmount(); });
    delete dom.window.HTMLElement.prototype.showPopover; delete dom.window.HTMLElement.prototype.hidePopover;
  }
});

test('a tooltip drawn inside another withdraws the outer one while its own bubble is shown, and the outer one comes back after it', needs, async t => {
  const { JSDOM } = createRequire(join(uiDeps, 'package.json'))('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1/' });
  dom.window.PointerEvent = class PointerEvent extends dom.window.MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; } };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const React = await import('react');
  const { act } = React, { createRoot } = await import('react-dom/client');
  const { h, ui } = await import('../src/client/shared.js');
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  const bubbles = () => [...container.querySelectorAll('[role="tooltip"]')].map(node => node.textContent);
  const over = target => act(async () => { target.dispatchEvent(new dom.window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })); });
  // The pointer leaves one element for another: the event says which one, and only what it leaves is told.
  const out = (target, to = null) => act(async () => { target.dispatchEvent(new dom.window.PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: to })); });
  try {
    // The app's nesting (Tooltip.tsx, TooltipSuppression): the outer tooltip's anchor is a box, the inner one's a button inside it.
    await act(async () => { root.render(h(ui.Tooltip, { label: 'outer' }, h('div', null, h(ui.Tooltip, { label: 'inner' }, h('button', { type: 'button' }, 'x'))))); });
    const box = container.querySelector('div'), button = container.querySelector('button');
    await over(box);
    assert.deepEqual(bubbles(), ['outer'], 'entering the box raises the outer bubble');
    // The pointer goes on into the button: both tooltips are told of the entry, and the inner one's bubble withdraws the outer one's.
    await over(button);
    assert.deepEqual(bubbles(), ['inner'], 'only the inner bubble is shown while it is');
    await out(button, box);
    assert.deepEqual(bubbles(), ['outer'], 'once it is gone the outer bubble is back: the pointer is still within the box');
    await out(box);
    assert.deepEqual(bubbles(), [], 'and leaving the box takes it away');
  } finally { await act(async () => { root.unmount(); }); }
});
