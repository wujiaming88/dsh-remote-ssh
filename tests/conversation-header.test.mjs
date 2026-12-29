import test from 'node:test';
import assert from 'node:assert/strict';
import { runningSubagents, subagentName, headerStatus, timeAgo, moment, formatBytes, metricsItems, nextMetricsDelay, readingIsFresh, readingExpiresAt,
  createReadingsMemory, createMetricsPoller, METRICS_INTERVAL_MS, METRICS_MAX_AGE_MS, METRICS_RETRY_MAX_MS, METRICS_ANSWER_MARGIN_MS, METRICS_ANSWER_DEFAULT_MS, headerMessages } from '../src/client/conversation-header-model.js';

const words = headerMessages.zh;
const t = (key, params = {}) => (words[key] || key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
const subagent = (identity, state, extra = {}) => ({ type: 'subagent', identity, subagent: { title: identity, state, ...extra } });
const MINUTE = 60000, HOUR = 60 * MINUTE;

test('the sub-agents an Agent has running are told from its last report of each: working or waiting is running, done or failed is not; the ones in the background are told apart', () => {
  const items = [
    { type: 'text', text: 'an answer' },
    subagent('a', 'in_progress'),
    subagent('b', 'running', { background: true }),
    subagent('c', 'completed'),
    subagent('d', 'failed'),
    subagent('e', 'pending'),
    { type: 'subagent', identity: 'f', subagent: { status: 'completed', title: 'f' } },
  ];
  const running = runningSubagents(items);
  assert.deepEqual(running.subagents.map(subagentName), ['a', 'e']);
  assert.deepEqual(running.background.map(subagentName), ['b']);
  // An update that says the same sub-agent is done takes it out, as the transcript merges the two into one item.
  assert.deepEqual(runningSubagents([subagent('a', 'in_progress'), subagent('a', 'completed')]).subagents, []);
  assert.deepEqual(runningSubagents(null), { subagents: [], background: [] });
  assert.equal(subagentName({ type: 'subagent', subagent: { description: ' look this up ' } }), 'look this up', 'a sub-agent without a title is named by what it was asked to do');
});

test('the state of the Session is the mark the app\u2019s own Session list draws for it, with its word: its dot where it has one, and an icon of its icon set for the two states it leaves bare', () => {
  const entry = { sessionId: 's1' };
  const mark = (dot, label, icon = null) => ({ dot, icon, label });
  // What the app's Session row draws (dsh-client-ui-workspace, rows/Rows.tsx): a spinner for running, an amber dot for waiting, a green one for a completion not yet seen.
  assert.deepEqual(headerStatus({ ...entry, status: 'running' }, 's1'), mark('ongoing', 'header.status.running'));
  assert.deepEqual(headerStatus({ ...entry, status: 'waiting', waitingFor: 'permission' }, 's1'), mark('warning', 'header.status.permission'));
  assert.deepEqual(headerStatus({ ...entry, status: 'waiting', waitingFor: 'elicitation' }, 's1'), mark('warning', 'header.status.input'));
  assert.deepEqual(headerStatus({ ...entry, status: 'waiting', waitingFor: 'other' }, 's1'), mark('warning', 'header.status.waiting'));
  assert.deepEqual(headerStatus({ ...entry, status: 'completed', completionUnread: true }, 's1'), mark('done', 'header.status.completed'));
  // A completion that was seen, like a Session that never ran, is a Session at rest: the header draws nothing for it since 3.0.0-rc.151
  // (the app's own header draws no state; its list keeps the grey dot for the hover card, which the plugin's hover line now answers).
  assert.equal(headerStatus({ ...entry, status: 'completed' }, 's1'), null, 'a completion that was seen is a Session at rest');
  assert.deepEqual(headerStatus({ ...entry, status: 'error' }, 's1'), mark('error', 'header.status.error'));
  assert.equal(headerStatus({ ...entry, status: 'idle' }, 's1'), null, 'and so is an idle one');
  // The app's list draws nothing for a detached Agent or a cancelled turn: each takes an icon, and never a dot as well.
  assert.deepEqual(headerStatus({ ...entry, status: 'disconnected' }, 's1'), mark(null, 'header.status.disconnected', 'close'));
  assert.deepEqual(headerStatus({ ...entry, status: 'stopped' }, 's1'), mark(null, 'header.status.stopped', 'stop'));
  for (const state of ['running', 'waiting', 'error', 'disconnected', 'stopped']) {
    const status = headerStatus({ ...entry, status: state }, 's1');
    assert.equal(Number(status.dot !== null) + Number(status.icon !== null), 1, state + ': one mark, not both and not none');
  }
  // An idle Session, and a completion that was seen, have none: the app's header draws no state for a Session at rest (since 3.0.0-rc.151).
  assert.equal(headerStatus({ ...entry, status: 'idle' }, 's1'), null);
  // Nothing reported is nothing shown.
  assert.deepEqual(headerStatus({ ...entry, status: 'unknown' }, 's1'), mark(null, 'header.status.unknown', 'warning'));
  assert.equal(headerStatus(null, 's1'), null);
  assert.equal(headerStatus({ ...entry, status: 'running' }, 's2'), null, 'the state of another Session is not this one');
  assert.equal(headerStatus({ ...entry, status: 'running' }), null);
});

test('a moment is said by how far away it is, and a date when it is further back', () => {
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  assert.equal(timeAgo(now - 10000, now, t), '刚刚');
  assert.equal(timeAgo(now - 5 * MINUTE, now, t), '5 分钟前');
  assert.equal(timeAgo(now - 59 * MINUTE, now, t), '59 分钟前');
  assert.equal(timeAgo(now - 3 * HOUR, now, t), '3 小时前');
  assert.equal(timeAgo(now - 29 * 24 * HOUR, now, t), '29 天前');
  assert.equal(timeAgo(now - 400 * 24 * HOUR, now, t), moment(now - 400 * 24 * HOUR, now), 'further back than a month: the date');
  assert.equal(timeAgo(0, now, t), null);
  assert.equal(timeAgo(NaN, now, t), null);
  const sameOptions = { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false };
  assert.equal(moment(now, now), new Date(now).toLocaleString(undefined, sameOptions), 'this year: month, day and time, in the language of the page — ' + moment(now, now));
  assert.equal(moment(now, now).includes('2026'), false, 'the year is not repeated when it is this one');
  assert.ok(moment(now - 400 * 24 * HOUR, now).includes(String(new Date(now - 400 * 24 * HOUR).getFullYear())), 'another year: with the year');
  assert.equal(moment(0), null);
});

test('a size is said in the units a person reads', () => {
  assert.equal(formatBytes(512 * 1024 * 1024), '512 MB');
  // In the binary units the tools of a Linux host report (free -h, df -h).
  assert.equal(formatBytes(15769542656), '14.7 GB');
  assert.equal(formatBytes(270190366720), '252 GB');
  assert.equal(formatBytes(1.2 * 1024 ** 4), '1.2 TB');
  assert.equal(formatBytes(16 * 1024 ** 3), '16 GB', 'a whole number is not written with a decimal');
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-1), null);
  assert.equal(formatBytes(NaN), null);
});

