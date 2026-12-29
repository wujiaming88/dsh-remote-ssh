// Pure projections for the live Agent metadata stream (sign-in, quota and remote session rows).

const rowsOf = value => Array.isArray(value) ? value : [];
const clearError = (errors, field) => {
  if (!errors || !Object.hasOwn(errors, field)) return errors;
  const next = { ...errors };
  delete next[field];
  return next;
};

/** Fold one live status event into the panel's last `acpAgentStatus` result. */
export function mergeAgentStatus(result, event) {
  const base = result && typeof result === 'object' ? result : { ok: true, supported: true };
  if (!event || typeof event !== 'object') return base;
  if (event.type === 'status') {
    return { ...base, supported: event.supported !== false,
      ...(event.reason ? { reason: event.reason } : {}),
      ...(event.features ? { features: { ...(base.features || {}), ...event.features } } : {}),
      providers: event.providers !== undefined ? event.providers : base.providers ?? null,
      auth: event.auth !== undefined ? event.auth : base.auth ?? null,
      quota: event.quota !== undefined ? event.quota : base.quota ?? null,
      errors: { ...(base.errors || {}), ...(event.errors || {}) } };
  }
  if (event.type === 'providers' || event.type === 'auth' || event.type === 'quota') {
    return { ...base, [event.type]: event[event.type], errors: clearError(base.errors, event.type) };
  }
  if (event.type === 'error' && event.field) {
    return { ...base, errors: { ...(base.errors || {}), [event.field]: event.code || event.error || 'failed' } };
  }
  return base;
}

function sessionRow(value) {
  if (!value || typeof value !== 'object' || typeof value.sessionId !== 'string' || !value.sessionId) return null;
  const out = { sessionId: value.sessionId };
  for (const key of ['cwd', 'title', 'updatedAt']) if (typeof value[key] === 'string') out[key] = value[key];
  return out;
}

function mergeSessionRows(current, event, nextCursor) {
  const rows = rowsOf(current).slice();
  const byId = new Map(rows.map((row, index) => [row.sessionId, index]));
  const lastTime = rows.length ? Date.parse(rows[rows.length - 1]?.updatedAt || '') : NaN;
  for (const raw of rowsOf(event?.sessions)) {
    const row = sessionRow(raw);
    if (!row) continue;
    if (byId.has(row.sessionId)) {
      rows[byId.get(row.sessionId)] = { ...rows[byId.get(row.sessionId)], ...row };
      continue;
    }
    const time = Date.parse(row.updatedAt || '');
    // While more pages exist, an unseen old row belongs to a later page; a new row at the top is shown at once.
    if (!nextCursor || !Number.isFinite(lastTime) || !Number.isFinite(time) || time >= lastTime) {
      byId.set(row.sessionId, rows.length);
      rows.push(row);
    }
  }
  const removed = new Set(rowsOf(event?.removed).map(String));
  const kept = rows.filter(row => !removed.has(row.sessionId));
  return kept.every(row => Number.isFinite(Date.parse(row.updatedAt || '')))
    ? kept.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) : kept;
}

/** Fold one live list event into the remote-session list state; `supported` stays the list capability. */
export function mergeRemoteSessions(remote, event) {
  const base = remote && typeof remote === 'object' ? remote : { sessions: [] };
  if (!event || typeof event !== 'object') return base;
  if (event.type === 'sessions') {
    if (event.supported === false) return { ...base, live: false, liveReason: event.reason || 'unsupported', liveError: null };
    return { ...base, supported: true, reason: 'ok', live: true, liveReason: '',
      sessions: rowsOf(event.sessions).map(sessionRow).filter(Boolean),
      nextCursor: typeof event.nextCursor === 'string' ? event.nextCursor : null, error: null, liveError: null };
  }
  if (event.type === 'sessions_changed') {
    return { ...base, live: true, liveReason: '', liveError: null,
      sessions: mergeSessionRows(base.sessions, event, base.nextCursor || null) };
  }
  if (event.type === 'error' && event.field === 'sessions') {
    return { ...base, live: false, liveError: { code: event.code || 'failed', error: event.error || event.code || 'failed' } };
  }
  return base;
}
