// A message of a remote conversation that refers to other conversations, as the app's own picker and sent messages show them (DSH 0.2.2-rc.5:
// dsh-client-ui-reference's sessionCandidate and abbreviateHomePath, dsh-client-ui-chat's RecallBody and its summary,
// and dsh-client-ui-primitives' relativeTime — all MIT).
import { formatFileSize } from './files-model.js';
/** The most conversations one message may refer to, as the app allows (its dsh-session-reference/src/config.ts, MAX_REFERENCES). */
export const MAX_REFERENCES = 3;
const TIME_KEY = { now: 'acp.timeNow', minutes: 'acp.timeMinutes', hours: 'acp.timeHours', days: 'acp.timeDays', months: 'acp.timeMonths', years: 'acp.timeYears' };

/** One reference as a draft keeps it: a conversation's id and the title it was chosen by. Anything else is not one. */
export function readReference(value) {
  return value && typeof value === 'object' && typeof value.sessionId === 'string' && value.sessionId && typeof value.label === 'string' && value.label
    ? [{ sessionId: value.sessionId, label: value.label }] : [];
}

/**
 * The conversations the Host answered for the `@` panel.
 * @returns one row per conversation answered — its id, the title the app shows, its working directory when it has one, whether that is where the
 *   open conversation is, and its time — or `null` when the Host did not answer a list for the open conversation and the words asked. Nothing is
 *   listed the Host has not said.
 * @param open  the id of the conversation being written in: it is never offered, as the app's own picker never offers it, and an answer is a list
 *   for it only when it says so (lib/index.js echoes the conversation it was asked for)
 * @param query  the words the Host was asked to match: an answer is drawn only when it says it answers them, so that one asked for earlier words
 *   never stands for the words typed since
 */
export function readCandidates(result, open, query) {
  if (!result || result.ok !== true || !Array.isArray(result.candidates) || result.sessionId !== open || result.query !== query) return null;
  return result.candidates.flatMap(candidate => {
    const reference = readReference(candidate);
    if (!reference.length || reference[0].sessionId === open) return [];
    return [{ ...reference[0], title: typeof candidate.displayTitle === 'string' && candidate.displayTitle ? candidate.displayTitle : reference[0].label,
      ...(typeof candidate.cwd === 'string' && candidate.cwd ? { cwd: candidate.cwd } : {}), sameWorkspace: candidate.sameWorkspace === true,
      updatedAt: Number.isFinite(candidate.updatedAt) ? candidate.updatedAt : null }];
  });
}

// Up to where the person's caret is in a text — its end when no caret was given, or one that is not a place in the text.
const upToCaret = (value, caret) => value.slice(0, Number.isInteger(caret) && caret >= 0 ? Math.min(caret, value.length) : value.length);
// ADAPT: dsh-client-ui-input-trigger activeAtToken. The mention that ends where the text ends: an `@` at the start of a line or after a space and
// what was typed after it. A `"` right after the `@` makes it a quoted one, whose words may have spaces and which the app gives to the files alone.
function mentionIn(before) {
  const quoted = /(?:^|\s)(@"([^"]*))$/u.exec(before);
  const found = quoted || /(?:^|\s)(@([^\s]*))$/u.exec(before);
  return found ? { start: before.length - found[1].length, query: quoted ? quoted[2] : found[2], quoted: !!quoted } : null;
}

/** What is being typed after `@`, up to the caret — nothing when no `@` stands at the start of a line or after a space there. */
export function atMention(value, caret) {
  if (typeof value !== 'string') return null;
  const found = mentionIn(upToCaret(value, caret));
  return found ? { query: found.query, quoted: found.quoted } : null;
}

/**
 * The text with the `@` and what was typed after it — up to the caret — replaced: taken out when a file or a conversation was chosen, or
 * written on with `text` when a folder is entered. What stands after the caret is left as it is; without a mention there, the text is as it was.
 */
export function replaceMention(value, caret, text = '') {
  if (typeof value !== 'string') return value;
  const before = upToCaret(value, caret), found = mentionIn(before);
  return found ? before.slice(0, found.start) + text + value.slice(before.length) : value;
}

/** The Host's home directory as the answer gave it; none was given, so no path is shortened. */
export const readHome = result => result?.ok === true && typeof result.home === 'string' ? result.home : '';

// The Host's answer to a request it refused, as the page's own request gives it back: `api()` spreads what the Host sent under `error` beside the
// code, and `stream()` keeps it whole under `error`. An answer `api()` returned, given as it is, is read the same way.
const answerOf = failure => {
  const result = failure?.result && typeof failure.result === 'object' ? failure.result : failure;
  return result?.error && typeof result.error === 'object' ? result.error : result;
};
const said = value => typeof value === 'string' && value !== '' ? value : undefined;
const own = (table, reason) => said(reason) !== undefined && Object.hasOwn(table, reason) ? table[reason] : undefined;

// Each failure of the Host's about the conversations a message refers to, and the words the page says of it. A refusal that needs no reason:
const REFUSED = { session_reference_self_reference: 'acp.referenceSelf', session_reference_invalid: 'acp.referenceInvalid', session_reference_too_many: 'acp.referenceTooMany',
  reference_not_steered: 'acp.referenceNoSteer' };
// Why the app could not read a conversation, each in its own words (lib/session-reference.js names the reason); one it gave no reason for, or none
// known here, is said as the last.
const UNREADABLE = { not_found: 'acp.referenceNotThere', corrupt: 'acp.referenceDamaged', newer: 'acp.referenceFromNewer', malformed: 'acp.referenceNotAConversation',
  persistence_failed: 'acp.referenceRecordsUnreadable', timeout: 'acp.referenceReadTimedOut', read_failed: 'acp.referenceReadFailed' };