const HINT = words['header.metricsHint'];
const labels = items => items.map(item => item.label);

test('a reading of the host is one item for each part that was read — its icon, its value and the amounts behind it on hover — and nothing for a part that was not read', () => {
  const now = Date.now();
  const reading = { at: now, cpu: { percent: 7, cores: 8 }, memory: { percent: 38, usedBytes: 6528350208, totalBytes: 17179869184 }, disk: { percent: 61, usedBytes: 327491297280, totalBytes: 536870912000, availBytes: 209379614720 } };
  const full = metricsItems(reading, t, now);
  assert.deepEqual(labels(full), ['CPU 7%', '内存 38%', '磁盘 61%']);
  assert.deepEqual(full.map(item => item.key), ['cpu', 'memory', 'disk']);
  assert.deepEqual(full.map(item => item.icon), ['host-cpu', 'host-memory', 'host-disk']);
  assert.deepEqual(full.map(item => [item.name, item.value]), [['CPU', '7%'], ['内存', '38%'], ['磁盘', '61%']], 'the label is split for its own emphasis, without changing the words');
  // The amounts behind each percentage are on that item, and nothing else is.
  assert.equal(full[0].detail, 'CPU 7%\n8 核\n' + HINT);
  assert.equal(full[1].detail, '内存 38%\n内存已用 6.1 GB / 16 GB\n' + HINT);
  assert.equal(full[2].detail, '磁盘 61%\n磁盘已用 305 GB / 500 GB\n' + HINT);
  // A host without procfs reports the disk alone: one item, with no separator left behind and nothing to explain.
  assert.deepEqual(metricsItems({ at: now, disk: { percent: 28 } }, t, now), [{ key: 'disk', icon: 'host-disk', name: '磁盘', value: '28%', label: '磁盘 28%', detail: '磁盘 28%\n' + HINT }]);
  // What the host of the owner's screenshot reported: the processor and the memory, and no disk.
  assert.deepEqual(labels(metricsItems({ at: now, cpu: { percent: 0 }, memory: { percent: 6, usedBytes: 15892017152, totalBytes: 270190366720 } }, t, now)), ['CPU 0%', '内存 6%']);
  assert.equal(metricsItems({ at: now, cpu: { percent: 1 } }, t, now)[0].detail, 'CPU 1%\n' + HINT, 'no count of cores reported: none is said');
  // Too old to say what the host is doing now, dated ahead of this page, empty, or absent: nothing.
  assert.equal(metricsItems(reading, t, now + METRICS_MAX_AGE_MS + 1), null);
  assert.ok(metricsItems(reading, t, now + METRICS_MAX_AGE_MS), 'still shown at the limit');
  assert.equal(metricsItems({ ...reading, at: now + 60000 }, t, now), null);
  assert.equal(metricsItems({ at: now, cpu: null, memory: null, disk: null }, t, now), null);
  assert.equal(metricsItems(null, t, now), null);
  assert.equal(metricsItems({ at: now, memory: { percent: 4, usedBytes: -1 } }, t, now)[0].detail, '内存 4%\n' + HINT, 'a size that is not one is not said');
  // The remote round trip, when it was measured: whole milliseconds, split into its label and value like the host parts.
  const timed = metricsItems({ ...reading, latencyMs: 23.6 }, t, now);
  assert.deepEqual(labels(timed), ['CPU 7%', '内存 38%', '磁盘 61%', '延迟 24 ms'], 'a measured latency is rounded to whole milliseconds');
  assert.deepEqual(timed.at(-1), { key: 'latency', icon: 'link', name: '延迟', value: '24 ms', label: '延迟 24 ms', detail: '远端主机往返延迟：24 ms\n' + HINT });
  assert.deepEqual(labels(metricsItems({ at: now, latencyMs: 0 }, t, now)), ['延迟 0 ms'], 'zero is a measurement, not a missing value');
  assert.deepEqual(labels(metricsItems({ at: now, latencyMs: 12.4, cpu: { percent: 1 } }, t, now)), ['CPU 1%', '延迟 12 ms']);
  for (const bad of [undefined, null, NaN, Infinity, -1, '23']) assert.deepEqual(labels(metricsItems({ at: now, cpu: { percent: 1 }, latencyMs: bad }, t, now)), ['CPU 1%'], 'a latency that is not a measured number is left out: ' + String(bad));
});

