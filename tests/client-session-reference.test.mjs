// What the page keeps, shows and sends of a message that refers to other conversations, without a window: the model behind the `@` panel's
// list of conversations, the reference block above the composer, what is sent with a message, and the line under a sent message
// (src/client/session-reference-model.js, submission.js, composer-session.js, composer-controls-model.js, native-queue-model.js).
// What a person sees of it in a mounted page is checked in coverage-client-views-t.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';
import { MAX_REFERENCES, abbreviateHomePath, atMention, originText, readCandidates, readHome, readOrigin, readReference, readSentReferences, recallParts, referenceFailure, relativeTime, replaceMention, sessionDescription, sessionParts } from '../src/client/session-reference-model.js';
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
  // The answer says which conversation and which words it answers (lib/index.js); one for another conversation, or other words, is not a list for here.
  for (const answer of [{ ok: true, sessionId: 'open', query: '', candidates: [] }, { ok: true, sessionId: 'other', query: '', candidates: [reference('s', 'S')] }, { ok: true, sessionId: 'open', query: 'kea', candidates: [reference('s', 'S')] }])
    assert.equal(readCandidates(answer, 'open', 'kerb'), null, JSON.stringify(answer));
  assert.deepEqual(readCandidates({ ok: true, sessionId: 'open', query: 'kerb', candidates: [] }, 'open', 'kerb'), [], 'an answer that there are none is an empty list');
  // The conversation being written in is never offered, whatever the Host's list says of it (the app's picker excludes it; the Host refuses it when sent).
  assert.deepEqual(readCandidates({ ok: true, sessionId: 'open', query: '', candidates: [reference('open', 'This very conversation'), reference('other', 'Another')] }, 'open', ''),
    [{ sessionId: 'other', label: 'Another', title: 'Another', sameWorkspace: false, updatedAt: null }]);
  // (CHANGED: an answer that names no conversation, or another one than the one being written in, was listed as it was; it is not a list for this one.)
  for (const open of [undefined, 'other']) assert.equal(readCandidates({ ok: true, sessionId: 's', query: '', candidates: [reference('s', 'S')] }, open, ''), null, 'the answer must name the conversation it was asked for');
  assert.equal(readCandidates({ ok: true, candidates: [reference('s', 'S')] }, 's', ''), null, 'an answer that does not say which conversation it answers is not a list');
  const answer = { ok: true, sessionId: 's', query: '', home: '/Users/x', candidates: [
    { sessionId: 'one', label: 'One', displayTitle: 'One shown', cwd: '/Users/x/proj', sameWorkspace: true, createdAt: 1, updatedAt: 2 },
    { sessionId: 'two', label: 'two' }, { sessionId: 'three', label: 'Three', displayTitle: '', cwd: 7, sameWorkspace: 'yes', updatedAt: 'now' }, null, { label: 'no id' }, { sessionId: 4 }, 'x',
  ] };
  assert.deepEqual(readCandidates(answer, 's', ''), [
    { sessionId: 'one', label: 'One', title: 'One shown', cwd: '/Users/x/proj', sameWorkspace: true, updatedAt: 2 },
    { sessionId: 'two', label: 'two', title: 'two', sameWorkspace: false, updatedAt: null },
    { sessionId: 'three', label: 'Three', title: 'Three', sameWorkspace: false, updatedAt: null },
  ], 'the title is the one the app shows, else the title it was chosen by; no directory, no "same place" and no time are made up');
  assert.deepEqual([readHome(answer), readHome({ ok: true }), readHome({ ok: false, home: '/h' }), readHome(null)], ['/Users/x', '', '', '']);
});

