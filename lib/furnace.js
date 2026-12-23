/** The overview page's data, gathered on the Host from what it already holds; furnace-model.js does the arithmetic.
 *
 * The page's figures come from each Session's activity file (activity-ledger.js) and from what the Host knows of each
 * Session. The one thing asked of a host is its processor, memory and disk, which take one command: a host with a
 * Session running or waiting is not asked at all, and an idle one is asked at most once a minute, behind everything
 * else the plugin is doing on that host. Whether a host can be reached is read from that asking: a host is online
 * when a Session of it runs, or when the page's last reading of it succeeded — as the owner has it, a host one can
 * connect to is online (2026-12-17).
 */
import { error } from './ssh.js';
import { HOST_PROBE_MS, aggregateActivity, contextUsage, hourlyTurns, hourlyTokens, hostCondition, rangeDays, rangeStart, sessionBucket, summarizeActivity } from './furnace-model.js';

/** How often an idle host may be read for the page. */
export const RESOURCES_INTERVAL_MS = 60 * 1000;
/** How long a reading taken for a Session's header may stand in for a host that is not to be asked: as long as the page's own reading stands for whether the host can be reached. */
export const RESOURCES_STALE_MS = HOST_PROBE_MS;
/** How many ended turns the page lists. */
export const RECENT_LIMIT = 20;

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
  // The page's last reading of each host, whether it answered: what tells whether the host can be reached.
  const probes = new Map();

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
        complete: held.complete, today: range === 'today' ? summary : summarizeActivity(held.events, { since: todayStart, until: at }) });
    }
    const entryOf = session => perSession.get(String(session.id));

    const hosts = [];
    for (const [id, list] of groups) {
      const profile = known.get(id);
      const entries = list.map(entryOf);
      const counts = { running: 0, waiting: 0, idle: 0, sleeping: 0, error: 0 };
      for (const entry of entries) { const bucket = sessionBucket(entry.session); if (bucket in counts) counts[bucket]++; }
      const condition = hostCondition({ breaker: profile ? breakerOf(profile) : 'closed', standing: profile ? standingOf(profile) : false,
        running: counts.running + counts.waiting, probe: probes.get(id) || null,
        lastActivityAt: latest(...entries.map(entry => entry.summary.lastActivityAt || 0)), now: at });
      // The newest Session on the host, for the ways into its workspace the card offers.
      const newest = list.reduce((latest, session) => (session.updatedAt || 0) > (latest?.updatedAt || 0) ? session : latest, null);
      hosts.push({ id, name: profile?.name || id, host: profile?.host || null, ...condition, sessions: counts,
        latest: newest ? { sessionId: newest.id, dshSessionId: newest.dshSessionId ?? null, title: newest.title || null } : null,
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

    // The aggregate totals and both activity series are over complete records only. A record that is still being read
    // is left out (and counted by pending) instead of holding back the other Sessions; no partial summary enters.
    const counted = [...perSession.values()].filter(entry => entry.complete);
    const stats = aggregateActivity(counted.map(entry => ({ agent: entry.session.agent, model: entry.session.config?.model ?? null, summary: entry.summary })), { range, now: at });
    // The activity strip and its token buckets follow the range: today is the elapsed local hours since midnight
    // (stops, like the totals), and seven days is one bucket per calendar day from the same byDay totals the daily chart uses.
    const eventLists = counted.map(entry => entry.events);
    const activitySeries = range === 'today'
      ? { unit: 'hour', counts: hourlyTurns(eventLists, { now: at, since }), tokens: hourlyTokens(eventLists, { now: at, since }) }
      : { unit: 'day', counts: stats.byDay.map(day => day.turns), tokens: stats.byDay.map(day => day.tokens) };
    return { generatedAt: at, range, since, activity: activitySeries, hosts, running, recent, attention,
      attentionCount: attention.waiting.length + attention.failed.length + attention.unreachable.length,
      stats: { ...stats, unavailable }, pending, unavailable };
  }

  /** A host's processor, memory and disk, under the page's rules — or why they are not read. */
  async function resources({ profileId, refresh = false } = {}) {
    const profile = (profiles() || []).find(item => String(item.id) === String(profileId));
    if (!profile) throw error('profile_not_found', 'The connection was not found');
    const at = now(), held = hostMetrics.cached(profile.id);
    const list = sessions().filter(session => String(session.profileId) === String(profile.id));
    // A host with a Session running or waiting is not asked, by the page or by hand: what a Session's header read
    // recently is shown, and nothing else. Its being reached is not in doubt while a Session of it runs.
    if (list.some(session => ['running', 'waiting'].includes(sessionBucket(session)))) return { reason: 'busy', metrics: recentEnough(held, at, RESOURCES_STALE_MS) };
    if (breakerOf(profile) === 'open') return { reason: 'unreachable', metrics: null };
    const latestSession = list.reduce((newest, session) => (session.updatedAt || 0) > (newest?.updatedAt || 0) ? session : newest, null);
    // The disk is the one the newest Session sits on; with no Session, the connection's own root — which, as a bare `~`, df
    // cannot name, and the disk is then simply not reported.
    const path = latestSession?.remotePath || profile.remoteRoot || '~';
    // An idle host is read on the plugin's usual terms — over a connection of its own that stands, or one made for the
    // reading, behind everything else — at most once a minute for the page, or anew for a person who asks by hand.
    try {
      const metrics = await hostMetrics.readProfile(profile, path, refresh === true ? { maxAgeMs: 0 } : { maxAgeMs: RESOURCES_INTERVAL_MS, priority: 'background' });
      probes.set(profile.id, { ok: true, at: now() });
      return { reason: 'read', metrics };
    } catch (failure) {
      if (failure?.code === 'remote_host_circuit_open') return { reason: 'unreachable', metrics: null };
      // A host that did not answer is said so, with ssh's own words, and is known as one that cannot be reached.
      if (typeof failure?.code === 'string' && failure.code.startsWith('ssh_')) {
        probes.set(profile.id, { ok: false, at: now() });
        return { reason: 'unreachable', metrics: null, error: failure.error || failure.message || failure.code };
      }
      throw failure;
    }
  }

  return { snapshot, resources };
}