test('when a reading leaves the screen is the moment it is as old as the maximum, and not before', () => {
  const at = Date.now();
  assert.equal(readingIsFresh({ at }, at + METRICS_MAX_AGE_MS), true);
  assert.equal(readingIsFresh({ at }, at + METRICS_MAX_AGE_MS + 1), false);
  assert.equal(readingIsFresh({ at: at + 6000 }, at), false, 'dated ahead of this page');
  assert.equal(readingIsFresh(null, at), false);
  assert.equal(readingIsFresh({}, at), false);
  assert.equal(readingExpiresAt({ at }), at + METRICS_MAX_AGE_MS);
  assert.equal(readingExpiresAt(null), null);
});

test('the host readings say they come over a separate SSH connection from the session link', () => {
  assert.equal(words['header.metricsHint'], '远端主机状态与延迟，独立 SSH 连接每 10 秒读取。');
  assert.equal(headerMessages.en['header.metricsHint'], 'Remote host status and latency, read over a separate SSH connection every 10 seconds.');
});

// A clock a test moves by hand: the timers set on it fire in order as it advances.
function clock() {
  let time = 1000000, order = 0; const timers = new Map();
  return {
    now: () => time,
    setTimer: (fn, ms) => { const id = ++order; timers.set(id, { fn, at: time + ms }); return id; },
    clearTimer: id => timers.delete(id),
    // The timers that fall due fire in order, each given time to finish what it started before the next is read.
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        time = next[1].at; timers.delete(next[0]); next[1].fn(); await settle();
      }
      time = end;
    },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the host is read every ten seconds while its Session is looked at; a host that cannot be reached is asked again later and later — but never later than half a minute, shorter than the time a reading stays on screen', () => {
  assert.equal(METRICS_INTERVAL_MS, 10000);
  assert.equal(METRICS_RETRY_MAX_MS, 30000);
  assert.ok(METRICS_RETRY_MAX_MS < METRICS_MAX_AGE_MS - METRICS_INTERVAL_MS, 'a host that answers again is asked while a reading taken one interval before the failure would still be shown');
  // One failure: twice the interval. Then later and later, down to once every 30 s.
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(nextMetricsDelay), [10000, 20000, 30000, 30000, 30000, 30000]);
});