test('of a remote conversation only what the Host reported of where it runs is kept — its Agent and its host — and the same from a listed candidate, a draft\'s reference and the record under a sent message; where the Host said nothing, said a local one, or a kind not known here, nothing is invented', () => {
  const remote = (origin, more = {}) => ({ sessionId: 'r1', label: 'L', displayTitle: 'T', cwd: '/work/app', origin, ...more });
  const listed = (...candidates) => readCandidates({ ok: true, sessionId: 'open', query: '', candidates }, 'open', '');
  // As the Host reports a remote one: the Agent by its id, as its record holds it, and the host by the name the record gives.
  assert.deepEqual(listed(remote({ kind: 'remote', agent: 'claude', hostLabel: 'devbox' })), [{ sessionId: 'r1', label: 'L', title: 'T', cwd: '/work/app', sameWorkspace: false, updatedAt: null, origin: { kind: 'remote', agent: 'claude', hostLabel: 'devbox' } }]);
  // Only the Agent, or only the host: only that one is kept — the other is not filled in.
  assert.deepEqual([listed(remote({ kind: 'remote', agent: 'pi' }))[0].origin, listed(remote({ kind: 'remote', hostLabel: 'devbox' }))[0].origin],
    [{ kind: 'remote', agent: 'pi' }, { kind: 'remote', hostLabel: 'devbox' }]);
  // The conversation of a remote host, as a row: what the app shows of any conversation, and nothing else.
  const plain = { sessionId: 'r1', label: 'L', title: 'T', cwd: '/work/app', sameWorkspace: false, updatedAt: null };
  // A part the Host did not give — absent, blank, or not words — is not kept; the conversation is still the remote one the Host said it is.
  assert.deepEqual(listed(remote({ kind: 'remote', agent: '', hostLabel: '  ' })), [{ ...plain, origin: { kind: 'remote' } }]);
  assert.deepEqual(listed(remote({ kind: 'remote', agent: 7, hostLabel: {} })), [{ ...plain, origin: { kind: 'remote' } }]);
  // Nothing said of where it runs, a conversation of the app's own, or a kind this page does not know: drawn as every conversation is, with nothing added.
  for (const origin of [undefined, null, 'remote', 7, [], {}, { kind: 'local' }, { kind: 'local', agent: 'claude', hostLabel: 'devbox' }, { kind: 'team' }, { kind: 'Remote', agent: 'claude' }, { agent: 'claude', hostLabel: 'devbox' }])
    assert.deepEqual(listed(remote(origin)), [plain], 'origin: ' + JSON.stringify(origin));
  assert.ok(!Object.hasOwn(plain, 'origin'), 'and no empty part is left on the row for it');
  // The conversation being written in — a remote one too — is never offered, whatever the Host's list says of it.
  assert.deepEqual(listed(remote({ kind: 'remote', agent: 'claude' }, { sessionId: 'open' }), remote({ kind: 'remote', hostLabel: 'devbox' })).map(row => row.sessionId), ['r1']);
  // Read from whatever holds it — a listed candidate, a reference of a draft, a record under a sent message — and from nothing else.
  assert.deepEqual([readOrigin({ origin: { kind: 'remote', agent: 'codex', hostLabel: 'box' } }), readOrigin({ origin: { kind: 'remote', hostLabel: 'box', extra: 1 } }), readOrigin({ origin: { kind: 'remote' } }),
    readOrigin({ origin: { kind: 'local' } }), readOrigin({}), readOrigin(null), readOrigin(undefined), readOrigin({ origin: 'remote' })],
  [{ kind: 'remote', agent: 'codex', hostLabel: 'box' }, { kind: 'remote', hostLabel: 'box' }, { kind: 'remote' }, undefined, undefined, undefined, undefined, undefined]);
  // What is said of it: the Agent by the plugin's own name for the one its record holds — an id this page does not know, as the Host wrote it —
  // and the host as its record gives it; only the one reported when only one was; nothing when neither was.
  assert.deepEqual([originText({ kind: 'remote', agent: 'claude', hostLabel: 'devbox' }), originText({ kind: 'remote', agent: 'traecli' }), originText({ kind: 'remote', hostLabel: 'box' }),
    originText({ kind: 'remote' }), originText({ kind: 'remote', agent: 'later-agent' }), originText({ kind: 'local', agent: 'claude', hostLabel: 'devbox' }), originText(undefined), originText(null), originText('remote')],
  ['Claude Code · devbox', 'TRAE', 'box', null, 'later-agent', null, null, null, null]);
  // A reference kept with a draft keeps it too, and no more than was said; one kept before this was reported has no such part.
  assert.deepEqual(readReference({ sessionId: 'r1', label: 'L', origin: { kind: 'remote', agent: 'traecli', hostLabel: 'box' }, cwd: '/x' }), [{ sessionId: 'r1', label: 'L', origin: { kind: 'remote', agent: 'traecli', hostLabel: 'box' } }]);
  assert.deepEqual(readReference({ sessionId: 'r1', label: 'L', origin: { kind: 'remote', agent: '' } }), [{ sessionId: 'r1', label: 'L', origin: { kind: 'remote' } }]);
  for (const origin of [undefined, { kind: 'local' }, { kind: 'later', agent: 'codex' }]) assert.deepEqual(readReference({ sessionId: 'r1', label: 'L', origin }), [reference('r1', 'L')], JSON.stringify(origin));
  // So does each record under a sent message.
  const sent = [{ sessionId: 'r1', label: 'L', retainedMessages: 5, omittedMessages: 0, truncated: false, origin: { kind: 'remote', agent: 'codex', hostLabel: 'devbox' } },
    { sessionId: 'a', label: 'A', retainedMessages: 1, omittedMessages: 2, truncated: true, origin: { kind: 'local' } }, { sessionId: 'b', label: 'B', retainedMessages: 1, omittedMessages: 0 }];
  assert.deepEqual(readSentReferences(sent), [{ label: 'L', retained: 5, omitted: 0, truncated: false, origin: { kind: 'remote', agent: 'codex', hostLabel: 'devbox' } },
    { label: 'A', retained: 1, omitted: 2, truncated: true }, { label: 'B', retained: 1, omitted: 0, truncated: false }]);
  assert.deepEqual(readSentReferences([{ sessionId: 'r1', label: 'Gone', unreadable: true, reason: 'corrupt', origin: { kind: 'remote', hostLabel: 'devbox' } }]), [{ label: 'Gone', unreadable: true, origin: { kind: 'remote', hostLabel: 'devbox' } }]);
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
  const candidate = readCandidates({ ok: true, sessionId: 'writing-in', query: '', candidates: [answer_row()] }, 'writing-in', '')[0];
  function answer_row() { return { sessionId: 's', label: 'L', cwd: '/Users/x/proj', updatedAt: now - 5 * minute }; }
  const describe = (patch, words = zhT) => sessionDescription({ ...candidate, ...patch }, { now, home: '/Users/x' }, words);
  assert.equal(describe({}), '~/proj · 5分钟');
  assert.equal(describe({}, enT), '~/proj · 5min');
  assert.equal(describe({ sameWorkspace: true }), '5分钟', 'where the open conversation is, is not said');
  assert.equal(describe({ cwd: undefined }), '（无工作目录） · 5分钟');
  assert.equal(describe({ updatedAt: null }), '~/proj', 'a time the Host did not give is not shown');
  assert.equal(describe({ updatedAt: null, sameWorkspace: true }), '');
  assert.equal(sessionDescription({ ...candidate, cwd: '/Users/x/proj' }, { now, home: '' }, zhT), '/Users/x/proj · 5分钟', 'without the Host\'s home directory a path is written whole');
  // A conversation of a remote host: where the Host said it runs comes first, joined as the app joins the parts of a line, and after it where and
  // when as for every conversation — its directory is where its Session is on this machine, written from the home directory as any other.
  const far = (origin, patch = {}, words = zhT) => sessionDescription({ ...candidate, cwd: '/Users/x/far', sameWorkspace: false, origin, ...patch }, { now, home: '/Users/x' }, words);
  assert.equal(far({ kind: 'remote', agent: 'claude', hostLabel: 'devbox' }), 'Claude Code · devbox · ~/far · 5分钟');
  assert.equal(far({ kind: 'remote', agent: 'claude', hostLabel: 'devbox' }, {}, enT), 'Claude Code · devbox · ~/far · 5min');
  assert.equal(far({ kind: 'remote', agent: 'codex' }, { cwd: '/elsewhere/on/this/machine' }), 'Codex · /elsewhere/on/this/machine · 5分钟', 'a directory that is not under the home directory is written whole, as for any conversation');
  assert.equal(far({ kind: 'remote', hostLabel: 'devbox' }, { sameWorkspace: true }), 'devbox · 5分钟', 'where the open conversation is, is not said of a remote one either');
  assert.equal(far({ kind: 'remote', agent: 'codex' }, { cwd: undefined }), 'Codex · （无工作目录） · 5分钟');
  assert.equal(far({ kind: 'remote' }, { updatedAt: null }), '~/far', 'neither Agent nor host reported: nothing is added, and the row says what it would without it');
  assert.equal(far({ kind: 'local' }, { cwd: '/Users/x/proj' }), '~/proj · 5分钟', 'a conversation the Host did not say is remote: as before');
  assert.deepEqual(sessionParts({ ...candidate, cwd: '/Users/x/far', origin: { kind: 'remote', agent: 'pi', hostLabel: 'box' } }, { now, home: '/Users/x' }, zhT),
    { origin: 'Pi · box', location: '~/far', age: '5分钟' }, 'each part of the line on its own');
  assert.deepEqual(sessionParts({ ...candidate, cwd: '/Users/x/far' }, { now, home: '/Users/x' }, zhT), { origin: null, location: '~/far', age: '5分钟' });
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
  // (CHANGED: `reference_not_steered` was left to the Host\'s words; the Host refuses it for the conversations a message refers to, so the page says it too.)
  const said = (code, words = zhT) => referenceFailure(code, words).sentence;
  assert.deepEqual(['session_reference_self_reference', 'session_reference_invalid', 'session_reference_too_many', 'session_reference_budget_exceeded'].map(code => said(code)),
    ['不能引用正在写入的这条对话。', '引用的对话无效，请移除后重新选择。', '每条消息最多引用 3 个对话。', '引用的对话太长，放不进这条消息。']);
  assert.deepEqual(['session_reference_self_reference', 'session_reference_invalid', 'session_reference_too_many', 'session_reference_budget_exceeded'].map(code => said(code, enT)),
    ['A message cannot reference the conversation it is written in.', 'A referenced conversation is not valid. Remove it and choose it again.',
      'At most 3 conversations can be referenced by one message.', 'The referenced conversations are too long to fit in this message.']);
  // A message that refers to conversations cannot be sent into a running turn: the Host's refusal is said in the words the page already says it in.
  assert.equal(said('reference_not_steered'), zh['acp.referenceNoSteer']);
  assert.equal(said('reference_not_steered', enT), en['acp.referenceNoSteer']);
  for (const code of [undefined, null, 7, '', 'queue_full', 'SESSION_REFERENCE_SELF_REFERENCE', 'constructor', 'toString', '__proto__']) assert.equal(referenceFailure(code, zhT), '', String(code));
});