// Why the app's conversations could not be listed (lib/session-reference.js, lib/index.js).
const UNLISTED = { list_failed: 'acp.sessionsListUnreadable', persistence_failed: 'acp.sessionsListUnstored', timeout: 'acp.sessionsListSlow' };
// The failures that name one conversation of the message.
const NAMING = ['session_reference_unreadable', 'session_reference_budget_exceeded'];

/**
 * What the page says of a failure of the Host's about the conversations a message refers to or the `@` panel lists (lib/session-reference.js,
 * lib/index.js): by its code, and by the reason it gives where it has more than one, naming the conversation the Host names — by the title the Host
 * gives, else as a referenced conversation, for no title is made up. Nothing for any other failure, whose words stay the Host's.
 * @param failure  a failure the page's own request threw, an answer `api()` returned that was not accepted, or a code alone
 * @returns `{ sentence, key, sessionId }` — the last being the conversation the Host named, when it named one — or `''`
 */
export function referenceFailure(failure, t) {
  const answer = answerOf(failure), code = typeof failure === 'string' ? failure : failure?.code ?? answer?.code;
  if (typeof code !== 'string') return '';
  const details = answer && typeof answer === 'object' ? answer : {};
  // The most a conversation's record may take, as the Host said it; a size it did not give, or one that is no size, is not shown.
  const limit = Number.isSafeInteger(details.limitBytes) && details.limitBytes > 0 ? formatFileSize(details.limitBytes) : '';
  const key = Object.hasOwn(REFUSED, code) ? REFUSED[code]
    : code === 'session_reference_unreadable' ? own(UNREADABLE, details.reason) ?? UNREADABLE.read_failed
    : code === 'session_reference_list_failed' ? own(UNLISTED, details.reason) ?? UNLISTED.list_failed
    : code === 'session_reference_budget_exceeded' ? (limit ? 'acp.referenceBudgetNamed' : 'acp.referenceBudget') : undefined;
  if (!key) return '';
  const named = said(details.label);
  return { key, sessionId: NAMING.includes(code) ? said(details.sessionId) : undefined,
    sentence: t(key, { count: MAX_REFERENCES, limit, what: t(named ? 'acp.referenceNamed' : 'acp.referenceUnnamed', { label: named }) }) };
}

// ADAPT: dsh-client-ui-primitives relativeTime. How long ago a time was, as the app's rows say it: now, in minutes, hours, days, months or years.
export function relativeTime(time, now) {
  const elapsed = Math.max(0, now - time);
  return elapsed < 60000 ? ['now', 0] : elapsed < 3600000 ? ['minutes', Math.floor(elapsed / 60000)] : elapsed < 86400000 ? ['hours', Math.floor(elapsed / 3600000)]
    : elapsed < 30 * 86400000 ? ['days', Math.floor(elapsed / 86400000)] : elapsed < 365 * 86400000 ? ['months', Math.floor(elapsed / (30 * 86400000))]
    : ['years', Math.floor(elapsed / (365 * 86400000))];
}

const windowsStyle = value => /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\');

// ADAPT: dsh-client-ui-reference abbreviateHomePath. A path under the home directory is written from `~`.
export function abbreviateHomePath(path, home) {
  if (home === undefined || home === '') return path;
  if (windowsStyle(path) || windowsStyle(home)) return path;
  const root = home.replace(/\/+$/, '');
  if (root === '' || root === '/') return path;
  if (path.replace(/\/+$/, '') === root) return '~';
  return path.startsWith(`${root}/`) ? `~${path.slice(root.length)}` : path;
}

/** What stands at the right of a conversation's row: where it is — unless it is where the open conversation is, or it has nowhere — and how long ago. */
export function sessionDescription(candidate, { now, home }, t) {
  const location = candidate.sameWorkspace ? null : candidate.cwd === undefined ? t('acp.candidateNoCwd') : abbreviateHomePath(candidate.cwd, home);
  const [unit, count] = Number.isFinite(candidate.updatedAt) ? relativeTime(candidate.updatedAt, now) : [];
  const age = unit ? t(TIME_KEY[unit], { n: count }) : null;
  return [location, age].filter(value => value !== null).join(' · ');
}

/**
 * What a sent message referred to, as its journal record says of each conversation: its title, and either that it could not be read, or how many of
 * its messages were kept and how many left out. A record without a title or without the counts says nothing.
 */
export function readSentReferences(value) {
  if (!Array.isArray(value)) return [];
  return value.flatMap(reference => {
    if (!reference || typeof reference !== 'object' || typeof reference.label !== 'string' || !reference.label) return [];
    if (reference.unreadable === true) return [{ label: reference.label, unreadable: true }];
    const { retainedMessages, omittedMessages } = reference;
    if (!Number.isSafeInteger(retainedMessages) || retainedMessages < 0 || !Number.isSafeInteger(omittedMessages) || omittedMessages < 0) return [];
    return [{ label: reference.label, retained: retainedMessages, omitted: omittedMessages, truncated: reference.truncated === true }];
  });
}

/**
 * What is said of one conversation under a sent message once that line is opened, as the app says it: how many of its messages were kept and how many
 * left out, and that it was cut — or, for one the Host could not read, that it was not sent. One item per part that must not be broken inside.
 */
export function recallParts(reference, t) {
  if (reference.unreadable) return [t('acp.referenceUnreadable')];
  return [t('acp.recallCounts', { retained: reference.retained, omitted: reference.omitted }), ...(reference.truncated ? [t('acp.recallTruncated')] : [])]
    .flatMap(text => text.split(' · '));
}