test('what the host last said stays on the screen while it is fresh, whatever it does afterwards; it leaves only when it is too old, and a host that answers again is read at the interval again', async () => {
  const c = clock(), shown = [], askedAt = []; let fails = false;
  const reading = () => ({ at: c.now(), cpu: { percent: 7 } });
  const poller = createMetricsPoller({ ask: async () => { askedAt.push(c.now()); return fails ? { ok: false, code: 'ssh_timeout' } : { ok: true, metrics: reading() }; },
    report: value => shown.push(value), setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now, hidden: () => false });
  poller.start('s1'); await settle();
  assert.deepEqual(shown, [reading()], 'read at once');
  poller.start('s1'); await settle();
  await c.advance(9999); assert.equal(askedAt.length, 1, 'not before the interval');
  await c.advance(1); assert.equal(askedAt.length, 2, 'and then every ten seconds');
  // The host stops answering. The old rule of the header took the last reading off after two failures, while it was still fresh.
  fails = true;
  for (let i = 0; i < 8; i++) { await c.advance(30000); }
  const waits = askedAt.slice(1).map((at, index) => at - askedAt[index]);
  // The first two waits are the interval, before and up to the first failure. From there: 20 s after the first failure; then, while the
  // reading taken at 10 s is still shown (until 55 s), early enough for an answer to replace it before it leaves — at 53 s, 13 s after the
  // second failure. (The old rule waited 30 s there, until 70 s: the header was empty from 55 s to 70 s.) Once that reading has left, 30 s each.
  assert.deepEqual(waits.slice(2, 6), [20000, 13000, 30000, 30000], 'asked again later and later, down to once every 30 s');
  assert.ok(waits.slice(4).every(wait => wait === 30000), 'and never later: ' + waits.join(','));
  assert.equal(shown.length, 2, 'a failure reports nothing: the last reading is not taken off the screen');
  assert.ok(metricsItems(shown.at(-1), t, c.now()) === null, 'and being four minutes old, it is too old to be drawn');
  // It answers again: read at the interval again. (Advanced to the ask that is already planned, wherever the loop above stopped.)
  fails = false; await c.advance(askedAt.at(-1) + 30000 - c.now());
  assert.equal(shown.length, 3, 'the new reading is shown'); assert.equal(shown.at(-1).at, askedAt.at(-1));
  const before = askedAt.length;
  await c.advance(9999); assert.equal(askedAt.length, before, 'the interval again: not before ten seconds');
  await c.advance(1); assert.equal(askedAt.at(-1) - askedAt.at(-2), 10000, 'the interval again');
  poller.stop();
});

