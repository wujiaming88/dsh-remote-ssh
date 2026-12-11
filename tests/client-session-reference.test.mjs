// What the page keeps, shows and sends of a message that refers to other conversations, without a window: the model behind the `@` panel's
// list of conversations, the reference block above the composer, what is sent with a message, and the line under a sent message
// (src/client/session-reference-model.js, submission.js, composer-session.js, composer-controls-model.js, native-queue-model.js).
// What a person sees of it in a mounted page is checked in coverage-client-views-t.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';
import { MAX_REFERENCES, abbreviateHomePath, readCandidates, readHome, readReference, readSentReferences, referenceLine, relativeTime, sessionDescription } from '../src/client/session-reference-model.js';
import { acknowledgeSubmission, prepareSubmission, referenceMentions, submissionSignature } from '../src/client/submission.js';
import { ComposerSession } from '../src/client/composer-session.js';
import { composerControls } from '../src/client/composer-controls-model.js';
import { queueSendNowFailureKey } from '../src/client/native-queue-model.js';

const translate = words => (key, values = {}) => words[key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
const zhT = translate(zh), enT = translate(en);
const storage = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), values }; };
const reference = (sessionId, label = sessionId) => ({ sessionId, label });

/* ---- What the Host answered ---- */

test('a conversation is listed only as the Host said it: an id and a title at the least, a directory only when it has one, and nothing until the Host answers a list', () => {
  assert.equal(MAX_REFERENCES, 3);
  assert.deepEqual([readReference(undefined), readReference(null), readReference('s'), readReference({ sessionId: '' }), readReference({ sessionId: 's', label: 7 }), readReference({ sessionId: 's' })],
    [[], [], [], [], [], []], 'a reference is a conversation\'s id and the title it was chosen by');
  assert.deepEqual(readReference({ sessionId: 's', label: 'T', extra: 1 }), [reference('s', 'T')]);
  // Nothing is listed when the Host has not answered, answered a failure, or answered anything but a list.
  for (const answer of [undefined, null, {}, { ok: false, error: { code: 'x' } }, { ok: true }, { ok: 'yes', candidates: [] }, { ok: true, candidates: 'none' }]) assert.equal(readCandidates(answer), null);
  assert.deepEqual(readCandidates({ ok: true, candidates: [] }), [], 'an answer that there are none is an empty list');
  const answer = { ok: true, home: '/Users/x', candidates: [
    { sessionId: 'one', label: 'One', displayTitle: 'One shown', cwd: '/Users/x/proj', sameWorkspace: true, createdAt: 1, updatedAt: 2 },
    { sessionId: 'two', label: 'two' }, { sessionId: 'three', label: 'Three', displayTitle: '', cwd: 7, sameWorkspace: 'yes', updatedAt: 'now' }, null, { label: 'no id' }, { sessionId: 4 }, 'x',
  ] };
  assert.deepEqual(readCandidates(answer), [
    { sessionId: 'one', label: 'One', title: 'One shown', cwd: '/Users/x/proj', sameWorkspace: true, updatedAt: 2 },
    { sessionId: 'two', label: 'two', title: 'two', sameWorkspace: false, updatedAt: null },
    { sessionId: 'three', label: 'Three', title: 'Three', sameWorkspace: false, updatedAt: null },
  ], 'the title is the one the app shows, else the title it was chosen by; no directory, no "same place" and no time are made up');
  assert.deepEqual([readHome(answer), readHome({ ok: true }), readHome({ ok: false, home: '/h' }), readHome(null)], ['/Users/x', '', '', '']);
});

