// What the page keeps, shows and sends of a message that refers to other conversations, without a window: the model behind the `@` panel's
// list of conversations, the reference block above the composer, what is sent with a message, and the line under a sent message
// (src/client/session-reference-model.js, submission.js, composer-session.js, composer-controls-model.js, native-queue-model.js).
// What a person sees of it in a mounted page is checked in coverage-client-views-t.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';
import { MAX_REFERENCES, abbreviateHomePath, atMention, readCandidates, readHome, readReference, readSentReferences, recallParts, referenceRefusal, relativeTime, replaceMention, sessionDescription } from '../src/client/session-reference-model.js';
import { acknowledgeSubmission, prepareSubmission, referenceMentions, submissionSignature } from '../src/client/submission.js';
import { ComposerSession } from '../src/client/composer-session.js';
import { composerControls } from '../src/client/composer-controls-model.js';
import { queueSendNowFailureKey } from '../src/client/native-queue-model.js';
import { readFile } from 'node:fs/promises';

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
  // The conversation being written in is never offered, whatever the Host's list says of it (the app's picker excludes it; the Host refuses it when sent).
  assert.deepEqual(readCandidates({ ok: true, candidates: [reference('open', 'This very conversation'), reference('other', 'Another')] }, 'open'),
    [{ sessionId: 'other', label: 'Another', title: 'Another', sameWorkspace: false, updatedAt: null }]);
  assert.equal(readCandidates({ ok: true, candidates: [reference('s', 'S')] }, undefined).length, 1, 'with no open conversation named, every one the Host listed is listed');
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

/* ---- Opening on `@` ---- */

