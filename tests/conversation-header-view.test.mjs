import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { headerMessages, METRICS_INTERVAL_MS, METRICS_MAX_AGE_MS } from '../src/client/conversation-header-model.js';

// The header of a remote conversation as the page draws it — the real component (src/client/conversation-header.js) with the
// real poller of its host (src/client/conversation-header-model.js), the real React and a real DOM — with its clock moved by
// hand: every timer the page sets (the poller's next ask, the header's own look every quarter minute and at the moment a
// reading grows too old) and `Date.now()` itself run on one clock, which the test advances ten milliseconds at a time — so
// that what falls due runs at the moment it is due — looking at what is drawn every tenth of a second.
// What the Host does is stood in for, with what was measured on the owner's host from this machine: an ask is answered
// 1.03 s later with a reading dated the moment it answers, as the Host dates one (lib/host-metrics.js); a host that cannot be
// reached fails 8 s later, the limit the Host keeps for the command — or sooner, where a test says how a connection fails.
//
// Opt in with DSH_UI_DEPS, a directory whose node_modules hold react, react-dom and jsdom.

const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (uiDeps) registerHooks({ resolve(specifier, context, next) {
  return /^(react|react-dom|scheduler)(\/|$)/.test(specifier) ? next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href }) : next(specifier, context);
} });
const needs = uiDeps ? {} : { skip: 'needs DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' };

const ROUND_TRIP_MS = 1030, TIMEOUT_MS = 8000, STEP_MS = 100, TICK_MS = 10;
const OWNER_HOST = ['CPU 1%', '内存 9%', '磁盘 10%', '延迟 23 ms'];

/** The page, with its clock. `advance` moves the clock and runs whatever falls due on the way, then lets the page draw. */
async function open(t) {
  const { JSDOM } = createRequire(join(uiDeps, 'package.json'))('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'DOMParser']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const clock = t.mock.timers;
  clock.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.UTC(2026, 11, 9, 8, 0, 0) });
  const React = await import('react');
  const { act } = React, { createRoot } = await import('react-dom/client'), { flushSync } = await import('react-dom');
  const { locale } = await import('../src/client/shared.js');
  const { ConversationBar } = await import('../src/client/conversation-header.js');
  // The plugin's words, as the app binds them for a page.
  locale.t = (key, params = {}) => String(headerMessages.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));

  // ---- The Host ----
  // Every ask is kept; an answer is kept by the moment its reading is dated.
  const asked = [], answered = []; let reachable = true, refusedAfter = TIMEOUT_MS;
  globalThis.fetch = (url, init = {}) => {
    assert.equal(String(url).split('/').pop(), 'hostMetrics', 'the header asks the Host for what its host is using, and for nothing else');
    asked.push(Date.now());
    // What becomes of this ask is settled when it is made, as a connection is: the host is reached, or it is not.
    const reached = reachable;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = Date.now(); if (reached) answered.push(at);
        const json = async () => reached ? { ok: true, metrics: { at, latencyMs: 23, cpu: { percent: 1 }, memory: { percent: 9, usedBytes: 24326993920, totalBytes: 270190366720 },
          disk: { percent: 10, usedBytes: 52729557811, totalBytes: 527295578112, availBytes: 474566020301 } } }
          : { ok: false, error: { code: 'ssh_timeout', message: 'SSH operation timed out' } };
        resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, json });
      }, reached ? ROUND_TRIP_MS : refusedAfter);
      init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })); }, { once: true });
    });
  };
  // The moment the host last answered no later than `at`; null when it never had.
  const lastAnswer = at => answered.filter(time => time <= at).at(-1) ?? null;

  // ---- The page ----
  // The conversation is looked at, on a remote workspace, and was last active 20 s before it was drawn.
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  const startedAt = Date.now(), updatedAt = startedAt - 20000;
  await act(async () => { flushSync(() => root.render(React.createElement(ConversationBar, { title: 'A remote conversation', sessionId: 's1', active: true, backend: { sessionId: 's1' },
    useRemoteSessionStatuses: select => select({ byId: {} }), useSessions: select => select({ byId: { s1: { updatedAt } } }), timing: { hidden: () => false } }))); });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    startedAt, asked, answered, lastAnswer,
    // Whether the host is reached from now on, and how long a connection it refuses takes to fail (the Host's limit, 8 s, unless said).
    reach(value, afterMs = TIMEOUT_MS) { reachable = value; refusedAfter = afterMs; },
    // What the header draws of the host: the items of its group, nothing when the group is not drawn.
    host: () => [...container.querySelectorAll('[data-group="host"] .rssh-header-fact')].map(item => item.textContent),
    hostGroup: () => container.querySelector('[data-group="host"]'),
    // How long ago the conversation was last active, as the header says it.
    time: () => container.querySelector('[data-group="time"]')?.textContent ?? null,
    // The clock moves ten milliseconds at a time — so that what falls due runs at the moment it is due — and the page is
    // looked at every tenth of a second.
    async advance(ms, see = () => {}) {
      for (let gone = 0; gone < ms; gone += STEP_MS) {
        await act(async () => { for (let part = 0; part < STEP_MS / TICK_MS; part++) { clock.tick(TICK_MS); await settle(); } });
        see(Date.now());
      }
    },
    async close() { await act(async () => { root.unmount(); }); container.remove(); },
  };
}

