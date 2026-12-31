// Line coverage for cards.js — the flow cards the conversation is built from — from tests that look at what a
// person gets from each kind of event: what its header says, what opening it shows, which callback fires with
// what, and how missing or odd data is shown (as nothing, never as an invented value).
//
// Rendered into a real DOM, as the file beside this one is; see its note for the two variables and the runtime.

import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-b.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (installed && uiDeps) registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return next(specifier, context);
    if (/^(react|react-dom|scheduler)(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href });
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  },
  load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context); },
});
// The app's interface primitives, which the page asks for by name while it runs (src/client/ui-primitives.js): answered with the
// real package, after the hooks above so that it answers first (tests/helpers/ui-primitives.mjs). Nothing is loaded until a module asks.
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

if (!installed || !uiDeps) {
  test('the conversation\u2019s flow cards are read as a person reads them, rendered into a page', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs the DSH\u2019s Electron as the runtime (ELECTRON_RUN_AS_NODE=1), DSH_INSTALL_DIR and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 180000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'DOMParser']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  // A loader's clock asks the page for one frame when a loader is drawn (ongoing-loader-clock.js); jsdom paints none,
  // and no test here needs one painted, so the request is answered with a frame that never runs.
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const name of ['showPopover', 'hidePopover', 'togglePopover']) dom.window.HTMLElement.prototype[name] = function () {};
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype[name] = function () {};
  globalThis.CustomEvent = dom.window.CustomEvent;

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  // `act` comes from React itself (DSH 0.3.0 runs React 19, under which react-dom/test-utils is deprecated; React 18.3 exports it too).
  const { act } = await import('react');
  const cards = await import('../src/client/cards.js');
  const { PlanPreviewSidebar } = await import('../src/client/plan-preview-sidebar.js');
  const { syncPlanPreviews, installPlanPreviewOpener, planPreviewKey } = await import('../src/client/plan-preview.js');
  const { h, locale } = await import('../src/client/shared.js');
  const { acpBlockLabels, acpItemId } = await import('../src/client/presentation.js');

  // The plugin's words in Chinese, from the shipped tables; a key without an entry would be shown as the key.
  const { default: baseMessages } = await import('../src/client/zh.js');
  const { messages: flowMessages } = await import('../src/client/transcript.js');
  const table = { ...baseMessages, ...flowMessages.zh };
  const t = (key, params) => {
    const template = table[key] ?? key;
    return params ? template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match) : template;
  };
  locale.t = t;
  const labels = acpBlockLabels(t);

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const textContent = (selector, root) => $(selector, root).textContent;
  const texts = (selector, root) => $$(selector, root).map(node => node.textContent);
  const buttonNamed = (name, root) => $$('button', root).find(button => button.textContent.trim() === name || button.getAttribute('aria-label') === name);

  async function mount(element) {
    const container = document.createElement('div'); document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(element); });
    return {
      container,
      rerender: async next => { await act(async () => { root.render(next); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); },
    };
  }
  const fire = (element, event) => act(async () => { element.dispatchEvent(event); });
  const click = element => fire(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const event = (type, init = {}) => new window.Event(type, { bubbles: true, cancelable: true, ...init });
  // A value typed into a controlled field as a browser does: through the field's own value, then the input event.
  async function typeInto(field, value) {
    const prototype = field.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    await act(async () => { Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value); field.dispatchEvent(event('input')); });
  }
  async function choose(select, value) {
    await act(async () => { select.value = value; select.dispatchEvent(event('change')); });
  }
  // Every card opens from one trigger: a button, or the native tool row for a tool.
  async function open(view) {
    const trigger = $('.rssh-flow-toggle', view.container) || $('.rssh-native-tool-row', view.container);
    assert.ok(trigger, 'the card has a trigger');
    await click(trigger);
  }
  const section = (view, className) => $(className ? 'section.' + className : 'section.rssh-flow', view.container);
  // What a header announces, if anything: a failure under one class, anything else under another.
  const announced = card => (card.querySelector('.rssh-flow-status') || card.querySelector('.rssh-flow-failure'))?.textContent ?? '';
  const summarised = card => card.querySelector('.rssh-flow-summary')?.textContent ?? '';
  const absent = (selector, root, what) => { const found = $(selector, root); assert.ok(found === null, what + ' (found ' + (found ? found.outerHTML.slice(0, 160) : 'nothing') + ')'); };
  // Opens the card's own raw-details disclosure, as a click on its summary would.
  async function reveal(card) { const details = $('details.rssh-flow-raw', card); details.open = true; await fire(details, event('toggle')); return details; }

  // ---- raw details and source fallback ----------------------------------------------------------------------------

  test('raw details keep every original field under its own name, open on demand, and are not drawn when there is nothing to show', async () => {
    const empty = await mount(h(cards.AcpNativeDetails, { t, payload: { somethingElse: true } }));
    assert.equal(empty.container.childElementCount, 0, 'no field of this event is one the card knows how to show');
    await empty.unmount();

    const view = await mount(h(cards.AcpNativeDetails, { t, payload: { title: 'Read', command: 'cat a.ts', exitCode: 0, errorMessage: '', error: null, rawInput: { path: 'a.ts' } } }));
    const details = () => $('details.rssh-flow-raw', view.container);
    assert.equal(details().open, false); assert.equal(textContent('summary', details()), t('acp.rawDetails'));
    absent('.rssh-flow-raw-body', details(), 'closed: the body is not drawn');
    details().open = true; await fire(details(), event('toggle'));
    assert.deepEqual(texts('.rssh-flow-raw-label', details()), ['rawInput', 'title', 'command', 'exitCode'], 'empty and null fields are skipped; the rest are kept');
    assert.equal(textContent('.rssh-flow-raw-text', details()), JSON.stringify({ path: 'a.ts' }, null, 2));

    await view.rerender(h(cards.AcpNativeDetails, { t, native: { sessionUpdate: 'tool_call' }, nativeMeta: { agent: 'claude' } }));
    assert.deepEqual(texts('.rssh-flow-raw-label', details()), ['native', 'nativeMeta'], 'without a payload, what the event carried natively is shown');
    await view.rerender(h(cards.AcpNativeDetails, { t, payload: { toolCallId: 'c1', sessionId: 's1', subagent: { title: 'x' } } }));
    assert.deepEqual(texts('.rssh-flow-raw-label', details()), ['identity', 'subagent'], 'the identifiers of the call are kept together');
    await view.unmount();
  });

  test('an item that could not be linked to its parent says why, and names what it knows of its origin', async () => {
    const none = await mount(h(cards.AcpSourceFallback, { item: { type: 'tool' }, fallback: null, t }));
    assert.equal(none.container.childElementCount, 0);
    await none.unmount();

    const view = await mount(h(cards.AcpSourceFallback, { item: {}, fallback: { reason: 'parent not in this transcript', sessionId: 'child', parentToolCallId: 'p1', rootSessionId: 'root' }, t }));
    const details = () => $('details.rssh-flow-raw', view.container);
    assert.equal(textContent('summary', details()), t('acp.sourceFallback'));
    assert.equal(textContent('.rssh-flow-source', details()), 'parent not in this transcript \u00b7 session: child \u00b7 parent: p1 \u00b7 root: root');
    await view.rerender(h(cards.AcpSourceFallback, { item: {}, fallback: { reason: 'orphan' } }));
    assert.equal(textContent('summary', details()), 'Unlinked source', 'with no translation given, the words are the plugin\u2019s own');
    assert.equal(textContent('.rssh-flow-source', details()), 'orphan', 'only what is known is said');
    await view.unmount();
  });

  // ---- subagent, state, message -----------------------------------------------------------------------------------

  test('a subagent card shows what the subagent was asked to do, whether it ran in the background, and offers to open the file it wrote', async () => {
    const opened = [];
    const subagent = { title: 'Explore', description: 'Map the repository', background: true, outputFile: '/tmp/explore.md', state: 'completed', summary: 'Found 3 modules', native: { agent: 'claude' } };
    const item = { type: 'subagent', key: 'sa', sessionId: 's', subagent };
    const view = await mount(h(cards.AcpSubagentCard, { item, subagent, t, labels, onOpenOutput: (...args) => opened.push(args) }));
    let card = section(view, 'rssh-subagent-flow');
    assert.equal(textContent('.rssh-flow-title', card), 'Explore');
    assert.equal(summarised(card), 'Map the repository', 'a description is shown; the summary is kept for the body');
    assert.equal(card.getAttribute('data-running'), null); assert.equal(card.getAttribute('data-failed'), null);
    absent('.rssh-flow-status', card, 'a finished subagent has nothing to announce');
    await open(view);
    card = section(view, 'rssh-subagent-flow');
    assert.ok(card.hasAttribute('data-open'));
    assert.equal(textContent('.rssh-flow-agent-meta > div', card), 'Map the repository');
    assert.equal(textContent('.rssh-flow-agent-meta .rssh-flow-source', card), t('acp.subagentBackground'));
    assert.equal(textContent('.rssh-flow-agent-meta code', card), '/tmp/explore.md');
    await click(buttonNamed(t('acp.subagentOpenOutput'), card));
    assert.deepEqual(opened, [['/tmp/explore.md', 'Explore']], 'the output opens by its path, named for the subagent');
    assert.equal(textContent('.rssh-native-markdown', card), 'Found 3 modules');
    assert.equal(textContent('details.rssh-flow-raw summary', card), t('acp.rawDetails'));
    absent('.rssh-flow-children', card, 'no children known: none drawn');

    // Children of a subagent, through the map the transcript builds, or through the owner's own renderer.
    const child = { type: 'tool', key: 'c', sessionId: 's', tool: { name: 'Read', title: 'Read a.ts', status: 'completed' } };
    const childMap = { [acpItemId(item)]: [child] };
    await view.rerender(h(cards.AcpSubagentCard, { item, t, labels, childMap }));
    assert.ok($('.rssh-flow-children .rssh-tool-flow', section(view, 'rssh-subagent-flow')), 'a nested tool is drawn under its subagent');
    const rendered = [];
    await view.rerender(h(cards.AcpSubagentCard, { item, t, labels, childMap, ancestors: ['a'], renderNested: (children, ancestors) => { rendered.push([children, ancestors]); return h('b', { className: 'the-nested' }, String(children.length)); } }));
    assert.equal(textContent('.the-nested', section(view, 'rssh-subagent-flow')), '1'); assert.deepEqual(rendered, [[[child], ['a', acpItemId(item)]]], 'the owner\u2019s renderer is given the children and the line of ancestors');

    // A failed subagent leads with its error; a running one says so.
    await view.rerender(h(cards.AcpSubagentCard, { item, subagent: { ...subagent, state: 'failed', errorMessage: 'Explode: no such directory' }, t, labels }));
    card = section(view, 'rssh-subagent-flow');
    assert.ok(card.hasAttribute('data-failed')); assert.equal(summarised(card), 'Explode: no such directory'); assert.equal(textContent('.rssh-flow-failure', card), t('acp.toolFailed'));
    await view.rerender(h(cards.AcpSubagentCard, { item, subagent: { ...subagent, state: 'running' }, t, labels }));
    card = section(view, 'rssh-subagent-flow');
    assert.ok(card.hasAttribute('data-running')); assert.equal(announced(card), t('acp.stateRunning'));

    // Nothing known about the subagent at all: the generic name, and no summary.
    await view.rerender(h(cards.AcpSubagentCard, { item: { type: 'subagent', key: 'sa', sessionId: 's' }, t, labels }));
    card = section(view, 'rssh-subagent-flow');
    assert.equal(textContent('.rssh-flow-title', card), t('acp.subagent')); assert.equal(card.hasAttribute('data-summary'), false);
    assert.equal(announced(card), t('acp.stateUnknown'), 'a state nobody reported is said to be unknown');
    await view.unmount();
  });

  test('a state card says what the agent is doing, and shows an error it stopped with as an alert', async () => {
    const item = { type: 'state', key: 'st', state: 'running' };
    const view = await mount(h(cards.AcpStateCard, { item, t, labels }));
    let card = section(view);
    assert.ok(card.hasAttribute('data-secondary')); assert.equal(textContent('.rssh-flow-title', card), t('acp.state'));
    assert.equal(summarised(card), t('acp.stateRunning')); assert.ok(card.hasAttribute('data-running'));
    assert.equal(announced(card), t('acp.stateRunning'));
    await open(view);
    assert.equal($('.ra-acp-error', card), null, 'nothing went wrong: no error shown');
    assert.equal($('details.rssh-flow-raw', card), null, 'a state with nothing else to it has no record to show');

    await view.rerender(h(cards.AcpStateCard, { item: { ...item, state: 'idle', errorMessage: 'boom', stopReason: 'end_turn' }, t, labels }));
    card = section(view);
    assert.ok(card.hasAttribute('data-failed')); assert.equal(summarised(card), 'boom', 'the error leads');
    const body = () => [...card.children].find(child => child.classList.contains('rssh-flow-body'));
    assert.equal(textContent('.ra-acp-error', body()), 'boom'); assert.equal($('.ra-acp-error', body()).getAttribute('role'), 'alert');
    assert.ok(texts('div', body()).includes(t('acp.stopReason') + ': end_turn'), 'why it stopped, in the agent\u2019s words');
    assert.deepEqual(texts('.rssh-flow-raw-label', await reveal(body())), ['errorMessage'], 'the error is kept as the record; the stop reason has its line above');
    await view.unmount();
  });

  test('a session message is shown from its sender to its recipient, with its text once opened', async () => {
    const item = { type: 'session_message', key: 'm', sender: 'user', recipient: 'assistant', text: 'hello there' };
    const view = await mount(h(cards.AcpSessionMessageCard, { item, t, labels }));
    assert.equal(textContent('.rssh-flow-title', section(view)), t('acp.sessionMessage'));
    assert.equal(summarised(section(view)), 'user \u2192 assistant');
    await open(view);
    assert.equal(textContent('.rssh-native-markdown', section(view)), 'hello there');
    await view.rerender(h(cards.AcpSessionMessageCard, { item: { type: 'session_message', key: 'm', sender: 'assistant', content: [{ type: 'text', text: 'from blocks' }] }, t, labels }));
    assert.equal(summarised(section(view)), 'assistant', 'one side only: one name');
    assert.equal(textContent('.rssh-native-markdown', section(view)), 'from blocks', 'text carried as content blocks is read from them');
    await view.rerender(h(cards.AcpSessionMessageCard, { item: { type: 'session_message', key: 'm' }, t, labels }));
    assert.equal(section(view).hasAttribute('data-summary'), false); absent('.rssh-native-markdown', section(view), 'no text: none invented');
    await view.unmount();
  });

  // ---- terminal, native, compaction, notice ----------------------------------------------------------------------

  test('a terminal event shows its command and how it ended: a non-zero exit or a signal is a failure, and no exit yet is still running', async () => {
    const item = { type: 'terminal_event', key: 't', command: 'npm test', cwd: '/repo', output: 'ok' };
    const view = await mount(h(cards.AcpTerminalEventCard, { item: { ...item, exitStatus: 0 }, t, labels }));
    let card = section(view);
    assert.equal(textContent('.rssh-flow-title', card), t('acp.terminalEvent')); assert.equal(summarised(card), 'npm test');
    assert.equal(card.hasAttribute('data-failed'), false); assert.equal(card.hasAttribute('data-running'), false); assert.equal($('.rssh-flow-status', card), null);
    await open(view);
    card = section(view);
    const terminal = $('.rssh-native-terminal-block', card);
    assert.equal(textContent('.rssh-native-terminal-command', terminal), 'npm test');
    // TerminalBlock.tsx promptLabel: the directory is named by its last segment, and a reported exit of 0 is the green dot's to say — no pill.
    assert.equal(textContent('.rssh-native-terminal-cwd', terminal), 'repo');
    assert.equal($('.rssh-native-terminal-header [role="status"]', terminal), null, 'a reported zero draws no status pill');
    assert.equal(textContent('.rssh-native-terminal-run-state', terminal), ''); assert.equal($('.rssh-native-terminal-run-state', terminal).getAttribute('data-state'), 'done', 'a green dot instead');
    assert.equal(textContent('.rssh-native-terminal-run-state-label', terminal), t('acp.done'), 'whose words are there for assistive technology');
    assert.deepEqual(texts('.rssh-native-terminal-line', terminal), ['ok']);
    assert.equal(terminal.getAttribute('data-running'), null);

    for (const [exitStatus, failed, running, status] of [[1, true, false, t('acp.failed')], ['running', false, true, t('acp.running')], [{ signal: 'SIGTERM' }, true, false, t('acp.failed')], [undefined, false, true, t('acp.running')]]) {
      await view.rerender(h(cards.AcpTerminalEventCard, { item: { ...item, exitStatus }, t, labels }));
      card = section(view);
      assert.equal(card.hasAttribute('data-failed'), failed, 'failed for ' + JSON.stringify(exitStatus));
      assert.equal(card.hasAttribute('data-running'), running, 'running for ' + JSON.stringify(exitStatus));
      assert.equal(announced(card), status);
    }
    await view.rerender(h(cards.AcpTerminalEventCard, { item: { type: 'terminal_event', key: 't', terminalId: 'term-1' }, t, labels }));
    assert.equal(summarised(section(view)), 'term-1', 'with neither command nor directory, the terminal is named');
    await view.rerender(h(cards.AcpTerminalEventCard, { item: { type: 'terminal_event', key: 't' }, t, labels }));
    assert.equal(section(view).hasAttribute('data-summary'), false);
    await view.unmount();
  });

  test('an event the plugin has no view of is named by what it is, in the order it can be known, and keeps its record', async () => {
    const view = await mount(h(cards.AcpNativeEventCard, { item: { type: 'native_event', key: 'n', native: { sessionUpdate: 'available_commands_update' } }, t, labels }));
    assert.equal(textContent('.rssh-flow-title', section(view)), t('acp.nativeEventFallback'));
    assert.equal(summarised(section(view)), 'available_commands_update');
    await open(view);
    assert.deepEqual(texts('.rssh-flow-raw-label', await reveal(section(view))), ['native']);
    for (const [item, summary] of [[{ label: 'custom' }, 'custom'], [{ event: { type: 'x' } }, 'x'], [{}, '']]) {
      await view.rerender(h(cards.AcpNativeEventCard, { item: { type: 'native_event', key: 'n', ...item }, t, labels }));
      assert.equal(summarised(section(view)), summary);
    }
    await view.unmount();
  });

  test('a compaction is summarised by its state — running, stopped, failed or landed — and never by its raw status', async () => {
    const item = { type: 'compaction', key: 'c', status: 'in_progress', summary: [{ type: 'text', text: 'kept ' }, { type: 'other' }, { type: 'text', text: 'the plan' }] };
    const view = await mount(h(cards.AcpCompactionCard, { item, t, labels }));
    let card = section(view);
    assert.equal(textContent('.rssh-flow-title', card), t('acp.compaction'));
    assert.equal(summarised(card), t('flow.compacting'), 'the running state, not the raw status');
    assert.ok(card.hasAttribute('data-running')); assert.equal(announced(card), t('acp.running'));
    await open(view);
    assert.equal(textContent('.rssh-native-markdown', card), 'kept the plan', 'the summary text itself stays in the opened body');

    const variants = [
      [{ summaryText: 'own words', status: 'done' }, t('acp.compactionDone'), t('acp.compactionLanded'), false, false],
      [{ summaryText: 'own words', status: 'completed' }, t('acp.compactionDone'), t('acp.compactionLanded'), false, false],
      [{ error: 'compaction failed' }, t('acp.compaction'), 'compaction failed', false, true],
      [{ status: 'failed' }, t('acp.compaction'), t('acp.toolFailed'), false, true],
      [{ status: 'started' }, t('acp.compaction'), t('flow.compacting'), true, false],
      [{ status: 'cancelled' }, t('acp.compaction'), t('acp.compactionStopped'), false, false],
      [{ summary: 'a plain string' }, t('acp.compaction'), '', false, false],
      [{}, t('acp.compaction'), '', false, false],
    ];
    for (const [change, title, summary, running, failed] of variants) {
      await view.rerender(h(cards.AcpCompactionCard, { item: { type: 'compaction', key: 'c', ...change }, t, labels }));
      card = section(view);
      assert.equal(textContent('.rssh-flow-title', card), title, JSON.stringify(change));
      assert.equal(summarised(card), summary, JSON.stringify(change));
      assert.equal(card.hasAttribute('data-running'), running); assert.equal(card.hasAttribute('data-failed'), failed);
      assert.equal(announced(card), failed ? t('acp.toolFailed') : running ? t('acp.running') : '');
    }
    absent('.rssh-native-markdown', card, 'nothing to summarise: no body text');
    await view.unmount();
  });

  test('a notice takes its tone and its role from its severity', async () => {
    const item = { type: 'notice', key: 'n', severity: 'error', title: 'Disk full', description: 'No space left' };
    const view = await mount(h(cards.AcpNoticeCard, { item, t }));
    const notice = () => $('.rssh-flow-notice', view.container);
    assert.equal(notice().getAttribute('data-tone'), 'error'); assert.equal(notice().getAttribute('role'), 'alert', 'an error is announced');
    assert.equal(textContent('strong', notice()), 'Disk full: '); assert.equal(textContent('.rssh-flow-notice-body > span', notice()), 'No space left');
    assert.ok($('svg', notice()), 'with an icon of its own');
    await view.rerender(h(cards.AcpNoticeCard, { item: { ...item, severity: 'warning' }, t }));
    assert.equal(notice().getAttribute('data-tone'), 'warning'); assert.equal(notice().getAttribute('role'), 'status');
    await view.rerender(h(cards.AcpNoticeCard, { item: { ...item, severity: 'note' }, t }));
    assert.equal(notice().getAttribute('data-tone'), 'info', 'any other severity is information');
    await view.rerender(h(cards.AcpNoticeCard, { item: { type: 'notice', key: 'n' }, t }));
    absent('strong', notice(), 'no title: no title shown'); assert.equal(textContent('.rssh-flow-notice-body > span', notice()), '');
    await view.unmount();
  });

  // ---- nested items -----------------------------------------------------------------------------------------------

  test('nested items are drawn by their type under their parent, each with the source fallback that is its own', async () => {
    const nothing = await mount(h(cards.AcpNestedItem, { item: null, t, labels }));
    assert.equal(nothing.container.childElementCount, 0);
    await nothing.unmount();
    const blank = await mount(h(cards.AcpNestedChildren, { items: [], t, labels }));
    assert.equal(blank.container.childElementCount, 0, 'no children: nothing');
    await blank.unmount();

    const items = [
      { type: 'tool', key: 'k1', sessionId: 's', tool: { name: 'Read', title: 'Read a.ts', status: 'completed' } },
      { type: 'subagent', key: 'k2', sessionId: 's', subagent: { title: 'Sub' } },
      { type: 'state', key: 'k3', state: 'idle' },
      { type: 'plan', key: 'k4', entries: [{ id: 1, status: 'in_progress', content: 'Step' }] },
      { type: 'session_message', key: 'k5', text: 'msg' },
      { type: 'terminal_event', key: 'k6', command: 'ls' },
      { type: 'native_event', key: 'k7', label: 'native' },
      { type: 'compaction', key: 'k8', summaryText: 'compact' },
      { type: 'notice', key: 'k9', title: 'Note' },
      { type: 'interaction_receipt', key: 'k10', interaction: 'permission', decision: 'allowed' },
      { type: 'thought', key: 'k11', text: 'thinking' },
      { type: 'assistant', key: 'k12', text: 'reply' },
      { type: 'user', key: 'k13', content: [{ type: 'text', text: 'ask' }] },
      { type: 'error', key: 'k14', message: 'bad' },
      { type: 'mystery', key: 'k15', text: '?' },
    ];
    const view = await mount(h(cards.AcpNestedChildren, { items, t, labels, running: true, transcriptItems: [items[10]], fallbacks: { [acpItemId(items[0])]: { reason: 'orphan' } } }));
    const children = $('.rssh-flow-children', view.container);
    assert.equal(children.childElementCount, 16, 'every type of nested item draws its card; a thought and a text message each bring their raw-details disclosure beside them');
    const titles = [...texts('.rssh-flow-title', children), ...texts('.rssh-native-tool-title', children)];
    for (const title of ['Read a.ts', 'Sub', t('acp.state'), t('plan.title'), t('acp.sessionMessage'), t('acp.terminalEvent'), t('acp.nativeEventFallback'), t('acp.compactionDone')]) assert.ok(titles.includes(title), 'a nested ' + title);
    assert.equal(texts('.rssh-flow-raw summary', children).filter(text => text === t('acp.sourceFallback')).length, 1, 'only the item that lost its source says so');
    assert.equal(textContent('summary', $('.rssh-tool-flow', children).nextElementSibling), t('acp.sourceFallback'), 'and that is the first item');
    assert.equal(textContent('.rssh-thought-title', children), t('acp.thought')); assert.ok($('.rssh-thought', children).hasAttribute('data-running'), 'the last thought of a running turn is streaming');
    assert.equal($$('.rssh-flow-text .rssh-native-markdown', children).length, 4, 'the assistant, user, error and unknown items carry text');
    assert.equal($$('[role="alert"]', children).filter(node => node.classList.contains('rssh-flow-text')).length, 1, 'an error item is an alert');
    assert.ok(texts('.rssh-flow-notice', children).includes(t('flow.permissionAllowed')), 'a receipt says what was decided');
    assert.ok(texts('.rssh-flow-notice', children).some(text => text.startsWith('Note: ')), 'a notice keeps its title');

    // An item of a type nothing is known about, with nothing to say: no text, and its record still kept.
    await view.rerender(h(cards.AcpNestedItem, { item: { type: 'mystery', key: 'x' }, t, labels }));
    assert.equal($('.rssh-native-markdown', view.container), null); assert.equal(view.container.firstElementChild.getAttribute('role'), null);
    assert.deepEqual(texts('.rssh-flow-raw-label', await reveal(view.container)), ['event'], 'the event itself is the record');
    await view.unmount();
  });

  // ---- tool cards -------------------------------------------------------------------------------------------------

  test('a read tool is linked to the file it read, shows its lines and its output when expanded, and says beside the row when a path cannot be opened', async () => {
    const opened = []; let outcome;
    const tool = { name: 'Read', kind: 'read', status: 'completed', title: 'Read', rawInput: { path: 'src/app.ts' }, locations: [{ path: 'src/app.ts', line: 3 }], content: [{ type: 'text', text: 'line one\nline two' }] };
    const item = { type: 'tool', key: 'r1', sessionId: 's', tool };
    const view = await mount(h(cards.AcpToolCard, { item, tool, t, labels, toolProof: 'proof-1', onOpenOutput: (...args) => { opened.push(args); return outcome; } }));
    let card = section(view, 'rssh-tool-flow');
    assert.equal(textContent('.rssh-native-tool-title', card), t('flow.toolRead'), 'named for what it does, not for its title');
    const link = () => $('.rssh-native-tool-file-link', card);
    assert.equal(link().textContent, 'src/app.ts:3'); absent('.rssh-flow-sr', card, 'completed: nothing to announce');
    await click(link());
    assert.deepEqual(opened, [['src/app.ts', 'proof-1', 3]], 'the link opens the path it names, with the proof and at the line the tool named');
    assert.equal(card.hasAttribute('data-open'), false, 'opening the file does not also expand the row');

    await open(view);
    card = section(view, 'rssh-tool-flow');
    assert.ok(card.hasAttribute('data-open'));
    const read = $('.rssh-native-tool-read-body', card);
    assert.deepEqual(texts('.rssh-native-read-content', read), ['line one', 'line two']);
    assert.deepEqual(texts('.rssh-native-read-gutter', read), ['1', '2'], 'numbered from the first line shown');
    assert.equal(textContent('.rssh-native-text-title', read), 'src/app.ts', 'the block is named for the file');
    absent('.rssh-native-tool-io-card', card, 'a file is shown as its lines, not repeated as output prose');
    assert.deepEqual(texts('.rssh-tool-flow > .rssh-flow-body > .rssh-flow-text', card).filter(text => text === 'Read'), ['Read'], 'the original title is kept once, below');
    await click(buttonNamed('src/app.ts:3', card));
    assert.deepEqual(opened.at(-1), ['src/app.ts', 'proof-1', 3], 'the location button opens the same file, at the same line');
    absent('.rssh-flow-command', card, 'a read has no command'); assert.equal($('.rssh-native-tool-error-detail', card), null);
    assert.equal(textContent('details.rssh-flow-raw summary', card), t('acp.rawDetails'));

    outcome = 'outside';
    await click(link());
    const notice = $('.rssh-tool-unopened[role="status"]', card);
    assert.equal(notice.getAttribute('role'), 'status');
    assert.equal(notice.textContent, t('acp.pathOutsideWorkspace') + 'src/app.ts' + t('acp.pathOutsideWorkspaceWhy'), 'which path, and why, beside the row');
    outcome = undefined;
    await click(link());
    absent('.rssh-tool-unopened', card, 'a later success clears it');
    await view.unmount();
  });

  test('a failed command shows its command once with a copy action, and its error as an alert', async () => {
    const copied = [];
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async text => { copied.push(text); } }, configurable: true });
    const tool = { name: 'Bash', title: 'Bash', command: 'npm test', rawInput: { command: 'npm test' }, output: 'Error: no script', status: 'failed', errorMessage: 'Exit code 1' };
    const view = await mount(h(cards.AcpToolCard, { item: { type: 'tool', key: 'c1', sessionId: 's' }, tool, t, labels }));
    let card = section(view, 'rssh-tool-flow');
    assert.ok(card.hasAttribute('data-failed')); assert.equal(textContent('.rssh-flow-sr', card), t('acp.toolFailed'));
    assert.equal(textContent('.rssh-native-tool-title', card), 'Bash', 'no structured kind: its own title');
    assert.equal(textContent('.rssh-native-tool-error-summary', card), 'Exit code 1', 'the row leads with the error, not with the command');
    await open(view);
    card = section(view, 'rssh-tool-flow');
    const error = $('.rssh-native-tool-error-detail', card);
    assert.equal(error.getAttribute('role'), 'alert'); assert.equal(error.textContent, 'Exit code 1');
    assert.equal(textContent('.rssh-flow-command code', card), 'npm test');
    assert.equal($('div.rssh-native-tool-io-text', card).getAttribute('data-error'), 'true', 'the failed output is marked, and its input is not');
    assert.equal(textContent('div.rssh-native-tool-io-text', card), 'Error: no script');
    await click(buttonNamed(t('flow.copyCommand'), card));
    assert.deepEqual(copied, ['npm test'], 'the command, not the error, is what is copied');
    assert.equal($('.rssh-tool-flow > .rssh-flow-body > .rssh-flow-text', card), null, 'the row already says its title; the body does not repeat it');
    await view.unmount();
  });

  test('an edit tool shows its changes as a diff with both texts, and a title of several lines as a block of its own', async () => {
    const tool = { name: 'Edit', kind: 'edit', status: 'completed', title: 'Edit src/a.ts\nsecond line', locations: [{ path: 'src/a.ts' }], diffs: [{ path: 'src/a.ts', oldText: 'const a = 1;\n', newText: 'const a = 2;\n' }] };
    const view = await mount(h(cards.AcpToolCard, { item: { type: 'tool', key: 'e1', sessionId: 's' }, tool, t, labels }));
    let card = section(view, 'rssh-tool-flow');
    assert.equal(textContent('.rssh-native-tool-title', card), t('flow.toolEdit'));
    absent('.rssh-native-tool-file-link', card, 'a location with no line is not a link target');
    assert.equal(textContent('.rssh-native-tool-summary', card), 'src/a.ts');
    await open(view);
    card = section(view, 'rssh-tool-flow');
    const diff = $('.rssh-native-tool-diff-body', card);
    assert.ok(diff.hasAttribute('data-diff')); assert.equal(textContent('.rssh-native-text-title', diff), 'src/a.ts');
    assert.deepEqual($$('.rssh-native-read-line', diff).map(row => row.getAttribute('data-kind')), ['remove', 'add', 'context'], 'the removed line, the added line, and the unchanged empty line after them');
    assert.deepEqual(texts('.rssh-native-read-content', diff), ['const a = 1;', 'const a = 2;', '']);
    const block = $('.rssh-native-code-block', card);
    assert.deepEqual(texts('.rssh-native-code-plain code', block), ['Edit src/a.ts\nsecond line'], 'a title of several lines is kept whole, as a block');
    await view.unmount();
  });

  test('a command tool that reports terminals shows each one as a terminal block, and no command line of its own', async () => {
    const tool = { name: 'Bash', kind: 'execute', status: 'completed', title: 'List', command: 'ls', terminals: [{ command: 'ls', cwd: '/repo', output: 'a', exitStatus: 0 }, { command: 'pwd', output: '/repo', exitStatus: 'running' }] };
    const view = await mount(h(cards.AcpToolCard, { item: { type: 'tool', key: 'x1', sessionId: 's' }, tool, t, labels }));
    let card = section(view, 'rssh-tool-flow');
    assert.equal(textContent('.rssh-native-tool-title', card), t('flow.toolExecute')); assert.equal(textContent('.rssh-native-tool-summary', card), 'List', 'the description, never a guess at what the shell text means');
    await open(view);
    card = section(view, 'rssh-tool-flow');
    const blocks = $$('.rssh-native-tool-terminal-body', card);
    assert.equal(blocks.length, 2);
    assert.equal($('.rssh-native-terminal-header [role="status"]', blocks[0]), null, 'a reported zero is the green dot\u2019s to say');
    assert.equal($('.rssh-native-terminal-run-state', blocks[0]).getAttribute('data-state'), 'done');
    assert.equal($('.rssh-native-terminal-run-state', blocks[1]).getAttribute('data-state'), 'ongoing', 'a command still running has the app\u2019s turning loader');
    assert.equal($('.rssh-native-terminal-run-state-label', blocks[1]).textContent, t('acp.running'));
    assert.equal(blocks[1].getAttribute('data-running'), '', 'the second has not exited yet');
    absent('.rssh-flow-command', card, 'the command lives in its terminals'); absent('.rssh-native-tool-io-card', card, 'no prose output: no input/output card');
    await view.unmount();
  });

  test('a tool that ran a subagent shows it within the row; an open that fails is ignored; a compact row drops its summary; children nest', async () => {
    const opened = [];
    const tool = { name: 'Task', status: 'in_progress', subagent: { title: 'Explore', description: 'Look around', outputFile: '/tmp/out.md', background: true }, locations: [{ path: 'report.md' }] };
    const item = { type: 'tool', key: 't1', sessionId: 's', tool };
    let throwing = false;
    const view = await mount(h(cards.AcpToolCard, { item, tool, t, labels, onOpenOutput: path => { opened.push(path); if (throwing) throw new Error('disk on fire'); return Promise.reject(new Error('no such file')); } }));
    let card = section(view, 'rssh-tool-flow');
    assert.ok(card.hasAttribute('data-running')); assert.equal(textContent('.rssh-flow-sr', card), t('acp.toolRunning'));
    assert.ok(card.hasAttribute('data-open') === false);
    const failure = () => $('.rssh-tool-unopened[role="alert"]', card);
    await click($('.rssh-native-tool-file-link', card));
    assert.deepEqual(opened, ['report.md']);
    assert.ok(failure() !== null, 'an open that fails is said');
    assert.equal(failure().textContent, t('acp.openOutputFailed') + 'no such file', 'with why');
    assert.ok(card.hasAttribute('data-open'), 'and the row, closed until now, is opened so that it can be read');
    throwing = true;
    await click(buttonNamed('report.md', card));
    assert.equal(failure().textContent, t('acp.openOutputFailed') + 'disk on fire', 'an opener that throws is said the same way');
    await click($('.rssh-native-tool-row', card));
    assert.ok($('.rssh-tool-unopened', card) === null, 'closing the row puts the notice away');
    assert.ok(card.hasAttribute('data-open') === false, 'and closes it');
    const meta = () => $('.rssh-flow-agent-meta', card);
    await open(view);
    assert.equal(textContent('.rssh-flow-agent-meta > div', meta()), 'Look around'); assert.equal(textContent('.rssh-flow-agent-meta code', meta()), '/tmp/out.md');
    await click(buttonNamed(t('acp.subagentOpenOutput'), meta()));
    assert.deepEqual(opened, ['report.md', 'report.md', '/tmp/out.md'], 'the subagent\u2019s output opens by its own path, through the owner\u2019s callback');

    await view.rerender(h(cards.AcpToolCard, { item, tool, t, labels, showProcessSummary: false }));
    card = section(view, 'rssh-tool-flow');
    assert.equal(textContent('.rssh-native-tool-title', card), 'Task', 'a compact row is named by the call\u2019s own title');
    assert.equal(card.hasAttribute('data-summary'), false, 'and carries no summary');

    await view.rerender(h(cards.AcpToolCard, { item: { ...item, tool: { name: 'Task', title: 'Explore' } }, tool: { name: 'Task', title: 'Explore' }, t, labels }));
    card = section(view, 'rssh-tool-flow');
    assert.equal(textContent('.rssh-flow-sr', card), t('acp.toolPending'), 'no status reported yet: pending');
    assert.equal(textContent('.rssh-native-tool-title', card), 'Explore');

    const child = { type: 'tool', key: 'inner', sessionId: 's', tool: { name: 'Read', title: 'inner', status: 'completed' } };
    await view.rerender(h(cards.AcpToolCard, { item: { ...item, tool }, tool, t, labels, childMap: { [acpItemId(item)]: [child] } }));
    assert.ok($('.rssh-tool-flow .rssh-flow-children .rssh-tool-flow', view.container), 'a tool called by this tool is nested under it');
    assert.equal(textContent('.rssh-tool-flow .rssh-flow-children .rssh-native-tool-title', view.container), 'inner');
    await view.unmount();
  });

  test('a tool with no structured body shows its raw input beside its text output, each under a label of its own', async () => {
    const tool = { name: 'WebSearch', status: 'completed', title: 'Search', rawInput: { query: 'deepseek' }, output: 'first' };
    const view = await mount(h(cards.AcpToolCard, { item: { type: 'tool', key: 'w1', sessionId: 's' }, tool, t, labels }));
    await open(view);
    let card = section(view, 'rssh-tool-flow');
    assert.deepEqual(texts('.rssh-native-tool-io-label', card), [t('flow.toolInput'), t('flow.toolOutput')]);
    assert.deepEqual(texts('.rssh-native-tool-io-text', card), [JSON.stringify({ query: 'deepseek' }, null, 2), 'first']);
    assert.equal($$('.rssh-native-tool-io-divider', card).length, 1, 'a rule between the input and the output');
    await view.rerender(h(cards.AcpToolCard, { item: { type: 'tool', key: 'w1', sessionId: 's' }, tool: { ...tool, content: [{ type: 'text', text: 'second' }] }, t, labels }));
    card = section(view, 'rssh-tool-flow');
    assert.deepEqual(texts('.rssh-native-tool-io-text', card).slice(1), ['first', 'second'], 'each text output is kept, once');
    assert.equal($$('.rssh-native-tool-io-divider', card).length, 2, 'a rule between the input and the outputs, and between the outputs');
    assert.equal($('div.rssh-native-tool-io-text', card).getAttribute('data-error'), null, 'not failed: not marked');
    await view.unmount();
  });

  // ---- plan, receipts, questions, permissions -------------------------------------------------------------------

  test('a plan card shows progress and the active step; its checklist expands with statuses, priority and cancellation', async () => {
    const scope = JSON.stringify(['root', 'turn']);
    const item = { type: 'plan', key: 'p', sessionId: 'root', turnId: 'turn', planId: 'p1', planType: 'items',
      entries: [{ status: 'completed', content: 'Read' }, { status: 'in_progress', content: 'Write', priority: 'high' },
        { status: 'pending', content: 'Check' }, { status: 'cancelled', content: 'Skip' }] };
    const view = await mount(h(cards.AcpPlanCard, { item, t, labels, turns: { [scope]: { status: 'running' } }, running: true }));
    let card = section(view);
    assert.equal(textContent('.rssh-flow-title', card), t('plan.title'));
    assert.equal(summarised(card), '1/4 · 1 项已取消 · 正在执行：Write');
    assert.ok(card.hasAttribute('data-running')); assert.equal(announced(card), t('acp.running'));
    await open(view);
    card = section(view);
    assert.deepEqual($$('.rssh-plan-entry', card).map(row => row.getAttribute('data-status')), ['completed', 'in_progress', 'pending', 'cancelled']);
    assert.deepEqual($$('.rssh-plan-entry [data-state]', card).map(node => node.getAttribute('data-state')), ['done', 'ongoing', 'idle', 'idle']);
    assert.ok($$('.rssh-plan-entry', card)[1].querySelector('.rssh-plan-priority'), 'high priority is marked');
    assert.deepEqual(texts('.rssh-plan-entry-content', card), ['Read', 'Write', 'Check', 'Skip']);
    await view.rerender(h(cards.AcpPlanCard, { item, t, labels, turns: { [scope]: { status: 'completed' } }, running: false }));
    card = section(view);
    assert.equal(summarised(card), '1/4 · 1 项已取消 · 本轮已结束');
    assert.equal(card.hasAttribute('data-running'), false); assert.equal(announced(card), '');
    assert.deepEqual($$('.rssh-plan-entry [data-state]', card).map(node => node.getAttribute('data-state')), ['done', 'idle', 'idle', 'idle']);
    await view.rerender(h(cards.AcpPlanCard, { item: { ...item, planType: 'markdown', content: '# Refactor plan\n\nSteps', entries: undefined }, t, labels, running: false }));
    card = $('.rssh-plan-card', view.container);
    assert.equal(textContent('.rssh-plan-title', card), 'Refactor plan');
    assert.equal(textContent('.rssh-plan-subtitle', card), t('plan.markdown'));
    assert.equal(textContent('.rssh-plan-view', card), t('plan.view'));
    await view.rerender(h(cards.AcpPlanCard, { item: { ...item, entries: [] }, t, labels }));
    assert.equal(section(view), null, 'an empty plan is not drawn');
    await view.unmount();
  });

  test('the plan preview follows live updates, switches to items, reports removal and file-open failure', async ctx => {
    const plan = { type: 'plan', key: 'p', sessionId: 'root', turnId: 'turn', planId: 'p1', planType: 'markdown', content: '# Plan\n\nBody', path: '/remote/PLAN.md' };
    const key = planPreviewKey(plan);
    syncPlanPreviews([plan]);
    const opened = [];
    const dispose = installPlanPreviewOpener((previewKey, item) => opened.push([previewKey, item.planId]));
    ctx.after(dispose);
    const view = await mount(h(PlanPreviewSidebar, { t, labels, useTabInfo: () => ({ tab: { navigation: { params: { previewKey: key } } } }), openPlanFile: async () => false }));
    let preview = $('.rssh-plan-preview', view.container);
    assert.equal(textContent('.rssh-plan-preview-title', preview), 'Plan');
    assert.match(textContent('.rssh-plan-preview-body', preview), /Body/);
    await act(async () => { syncPlanPreviews([{ ...plan, content: '# Plan\n\nUpdated' }]); });
    preview = $('.rssh-plan-preview', view.container);
    assert.match(textContent('.rssh-plan-preview-body', preview), /Updated/, 'an open preview follows the plan update');
    await act(async () => { syncPlanPreviews([{ ...plan, planType: 'items', content: undefined, entries: [{ content: 'Done', status: 'completed' }, { content: 'Step', status: 'in_progress' }, { content: 'Next', status: 'pending' }] }]); });
    assert.equal(texts('.rssh-plan-preview-entry-content', preview).join('|'), 'Done|Step|Next', 'a type switch replaces the preview content');
    await click($('.rssh-plan-preview-openFile', preview));
    await act(async () => {});
    assert.equal(textContent('.rssh-plan-preview-error', preview), t('plan.openFileFailed'));
    await view.rerender(h(PlanPreviewSidebar, { t, labels, useTabInfo: () => ({ tab: { navigation: { params: { previewKey: key } } } }), openPlanFile: async () => { throw new Error('boom'); } }));
    await click($('.rssh-plan-preview-openFile', preview));
    await act(async () => {});
    assert.equal(textContent('.rssh-plan-preview-error', preview), t('plan.openFileFailed'), 'a rejected file open is reported');
    await act(async () => { syncPlanPreviews([{ ...plan, removed: true }]); });
    assert.equal(textContent('.rssh-plan-preview-removed', preview), t('plan.previewRemoved'));
    await view.rerender(h(PlanPreviewSidebar, { t, labels, useTabInfo: () => ({ tab: { navigation: { params: { previewKey: 'missing' } } } }) }));
    assert.equal(textContent('.rssh-plan-preview-empty', view.container), t('plan.previewUnavailable'));
    const markdown = { type: 'plan', key: 'm', sessionId: 'root', turnId: 'turn', planId: 'm1', planType: 'markdown', content: '# Doc' };
    const cardView = await mount(h(cards.AcpPlanCard, { item: markdown, t, labels, running: false }));
    await click($('.rssh-plan-markdown-open', cardView.container));
    assert.deepEqual(opened.at(-1), [planPreviewKey(markdown), 'm1'], 'the Markdown card asks the sidebar to open its preview');
    await cardView.unmount();
    await view.unmount();
  });

  test('a record of a permission or a question says what was decided', async () => {
    const cases = [
      [{ interaction: 'permission', outcome: 'cancelled' }, 'flow.permissionCancelled'],
      [{ interaction: 'permission', decision: 'allowed' }, 'flow.permissionAllowed'],
      [{ interaction: 'permission', decision: 'denied' }, 'flow.permissionDenied'],
      [{ interaction: 'permission' }, 'flow.permissionRecorded'],
      [{ interaction: 'question', outcome: 'cancelled' }, 'flow.questionCancelled'],
      [{ interaction: 'question', decision: 'declined' }, 'flow.questionDeclined'],
      [{ interaction: 'question', decision: 'accept' }, 'flow.questionRecorded'],
    ];
    for (const [item, key] of cases) {
      const view = await mount(h(cards.AcpInteractionReceipt, { item, t }));
      assert.equal(textContent('.rssh-flow-notice-body', view.container), t(key), JSON.stringify(item));
      await view.unmount();
    }
  });

  test('an answer submitted for a question is drawn as the user\u2019s own message, from what was submitted alone, where the record of it stands', async () => {
    // DSH 0.3.0-rc.1 dsh-client-ui-user-questions/src/client/QuestionReplyView.tsx:26-61: an answered batch in the user's own bubble, each question above its answer.
    const { answerRows, withQuestionAnswers, AcpQuestionAnswerBubble } = await import('../src/client/question-answer.js');
    const schema = { type: 'object', required: ['region'], properties: {
      region: { type: 'string', title: 'Region', enum: ['cn', 'us'], enumNames: ['China', 'US'] },
      budget: { type: 'integer', title: 'Budget' },
      public: { type: 'boolean', title: 'Public' },
      tags: { type: 'array', title: 'Tags', items: { type: 'string', enum: ['a', 'b'], enumNames: ['A', 'B'] } },
      note: { type: 'string', format: 'password' },
      empty: { type: 'string', title: 'Empty' },
    } };
    const content = { region: 'cn', budget: 5, public: false, tags: ['b', 'a'], note: 'hunter2', empty: '' };
    assert.deepEqual(answerRows(schema, content, t), [
      { key: 'region', title: 'Region', text: 'China' }, { key: 'budget', title: 'Budget', text: '5' }, { key: 'public', title: 'Public', text: '否' },
      { key: 'tags', title: 'Tags', text: 'B, A' }, { key: 'note', title: 'note', text: '••••••' }],
      'a choice by the name the agent gave it, a number as it is, a checkbox as yes or no, several joined, a password hidden, an empty field left out');
    assert.deepEqual(answerRows({ type: 'object', properties: { mode: { oneOf: [{ const: 'x', title: 'X' }, { const: 'y', title: 'Y' }] } } }, { mode: 'x' }, t),
      [{ key: 'mode', title: 'mode', text: 'X' }], 'oneOf choices are named too, and a field without a title is named by its key');
    assert.deepEqual(answerRows(undefined, { a: 1 }, t), [], 'without a schema nothing is guessed');
    assert.deepEqual(answerRows(schema, undefined, t), [], 'without content nothing is drawn');
    // Since 3.0.0-rc.151 the bubble is drawn from the journal alone: the receipt of an answered question carries the answer's kept fields
    // with the form's schema (events.js), and only such a receipt gives way to the bubble. A declined one keeps its line, and so does the
    // receipt of an answer a journal written before 3.0.0-rc.151 recorded, which keeps no answer.
    const journal = { type: 'object', required: ['region'], properties: { region: schema.properties.region, budget: schema.properties.budget, public: schema.properties.public, tags: schema.properties.tags, note: { type: 'string', format: 'password' } } };
    const keptContent = { region: 'cn', budget: 5, public: false, tags: ['b', 'a'] };
    const receipt = { type: 'interaction_receipt', interaction: 'question', decision: 'answered', requestId: 'q1', seq: 7, lastSeq: 7, key: 'receipt:1', schema: journal, content: keptContent };
    const declined = { ...receipt, decision: 'declined', requestId: 'q2', key: 'receipt:2', schema: undefined, content: undefined };
    const old = { type: 'interaction_receipt', interaction: 'question', decision: 'answered', requestId: 'q3', seq: 8, lastSeq: 8, key: 'receipt:3' }; const message = { type: 'user', text: 'hi', key: 'u1' };
    const items = [message, receipt, declined, old];
    const untouched = withQuestionAnswers([message, declined, old]);
    assert.deepEqual(untouched, [message, declined, old], 'a declined question and an answer no journal kept keep their lines');
    assert.deepEqual(withQuestionAnswers(items, new Map([['q1', { schema, content }]])), withQuestionAnswers(items), 'nothing given beside the journal is taken into account: the bubble is the journal\u2019s');
    const [kept, bubble, line, oldLine] = withQuestionAnswers(items);
    assert.equal(kept, message); assert.equal(line, declined); assert.equal(oldLine, old);
    assert.deepEqual([bubble.type, bubble.key, bubble.requestId, bubble.seq, bubble.lastSeq, bubble.schema, bubble.content], ['question_answer', 'answer:q1', 'q1', 7, 7, journal, keptContent]);
    const view = await mount(h(AcpQuestionAnswerBubble, { item: bubble, t }));
    const article = $('.rssh-question-answer', view.container);
    assert.equal(article.getAttribute('aria-label'), '问题与回答'); assert.equal(article.getAttribute('data-question-answer'), 'q1');
    assert.ok(article.classList.contains('rssh-native-user') && $('.rssh-native-user-bubble[data-message-bubble]', view.container), 'in the row and the bubble of the user\u2019s own message');
    assert.deepEqual(texts('.rssh-question-answer-list dt', view.container), ['Region', 'Budget', 'Public', 'Tags'], 'the password field has no row: the journal never kept it');
    assert.deepEqual(texts('.rssh-question-answer-list dd', view.container), ['China', '5', '否', 'B, A']);
    assert.doesNotMatch(view.container.textContent, /hunter2|note/, 'and nothing of it is on the page');
    await view.unmount();
    // An answer with nothing in it says it was skipped, as the app's does.
    const skipped = await mount(h(AcpQuestionAnswerBubble, { item: { ...bubble, content: {} }, t }));
    assert.equal(textContent('.rssh-question-answer-bubble', skipped.container), '已跳过'); await skipped.unmount();
    // After a reload the same bubble is drawn from the journal's events alone: the question, then its resolution with the kept fields.
    const { initialState, reduceEvent } = await import('../src/client/events.js');
    const projectEvents = events => events.reduce(reduceEvent, initialState());
    const reloaded = projectEvents([{ seq: 1, type: 'elicitation', requestId: 'q1', message: 'Which region?', requestedSchema: journal }, { seq: 2, type: 'elicitation_resolved', requestId: 'q1', action: 'accept', content: keptContent }]);
    const [again] = withQuestionAnswers(reloaded.items).filter(item => item.type === 'question_answer');
    assert.deepEqual([again.schema, again.content, again.seq, again.lastSeq], [journal, keptContent, 2, 2], 'the same schema and the same kept fields, at the receipt\u2019s place');
    const againView = await mount(h(AcpQuestionAnswerBubble, { item: again, t }));
    assert.deepEqual(texts('.rssh-question-answer-list dt', againView.container), ['Region', 'Budget', 'Public', 'Tags'], 'the same rows as before the reload');
    assert.deepEqual(texts('.rssh-question-answer-list dd', againView.container), ['China', '5', '否', 'B, A']);
    await againView.unmount();
    // A journal written before the change resolved the question without its answer: that receipt stays a line of the flow, as it was.
    const before = projectEvents([{ seq: 1, type: 'elicitation', requestId: 'q9', message: 'Which?', requestedSchema: journal }, { seq: 2, type: 'elicitation_resolved', requestId: 'q9', action: 'accept' }]);
    assert.equal(withQuestionAnswers(before.items).some(item => item.type === 'question_answer'), false, 'no bubble is invented for it');
  });

  test('a question from the agent is answered field by field, each as the agent described it, and cannot be sent until what is required is given', async () => {
    const answered = [];
    const request = { message: 'Which region?', requestedSchema: { type: 'object', required: ['region', 'budget'], properties: {
      region: { type: 'string', title: 'Region', enum: ['cn', 'us'], enumNames: ['China', 'US'], enumDescriptions: ['Nearby', 'Far'], default: 'us' },
      budget: { type: 'integer', title: 'Budget', minimum: 1, description: 'In dollars' },
      public: { type: 'boolean', title: 'Public' },
      tags: { type: 'array', title: 'Tags', items: { type: 'string', enum: ['a', 'b'], enumNames: ['A', 'B'], enumDescriptions: ['first', 'second'] } },
      note: { type: 'string', format: 'password' },
    } } };
    const view = await mount(h(cards.AcpElicitationCard, { request, t, busy: false, onAnswer: (...args) => answered.push(args) }));
    const group = () => $('.ra-acp-perm', view.container);
    assert.equal(group().getAttribute('role'), 'group'); assert.equal(group().getAttribute('aria-label'), 'Which region?'); assert.equal(textContent('.ra-acp-perm-head', group()), 'Which region?');
    const fields = () => $$('.ra-acp-question-field', group());
    assert.equal(fields().length, 5);
    const [region, budget, publicity, tags, note] = fields();
    assert.equal($('label > span', region).textContent, 'Region *', 'a required field is marked');
    assert.equal($('label > span', note).textContent, 'note', 'an optional one is not');
    // A choice is offered as the agent named it, with its description as the tooltip; the default is chosen.
    const select = $('select', region);
    assert.deepEqual(texts('option', select), [t('acp.chooseAnswer'), 'China', 'US']); assert.equal(select.options[1].title, 'Nearby');
    assert.equal(select.value, 'us'); assert.equal(select.options[0].disabled, true);
    await choose(select, 'cn');
    // A number is a number, or nothing.
    const number = $('input', budget);
    assert.equal(number.type, 'number'); assert.equal(textContent('.ra-acp-role', budget), 'In dollars');
    await typeInto(number, '50');
    assert.equal(buttonNamed(t('acp.answerQuestion'), group()).disabled, false, 'with the required fields given, the answer can be sent');
    await typeInto(number, ''); 
    assert.equal(buttonNamed(t('acp.answerQuestion'), group()).disabled, true, 'a required number left empty holds the answer');
    await typeInto(number, '50');
    await click($('input[type="checkbox"]', publicity));
    const choices = $$('input[type="checkbox"]', tags);
    // Each label holds the control (the input, its check and its dash) and then the text; the text is the span that is not the control.
    assert.deepEqual(texts('.rssh-native-checkbox > span:not(.rssh-native-control) > span', tags), ['A', 'B']); assert.deepEqual(texts('.rssh-native-checkbox small', tags), ['first', 'second']);
    assert.equal(tags.getAttribute('role'), 'group'); assert.equal(tags.getAttribute('aria-label'), 'Tags');
    await click(choices[0]); await click(choices[1]); await click(choices[0]);
    assert.deepEqual(choices.map(choice => choice.checked), [false, true]);
    const password = $('input', note);
    assert.equal(password.type, 'password'); await typeInto(password, 'secret');
    await click(buttonNamed(t('acp.answerQuestion'), group()));
    assert.deepEqual(answered, [[request, { action: 'accept', content: { region: 'cn', budget: 50, public: true, tags: ['b'], note: 'secret' } }]], 'the answers as they were given, under their field names');
    await click(buttonNamed(t('acp.declineQuestion'), group()));
    assert.deepEqual(answered[1], [request, { action: 'decline' }], 'declining sends no answers');
    await view.rerender(h(cards.AcpElicitationCard, { request, t, busy: true, onAnswer() {} }));
    assert.ok($$('button, input, select', group()).every(control => control.disabled), 'busy: every control is held');
    await view.unmount();

    // Choices offered as one-of are read the same way by the generic form (a second field a number keeps this form out
    // of the native question card, which has its own tests below); a number that is not an integer is refused.
    const oneOf = { requestedSchema: { properties: { pick: { oneOf: [{ const: 'x', title: 'Ex' }, { const: 'y', title: 'Why', description: 'because' }] }, count: { type: 'integer' } } } };
    const choice = await mount(h(cards.AcpElicitationCard, { request: oneOf, t, onAnswer() {} }));
    assert.equal(textContent('.ra-acp-perm-head', choice.container), t('acp.question'), 'no message: the generic question');
    assert.equal($('.ra-acp-perm', choice.container).getAttribute('aria-label'), t('acp.question'));
    const one = $('select', choice.container);
    assert.deepEqual(texts('option', one), [t('acp.chooseAnswer'), 'Ex', 'Why']); assert.equal(one.options[2].title, 'because');
    await choose(one, 'y');
    await choice.unmount();
  });

  test('a question the plugin cannot ask is said to be unsupported, and cannot be answered', async () => {
    const view = await mount(h(cards.AcpElicitationCard, { request: { requestedSchema: { properties: { when: { type: 'object' }, tags: { type: 'array', items: { type: 'string' } } } } }, t, onAnswer() {} }));
    assert.equal(textContent('p[role="alert"]', view.container), t('acp.unsupportedQuestion'));
    assert.equal($$('.ra-acp-question-field', view.container).length, 0, 'no field is drawn for a question that cannot be asked');
    assert.equal(buttonNamed(t('acp.answerQuestion'), view.container).disabled, true);
    await view.unmount();
  });

  test('a question shaped like Claude Code\u2019s AskUserQuestion is the app\u2019s own question card: recommended option preselected and badged, custom row, paging 1 / N, next / submit, skip declines', async () => {
    const answered = [];
    const request = { requestId: 'q-claude', message: '终端里显示不了本地图片。两张新的能力全图（深色终端风、地铁线路图风）用哪种方式给你看？', requestedSchema: { type: 'object', required: ['question_0', 'question_1'], properties: {
      question_0: { type: 'string', title: '查看方式', oneOf: [
        { const: 'feishu', title: '飞书新文档 (Recommended)', description: '在飞书里新建一篇文档' },
        { const: 'self', title: '我自己打开文件', description: '直接打开本地文件' } ] },
      question_0_custom: { type: 'string', title: 'Other', description: 'Type your own answer, or add a note to the option you chose above (optional).' },
      question_1: { type: 'array', title: '还要什么', items: { anyOf: [
        { const: 'dark', title: '深色终端风' }, { const: 'metro', title: '地铁线路图风 （推荐）' }, { const: 'none', title: '都不要' } ] } },
      question_1_custom: { type: 'string', title: 'Other' },
    } } };
    const view = await mount(h(cards.AcpElicitationCard, { request, t, busy: false, pending: false, onAnswer: (...args) => answered.push(args) }));
    const card = () => $('.rssh-question-card', view.container);
    const options = () => $$('.rssh-question-option', card());
    const footer = label => $$('.rssh-question-footerActions button', card()).find(button => button.textContent.trim() === label);
    const pager = label => $$('.rssh-question-pager button', card()).find(button => button.getAttribute('aria-label') === label);
    const title = () => $('[id="' + card().getAttribute('aria-labelledby') + '"]', card());
    try {
      assert.equal($('.ra-acp-perm', view.container), null, 'the old orange bordered form is not drawn');
      assert.equal(card().getAttribute('data-question-key'), 'q-claude');
      assert.equal(title().tagName, 'H2'); assert.equal(title().textContent, request.message, 'the Agent\u2019s message is the question title');
      assert.equal(textContent('.rssh-question-eyebrow', card()), '查看方式', 'the field\u2019s title is the eyebrow, as the app\u2019s header is');
      assert.deepEqual(texts('.rssh-question-optionLabel', card()), ['飞书新文档', '我自己打开文件'], 'the recommended suffix is stripped from the label');
      assert.deepEqual(options().map(option => option.getAttribute('role')), ['radio', 'radio']);
      assert.deepEqual(options().map(option => option.getAttribute('aria-checked')), ['true', 'false'], 'the recommended first option starts selected, as the app preselects it');
      assert.deepEqual(texts('.rssh-question-badge', card()), [t('acp.questionRecommended')]);
      assert.deepEqual(texts('.rssh-question-option .rssh-question-number', card()), ['1', '2']);
      assert.deepEqual(texts('.rssh-question-description', card()), ['在飞书里新建一篇文档', '直接打开本地文件']);
      assert.equal(options()[0].getAttribute('aria-describedby'), $('.rssh-question-description', card()).getAttribute('id'));
      assert.ok(options().every(option => option.textContent.includes(option.getAttribute('aria-label'))), 'each option is named by its display label');
      const other = $('textarea', card());
      assert.equal(other.placeholder, t('acp.questionCustomPlaceholder')); assert.equal(other.getAttribute('aria-label'), t('acp.questionCustomAnswer'));
      assert.doesNotMatch(card().textContent, /Other|Recommended/, 'the schema\u2019s English "Other" is not a field of its own, and the suffix is not shown');
      assert.deepEqual($$('.rssh-question-headerActions button', card()).map(button => button.getAttribute('aria-label')), [t('acp.questionMinimize'), t('acp.questionCancel')]);
      assert.equal(textContent('.rssh-question-progress', card()), '1 / 2');
      assert.equal(pager(t('acp.questionPrev')).disabled, true); assert.equal(pager(t('acp.questionNext')).disabled, false);
      assert.equal(footer(t('acp.questionSkip')).disabled, false);
      assert.equal(footer(t('acp.questionNextAction')).disabled, false, 'the preselected recommended answer can move on');
      // Long copy has the app\u2019s expand toggles.
      const descriptionToggle = $('.rssh-question-descriptionToggle', card());
      assert.equal(descriptionToggle.getAttribute('aria-label'), t('acp.questionExpand')); assert.equal(descriptionToggle.getAttribute('aria-expanded'), 'false');
      await click(descriptionToggle);
      assert.equal(descriptionToggle.getAttribute('aria-expanded'), 'true'); assert.equal(descriptionToggle.getAttribute('aria-label'), t('acp.questionCollapse'));
      assert.equal(descriptionToggle.closest('[data-option-row]').hasAttribute('data-expanded'), true);
      await click(descriptionToggle);
      const titleToggle = $('.rssh-question-questionToggle', card());
      await click(titleToggle);
      assert.equal(titleToggle.getAttribute('aria-expanded'), 'true'); assert.equal(titleToggle.closest('.rssh-question-questionTitle').hasAttribute('data-expanded'), true);
      await click(titleToggle);
      // The header collapses the card to its header strip and brings it back.
      const minimize = buttonNamed(t('acp.questionMinimize'), card());
      await click(minimize);
      assert.ok(card().classList.contains('rssh-question-cardMinimized')); assert.equal($('.rssh-question-body', card()), null);
      assert.equal(title().textContent, request.message, 'the collapsed header still names the question');
      const maximize = buttonNamed(t('acp.questionMaximize'), card());
      assert.equal(maximize.getAttribute('aria-expanded'), 'false');
      await click(maximize);
      assert.ok($('.rssh-question-body', card()), 'the card opens again');
      // Choosing a single-select option moves to the next question by itself.
      await click(options()[1]);
      assert.equal(textContent('.rssh-question-progress', card()), '2 / 2');
      assert.equal(textContent('.rssh-question-eyebrow', card()), '还要什么');
      assert.equal(title().textContent, request.message);
      assert.deepEqual(options().map(option => option.getAttribute('role')), ['checkbox', 'checkbox', 'checkbox']);
      assert.deepEqual(options().map(option => option.getAttribute('aria-checked')), ['false', 'true', 'false'], 'the recommended multi-select options start selected');
      assert.deepEqual(texts('.rssh-question-badge', card()), [t('acp.questionRecommended')], 'only the genuinely recommended option is badged');
      assert.deepEqual(texts('.rssh-question-optionLabel', card()), ['深色终端风', '地铁线路图风', '都不要']);
      assert.equal(footer(t('acp.questionSubmit')).disabled, false);
      await click(options()[0]);
      assert.equal(options()[0].getAttribute('aria-checked'), 'true');
      await click(options()[0]);
      assert.equal(options()[0].getAttribute('aria-checked'), 'false');
      await click(options()[0]);
      const custom = $('textarea', card());
      await typeInto(custom, '多给我一张');
      assert.ok($('.rssh-question-customRow', card()).classList.contains('rssh-question-customRowActive'));
      assert.ok($('.rssh-question-customRow .rssh-question-checkboxChecked', card()), 'typing custom text checks the custom row\u2019s marker on a multi-select');
      assert.equal(custom.value, '多给我一张');
      await click(footer(t('acp.questionSubmit')));
      assert.deepEqual(answered, [[request, { action: 'accept', content: { question_0: 'self', question_1: ['metro', 'dark'], question_1_custom: '多给我一张' } }]], 'each answer goes under the Agent\u2019s own field name');
      // In flight: every control waits and the primary button says so.
      await view.rerender(h(cards.AcpElicitationCard, { request, t, busy: true, pending: true, onAnswer: (...args) => answered.push(args) }));
      assert.ok($$('button:not(.rssh-question-copyToggle), textarea', card()).every(control => control.disabled), 'busy: every answering control is held');
      assert.equal(footer(t('acp.questionSubmitting')).disabled, true, 'the primary button says the answer is on its way');
      await view.unmount();
      // 跳过 and the dismiss button both send the ACP decline, with no answers.
      const skipped = [];
      const fresh = await mount(h(cards.AcpElicitationCard, { request, t, busy: false, onAnswer: (...args) => skipped.push(args) }));
      await click(buttonNamed(t('acp.questionSkip'), fresh.container));
      await click(buttonNamed(t('acp.questionCancel'), fresh.container));
      assert.deepEqual(skipped, [[request, { action: 'decline' }], [request, { action: 'decline' }]]);
      await fresh.unmount();
    } finally { await view.unmount().catch(() => {}); }
  });


  test('a Codex question is the native card: short header, full question, recommended option, note row and optionless block', async () => {
    const answered = [];
    const request = { requestId: 'q-codex', message: 'Codex needs your input to continue.', requestedSchema: { type: 'object', required: ['deliverable', 'perspective'], properties: {
      deliverable: { type: 'string', title: '你希望最终交付物是什么形式？', description: '交付形式',
        oneOf: [
          { const: '调研报告 (Recommended)', title: '调研报告 (Recommended)', description: '输出结构化中文报告' },
          { const: '演示文稿', title: '演示文稿', description: '按汇报节奏组织' } ],
        _meta: { codex: { isOther: true, isSecret: false } } },
      deliverable_note: { type: 'string', title: 'Additional answer or note',
        _meta: { codex: { questionId: 'deliverable', role: 'user_note' }, _askUserQuestionCustomAnswer: true } },
      perspective: { type: 'string', title: '这次调研更偏向哪种视角？', description: '调研视角',
        oneOf: [
          { const: '工程+产业全景 (Recommended)', title: '工程+产业全景 (Recommended)', description: '兼顾技术与产业' },
          { const: '技术流程深挖', title: '技术流程深挖', description: '拆解技术细节' } ],
        _meta: { codex: { isOther: true, isSecret: false } } },
      perspective_note: { type: 'string', title: 'Additional answer or note',
        _meta: { codex: { questionId: 'perspective', role: 'user_note' } } },
    } } };
    const view = await mount(h(cards.AcpElicitationCard, { request, t, busy: false, onAnswer: (...args) => answered.push(args) }));
    const card = () => $('.rssh-question-card', view.container);
    const options = () => $$('.rssh-question-option', card());
    try {
      assert.equal($('.ra-acp-perm', view.container), null, 'the generic orange form is not used');
      assert.equal(textContent('.rssh-question-eyebrow', card()), '交付形式', 'the short description is the header');
      assert.equal(textContent('.rssh-question-title', card()), '你希望最终交付物是什么形式？', 'the full title is the question');
      assert.doesNotMatch(card().textContent, /Codex needs your input/, 'the generic ACP message is not shown as the question');
      assert.deepEqual(texts('.rssh-question-optionLabel', card()), ['调研报告', '演示文稿']);
      assert.deepEqual(texts('.rssh-question-badge', card()), [t('acp.questionRecommended')]);
      assert.equal(options()[0].getAttribute('aria-checked'), 'true', 'the recommended const value starts selected');
      assert.equal(textContent('.rssh-question-progress', card()), '1 / 2');
      await click(options()[1]);
      assert.equal(textContent('.rssh-question-eyebrow', card()), '调研视角');
      assert.equal(textContent('.rssh-question-title', card()), '这次调研更偏向哪种视角？');
      await click(options()[0]);
      await typeInto($('textarea', card()), '补充说明');
      await click(buttonNamed(t('acp.questionSubmit'), card()));
      assert.deepEqual(answered, [[request, { action: 'accept', content: {
        deliverable: '演示文稿', perspective: '工程+产业全景 (Recommended)', perspective_note: '补充说明' } }]],
      'the schema const values and the note under its own key are sent');
      await view.unmount();
      const freeAnswered = [];
      const freeRequest = { requestId: 'q-free', message: 'Codex needs your input to continue.', requestedSchema: { type: 'object', required: ['goal'], properties: {
        goal: { type: 'string', title: '你的目标是什么？', description: '目标', _meta: { codex: { isOther: true } } } } } };
      const free = await mount(h(cards.AcpElicitationCard, { request: freeRequest, t, busy: false, onAnswer: (...args) => freeAnswered.push(args) }));
      const freeCard = () => $('.rssh-question-card', free.container);
      try {
        assert.equal($$('.rssh-question-option', freeCard()).length, 0);
        assert.ok($('.rssh-question-customBlock', freeCard()), 'an optionless Codex question uses the native framed block');
        assert.equal(textContent('.rssh-question-eyebrow', freeCard()), '目标');
        assert.equal(textContent('.rssh-question-title', freeCard()), '你的目标是什么？');
        assert.equal(buttonNamed(t('acp.questionSubmit'), freeCard()).disabled, true);
        await typeInto($('textarea', freeCard()), '做一份调研');
        await click(buttonNamed(t('acp.questionSubmit'), freeCard()));
        assert.deepEqual(freeAnswered, [[freeRequest, { action: 'accept', content: { goal: '做一份调研' } }]]);
      } finally { await free.unmount(); }
    } finally { await view.unmount().catch(() => {}); }
  });

  test('the native question card holds an unanswered question back, pages with the arrows, answers a custom field by Enter under its own key and jumps to what is still required', async () => {
    const answered = [];
    const request = { requestId: 'q-key', requestedSchema: { type: 'object', required: ['question_0', 'question_1'], properties: {
      question_0: { type: 'string', title: '第一题', enum: ['a', 'b'] },
      question_0_custom: { type: 'string', title: 'Other' },
      question_1: { type: 'string', title: '第二题', oneOf: [{ const: 'c', title: 'C' }, { const: 'd', title: 'D' }] },
      question_1_custom: { type: 'string', title: 'Other' },
    } } };
    const view = await mount(h(cards.AcpElicitationCard, { request, t, busy: false, onAnswer: (...args) => answered.push(args) }));
    const card = () => $('.rssh-question-card', view.container);
    const options = () => $$('.rssh-question-option', card());
    const footer = label => $$('.rssh-question-footerActions button', card()).find(button => button.textContent.trim() === label);
    const pager = label => $$('.rssh-question-pager button', card()).find(button => button.getAttribute('aria-label') === label);
    const progress = () => textContent('.rssh-question-progress', card());
    const feedback = () => $('.rssh-question-feedback', card()).textContent;
    const key = (target, init) => fire(target, new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
    try {
      assert.equal(textContent('.rssh-question-title', card()), '第一题', 'without a message the field\u2019s title is the question');
      assert.equal($('.rssh-question-eyebrow', card()), null, 'and nothing is said twice');
      assert.deepEqual(options().map(option => option.getAttribute('aria-label')), ['a', 'b']);
      assert.equal(texts('.rssh-question-badge', card()).length, 0, 'no option is marked recommended');
      assert.equal(footer(t('acp.questionNextAction')).disabled, true, 'nothing chosen: the way forward waits');
      assert.equal(footer(t('acp.questionSkip')).disabled, false, 'skipping is always possible');
      await click(pager(t('acp.questionNext')));
      assert.equal(progress(), '2 / 2'); assert.equal(textContent('.rssh-question-title', card()), '第二题');
      assert.equal(footer(t('acp.questionSubmit')).disabled, true, 'a question not answered holds the submit button');
      await click(pager(t('acp.questionPrev')));
      assert.equal(progress(), '1 / 2');
      // Shift+Enter breaks a line and an IME composition is not an answer; Enter itself moves on.
      const first = $('textarea', card());
      await typeInto(first, '我的答案');
      assert.equal(footer(t('acp.questionNextAction')).disabled, false);
      await key(first, { shiftKey: true }); assert.equal(progress(), '1 / 2');
      await key(first, { isComposing: true }); assert.equal(progress(), '1 / 2');
      await key(first, {}); assert.equal(progress(), '2 / 2');
      assert.equal($('textarea', card()).value, '', 'each question has its own draft');
      const second = $('textarea', card());
      assert.equal(footer(t('acp.questionSubmit')).disabled, true, 'an empty required choice still holds submit even with a custom field');
      await key(second, {});
      assert.equal(feedback(), t('acp.questionUnanswered'), 'Enter on an unanswered question says what is missing');
      await typeInto(second, '补充');
      await key(second, {});
      assert.equal(progress(), '1 / 2', 'an incomplete draft jumps back to the first required question');
      assert.equal(feedback(), t('acp.questionIncomplete'));
      assert.equal($('textarea', card()).value, '我的答案', 'the typed custom answer is kept across pages');
      await click(options()[0]);
      assert.equal(progress(), '2 / 2', 'a single-select choice moves on');
      await click(options()[0]);
      assert.equal(footer(t('acp.questionSubmit')).disabled, false);
      await click(footer(t('acp.questionSubmit')));
      assert.deepEqual(answered, [[request, { action: 'accept', content: { question_0: 'a', question_1: 'c', question_0_custom: '我的答案', question_1_custom: '补充' } }]]);
      await view.unmount();
      // One question, no custom field, no message: everything the native card needs is still there, and dead pager arrows are disabled.
      const single = [];
      const only = { requestId: 'q-one', requestedSchema: { properties: { only: { type: 'string', title: 'Pick', enum: ['x', 'y'] } } } };
      const lone = await mount(h(cards.AcpElicitationCard, { request: only, t, busy: false, onAnswer: (...args) => single.push(args) }));
      const loneCard = () => $('.rssh-question-card', lone.container);
      assert.equal(textContent('.rssh-question-title', loneCard()), 'Pick');
      assert.equal($('textarea', loneCard()), null, 'no schema custom field: no custom row is invented');
      assert.equal(textContent('.rssh-question-progress', loneCard()), '1 / 1');
      assert.ok($$('.rssh-question-pager button', loneCard()).every(button => button.disabled), 'both pager arrows are disabled for one question');
      const loneSubmit = buttonNamed(t('acp.questionSubmit'), loneCard());
      assert.equal(loneSubmit.disabled, true);
      await click($$('.rssh-question-option', loneCard())[0]);
      assert.equal(loneSubmit.disabled, false);
      await click(loneSubmit);
      assert.deepEqual(single, [[only, { action: 'accept', content: { only: 'x' } }]]);
      await click(buttonNamed(t('acp.questionCancel'), loneCard()));
      assert.deepEqual(single[1], [only, { action: 'decline' }]);
      await lone.unmount();
    } finally { await view.unmount().catch(() => {}); }
  });

  test('a permission request is the app\u2019s waiting-for-approval card: native refusal and allow labels, a remember box, Enter and Escape', async () => {
    // DSH 0.3.0-rc.1 dsh-client-ui-approval/src/client/ApprovalCard.tsx:60-106: the strip, the body as one group, the remember box and the
    // action row with the refusal before the grant, Enter to allow and Escape to refuse. ACP options are shown under the app's labels.
    const answered = [], dismissed = [];
    const permission = { requestId: 'p1', tool: { name: 'Bash', title: 'Remove the build', rawInput: { command: 'rm -rf build' }, locations: [{ path: 'build' }] },
      options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow once' }, { optionId: 'allow-always', kind: 'allow_always', name: 'Allow always' }, { optionId: 'reject', kind: 'reject_once', name: 'Reject' }, { optionId: 'reject-always', kind: 'reject_always', name: 'Reject always' }],
      native: { sessionUpdate: 'permission_request' } };
    const view = await mount(h(cards.AcpPermissionCard, { permission, t, busy: false, onAnswer: (...args) => answered.push(args), onDismiss: (...args) => dismissed.push(args) }));
    const card = () => $('.rssh-approval', view.container);
    const names = () => $$('.rssh-approval-actions button', card()).map(node => node.textContent);
    const key = (target, name) => fire(target, new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    assert.equal(card().getAttribute('data-approval-key'), 'p1'); assert.equal(card().getAttribute('aria-busy'), 'false');
    assert.equal(textContent('.rssh-approval-strip', card()), t('acp.approvalWaiting'), 'the strip says the request waits');
    assert.equal($('.rssh-approval-strip .rssh-native-dot', card()).getAttribute('data-state'), 'warning', 'a warning dot while the request waits');
    const body = $('.rssh-approval-body', card());
    assert.equal(body.getAttribute('role'), 'group'); assert.equal(body.getAttribute('aria-label'), t('acp.approvalDetail')); assert.equal(body.tabIndex, 0, 'the details are one group a keyboard can reach');
    assert.equal(textContent('.rssh-approval-headline', card()), 'Remove the build', 'the reason the Agent gave is the headline, said once');
    assert.ok(!textContent('.rssh-approval-headline', card()).includes('Bash'), 'and the tool\u2019s name is not repeated beside it');
    assert.deepEqual(texts('.ra-acp-loc', card()), ['build'], 'a location without a line number is the path alone');
    assert.equal(textContent('.rssh-approval-command', card()), 'rm -rf build', 'the command the call names, as the app\u2019s card shows the call\u2019s command');
    assert.deepEqual(names(), [t('acp.reject'), t('acp.allow')], 'the app\u2019s refusal and grant labels, not the Agent\u2019s raw option names');
    const allow = buttonNamed(t('acp.allow'), card());
    assert.ok(allow.classList.contains('rssh-native-button-primary'), 'allowing is the way forward');
    assert.ok(buttonNamed(t('acp.reject'), card()).classList.contains('rssh-approval-reject'), 'the refusal hovers red, as the app\u2019s refusal does');
    assert.equal(textContent('.rssh-approval-remember', card()).trim(), t('acp.rememberChoice'), 'persistent options offer the app\u2019s remember box');
    await click(allow); await click(buttonNamed(t('acp.reject'), card()));
    assert.deepEqual(answered, [[permission, 'allow'], [permission, 'reject']], 'unchecked: the once options');
    const box = $('input[type="checkbox"]', card()); await click(box); assert.equal(box.checked, true);
    await click(buttonNamed(t('acp.allow'), card())); await click(buttonNamed(t('acp.reject'), card()));
    assert.deepEqual(answered.slice(2), [[permission, 'allow-always'], [permission, 'reject-always']], 'checked: the persistent options');
    await click(box); assert.equal(box.checked, false);
    // Enter allows once and Escape refuses once, once the card has the focus; a key alone never makes a decision that would persist.
    body.focus();
    await key(card(), 'Enter'); await key(card(), 'Escape');
    assert.deepEqual(answered.slice(4), [[permission, 'allow'], [permission, 'reject']]);
    await key(allow, 'Enter'); assert.equal(answered.length, 6, 'Enter on a button is left to that control');
    assert.equal($('details.rssh-flow-raw', card()), null, 'the card shows the app\u2019s detail, not the raw event disclosure');
    // While the answer is on its way the strip\u2019s dot turns, the card says it is busy and nothing can be answered twice.
    await view.rerender(h(cards.AcpPermissionCard, { permission, t, busy: true, pending: true, onAnswer() {}, onDismiss() {} }));
    assert.equal(card().getAttribute('aria-busy'), 'true'); assert.equal($('.rssh-approval-strip .rssh-native-spinner', card()).getAttribute('data-state'), 'ongoing', 'the dot turns while the answer is on its way');
    assert.ok($$('button', card()).every(button => button.disabled), 'held while the answer is on its way');
    assert.ok($('input[type="checkbox"]', card()).disabled, 'the remember box is held as well');
    // No options offered: the app still has its refusal, which cancels the request.
    const noOptionsPermission = { ...permission, requestId: 'p2', tool: { name: 'Write', title: 'notes.md', rawInput: { file_path: 'notes.md' } }, options: [] };
    await view.rerender(h(cards.AcpPermissionCard, { permission: noOptionsPermission, t, busy: false, onAnswer: (...args) => answered.push(args), onDismiss: (...args) => dismissed.push(args) }));
    assert.deepEqual(texts('.ra-acp-loc', card()), ['notes.md']);
    assert.equal($('.rssh-approval-command', card()), null);
    assert.deepEqual(names(), [t('acp.reject')], 'no options offered: only the app\u2019s refusal');
    await click(buttonNamed(t('acp.reject'), card()));
    assert.deepEqual(dismissed, [[noOptionsPermission]], 'a refusal with no reject option cancels the request');
    // Nothing known of the tool: the app\u2019s own sentence names it by its generic name; no place and no command named: none shown.
    const persistentPermission = { requestId: 'p3', tool: { name: 'Bash' }, options: [{ optionId: 'always', kind: 'allow_always', name: 'Allow always' }, { optionId: 'never', kind: 'reject_always', name: 'Reject always' }] };
    await view.rerender(h(cards.AcpPermissionCard, { permission: persistentPermission, t, busy: false,
      onAnswer: (...args) => answered.push(args), onDismiss: (...args) => dismissed.push(args) }));
    assert.equal(textContent('.rssh-approval-headline', card()), t('acp.permissionEscalation', { toolName: 'Bash' }));
    absent('.rssh-approval-detail', card(), 'no place and no command named: none shown');
    // Only persistent options: a key alone grants or refuses nothing; the remember box is the deliberate way to persist.
    const persistentBefore = answered.length, dismissedBefore = dismissed.length;
    $('.rssh-approval-body', card()).focus();
    await key(card(), 'Enter'); await key(card(), 'Escape');
    assert.equal(answered.length, persistentBefore, 'Enter grants nothing that would persist');
    assert.equal(dismissed.length, dismissedBefore + 1, 'Escape refuses without persisting: the request is dismissed');
    await click($('input[type="checkbox"]', card()));
    await key(card(), 'Enter'); await key(card(), 'Escape');
    assert.deepEqual(answered.slice(-2), [[persistentPermission, 'always'], [persistentPermission, 'never']], 'checked: Enter and Escape use the persistent options');
    // A Host tool request names the local host in its headline.
    await view.rerender(h(cards.AcpPermissionCard, { permission: { requestId: 'p4', hostTool: 'bash', tool: { name: 'mcp__dsh__bash', title: 'dsh: bash', rawInput: { command: 'git pull' } }, options: [{ optionId: 'allow', kind: 'allow_once', name: 'Yes' }, { optionId: 'reject', kind: 'reject_once', name: 'No' }] }, t, busy: false, onAnswer() {}, onDismiss() {} }));
    assert.equal(textContent('.rssh-approval-headline', card()), t('acp.hostToolApproval', { toolName: 'dsh: bash' }));
    assert.equal(textContent('.rssh-approval-command', card()), 'git pull');
    // Codex wraps an MCP call's arguments; the approval shows the same nested command the tool row uses.
    await view.rerender(h(cards.AcpPermissionCard, { permission: { requestId: 'p5', hostTool: 'bash', tool: { name: 'mcp__dsh__bash', title: 'dsh: bash', rawInput: { server: 'dsh', tool: 'bash', arguments: { command: 'ls -la' } } }, options: [{ optionId: 'allow', kind: 'allow_once', name: 'Yes' }, { optionId: 'reject', kind: 'reject_once', name: 'No' }] }, t, busy: false, onAnswer() {}, onDismiss() {} }));
    assert.equal(textContent('.rssh-approval-headline', card()), t('acp.hostToolApproval', { toolName: 'dsh: bash' }));
    assert.equal(textContent('.rssh-approval-command', card()), 'ls -la');
    assert.deepEqual(names(), [t('acp.reject'), t('acp.allowOnce')], 'with no persistent option the grant says allow once');
    assert.equal($('input[type="checkbox"]', card()), null, 'and no remember box is offered');
    await view.unmount();
  });

  test('a thought that is still streaming shows it by the sweep of its summary and says 「运行中」 to screen readers only; a settled thought shows its first line plain', async () => {
    // DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/ReasoningRow.tsx:68-77,94: the summary is swept by TextShimmer while running and
    // the word 「运行中」 sits in a visually hidden span outside the row's button; nothing of it is visible.
    const { AcpThought } = await import('../src/client/thought.js');
    const item = { type: 'thought', text: 'Looking at the build\n\nand the tests', streaming: true };
    const view = await mount(h(AcpThought, { item, t, running: true }));
    try {
      const row = $('.rssh-thought', view.container), toggle = $('.rssh-thought-toggle', row);
      assert.ok(row.hasAttribute('data-running'));
      assert.equal($('.rssh-flow-status', row), null, 'no visible 「运行中」 beside the title');
      assert.ok(!toggle.textContent.includes('运行中'), 'nothing inside the button says it: the row\u2019s visible words are its title and its summary');
      const hidden = $('.rssh-flow-sr', row);
      assert.ok(hidden, 'the word is in the row for screen readers'); assert.equal(hidden.textContent, '运行中');
      assert.equal(row.firstElementChild, hidden, 'it stands outside the button: the button\u2019s accessible name is its aria-label, and a hidden word inside it would not be read');
      assert.equal(toggle.getAttribute('aria-label'), '思考 · 展开');
      const summary = $('.rssh-thought-summary', row);
      assert.equal($('.rssh-running-text-base', summary).textContent, 'Looking at the build', 'the latest completed paragraph\u2019s first line, as the app previews it while streaming');
      assert.ok(summary.hasAttribute('data-streaming'));
      const sweep = $('.rssh-running-sweep', summary);
      assert.ok(sweep, 'the words are swept while the thought runs'); assert.equal(sweep.textContent, 'Looking at the build', 'a copy of the words in the sweep\u2019s colour travels with it');
      assert.equal($('.rssh-running-text-decoration', summary).getAttribute('aria-hidden'), 'true', 'the decoration is not read');
      assert.ok($('.rssh-running-text-decoration', summary).hasAttribute('inert'), 'and takes no pointer');
      // The thought settles: no sweep, no hidden word, the first line plain.
      await view.rerender(h(AcpThought, { item: { type: 'thought', text: item.text }, t, running: false }));
      const settled = $('.rssh-thought', view.container);
      assert.equal(settled.hasAttribute('data-running'), false); assert.equal($('.rssh-flow-sr', settled), null);
      const plain = $('.rssh-thought-summary', settled);
      assert.equal(plain.hasAttribute('data-streaming'), false); assert.equal($('.rssh-running-sweep', settled), null, 'a settled thought does not sweep');
      assert.equal(plain.textContent, 'Looking at the build'); assert.equal(plain.getAttribute('title'), 'Looking at the build');
      // Opened while running: the summary gives way to the body, and the hidden word stays.
      await view.rerender(h(AcpThought, { item, t, running: true, renderFactorySlot: (name, props) => h('p', { className: 'the-body' }, props.text) }));
      await click($('.rssh-thought-toggle', view.container));
      assert.equal($('.rssh-thought-toggle', view.container).getAttribute('aria-expanded'), 'true');
      assert.equal($('.rssh-thought-summary', view.container), null, 'no summary beside an open thought');
      assert.equal(textContent('.the-body', view.container), item.text);
      assert.equal($('.rssh-flow-sr', view.container).textContent, '运行中');
    } finally { await view.unmount(); }
  });
}