// A poller whose host answers with a reading dated when the answer comes, `answerMs` after the ask, or fails `failMs` after it, as `fails` says.
function hostThat(c, { fails = () => false, answerMs = 0, failMs = 0, memory = null, hidden = () => false } = {}) {
  const shown = [], askedAt = [];
  const poller = createMetricsPoller({ ask: async () => {
    askedAt.push(c.now()); const failed = fails();
    return new Promise(resolve => c.setTimer(() => resolve(failed ? { ok: false, code: 'ssh_timeout' } : { ok: true, metrics: { at: c.now(), cpu: { percent: 7 } } }), failed ? failMs : answerMs));
  }, report: value => shown.push(value), setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now, memory, hidden });
  return { poller, shown, askedAt };
}
// Moves the clock tenth of a second by tenth of a second over `ms`, running `before` each time, and tells the tenths at which nothing fresh would be drawn.
async function tenthsWithout(c, shown, ms, before = () => {}) {
  const absent = [];
  for (let tenth = 0; tenth < ms / 100; tenth++) { before(); await c.advance(100); if (!metricsItems(shown.at(-1), t, c.now())) absent.push(c.now()); }
  return absent;
}

test('two failures in a row do not empty the header: the ask after the second failure comes early enough for its answer to replace the last reading before it is 45 s old', async () => {
  const c = clock(); let failing = false, from = 0;
  const { poller, shown, askedAt } = hostThat(c, { fails: () => failing });
  from = c.now();
  poller.start('s1'); await settle();
  assert.deepEqual(askedAt.map(at => at - from), [0], 'a reading at 0 s');
  // The host fails the ask due at 10 s and the next one, 20 s later at 30 s; from then on it answers.
  const absent = await tenthsWithout(c, shown, 70000, () => { failing = c.now() - from < 30000; });
  // Asked at 10 s, at 30 s, and then 13 s after that failure — before the reading taken at 0 s is 45 s old, leaving what an answer takes
  // (the last one took nothing on this clock) and a margin of 2 s. The old rule asked next at 60 s, and the header was empty from 45 s to 60 s.
  assert.deepEqual(askedAt.slice(0, 4).map(at => at - from), [0, 10000, 30000, METRICS_MAX_AGE_MS - METRICS_ANSWER_MARGIN_MS]);
  assert.deepEqual(shown.map(reading => reading.at - from), [0, 43000, 53000, 63000], 'the reading that came at 43 s replaced the first before it left; then one interval after each answer');
  assert.deepEqual(absent, [], 'at no tenth of a second is there nothing fresh to draw');
  poller.stop();
});

test('with one failure the next ask is 20 s after it, as before', async () => {
  const c = clock();
  const { poller, askedAt } = hostThat(c, { fails: () => askedAt.length === 2 });
  const from = c.now();
  poller.start('s1'); await settle();
  await c.advance(40000);
  assert.deepEqual(askedAt.map(at => at - from), [0, 10000, 30000, 40000], 'the ask at 10 s fails; the next is 20 s after it, which leaves the reading taken at 0 s 15 s of life; then the interval again');
  poller.stop();
});

test('a host that stays unreachable is asked no more often than before once its last reading has left: after the one ask that could have replaced it, the asks come 30 s apart', async () => {
  const c = clock();
  const { poller, shown, askedAt } = hostThat(c, { fails: () => askedAt.length > 1 });
  poller.start('s1'); await settle();
  await c.advance(200000);
  const waits = askedAt.slice(1).map((at, index) => at - askedAt[index]);
  // 10 s to the first ask and 20 s after its failure, as before; then the early ask, 13 s after the second failure and before the reading
  // taken at 0 s leaves at 45 s. That one fails too: the reading is gone, and the back-off stands — 30 s after each failure from then on.
  assert.deepEqual(waits.slice(0, 5), [10000, 20000, 13000, 30000, 30000]);
  const from = askedAt[0];
  assert.ok(askedAt[3] - from < METRICS_MAX_AGE_MS && askedAt[4] - from >= METRICS_MAX_AGE_MS, 'the early ask is the last one made while the reading is shown: ' + askedAt.slice(3, 5).map(at => at - from).join(', ') + ' ms');
  assert.ok(waits.slice(3).every(wait => wait === METRICS_RETRY_MAX_MS), 'and never sooner: ' + waits.join(','));
  assert.equal(shown.length, 1, 'nothing is estimated in its place');
  poller.stop();
});