test('how long ago and where a conversation is are said as the app\'s rows say it, and a path under the home directory is written from `~`', () => {
  const minute = 60000, hour = 3600000, day = 86400000;
  const now = 10 * 365 * day;
  assert.deepEqual([relativeTime(now, now), relativeTime(now - 59999, now), relativeTime(now - minute, now), relativeTime(now - 90 * minute, now), relativeTime(now - hour, now), relativeTime(now - 5 * hour, now),
    relativeTime(now - day, now), relativeTime(now - 29 * day, now), relativeTime(now - 30 * day, now), relativeTime(now - 364 * day, now), relativeTime(now - 365 * day, now), relativeTime(now - 800 * day, now), relativeTime(now + hour, now)],
  [['now', 0], ['now', 0], ['minutes', 1], ['hours', 1], ['hours', 1], ['hours', 5], ['days', 1], ['days', 29], ['months', 1], ['months', 12], ['years', 1], ['years', 2], ['now', 0]]);
  assert.deepEqual([abbreviateHomePath('/Users/x/proj', '/Users/x'), abbreviateHomePath('/Users/x', '/Users/x'), abbreviateHomePath('/Users/x/', '/Users/x'), abbreviateHomePath('/Users/x/proj', '/Users/x/'),
    abbreviateHomePath('/Users/xy/proj', '/Users/x'), abbreviateHomePath('/elsewhere', '/Users/x'), abbreviateHomePath('/Users/x/proj', ''), abbreviateHomePath('/Users/x/proj', undefined),
    abbreviateHomePath('/Users/x/proj', '/'), abbreviateHomePath('C:\\Users\\x\\proj', 'C:\\Users\\x'), abbreviateHomePath('\\\\server\\share\\proj', '/Users/x'), abbreviateHomePath('/Users/x/proj', 'D:/Users')],
  ['~/proj', '~', '~', '~/proj', '/Users/xy/proj', '/elsewhere', '/Users/x/proj', '/Users/x/proj', '/Users/x/proj', 'C:\\Users\\x\\proj', '\\\\server\\share\\proj', '/Users/x/proj']);
  const candidate = readCandidates({ ok: true, candidates: [answer_row()] })[0];
  function answer_row() { return { sessionId: 's', label: 'L', cwd: '/Users/x/proj', updatedAt: now - 5 * minute }; }
  const describe = (patch, words = zhT) => sessionDescription({ ...candidate, ...patch }, { now, home: '/Users/x' }, words);
  assert.equal(describe({}), '~/proj · 5分钟');
  assert.equal(describe({}, enT), '~/proj · 5min');
  assert.equal(describe({ sameWorkspace: true }), '5分钟', 'where the open conversation is, is not said');
  assert.equal(describe({ cwd: undefined }), '（无工作目录） · 5分钟');
  assert.equal(describe({ updatedAt: null }), '~/proj', 'a time the Host did not give is not shown');
  assert.equal(describe({ updatedAt: null, sameWorkspace: true }), '');
  assert.equal(sessionDescription({ ...candidate, cwd: '/Users/x/proj' }, { now, home: '' }, zhT), '/Users/x/proj · 5分钟', 'without the Host\'s home directory a path is written whole');
});

/* ---- What is sent ---- */

test('a message that refers to conversations begins with `@` and each title, carries their ids and titles, and keeps its request identity only while they are the same', () => {
  let sequence = 0; const id = () => `r${++sequence}`;
  assert.equal(referenceMentions([reference('a', 'Kerberos 排查'), reference('b', 'B')]), '@Kerberos 排查 @B');
  assert.equal(referenceMentions([]), '');
  const [first, second] = [reference('a', 'A'), reference('b', 'B')];
  const request = prepareSubmission('  what do these say?  ', [], null, id, [], [first, second]);
  assert.deepEqual([request.text, request.references, request.draft], ['@A @B\n\nwhat do these say?', [first, second], '  what do these say?  ']);
  const quoted = prepareSubmission('and this?', [], null, id, [{ id: 'q', text: 'quoted words' }], [first]);
  assert.equal(quoted.text, '@A\n\n> quoted words\n\nand this?', 'the references come first, as the app writes a conversation chosen with `@`');
  // The same everything keeps the same request; another conversation, or another title of one, is another request.
  const again = prepareSubmission('  what do these say?  ', [], request, id, [], [first, second]);
  assert.equal(again, request);
  assert.notEqual(prepareSubmission('what', [], request, id, [], [second, first]).requestId, request.requestId);
  assert.notEqual(prepareSubmission('what', [], request, id, [], [reference('a', 'Other title')]).requestId, request.requestId);
  assert.notEqual(prepareSubmission('what', [], request, id, [], []).requestId, request.requestId);
  assert.notEqual(submissionSignature('what', [], [], [first]), submissionSignature('what', [], [], []));
  assert.deepEqual(prepareSubmission('what', [], null, id).references, [], 'a message without references says it has none');
});

