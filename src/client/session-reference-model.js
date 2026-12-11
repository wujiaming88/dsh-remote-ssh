// A message of a remote conversation that refers to other conversations, as the app's own picker and sent messages show them (DSH 0.2.2-rc.5:
// dsh-client-ui-reference's sessionCandidate and abbreviateHomePath, dsh-client-ui-chat's RecallBody and its summary,
// and dsh-client-ui-primitives' relativeTime — all MIT).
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
 *   open conversation is, and its time — or `null` when the Host did not answer a list. Nothing is listed the Host has not said.
 */
export function readCandidates(result) {
  if (!result || result.ok !== true || !Array.isArray(result.candidates)) return null;
  return result.candidates.flatMap(candidate => {
    const reference = readReference(candidate);
    if (!reference.length) return [];
    return [{ ...reference[0], title: typeof candidate.displayTitle === 'string' && candidate.displayTitle ? candidate.displayTitle : reference[0].label,
      ...(typeof candidate.cwd === 'string' && candidate.cwd ? { cwd: candidate.cwd } : {}), sameWorkspace: candidate.sameWorkspace === true,
      updatedAt: Number.isFinite(candidate.updatedAt) ? candidate.updatedAt : null }];
  });
}

/** The Host's home directory as the answer gave it; none was given, so no path is shortened. */
export const readHome = result => result?.ok === true && typeof result.home === 'string' ? result.home : '';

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

/** One line under a sent message for a conversation it referred to: which, how many of its messages were kept and how many left out, and that it was cut. */
export function referenceLine(reference, t) {
  const head = t('acp.referenceSummary', { labels: reference.label });
  if (reference.unreadable) return `${head} · ${t('acp.referenceUnreadable')}`;
  return [head, t('acp.recallCounts', { retained: reference.retained, omitted: reference.omitted }),
    ...(reference.truncated ? [t('acp.recallTruncated')] : [])].join(' · ');
}
