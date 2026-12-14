import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The plugin's copied basic controls as a person uses them — the real components (src/client/native-controls.js), the real
// React and a real DOM — against what DSH 0.3.0-rc.1's own Checkbox, StateDot and Input do:
//   - a checkbox is a label whose control draws its own check and dash around the native input; the input keeps the
//     keyboard, form and change semantics, and its indeterminate state shows the dash;
//   - the ongoing loader is the app's CSS loader: a sized span holding a track and a rotor of two clipped arcs, given its
//     phase by a clock that asks the page for one frame when the loader is drawn and gives it up when the loader goes.
// Opt in with DSH_UI_DEPS, a directory whose node_modules hold react, react-dom and jsdom. jsdom computes no style
// from a sheet and paints no animation: what is read here is the structure the sheets are written against, the style
// the component sets itself, and the frames the clock asks for (given by the test, as a page gives them, or left to
// jsdom, which gives none).

const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (uiDeps) registerHooks({ resolve(specifier, context, next) {
  return /^(react|react-dom|scheduler)(\/|$)/.test(specifier) ? next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href }) : next(specifier, context);
} });
const needs = uiDeps ? {} : { skip: 'needs DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' };

const PERIOD = 1500;

test('a checkbox draws its own control around a native input, reports each change, and shows a dash for a mixed state', needs, async t => {
  const { JSDOM } = createRequire(join(uiDeps, 'package.json'))('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import('react');
  const { act } = React, { createRoot } = await import('react-dom/client');
  const { h, ui } = await import('../src/client/shared.js');
  const changes = [];
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  const box = () => container.querySelector('label.rssh-native-checkbox');
  const input = () => box().querySelector('input');
  try {
    await act(async () => { root.render(h(ui.Checkbox, { checked: false, onChange: next => changes.push(next), label: '同时删除本地副本', title: '本地副本' })); });
    const label = box();
    assert.equal(label.tagName, 'LABEL'); assert.equal(label.getAttribute('title'), '本地副本');
    assert.equal(label.childElementCount, 2, 'the control, then the text');
    const [control, text] = label.children;
    assert.equal(control.className, 'rssh-native-control');
    assert.equal(control.childElementCount, 3, 'the input, its check and its dash');
    const [checkbox, mark, dash] = control.children;
    assert.equal(checkbox.type, 'checkbox'); assert.equal(checkbox.checked, false); assert.equal(checkbox.disabled, false);
    assert.equal(checkbox.indeterminate, false, 'not mixed unless told so');
    assert.equal(mark.className, 'rssh-native-mark'); assert.equal(mark.getAttribute('aria-hidden'), 'true', 'the drawn check is decoration: the input says it');
    assert.ok(mark.querySelector('svg'), 'the app’s own check is drawn in it');
    assert.equal(dash.className, 'rssh-native-dash'); assert.equal(dash.getAttribute('aria-hidden'), 'true'); assert.equal(dash.childElementCount, 0);
    assert.equal(text.tagName, 'SPAN'); assert.equal(text.textContent, '同时删除本地副本');
    // The label names the input; the sheet shows the check over the box once the input is checked.
    // A controlled checkbox: the click asks for the other state, and the input keeps showing what its owner says.
    await act(async () => { checkbox.click(); });
    assert.deepEqual(changes, [true], 'a click reports the state asked for'); assert.equal(checkbox.checked, false, 'until its owner says otherwise');
    await act(async () => { root.render(h(ui.Checkbox, { checked: changes[0], onChange: next => changes.push(next), label: '同时删除本地副本' })); });
    assert.equal(input().checked, true, 'what the owner says is what the input is');
    await act(async () => { input().click(); });
    assert.deepEqual(changes, [true, false], 'and a click on a checked box asks to uncheck it'); assert.equal(input().checked, true);
    // A group whose members are partly checked: the input is mixed, and the dash — not the check — is what the sheet shows.
    await act(async () => { root.render(h(ui.Checkbox, { checked: false, onChange() {}, indeterminate: true, children: [h('b', null, '全部'), ' 会话'] })); });
    assert.equal(input().indeterminate, true, 'the mixed state is the input’s own, as assistive technology reads it');
    assert.equal(box().querySelector('.rssh-native-dash'), box().querySelector('.rssh-native-control').lastElementChild);
    assert.equal(box().lastElementChild.textContent, '全部 会话', 'the words may be given as children instead of a label');
    // What a caller gives the input itself reaches it, as before.
    await act(async () => { root.render(h(ui.Checkbox, { checked: true, onChange() {}, label: '开启', disabled: true, className: 'extra', style: {opacity: 0.9}, modalAutofocus: true, name: 'autoStart', value: 'on' })); });
    assert.equal(input().disabled, true); assert.equal(input().name, 'autoStart'); assert.equal(input().value, 'on');
    assert.equal(input().getAttribute('data-modal-autofocus'), 'true', 'the dialog that owns it focuses it first');
    assert.equal(box().className, 'rssh-native-checkbox extra'); assert.equal(box().style.opacity, '0.9');
  } finally {
    await act(async () => { root.unmount(); });
  }
});

test('the ongoing loader is the app’s CSS loader on its clock, and the other states stay dots', needs, async t => {
  const { JSDOM } = createRequire(join(uiDeps, 'package.json'))('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The page's frames: asked for, run when the test says with the timestamp the test gives, and given up when a clock stops.
  const frames = new Map(); let nextHandle = 1;
  const asked = [];
  const globals = { requestAnimationFrame: callback => { frames.set(nextHandle, callback); asked.push(callback); return nextHandle++; }, cancelAnimationFrame: handle => frames.delete(handle) };
  for (const [key, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else delete globalThis[key]; });
  }
  const React = await import('react');
  const { act } = React, { createRoot } = await import('react-dom/client');
  const { h, ui } = await import('../src/client/shared.js');
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  const all = selector => [...container.querySelectorAll(selector)];
  const phaseOf = element => element.style.getPropertyValue('--rssh-state-dot-phase');
  try {
    await act(async () => { root.render(h('div', null,
      h(ui.StateDot, { state: 'ongoing' }),
      h(ui.StateDot, { state: 'ongoing', size: 20, className: 'beside', style: {marginRight: '4px'}, label: '运行中', title: '远端运行中' }),
      h(ui.StateDot, { state: 'done' }),
      h(ui.StateDot, { state: 'warning', appearance: 'step', label: '等待确认' }),
      h(ui.StateDot, { state: 'done', appearance: 'step' }),
      h(ui.Button, { loading: true, children: '保存' }),
      h('button', { type: 'button' }, h(ui.StateDot, { state: 'idle' })))); });
    const loaders = all('span.rssh-native-spinner');
    assert.equal(loaders.length, 3, 'two dots and the loading button’s icon');
    const [plain, named] = loaders;
    // StateDot.tsx (OngoingLoader): the track, and a rotor of two half-width clip windows each holding an arc.
    for (const loader of loaders) {
      assert.equal(loader.getAttribute('data-state'), 'ongoing');
      assert.deepEqual([...loader.children].map(child => child.className), ['rssh-native-spinner-track', 'rssh-native-spinner-rotor']);
      const rotor = loader.lastElementChild;
      assert.deepEqual([...rotor.children].map(child => [child.className, child.getAttribute('data-side')]), [['rssh-native-spinner-clip', 'left'], ['rssh-native-spinner-clip', 'right']]);
      assert.deepEqual([...rotor.children].map(child => child.firstElementChild.className), ['rssh-native-spinner-arc', 'rssh-native-spinner-arc']);
      assert.ok(loader.style.getPropertyValue('--rssh-state-dot-phase'), 'the clock has written its phase when the loader was drawn');
    }
    // The stroke and the inset keep the spinner SVG's proportions (2 and 10.5 of 24 units), from the glyph's size.
    assert.equal(plain.style.width, '14px'); assert.equal(plain.style.height, '14px');
    assert.equal(plain.style.getPropertyValue('--rssh-state-dot-stroke'), `${14 / 12}px`); assert.equal(plain.style.getPropertyValue('--rssh-state-dot-inset'), `${14 / 16}px`);
    assert.equal(plain.getAttribute('aria-hidden'), 'true', 'a dot with no name says nothing to assistive technology');
    assert.equal(plain.className, 'rssh-native-spinner');
    assert.equal(named.className, 'rssh-native-spinner beside'); assert.equal(named.style.width, '20px'); assert.equal(named.style.marginRight, '4px', 'a caller’s style is kept');
    assert.equal(named.style.getPropertyValue('--rssh-state-dot-stroke'), `${20 / 12}px`);
    assert.equal(named.getAttribute('aria-hidden'), null); assert.equal(named.getAttribute('aria-label'), '运行中'); assert.equal(named.getAttribute('role'), 'img'); assert.equal(named.getAttribute('title'), '远端运行中', 'the plugin’s name for a dot is kept');
    assert.deepEqual(all('.rssh-native-dot').map(dot => [dot.getAttribute('data-state'), dot.getAttribute('aria-hidden'), dot.style.width]), [['done', 'true', '10px'], ['idle', 'true', '10px']]);
    const step = container.querySelector('.rssh-native-step');
    assert.equal(step.getAttribute('role'), 'img'); assert.equal(step.getAttribute('aria-label'), '等待确认'); assert.equal(step.getAttribute('data-state'), 'warning'); assert.ok(step.querySelector('svg') === null, 'a step that is not done is a hollow circle');
    const done = all('.rssh-native-step')[1];
    assert.equal(done.getAttribute('data-state'), 'done'); assert.ok(done.querySelector('svg'), 'a completed step holds the check');
    assert.ok(loaders[2].closest('button').disabled, 'a loading button cannot be pressed');
    // The clock: one frame per loader when it is drawn — the frame that anchors the loader on the document clock.
    assert.equal(frames.size, 3, 'one frame asked for by each loader'); assert.equal(asked.length, 3);
    const phaseBefore = [phaseOf(plain), phaseOf(named)];
    const now = 100_000;
    // The page paints the frame: each callback asked for runs once, with the frame's timestamp, and is no longer pending.
    const paint = timestamp => { const asked = [...frames.values()]; frames.clear(); for (const callback of asked) callback(timestamp); };
    await act(async () => { paint(now); });
    assert.deepEqual([phaseOf(plain), phaseOf(named)], [`-${now % PERIOD}ms`, `-${now % PERIOD}ms`], 'anchored at the frame’s own time, both alike: they turn together');
    assert.notDeepEqual([phaseOf(plain), phaseOf(named)], phaseBefore);
    assert.equal(frames.size, 0, 'an anchored loader asks for nothing more');
    // One loader goes: its clock is stopped, and the others are not touched.
    await act(async () => { root.render(h('div', null, h(ui.StateDot, { state: 'ongoing' }), h(ui.StateDot, { state: 'done' }))); });
    assert.equal(all('span.rssh-native-spinner').length, 1); assert.equal(all('.rssh-native-dot').length, 1);
  } finally {
    await act(async () => { root.unmount(); });
  }
  assert.equal(container.childElementCount, 0, 'unmounted, the loaders leave nothing in the page'); assert.equal(frames.size, 0, 'and no frame asked for');
});