test('when a message is sent, the conversations it referred to go with it; those added while it was away, like a newer draft, stay', () => {
  const [a, b, c] = [reference('a', 'A'), reference('b', 'B'), reference('c', 'C')];
  const submitted = prepareSubmission('text', [], null, () => 'r', [], [a, b]);
  // Nothing changed: everything of the message goes.
  assert.deepEqual(acknowledgeSubmission('text', [], submitted, [], [a, b]), { draft: '', attachments: [], references: [] });
  // A conversation added since it was sent, or one of the sent ones removed and another chosen, stays with the newer draft.
  assert.deepEqual(acknowledgeSubmission('new text', [], submitted, [], [b, c]), { draft: 'new text', attachments: [], references: [c] });
  // A reference changed since it was sent: as with text, the draft is kept as it is now — without the ones that went with the message.
  assert.deepEqual(acknowledgeSubmission('text', [], submitted, [], [b]), { draft: 'text', attachments: [], references: [] });
  const plain = prepareSubmission('text', [], null, () => 'r');
  // (A message that referred to nothing, acknowledged while a reference was added, keeps the draft as any changed draft is kept.)
  assert.deepEqual(acknowledgeSubmission('text', [], plain, [], [c]), { draft: 'text', attachments: [], references: [c] });
});

/* ---- The draft ---- */

test('a draft refers to at most three conversations, each once, kept with the draft until the message is sent', () => {
  const store = storage();
  const composer = new ComposerSession('s1', store);
  assert.deepEqual([composer.addReference(null), composer.addReference({ sessionId: 'x' }), composer.state.references], [false, false, []]);
  assert.deepEqual([composer.addReference(reference('a', 'A')), composer.addReference(reference('b', 'B')), composer.addReference(reference('c', 'C'))], [true, true, true]);
  assert.equal(composer.addReference(reference('a', 'A again')), false, 'the same conversation is not referred to twice');
  assert.equal(composer.addReference(reference('d', 'D')), false, `a draft refers to at most ${MAX_REFERENCES} conversations`);
  assert.equal(composer.addReference(reference('d', 'D')), false);
  assert.deepEqual(composer.state.references, [reference('a', 'A'), reference('b', 'B'), reference('c', 'C')]);
  assert.equal(JSON.parse(store.values.get('remote-acp.references.v1.s1')).length, 3, 'kept with the draft');
  composer.removeReference('b');
  assert.deepEqual(composer.state.references, [reference('a', 'A'), reference('c', 'C')]);
  assert.equal(composer.addReference(reference('d', 'D')), true, 'room again once one is removed');
  composer.removeReference('not-there');
  assert.equal(composer.state.references.length, 3);
  assert.equal(composer.hasContent, true, 'a draft that refers to a conversation and says nothing else is not empty');
  composer.clear();
  assert.deepEqual([composer.state.references, composer.hasContent], [[], false]);
  assert.equal(store.values.get('remote-acp.references.v1.s1'), '[]');
});

test('the conversations a draft refers to are read back as they were kept, and nothing else that was kept there is taken for one', () => {
  const store = storage();
  store.setItem('remote-acp.references.v1.s2', JSON.stringify([reference('a', 'A'), { sessionId: 'b' }, { sessionId: 'c', label: 'C' }, 'x', reference('d', 'D')]));
  const composer = new ComposerSession('s2', store);
  assert.deepEqual(composer.state.references, [reference('a', 'A'), reference('c', 'C')], 'only what a reference is, and no more than three');
  for (const kept of ['not json', '{"sessionId":"a"}', 'null', '[1,2]']) { store.setItem('remote-acp.references.v1.s3', kept); assert.deepEqual(new ComposerSession('s3', store).state.references, []); }
  assert.deepEqual(new ComposerSession('s4', { getItem() { throw Error('Storage is not available'); }, setItem() { throw Error('Storage is full'); } }).state.references, []);
});