test('an answer is given what the last one took and a margin — or, when none was timed on this look, as after a remembered reading, 3 s and the margin', async () => {
  // The owner's host: an answer takes 1.03 s. The reading is dated 1.03 s and leaves at 46.03 s.
  const c = clock(); let failing = false;
  const { poller, shown, askedAt } = hostThat(c, { fails: () => failing, answerMs: 1030 });
  const from = c.now();
  poller.start('s1'); await settle();
  await c.advance(1030);
  assert.deepEqual(shown.map(reading => reading.at - from), [1030], 'the reading is dated when the answer came');
  failing = true; await c.advance(30000 + 11970);
  assert.deepEqual(askedAt.map(at => at - from), [0, 11030, 31030, 43000], 'one interval after the answer, 20 s after the first failure, then early enough to leave 1.03 s and 2 s before the reading leaves');
  poller.stop();
  assert.equal(METRICS_ANSWER_DEFAULT_MS, 3000);
  // A reading remembered from an earlier look of the conversation: no answer was timed on this look, so 3 s is given, and the margin.
  const again = clock();
  const memory = createReadingsMemory({ now: again.now }); memory.keep('s1', { at: again.now(), cpu: { percent: 7 } });
  const remembered = hostThat(again, { fails: () => true, memory });
  remembered.poller.start('s1'); await settle();
  assert.deepEqual(remembered.shown.map(reading => reading.at - again.now()), [0], 'the remembered reading is shown at once');
  await again.advance(70000);
  assert.deepEqual(remembered.askedAt.map(at => at - again.now() + 70000), [10000, 30000, 40000, 70000], '10 s and 20 s as before, then the early ask — 45 s − 3 s − 2 s − 30 s, and not less than one interval after the failure; then the reading has left: 30 s');
  remembered.poller.stop();
});

test('looked at again after its reading has left, a page is not asked at once for the early ask it had planned while the reading was still shown', async () => {
  const c = clock(); let isHidden = false;
  const { poller, askedAt } = hostThat(c, { fails: () => askedAt.length > 1, hidden: () => isHidden });
  const from = c.now();
  poller.start('s1'); await settle();
  // The host fails at 10 s and at 30 s; the early ask is planned for 43 s. The page is hidden at 35 s and looked at again at 46 s, once the reading has left.
  await c.advance(35000);
  isHidden = true; await c.advance(11000);
  isHidden = false; poller.resume(); await settle();
  assert.deepEqual(askedAt.map(at => at - from), [0, 10000, 30000], 'not at once: the reading has left, and the back-off stands');
  await c.advance(14000);
  assert.deepEqual(askedAt.map(at => at - from), [0, 10000, 30000, 60000], 'asked 30 s after the last failure');
  poller.stop();
});

test('a reading the Host did not date is hurried for by nothing: it has no moment to leave, and the back-off stands after a failure', async () => {
  const c = clock(); const askedAt = []; let answers = true;
  const poller = createMetricsPoller({ ask: async () => { askedAt.push(c.now()); return answers ? { ok: true, metrics: { at: NaN, cpu: { percent: 7 } } } : { ok: false, code: 'ssh_timeout' }; },
    report: () => {}, setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now, hidden: () => false });
  const from = c.now();
  poller.start('s1'); await settle();
  answers = false; await c.advance(70000);
  assert.deepEqual(askedAt.map(at => at - from), [0, 10000, 30000, 60000], 'one interval, then 20 s and 30 s: nothing is placed early for a reading that is never drawn');
  poller.stop();
});

