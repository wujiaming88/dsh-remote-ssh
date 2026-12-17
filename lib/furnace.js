/** The overview page's data, gathered on the Host from what it already holds; furnace-model.js does the arithmetic.
 *
 * Nothing here opens a connection to a host. The page's figures come from each Session's activity file
 * (activity-ledger.js), from what the Host knows of each Session, and from what it has already seen of each host's
 * connection. The one exception is a host's processor, memory and disk, which need one command: a host with a Session
 * running is not asked at all, and an idle one is asked at most once a minute, over a connection that already stands,
 * behind everything else the plugin is doing on that host.
 */
import { error } from './ssh.js';
import { aggregateActivity, contextUsage, hourlyTurns, hostCondition, rangeDays, rangeStart, sessionBucket, summarizeActivity } from './furnace-model.js';

/** How often an idle host may be read for the page. */
export const RESOURCES_INTERVAL_MS = 60 * 1000;
/** How long a reading taken for a Session's header may stand in for a host that is not to be asked. */
export const RESOURCES_STALE_MS = 10 * 60 * 1000;
/** How many ended turns the page lists. */
export const RECENT_LIMIT = 20;
/** How many hours the little chart of a host covers. */
export const HOST_CHART_HOURS = 12;

const latest = (...values) => values.reduce((newest, value) => value > newest ? value : newest, 0) || null;
const recentEnough = (reading, at, maxAgeMs) => reading && at - reading.at <= maxAgeMs ? reading : null;

/**
 * @param profiles    the saved connections, asked for when needed: `() => [{ id, name, host, remoteRoot }]`
 * @param sessions    every Session the Host knows: `() => runtime.list()`
 * @param activity    the activity ledger: `peek`, `ensure`, `prewarm`
 * @param breakerOf   the scheduler's circuit for a profile: `closed`, `open` or `half-open`
 * @param standingOf  whether a connection of the plugin's own stands for a profile
 * @param hostMetrics the reader of a host's processor, memory and disk
 */