test('a message goes out with the conversations its draft refers to and their titles first; the ones it named leave with it', () => {
  const composer = new ComposerSession('s', storage());
  composer.setDraft('what do these say?');
  composer.addReference(reference('a', 'A <b>'));
  composer.addReference(reference('b', 'B'));
  const { request } = composer.begin('queue');
  assert.equal(request.text, '@A <b> @B\n\nwhat do these say?');
  assert.deepEqual(request.references, [reference('a', 'A <b>'), reference('b', 'B')]);
  assert.deepEqual([composer.state.pendingKind, composer.state.sending], ['queue', true]);
  // While it is away the person removes one and adds another.
  composer.removeReference('a');
  composer.addReference(reference('c', 'C'));
  composer.acknowledge(request.requestId);
  // (The draft is no longer what was sent — its references changed — so its text stays for the next message, with the conversation still referred to.)
  assert.deepEqual([composer.state.draft, composer.state.references, composer.state.sending], ['what do these say?', [reference('c', 'C')], false]);
  // What is left is sent by itself next.
  composer.setDraft('');
  const next = composer.begin('prompt').request;
  assert.equal(next.text, '@C');
  composer.acknowledge(next.requestId);
  assert.deepEqual([composer.state.draft, composer.state.references], ['', []]);
  // A message refused as never consumed keeps its references with the draft, to be sent again.
  const kept = new ComposerSession('k', storage());
  kept.addReference(reference('a', 'A'));
  const pending = kept.begin('queue');
  kept.finish(pending.request, pending.attempt, { code: 'queue_full', message: 'Full' });
  assert.deepEqual([kept.state.references, kept.state.pendingKind, kept.state.sending], [[reference('a', 'A')], null, false]);
});

test('with only a conversation referred to, the composer offers to send; and a message that could not be sent now for referring to one says so', () => {
  const controls = overrides => composerControls({ running: true, personRunning: false, draft: '', attachments: [], sending: false, busy: '', status: 'ready', ...overrides });
  // While a turn of the Agent's own runs, an empty composer offers Stop; one that refers to a conversation is a message, and offers to send it.
  const bare = controls({}), referred = controls({ references: [reference('a', 'A')] });
  assert.deepEqual([bare.label, bare.primaryStops, referred.label, referred.primaryStops, referred.primaryDisabled], ['acp.stop', true, 'acp.send', false, false]);
  assert.equal(controls({ references: [reference('a', 'A')], personRunning: true, mode: 'steer' }).label, 'acp.steer');
  assert.equal(controls({ references: [reference('a', 'A')], personRunning: true, mode: 'queue' }).label, 'acp.queue');
  assert.deepEqual([queueSendNowFailureKey({ code: 'reference_not_steered' }), queueSendNowFailureKey({ code: 'queue_full' }), queueSendNowFailureKey(undefined)],
    ['acp.queueSendNowReference', 'acp.queueSendNowFailed', 'acp.queueSendNowFailed']);
  assert.match(zh['acp.queueSendNowReference'], /仍在队列中/);
  assert.match(en['acp.queueSendNowReference'], /remains queued/);
});

/* ---- Under a sent message ---- */

test('under a sent message each conversation it referred to is named with how many of its messages were kept and how many left out, or that it could not be read', () => {
  const read = value => readSentReferences(value).map(item => referenceLine(item, zhT));
  assert.deepEqual(read([{ label: 'A', retainedMessages: 5, omittedMessages: 3, truncated: true }, { label: 'B', retainedMessages: 2, omittedMessages: 0, truncated: false }, { label: 'Gone', unreadable: true, reason: 'x' }]),
    ['引用会话 · A · 保留 5 条 · 省略 3 条 · 已截断', '引用会话 · B · 保留 2 条 · 省略 0 条', '引用会话 · Gone · 无法读取，未发送']);
  assert.equal(referenceLine({ label: 'A', retained: 1, omitted: 2, truncated: true }, enT), 'Referenced session · A · 1 kept · 2 omitted · truncated');
  assert.equal(referenceLine({ label: 'Gone', unreadable: true }, enT), 'Referenced session · Gone · Could not be read; not sent');
  // A record without a title, or without honest counts, says nothing.
  for (const value of [undefined, null, {}, 'x', [{ sessionId: 's' }], [{ label: 'A' }], [{ label: 'A', retainedMessages: -1, omittedMessages: 0 }], [{ label: 'A', retainedMessages: 1, omittedMessages: 'many' }], [{ label: '' }], [null], [4]]) {
    assert.deepEqual(readSentReferences(value), [], JSON.stringify(value));
  }
  assert.deepEqual(readSentReferences([{ label: 'A', retainedMessages: 0, omittedMessages: 0 }, { label: 'B', unreadable: false, retainedMessages: 1.5, omittedMessages: 0 }]),
    [{ label: 'A', retained: 0, omitted: 0, truncated: false }]);
});