test('the `@` panel opens for an `@` at the start of a line or after a space, with what was typed up to the caret — as the app\'s own picker takes it', () => {
  // At the start of the text, of a later line, or after a space; the words are everything typed after it.
  assert.deepEqual([atMention('@'), atMention('@kerb'), atMention('see @kerb'), atMention('line\n@ke'), atMention('a\n\n@'), atMention('a\t@ke'), atMention('see\u3000@ke'), atMention('a\nsee @ke'), atMention('@@')],
    [{ query: '', quoted: false }, { query: 'kerb', quoted: false }, { query: 'kerb', quoted: false }, { query: 'ke', quoted: false }, { query: '', quoted: false }, { query: 'ke', quoted: false },
      { query: 'ke', quoted: false }, { query: 'ke', quoted: false }, { query: '@', quoted: false }]);
  // Not at the start of a line and not after a space: nothing opens, as for an address in the text.
  for (const value of ['', 'see @kerb more', 'a@b', 'word@ke', 'mailto:a@b.com', 'see @ke\nmore', 'a\n@ke\nb']) assert.equal(atMention(value), null, JSON.stringify(value));
  // Taken up to the caret, not to the end of the text: the same words open the panel or do not, by where the caret is.
  assert.deepEqual([atMention('@foo bar', 1), atMention('@foo bar', 4), atMention('@foo bar', 5), atMention('@foo bar', 8), atMention('@foo bar', 0)],
    [{ query: '', quoted: false }, { query: 'foo', quoted: false }, null, null, null]);
  assert.deepEqual([atMention('see @ke\nmore', 7), atMention('see @ke\nmore', 5), atMention('see @ke\nmore', 4), atMention('see @ke\nmore', 13), atMention('see @ke\nmore')],
    [{ query: 'ke', quoted: false }, { query: '', quoted: false }, null, null, null], 'a line that is not the last one is a line too');
  // A caret that is no place in the text is the end of it; anything but a text has no mention.
  assert.deepEqual([atMention('@ke', 99), atMention('@ke', -1), atMention('@ke', 2.5), atMention('@ke', null), atMention('@ke', undefined)], [atMention('@ke'), atMention('@ke'), atMention('@ke'), atMention('@ke'), atMention('@ke')]);
  for (const value of [undefined, null, 7, {}, []]) assert.equal(atMention(value), null);
  // What is typed is taken as it stands: characters that mean something to a regular expression, emoji and combining ones.
  assert.deepEqual([atMention('@a.b*c'), atMention('@[a-z]()'), atMention('@C++\\^$|{2}'), atMention('@👩\u200d💻e\u0301')],
    [{ query: 'a.b*c', quoted: false }, { query: '[a-z]()', quoted: false }, { query: 'C++\\^$|{2}', quoted: false }, { query: '👩\u200d💻e\u0301', quoted: false }]);
  // A `"` right after the `@` makes it a quoted one, which the app gives to the files alone; the quote is not part of what is looked for.
  assert.deepEqual([atMention('@"'), atMention('see @"ke'), atMention('@ke@"'), atMention('see @"ke r'), atMention('see @"a"b'), atMention('a@"b'), atMention('see @"ab"')],
    [{ query: '', quoted: true }, { query: 'ke', quoted: true }, { query: 'ke@"', quoted: false }, { query: 'ke r', quoted: true }, { query: '"a"b', quoted: false }, null, { query: '"ab"', quoted: false }],
    'a quoted one ends at its closing quote; closed, it is an ordinary one whose words begin with the quote');
  // Choosing from the panel takes the `@` and its words out — up to the caret — and leaves what follows the caret; a folder is written in their place.
  assert.equal(replaceMention('what about @kerb'), 'what about ');
  assert.equal(replaceMention('@kerb'), '');
  assert.equal(replaceMention('see @read', 9, '@/src/'), 'see @/src/');
  assert.equal(replaceMention('see @read\nmore', 9, '@/src/'), 'see @/src/\nmore', 'what stands after the caret stays');
  assert.equal(replaceMention('see @read more', 4), 'see @read more', 'with the caret elsewhere nothing is taken out');
  assert.equal(replaceMention('see @"read me', 13), 'see ');
  assert.equal(replaceMention('see @"read me', 8), 'see ad me', 'only the `@` and what follows it up to the caret');
  assert.deepEqual([replaceMention('plain', 5, '@x/'), replaceMention('@ke', 99), replaceMention(undefined), replaceMention(null, 0, '@x/')], ['plain', '', undefined, null]);
  function atMmentionSafe() { return '@C++ \\ ^$ | {2}'; }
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

test('of the Host\'s refusals of the conversations a message refers to, each is said in its own words — the most being the app\'s — and any other failure is left to the Host\'s words', () => {
  const said = (code, words = zhT) => referenceRefusal(code, words);
  assert.deepEqual(['session_reference_self_reference', 'session_reference_invalid', 'session_reference_too_many', 'session_reference_budget_exceeded'].map(code => said(code)),
    ['不能引用正在写入的这条对话。', '引用的对话无效，请移除后重新选择。', '每条消息最多引用 3 个对话。', '引用的对话太长，放不进这条消息。']);
  assert.deepEqual(['session_reference_self_reference', 'session_reference_invalid', 'session_reference_too_many', 'session_reference_budget_exceeded'].map(code => said(code, enT)),
    ['A message cannot reference the conversation it is written in.', 'A referenced conversation is not valid. Remove it and choose it again.',
      'At most 3 conversations can be referenced by one message.', 'The referenced conversations are too long to fit in this message.']);
  for (const code of [undefined, null, 7, '', 'queue_full', 'reference_not_steered', 'SESSION_REFERENCE_SELF_REFERENCE', 'constructor', 'toString']) assert.equal(said(code), '', String(code));
});

test('a message the Host refused for the conversations it refers to was not consumed: its draft and its conversations are kept, nothing is said to be pending, and the next send is a new message', () => {
  for (const code of ['session_reference_self_reference', 'session_reference_invalid', 'session_reference_too_many', 'session_reference_budget_exceeded']) {
    const composer = new ComposerSession('refused', storage());
    composer.setDraft('what do these say?'); composer.addReference(reference('a', 'A'));
    const { request, attempt } = composer.begin('queue');
    composer.finish(request, attempt, { code, message: 'The Host\'s own words' });
    assert.deepEqual([composer.state.draft, composer.state.references, composer.state.pendingKind, composer.state.sending, composer.state.error],
      ['what do these say?', [reference('a', 'A')], null, false, 'The Host\'s own words'], code);
    // The conversation taken out, what is left goes as a new message, under a new identity.
    composer.removeReference('a');
    assert.notEqual(composer.begin('prompt').request.requestId, request.requestId);
  }
  // A failure that does not prove the message was not consumed keeps its identity, to be sent again as the same message.
  const composer = new ComposerSession('uncertain', storage()), sent = composer.begin('queue');
  composer.finish(sent.request, sent.attempt, { code: 'acknowledgment_unknown', message: 'Unknown' });
  assert.deepEqual([composer.state.pendingKind, composer.state.sending], ['queue', false]);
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

/* ---- How it is drawn ---- */

test('the conversation row, the reference block and the line under a message take their colours from the app\'s tokens alone, and a narrow window cuts a long title or directory and wraps a line between its parts', async () => {
  const css = (await Promise.all(['styles.css', 'native-message-view.css', 'native-composer-view.css'].map(name => readFile(new URL(`../src/client/${name}`, import.meta.url), 'utf8')))).join('\n').replace(/\/\*[^]*?\*\//g, '');
  // Every declaration written for a class, from each rule whose selectors name it.
  const declarations = name => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].split(',').some(selector => selector.trim().split(/\s|:|>/)[0] === `.${name}`)).map(match => match[2]).join(';');
  // A colour that is not the app\'s: a hex value or an rgb()/hsl() one outside a token\'s own parentheses.
  const bare = text => /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(text.replace(/var\([^()]*\)/g, ''));
  for (const name of ['ra-acp-cmd-sessionRow', 'ra-acp-cmd-sessionIcon', 'ra-acp-cmd-sessionName', 'ra-acp-cmd-sessionDetail', 'rssh-native-composer-references', 'rssh-native-composer-reference',
    'rssh-native-composer-referenceIcon', 'rssh-native-composer-referenceRemove', 'rssh-native-user-references', 'rssh-native-user-referenceToggle', 'rssh-native-user-referenceChevron', 'rssh-native-user-recallPart']) {
    const written = declarations(name);
    assert.ok(written, `${name} is drawn`);
    assert.equal(bare(written), false, `${name} has no colour but the app\'s tokens: ${written}`);
  }
  const props = (name, property) => declarations(name).split(';').map(part => part.trim()).filter(part => part.startsWith(property + ':')).map(part => part.replace(/\s*:\s*/, ':'));
  // A long title in a row or a block, and a long directory: cut with an ellipsis, never pushing their row wide.
  for (const name of ['ra-acp-cmd-sessionName', 'ra-acp-cmd-sessionDetail', 'rssh-native-composer-referenceLabel', 'rssh-native-user-referenceLabels']) {
    assert.deepEqual(['overflow', 'text-overflow', 'white-space'].map(property => props(name, property).at(-1)), ['overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap'], `${name} is cut with an ellipsis`);
    if (name !== 'ra-acp-cmd-sessionDetail') assert.ok(props(name, 'min-width').includes('min-width:0'), `${name} may give way in a narrow row`);
  }
  assert.equal(props('ra-acp-cmd-sessionDetail', 'max-width').at(-1), 'max-width:55%', 'the directory takes no more than its share of a narrow row, leaving the title its place');
  // A line under a message wraps between its parts; no part — a count — is broken inside.
  assert.equal(props('rssh-native-user-recall', 'flex-wrap').at(-1), 'flex-wrap:wrap');
  assert.equal(props('rssh-native-user-recallPart', 'white-space').at(-1), 'white-space:nowrap');
});

/* ---- Under a sent message ---- */

test('under a sent message each conversation it referred to is named with how many of its messages were kept and how many left out, or that it could not be read', () => {
  // Under the message one line says 「跨会话召回」 and names the conversations; opened, one line for each, in parts that are each a whole.
  assert.deepEqual([zh['acp.sessionRecall'], en['acp.sessionRecall'], zh['acp.recallCounts'], en['acp.recallCounts'], zh['acp.recallTruncated'], en['acp.recallTruncated']],
    ['跨会话召回', 'Session recall', '保留 {retained} 条 · 省略 {omitted} 条', '{retained} kept · {omitted} omitted', '已截断', 'truncated'], 'the app\'s own words for what it recalled');
  const said = (value, words = zhT) => readSentReferences(value).map(item => recallParts(item, words));
  assert.deepEqual(said([{ label: 'A', retainedMessages: 5, omittedMessages: 3, truncated: true }, { label: 'B', retainedMessages: 2, omittedMessages: 0, truncated: false }, { label: 'Gone', unreadable: true, reason: 'x' }]),
    [['保留 5 条', '省略 3 条', '已截断'], ['保留 2 条', '省略 0 条'], ['无法读取，未发送']], 'every number is the Host\'s; one that could not be read is said so, not counted');
  assert.deepEqual(said([{ label: 'A', retainedMessages: 1, omittedMessages: 2, truncated: true }], enT), [['1 kept', '2 omitted', 'truncated']]);
  assert.deepEqual(said([{ label: 'Gone', unreadable: true }], enT), [['Could not be read; not sent']]);
  // A record without a title, or without honest counts, says nothing.
  for (const value of [undefined, null, {}, 'x', [{ sessionId: 's' }], [{ label: 'A' }], [{ label: 'A', retainedMessages: -1, omittedMessages: 0 }], [{ label: 'A', retainedMessages: 1, omittedMessages: 'many' }], [{ label: '' }], [null], [4]]) {
    assert.deepEqual(readSentReferences(value), [], JSON.stringify(value));
  }
  assert.deepEqual(readSentReferences([{ label: 'A', retainedMessages: 0, omittedMessages: 0 }, { label: 'B', unreadable: false, retainedMessages: 1.5, omittedMessages: 0 }]),
    [{ label: 'A', retained: 0, omitted: 0, truncated: false }]);
});