test('every failure the Host reports of a referenced conversation has its own sentence, by code and reason, naming the conversation the Host named — never the Host\'s English', () => {
  const ENGLISH = 'The conversation "K" could not be read in time: nothing was sent. Remove it from this message, or try again.';
  // How one failure reaches the page by each of its own requests: thrown by a prompt\'s stream (the Host\'s answer kept whole), thrown by another request
  // (what the Host sent under `error` spread beside the code), or returned by `api()` as it was.
  const code = 'session_reference_unreadable';
  const shapes = details => [
    Object.assign(new Error(ENGLISH), { code, result: { ok: false, code, error: { code, message: ENGLISH, ...details } } }),
    Object.assign(new Error(ENGLISH), { code, result: { ok: false, code, error: ENGLISH, ...details } }),
    { ok: false, code, error: ENGLISH, ...details },
  ];
  const named = { sessionId: 's1', label: 'Kerberos 登录排查', reason: 'not_found', cause: 'SESSION_QUERY_SESSION_NOT_FOUND' };
  const sentence = (failure, words = zhT) => referenceFailure(failure, words);
  for (const failure of shapes(named)) {
    assert.deepEqual(sentence(failure), { key: 'acp.referenceNotThere', sessionId: 's1', sentence: '无法读取对话「Kerberos 登录排查」：它已不在应用中。这条消息未发送，请移除它后重新发送。' });
    assert.equal(sentence(failure, enT).sentence, 'Couldn\'t read the conversation "Kerberos 登录排查": it is no longer in the app. The message was not sent; remove it and send again.');
  }
  // Each reason the Host gives (lib/session-reference.js) is said in its own words.
  const by = (why, words = zhT) => sentence(shapes({ sessionId: 's1', label: 'K', reason: why })[0], words).sentence;
  const zhSentences = { not_found: '无法读取对话「K」：它已不在应用中。', corrupt: '无法读取对话「K」：它的记录已损坏。', newer: '无法读取对话「K」：它由更新版本的应用写入，这里的版本读不了。',
    malformed: '无法读取对话「K」：它的记录不是应用的对话记录。', read_failed: '无法读取对话「K」。',
    persistence_failed: '应用的对话记录暂时读不了，无法读取对话「K」。这条消息未发送，请稍后重新发送，或移除它。',
    timeout: '读取对话「K」用时过长。这条消息未发送，请稍后重新发送，或移除它。' };
  for (const [why, expected] of Object.entries(zhSentences)) {
    const got = by(why);
    assert.ok(got.startsWith(expected), `${why}: ${got}`);
    assert.doesNotMatch(got, /English|could not be read|nothing was sent|K"|\$\{|[a-z]+_[a-z_]+/, `${why}: no English and no code is shown: ${got}`);
  }
  assert.equal(by('persistence_failed', enT), 'The app\'s conversation records cannot be read right now, so the conversation "K" could not be read. The message was not sent; send again later, or remove it.');
  assert.equal(by('timeout', enT), 'Reading the conversation "K" took too long. The message was not sent; send again later, or remove it.');
  // A reason the Host did not give, or one not known here, is said as a conversation that could not be read — and never as its code.
  for (const why of [undefined, null, '', 7, 'something_new', 'constructor']) assert.equal(by(why), zh['acp.referenceReadFailed'].replace('{what}', '对话「K」'), String(why));
  // The Host named no title: the conversation is not given one.
  const unnamed = shapes({ sessionId: 's1', reason: 'corrupt' })[0];
  assert.equal(sentence(unnamed).sentence, '无法读取所引用的对话：它的记录已损坏。这条消息未发送，请移除它后重新发送。');
  assert.equal(sentence(unnamed, enT).sentence, 'Couldn\'t read a referenced conversation: its record is damaged. The message was not sent; remove it and send again.');
  assert.deepEqual(sentence(shapes({ label: 'K', reason: 'corrupt' })[0]).sessionId, undefined, 'no conversation is named when the Host named none');
  // Too long to fit even shortened: said with the limit the Host gave, in the app\'s way of writing a size; without one, as before.
  const budget = (details, words = zhT) => sentence({ ok: false, code: 'session_reference_budget_exceeded', error: ENGLISH, ...details }, words);
  assert.deepEqual(budget({ sessionId: 's9', label: 'A very long one', limitBytes: 65536 }), { key: 'acp.referenceBudgetNamed', sessionId: 's9',
    sentence: '对话「A very long one」太长，即使删减到 64 KiB 也放不进这条消息。这条消息未发送，请移除它后重新发送。' });
  assert.equal(budget({ sessionId: 's9', label: 'Long', limitBytes: 65536 }, enT).sentence, 'Couldn\'t fit the conversation "Long" in this message, even shortened to 64 KiB. The message was not sent; remove it and send again.');
  for (const limitBytes of [undefined, null, 0, -1, '65536', 1.5]) assert.deepEqual([budget({ limitBytes }).key, budget({ limitBytes }).sessionId], ['acp.referenceBudget', undefined], String(limitBytes));
  assert.equal(budget({ limitBytes: 1 }).sentence, '所引用的对话太长，即使删减到 1 B 也放不进这条消息。这条消息未发送，请移除它后重新发送。');
  // A listing that failed is said by its reason too.
  const listing = (details, words = zhT) => sentence({ ok: false, code: 'session_reference_list_failed', error: 'The conversations of this app could not be listed: x', ...details }, words);
  assert.deepEqual([listing({ reason: 'list_failed' }), listing({ reason: 'persistence_failed' }), listing({ reason: 'timeout' }), listing({ reason: 'later' }), listing({})].map(value => [value.key, value.sentence]),
    [['acp.sessionsListUnreadable', '无法读取对话列表，请稍后重试。'], ['acp.sessionsListUnstored', '应用的对话记录暂时无法读取，无法列出对话，请稍后重试。'], ['acp.sessionsListSlow', '读取对话列表用时过长，请稍后重试。'],
      ['acp.sessionsListUnreadable', '无法读取对话列表，请稍后重试。'], ['acp.sessionsListUnreadable', '无法读取对话列表，请稍后重试。']]);
  assert.equal(listing({ reason: 'timeout' }, enT).sentence, 'Reading the list of conversations took too long. Try again.');
  // Any other failure of a send — the queue is full, the answer was lost — is left to the Host\'s words, as before.
  for (const code of ['queue_full', 'acknowledgment_unknown', 'remote_access_denied', 'session_required', 'http_500', 'network_error'])
    assert.equal(referenceFailure({ ...shapes({ reason: 'timeout' })[2], code }, zhT), '', code);
});

test('a message the Host refused for the conversations it refers to was not consumed: its draft and its conversations are kept, nothing is said to be pending, and the next send is a new message', () => {
  for (const code of ['session_reference_self_reference', 'session_reference_invalid', 'session_reference_too_many', 'session_reference_budget_exceeded',
    // (ADDED: a conversation the Host could not read, and a message it would not steer with one, are refused before the Agent got anything.)
    'session_reference_unreadable', 'reference_not_steered']) {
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

test('a message the Host took whose turn then failed before it began comes back as a new draft — its words and its conversations — to be sent again as another message; one whose turn began, or that is not known to have left, does not', () => {
  // Not known to have left the composer: nothing comes back.
  const composer = new ComposerSession('back', storage());
  composer.setDraft('what do these say?'); composer.addReference(reference('a', 'A'));
  assert.equal(composer.takeBack('never-sent'), false);
  assert.deepEqual([composer.state.draft, composer.state.references], ['what do these say?', [reference('a', 'A')]]);
  // Sent and taken by the Host: the draft left the composer.
  const { request } = composer.begin('prompt');
  composer.acknowledge(request.requestId);
  assert.deepEqual([composer.state.draft, composer.state.references], ['', []]);
  // Its turn failed before it began: back, whole, under no identity, and kept with the draft as any draft is.
  assert.equal(composer.takeBack(request.requestId), true);
  assert.deepEqual([composer.state.draft, composer.state.references, composer.state.pendingKind, composer.pending, composer.state.sending],
    ['what do these say?', [reference('a', 'A')], null, null, false]);
  assert.deepEqual([composer.storage.values.get('remote-acp.draft.v3.back'), composer.storage.values.get('remote-acp.references.v1.back')],
    ['what do these say?', JSON.stringify([reference('a', 'A')])]);
  // Again — the same journal read another time — brings nothing back, and what the person wrote since stays.
  composer.setDraft('typed since');
  assert.deepEqual([composer.takeBack(request.requestId), composer.state.draft], [false, 'typed since']);
  // Sent again, it is another message: another identity, the same words and conversations.
  composer.setDraft('what do these say?');
  const again = composer.begin('queue');
  assert.notEqual(again.request.requestId, request.requestId);
  assert.deepEqual([again.request.text, again.request.references], ['@A\n\nwhat do these say?', [reference('a', 'A')]]);
  composer.acknowledge(again.request.requestId);
  assert.deepEqual([composer.state.draft, composer.state.references], ['', []]);
  // A turn that began is past coming back, whatever a later event says.
  const begun = composer.begin('prompt');
  composer.acknowledge(begun.request.requestId); composer.began(begun.request.requestId);
  assert.equal(composer.takeBack(begun.request.requestId), false);
  assert.equal(composer.state.draft, '');
  // Words written while it was away stay; its conversations come back beside those chosen since — three at most, the ones chosen since first.
  const since = new ComposerSession('since', storage());
  since.setDraft('first message'); since.addReference(reference('a', 'A'));
  const away = since.begin('prompt'); since.acknowledge(away.request.requestId);
  since.setDraft('typed while it was away'); [reference('b', 'B'), reference('c', 'C'), reference('d', 'D')].forEach(item => since.addReference(item));
  assert.equal(since.takeBack(away.request.requestId), true);
  assert.deepEqual([since.state.draft, since.state.references], ['typed while it was away', [reference('b', 'B'), reference('c', 'C'), reference('d', 'D')]]);
  const room = new ComposerSession('room', storage());
  room.setDraft('first message'); room.addReference(reference('a', 'A'));
  const sent = room.begin('prompt'); room.acknowledge(sent.request.requestId);
  room.setDraft('   '); room.addReference(reference('b', 'B'));
  assert.equal(room.takeBack(sent.request.requestId), true);
  assert.deepEqual([room.state.draft, room.state.references], ['first message', [reference('b', 'B'), reference('a', 'A')]], 'only spaces were written: the words return');
  // A remote conversation comes back as remote — with where the Host said it runs — beside those chosen since, each as it was.
  const far = new ComposerSession('far', storage()), afar = { sessionId: 'r1', label: 'Far', origin: { kind: 'remote', agent: 'claude', hostLabel: 'devbox' } };
  far.setDraft('what did the other host do?'); far.addReference(afar); far.addReference(reference('a', 'A'));
  const sentFar = far.begin('prompt');
  assert.deepEqual(sentFar.request.references, [reference('r1', 'Far'), reference('a', 'A')], 'what is sent is an id and a title each, as before');
  assert.deepEqual([sentFar.request.text, sentFar.request.kept], ['@Far @A\n\nwhat did the other host do?', [afar, reference('a', 'A')]]);
  far.acknowledge(sentFar.request.requestId);
  far.removeReference('r1'); far.addReference(reference('b', 'B'));
  assert.equal(far.takeBack(sentFar.request.requestId), true);
  assert.deepEqual([far.state.draft, far.state.references, far.storage.values.get('remote-acp.references.v1.far')],
    ['what did the other host do?', [reference('b', 'B'), afar, reference('a', 'A')], JSON.stringify([reference('b', 'B'), afar, reference('a', 'A')])]);
  // The last few messages taken are remembered as able to come back; an older one is not.
  const many = new ComposerSession('many', storage()), ids = [];
  for (let n = 0; n < 21; n++) { many.setDraft(`message ${n}`); const one = many.begin('prompt'); many.acknowledge(one.request.requestId); ids.push(one.request.requestId); }
  assert.deepEqual([many.takeBack(ids[0]), many.takeBack(ids[19]), many.state.draft, many.takeBack(ids[19]), many.takeBack(ids[20]), many.state.draft],
    [false, true, 'message 19', false, true, 'message 19'], 'twenty are remembered, one that came back is not kept, and words already back stay');
});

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
  // The one sentence the failure row shows; the sentence above is its hover text.
  assert.match(zh['acp.queueSendNowReferenceShort'], /^消息引用了对话，会在本轮结束后发送。$/);assert.match(en['acp.queueSendNowReferenceShort'], /sent after this turn/);
});

test('a native recording diagnosis has one neutral warning in each locale, without claiming a queue failure or automatic repair', async () => {
  assert.equal(zh['acp.nativeRecordingWarning'], '本地会话记录暂未同步；消息结果以发送回执为准，将在重连或下次发送时尝试补齐。');
  assert.match(en['acp.nativeRecordingWarning'], /local conversation record has not caught up/i);
  assert.match(en['acp.nativeRecordingWarning'], /delivery receipt remains authoritative/i);
  assert.match(en['acp.nativeRecordingWarning'], /reconnect or send the next message/i);
  for (const words of [zh['acp.nativeRecordingWarning'], en['acp.nativeRecordingWarning']]) {
    assert.doesNotMatch(words, /仍在队列|remains queued|已自动修复|automatically repaired/i);
  }
  const chat = await readFile(new URL('../src/client/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /showNativeRecordingWarning\(await client\.sendDraft\(pendingKind\?'retry':mode\)\)/);
  assert.match(chat, /if\(result\?\.outcome!=='injected'\)throw/);
  assert.match(chat, /showNativeRecordingWarning\(result\);\s*return result/);
});

/* ---- How it is drawn ---- */

test('the conversation row, the reference block and the line under a message take their colours from the app\'s tokens alone, and a narrow window cuts a long title or directory and wraps a line between its parts', async () => {
  const css = (await Promise.all(['styles.css', 'native-message-view.css', 'native-composer-view.css'].map(name => readFile(new URL(`../src/client/${name}`, import.meta.url), 'utf8')))).join('\n').replace(/\/\*[^]*?\*\//g, '');
  // Every declaration written for a class, from each rule whose selectors name it.
  const declarations = name => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].split(',').some(selector => selector.trim().split(/\s|:|>/)[0] === `.${name}`)).map(match => match[2]).join(';');
  // A colour that is not the app\'s: a hex value or an rgb()/hsl() one outside a token\'s own parentheses.
  const bare = text => /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(text.replace(/var\([^()]*\)/g, ''));
  for (const name of ['ra-acp-cmd-sessionRow', 'ra-acp-cmd-sessionIcon', 'ra-acp-cmd-sessionName', 'ra-acp-cmd-sessionDetail', 'ra-acp-cmd-sessionOrigin', 'rssh-native-composer-references', 'rssh-native-composer-reference',
    'rssh-native-composer-referenceRemote', 'rssh-native-composer-referenceIcon', 'rssh-native-composer-referenceLabel', 'rssh-native-composer-referenceOrigin', 'rssh-native-composer-referenceRemove', 'rssh-native-composer-referenceUnreadable',
    'rssh-native-user-references', 'rssh-native-user-referenceToggle', 'rssh-native-user-referenceLabels', 'rssh-native-user-referenceOrigin', 'rssh-native-user-referenceChevron', 'rssh-native-user-recallPart', 'rssh-native-user-recallOrigin']) {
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
  // Where the Host said a remote conversation runs is a quiet part everywhere it stands: the colour the app's own menu keeps such a part of a row in.
  for (const name of ['ra-acp-cmd-sessionOrigin', 'rssh-native-composer-referenceOrigin', 'rssh-native-user-referenceOrigin', 'rssh-native-user-recallOrigin'])
    assert.deepEqual(props(name, 'color').map(value => value.replace(/\s+/g, '')), ['color:var(--dsw-alias-label-tertiary' + (name.startsWith('ra-') ? '' : ',inherit') + ')'], `${name} is quieter than what it stands beside`);
  // In a row and in a block it is cut with an ellipsis on its own, within a width of its own, so that a long host gives way before the title and
  // before where the conversation is and when — none of which is changed.
  for (const name of ['ra-acp-cmd-sessionOrigin', 'rssh-native-composer-referenceOrigin']) {
    assert.deepEqual(['overflow', 'text-overflow', 'white-space'].map(property => props(name, property).at(-1)), ['overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap'], `${name} is cut on its own`);
    assert.match(props(name, 'max-width').at(-1), /^max-width:\d+em$/, `${name} has a width of its own to give way within`);
  }
  assert.deepEqual(['overflow', 'text-overflow', 'white-space'].map(property => props('ra-acp-cmd-sessionName', property).at(-1)), ['overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap'], 'the title is cut as before');
  // A block of a remote conversation has a place for that part, before the way to take it back; the note under a block still spans from the title.
  assert.equal(props('rssh-native-composer-referenceRemote', 'grid-template-columns').at(-1), 'grid-template-columns:auto minmax(0,1fr) auto auto');
  assert.equal(props('rssh-native-composer-reference', 'grid-template-columns').at(-1), 'grid-template-columns:auto minmax(0,1fr) auto', 'a block of one of the app\'s own is laid out as before');
  assert.equal(props('rssh-native-composer-referenceNote', 'grid-column').at(-1), 'grid-column:2 / -1');
  // Opened under a message, it is a part of its own: it gives way only when it alone is longer than the line, and never pushes a count off it.
  assert.deepEqual(['flex', 'min-width', 'overflow-wrap'].map(property => props('rssh-native-user-recallOrigin', property).at(-1)?.replace(/\s+/g, '')), ['flex:01auto', 'min-width:0', 'overflow-wrap:anywhere']);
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
  // A remote conversation is read back from its end: when its older messages were left unread, how many were left out is known only as the least it
  // can be, and is said so — never as if it were the number. How many were kept is always an exact count.
  assert.deepEqual([zh['acp.recallCountsOmittedAtLeast'], en['acp.recallCountsOmittedAtLeast']], ['保留 {retained} 条 · 省略至少 {omitted} 条', '{retained} kept · at least {omitted} omitted']);
  const least = readSentReferences([{ label: 'Far', retainedMessages: 4, omittedMessages: { atLeast: 12 }, omittedBytes: { atLeast: 9000 }, originalMessages: { atLeast: 16 }, truncated: true, origin: { kind: 'remote', agent: 'claude' } }]);
  assert.deepEqual(least, [{ label: 'Far', retained: 4, omitted: { atLeast: 12 }, truncated: true, origin: { kind: 'remote', agent: 'claude' } }]);
  assert.deepEqual([recallParts(least[0], zhT), recallParts(least[0], enT)], [['保留 4 条', '省略至少 12 条', '已截断'], ['4 kept', 'at least 12 omitted', 'truncated']]);
  assert.deepEqual(recallParts(readSentReferences([{ label: 'Far', retainedMessages: 0, omittedMessages: { atLeast: 0 } }])[0], zhT), ['保留 0 条', '省略至少 0 条'], 'what the Host said, even when it says little');
  // A number that is no count, or a least that is none, is no honest count: the record says nothing — as one whose kept count is not exact.
  for (const counts of [{ retainedMessages: 4, omittedMessages: { atLeast: -1 } }, { retainedMessages: 4, omittedMessages: { atLeast: 1.5 } }, { retainedMessages: 4, omittedMessages: { atLeast: '3' } },
    { retainedMessages: 4, omittedMessages: { atLeast: null } }, { retainedMessages: 4, omittedMessages: {} }, { retainedMessages: 4, omittedMessages: 'atLeast' }, { retainedMessages: 4, omittedMessages: { least: 3 } },
    { retainedMessages: { atLeast: 4 }, omittedMessages: 0 }, { retainedMessages: { atLeast: 4 }, omittedMessages: { atLeast: 3 } }, { retainedMessages: -1, omittedMessages: { atLeast: 3 } }])
    assert.deepEqual(readSentReferences([{ label: 'Far', ...counts }]), [], JSON.stringify(counts));
});