test('looked at again — switched back to, or opened once more — a conversation shows what its host said last at once while it is fresh, and the host is not asked again before the interval has passed since that reading', async () => {
  const c = clock(), memory = createReadingsMemory({ now: c.now }); let asks = 0;
  const ask = async () => { asks++; return { ok: true, metrics: { at: c.now(), cpu: { percent: 7 } } }; };
  const look = () => { const shown = []; const poller = createMetricsPoller({ ask, report: value => shown.push(value), setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now, memory, hidden: () => false }); return { poller, shown }; };
  const first = look(); first.poller.start('s1'); await settle(); first.poller.stop();
  // The old header threw its reading away with the look, and showed nothing until the host had answered once more.
  await c.advance(4000);
  const second = look(); second.poller.start('s1'); await settle();
  assert.deepEqual(second.shown, first.shown, 'what the host said four seconds ago is shown at once');
  assert.equal(asks, 1, 'and the host is not asked again: the reading is younger than the interval');
  await c.advance(6000); await settle();
  assert.equal(asks, 2, 'asked when the interval has passed since that reading');
  second.poller.stop();
  // What is too old is not shown again, and the host is asked at once.
  await c.advance(METRICS_MAX_AGE_MS + 1);
  const third = look(); third.poller.start('s1'); await settle();
  assert.deepEqual(third.shown, [{ at: c.now(), cpu: { percent: 7 } }], 'only the new reading'); assert.equal(asks, 3, 'asked at once');
  // Another Session has a reading of its own, or none.
  const other = look(); other.poller.start('s2'); await settle();
  assert.deepEqual(other.shown, [{ at: c.now(), cpu: { percent: 7 } }]); assert.equal(asks, 4);
  other.poller.stop();
});

test('a page that is hidden asks nothing; looked at again, the host is read at once if its reading would have been replaced by now — and otherwise the ask already planned stands', async () => {
  const c = clock(); let asks = 0, isHidden = true;
  const poller = createMetricsPoller({ ask: async () => { asks++; return { ok: true, metrics: { at: c.now() } }; }, report: () => {}, setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now, hidden: () => isHidden });
  poller.resume(); poller.start('s1'); await settle();
  assert.equal(asks, 0, 'a hidden page asks nothing');
  isHidden = false; poller.resume(); await settle();
  assert.equal(asks, 1, 'looked at again: read at once');
  isHidden = true; await c.advance(10000);
  assert.equal(asks, 1, 'an ask that falls due while the page is hidden is not made');
  isHidden = false; poller.resume(); await settle();
  assert.equal(asks, 2, 'looked at again: made at once');
  // Hidden and looked at again before the next ask is due: it is made once, when it is due.
  await c.advance(3000); isHidden = true; poller.resume(); isHidden = false; poller.resume(); await settle();
  assert.equal(asks, 2);
  await c.advance(6999); assert.equal(asks, 2, 'not before the interval');
  await c.advance(1); assert.equal(asks, 3);
  poller.stop(); poller.stop();
});

test('stopped while the host\u2019s answer is on its way, the answer is no one\u2019s: neither a reading nor a failure; an ask that throws is a failure', async () => {
  const c = clock(); let asks = 0, release; const shown = [];
  const poller = createMetricsPoller({ ask: () => { asks++; return asks === 1 ? new Promise(resolve => { release = resolve; }) : Promise.reject(new Error('gone')); },
    report: value => shown.push(value), setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now, hidden: () => false });
  poller.start('s1'); await settle();
  poller.stop(); release({ ok: true, metrics: { at: c.now() } }); await settle();
  assert.deepEqual(shown, [], 'the late answer is not shown'); assert.equal(c.setTimer(() => {}, 1) > 0, true, 'and nothing is planned for it');
  // Asked once more: at once, for the stopped ask left no time behind; it throws, which is a failure, and the next ask comes later.
  poller.start('s1'); await settle();
  assert.equal(asks, 2); assert.deepEqual(shown, []);
  await c.advance(20000);
  assert.equal(asks, 3, 'asked again after a failure\u2019s longer wait');
  poller.stop();
});

test('the words of the header are the same in both languages of the plugin', () => {
  assert.deepEqual(Object.keys(headerMessages.en).sort(), Object.keys(headerMessages.zh).sort());
  assert.equal(Object.keys(headerMessages.zh).length > 30, true);
});