test('a reading of the host is drawn from the moment the host has answered, and stays while it is younger than the maximum age — at every tenth of a second of three minutes, whatever the header\u2019s quarter-minute look and the arrival of the next reading make of it', needs, async t => {
  const page = await open(t);
  try {
    const wrong = [];
    const check = at => {
      const last = page.lastAnswer(at), expected = last !== null && at - last <= METRICS_MAX_AGE_MS, drawn = page.host();
      if (expected !== (drawn.length > 0) || (expected && drawn.join(' ') !== OWNER_HOST.join(' '))) wrong.push({ sinceOpened: at - page.startedAt, sinceAnswer: last === null ? null : at - last, drawn });
      // How long ago the conversation was last active is said throughout, whether the reading of its host is drawn or not.
      if (!page.time()) wrong.push({ sinceOpened: at - page.startedAt, time: page.time() });
    };
    check(page.startedAt);
    await page.advance(180000, check);
    assert.deepEqual(wrong.slice(0, 8), [], 'drawn whenever the host answered within the last 45 s, and only then (times in ms)');
    // The host was asked at once, then one interval after each answer, for the whole three minutes, and answered every time.
    const period = METRICS_INTERVAL_MS + ROUND_TRIP_MS;
    assert.deepEqual(page.asked.map(at => at - page.startedAt), Array.from({ length: Math.floor((180000 - ROUND_TRIP_MS) / period) + 1 }, (_, index) => index * period));
    assert.deepEqual(page.answered, page.asked.map(at => at + ROUND_TRIP_MS));
  } finally { await page.close(); }
});
// The app's interface primitives, which the page asks for by name while it runs (src/client/ui-primitives.js): answered with the
// real package, after the hooks above so that it answers first (tests/helpers/ui-primitives.mjs). Nothing is loaded until a module asks.
if (uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

test('the defect: a reading that arrives between two of the header\u2019s quarter-minute looks — 12 s after the last one, as readings do on the owner\u2019s host — is drawn at once, not only at the next look', needs, async t => {
  const page = await open(t);
  try {
    // The first answer comes 1.03 s after the page was drawn, the moment the header last looked.
    await page.advance(1100);
    assert.deepEqual(page.host(), OWNER_HOST);
    // The next answer comes 12.06 s after the page was drawn: 12 s after the header's look, and 3 s before the next one.
    const seen = [];
    await page.advance(11000, at => seen.push([at - page.startedAt, page.host().length]));
    assert.deepEqual(page.answered.map(at => at - page.startedAt), [1030, 12060]);
    assert.ok(seen.filter(([at]) => at >= 12100).every(([, items]) => items === OWNER_HOST.length), 'drawn from the tenth of a second after the answer on: ' + JSON.stringify(seen.filter(([, items]) => items !== OWNER_HOST.length)));
    assert.deepEqual(page.host(), OWNER_HOST);
  } finally { await page.close(); }
});

test('a host that stops answering keeps its last reading on the screen until that is 45 s old — no tenth of a second longer, with nothing put in its place — and is asked again later and later; answering again, its reading is back at once', needs, async t => {
  const page = await open(t);
  try {
    // Two readings have come: 1.03 s and 12.06 s after the page was drawn. The second is the last the host will answer for a while.
    await page.advance(13000);
    const last = page.answered.at(-1);
    assert.deepEqual(page.answered.map(at => at - page.startedAt), [1030, 12060]);
    assert.deepEqual(page.host(), OWNER_HOST);
    page.reach(false);
    // The ask due one interval after the last answer fails 8 s later; the next comes 20 s after that failure, the one after 30 s.
    const wrong = [], empty = [];
    await page.advance(50000, at => {
      const drawn = page.host().length > 0, expected = at - last <= METRICS_MAX_AGE_MS;
      if (drawn !== expected) wrong.push({ sinceAnswer: at - last, drawn });
      if (!drawn) empty.push(at);
    });
    assert.deepEqual(wrong, [], 'drawn while the last answer is younger than 45 s, and not after');
    assert.ok(empty.length && empty[0] - last <= METRICS_MAX_AGE_MS + STEP_MS, 'it leaves at the moment it grows too old: ' + (empty[0] - last) + ' ms after the answer');
    assert.equal(page.hostGroup(), null, 'no group is left behind for it: no separator, no placeholder');
    assert.ok(page.time(), 'and the time is still said');
    const failures = page.asked.filter(at => at > last).map(at => at - last);
    assert.ok(failures.length >= 2 && Math.abs(failures[0] - METRICS_INTERVAL_MS) <= STEP_MS && failures[1] - failures[0] === TIMEOUT_MS + 20000, 'asked again later and later: ' + failures.join(', ') + ' ms after the last answer');
    // The host is reached again: nothing is drawn before it has answered, and its reading is back at the tenth of a second of the answer.
    assert.equal(page.hostGroup(), null);
    page.reach(true);
    const back = [];
    await page.advance(40000, at => { if (!back.length && page.host().length) back.push(at); });
    const again = page.answered.find(at => at > last);
    assert.ok(again !== undefined && page.answered.length >= 3, 'the host answered again');
    assert.ok(back[0] - again >= 0 && back[0] - again < STEP_MS, 'drawn at the first tenth of a second after the answer: ' + (back[0] - again) + ' ms');
    // The ask that was answered is the one the retries had led to: one interval, a failure (8 s), 20 s, a failure, 30 s — after the last answer.
    const answeredAsk = page.asked.find(at => at > last && at >= again - ROUND_TRIP_MS);
    assert.equal(answeredAsk - last, METRICS_INTERVAL_MS + 2 * TIMEOUT_MS + 20000 + 30000);
    assert.deepEqual(page.host(), OWNER_HOST);
  } finally { await page.close(); }
});

test('two quick failures in a row do not empty the header either: the ask after the second one is placed early enough for its answer to replace the last reading before it is 45 s old', needs, async t => {
  const page = await open(t);
  try {
    // Readings came 1.03 s and 12.06 s after the page was drawn; the second leaves at 57.06 s. From now on the host refuses each connection, which fails 1 s after it is asked.
    await page.advance(13000);
    page.reach(false, 1000);
    const wrong = [];
    await page.advance(60000, at => {
      // The host is reached again once the fourth ask has been made (and has failed); the fifth is answered.
      if (page.asked.length >= 4) page.reach(true);
      const last = page.lastAnswer(at), expected = last !== null && at - last <= METRICS_MAX_AGE_MS, drawn = page.host();
      if (expected !== (drawn.length > 0)) wrong.push({ sinceOpened: at - page.startedAt, sinceAnswer: last === null ? null : at - last, drawn });
    });
    // Asked one interval after the last answer and 20 s after the first failure, as before; then, with the back-off at 30 s, early enough
    // instead: 14 s after the second failure, leaving the 1.03 s the last answer took and 2 s more before the reading leaves. The answer
    // came at 55.09 s. (The old rule asked at 74.06 s, and the group was absent from 57.1 s to 75.09 s.)
    assert.deepEqual(page.asked.slice(0, 5).map(at => at - page.startedAt), [0, 11030, 22060, 43060, 54060]);
    assert.deepEqual(page.answered.slice(0, 3).map(at => at - page.startedAt), [1030, 12060, 55090], 'the answer that replaces the reading came before it left');
    assert.deepEqual(wrong, [], 'the group is absent at no tenth of a second');
    assert.deepEqual(page.host(), OWNER_HOST);
  } finally { await page.close(); }
});