export function createFurnace({ profiles, sessions, activity, breakerOf = () => 'closed', standingOf = () => false, hostMetrics, now = Date.now }) {
  let warming = null;

  // Every Session by the profile it runs on, with a place for each saved connection that has none.
  function inventory() {
    const known = new Map((profiles() || []).map(profile => [String(profile.id), profile]));
    const groups = new Map([...known.keys()].map(id => [id, []]));
    for (const session of sessions()) {
      const id = String(session?.profileId || '');
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(session);
    }
    return { known, groups };
  }

  /** The page's whole picture at one moment. */
  async function snapshot({ range = '7d' } = {}) {
    rangeDays(range);
    const at = now(), since = rangeStart(range, at), todayStart = rangeStart('today', at);
    const { known, groups } = inventory();
    // Journals kept before their activity file existed are read once, in the background, the first time the page asks.
    if (!warming) { warming = activity.prewarm(sessions().map(session => session.id)); warming.done.catch(() => {}); }
    const perSession = new Map();
    let pending = 0, unavailable = 0;
    for (const session of sessions()) {
      const held = activity.peek(session.id);
      if (!held.complete) { pending++; activity.ensure(session.id); }
      if (held.unavailable) unavailable++;
      const summary = summarizeActivity(held.events, { since, until: at });
      perSession.set(String(session.id), { session, events: held.events, summary,
        today: range === 'today' ? summary : summarizeActivity(held.events, { since: todayStart, until: at }) });
    }
    const entryOf = session => perSession.get(String(session.id));

    const hosts = [];
    for (const [id, list] of groups) {
      const profile = known.get(id);
      const entries = list.map(entryOf);
      const counts = { running: 0, waiting: 0, idle: 0, sleeping: 0, error: 0 };
      for (const entry of entries) { const bucket = sessionBucket(entry.session); if (bucket in counts) counts[bucket]++; }
      const condition = hostCondition({ breaker: profile ? breakerOf(profile) : 'closed', standing: profile ? standingOf(profile) : false,
        lastActivityAt: latest(...entries.map(entry => entry.summary.lastActivityAt || 0)), now: at });
      // The newest Session on the host, for the ways into its workspace the card offers.
      const newest = list.reduce((latest, session) => (session.updatedAt || 0) > (latest?.updatedAt || 0) ? session : latest, null);
      hosts.push({ id, name: profile?.name || id, host: profile?.host || null, ...condition, sessions: counts,
        latest: newest ? { sessionId: newest.id, dshSessionId: newest.dshSessionId ?? null, title: newest.title || null } : null,
        hourly: hourlyTurns(entries.map(entry => entry.events), { now: at, hours: HOST_CHART_HOURS }),
        turnsToday: entries.reduce((sum, entry) => sum + entry.today.turns, 0) });
    }

    const running = [], attention = { waiting: [], failed: [], unreachable: [] }, recent = [];
    for (const entry of perSession.values()) {
      const { session, summary, today } = entry, bucket = sessionBucket(session);
      const base = { sessionId: session.id, dshSessionId: session.dshSessionId ?? null, title: session.title || null,
        profileId: String(session.profileId || ''), agent: session.agent || null, agentLabel: session.agentLabel || null, model: session.config?.model ?? null };
      const ask = Array.isArray(session.pendingPermissions) ? session.pendingPermissions[0] : null;
      if (bucket === 'running' || bucket === 'waiting') {
        running.push({ ...base, bucket,
          since: summary.runningSince, waitingSince: ask && Number.isSafeInteger(ask.createdAt) ? ask.createdAt : null,
          waitingFor: ask?.tool?.title || ask?.tool?.kind || null,
          tool: summary.runningSince != null && summary.lastTool && summary.lastTool.at >= summary.runningSince ? summary.lastTool.title : null,
          context: contextUsage(today.context) });
        if (bucket === 'waiting') attention.waiting.push({ kind: 'waiting', ...base, since: ask && Number.isSafeInteger(ask.createdAt) ? ask.createdAt : null });
      } else if (today.failedTurns && today.lastError) {
        attention.failed.push({ kind: 'failed', ...base, at: today.lastError.at, reason: today.lastError.reason });
      }
      if (today.lastStop && today.lastStop.at >= todayStart) {
        recent.push({ ...base, endedAt: today.lastStop.at, stopReason: today.lastStop.stopReason, durationMs: today.lastStop.durationMs, turnsToday: today.turns });
      }
    }
    for (const host of hosts) if (host.state === 'unreachable') attention.unreachable.push({ kind: 'unreachable', profileId: host.id, name: host.name });
    running.sort((left, right) => (left.since ?? Infinity) - (right.since ?? Infinity));
    recent.sort((left, right) => right.endedAt - left.endedAt);
    recent.length = Math.min(recent.length, RECENT_LIMIT);

    // No total is given while a record is still being read: a figure over some of the Sessions would read as one over all.
    const stats = pending ? null : aggregateActivity([...perSession.values()].map(entry => ({ agent: entry.session.agent, summary: entry.summary })), { range, now: at });
    return { generatedAt: at, range, since, hosts, running, recent, attention,
      attentionCount: attention.waiting.length + attention.failed.length + attention.unreachable.length,
      stats: stats ? { ...stats, unavailable } : null, pending, unavailable };
  }

  /** A host's processor, memory and disk, under the page's rules — or why they are not read. */
  async function resources({ profileId, refresh = false } = {}) {
    const profile = (profiles() || []).find(item => String(item.id) === String(profileId));
    if (!profile) throw error('profile_not_found', 'The connection was not found');
    const at = now(), held = hostMetrics.cached(profile.id);
    const list = sessions().filter(session => String(session.profileId) === String(profile.id));
    // A host with a Session running or waiting is not asked: what a Session's header read recently is shown, and nothing else.
    if (list.some(session => ['running', 'waiting'].includes(sessionBucket(session)))) return { reason: 'busy', metrics: recentEnough(held, at, RESOURCES_STALE_MS) };
    if (breakerOf(profile) === 'open') return { reason: 'unreachable', metrics: null };
    // Only a connection that already stands carries the page's own reading; none is made for it. What was read before is
    // shown for as long as any reading is — ten minutes — and no longer beside a note that says it was not read now.
    // A person asking for a reading of an idle host by hand is another matter: the connection is made for them, as for any command.
    if (!standingOf(profile) && refresh !== true) return { reason: 'no_standing_connection', metrics: recentEnough(held, at, RESOURCES_STALE_MS) };
    const latestSession = list.reduce((newest, session) => (session.updatedAt || 0) > (newest?.updatedAt || 0) ? session : newest, null);
    // The disk is the one the newest Session sits on; with no Session, the connection's own root — which, as a bare `~`, df
    // cannot name, and the disk is then simply not reported.
    const path = latestSession?.remotePath || profile.remoteRoot || '~';
    try {
      const metrics = await hostMetrics.readProfile(profile, path, refresh === true ? { maxAgeMs: 0 } : { maxAgeMs: RESOURCES_INTERVAL_MS, priority: 'background', standingOnly: true });
      return { reason: 'read', metrics };
    } catch (failure) {
      if (failure?.code === 'ssh_no_standing_connection') return { reason: 'no_standing_connection', metrics: recentEnough(held, at, RESOURCES_STALE_MS) };
      if (failure?.code === 'remote_host_circuit_open') return { reason: 'unreachable', metrics: null };
      throw failure;
    }
  }

  return { snapshot, resources };
}
