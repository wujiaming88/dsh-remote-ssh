/** Live Agent metadata/control updates over one long-lived ACP v2 connection. */
import { AcpError, asObject, deferred } from "./acp-core.js";
import { openRemoteAcpWatch, supportsSessionAction } from "./acp-transport.js";

const TOPICS = new Set(["status", "sessions"]);

function strings(value) {
  return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
}

function normalizeTopics(value) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return [...new Set(list.map(String).filter(topic => TOPICS.has(topic)))];
}

function listSubscriptionSupported(initialized) {
  const capabilities = initialized?._meta?.jetbrains?.air?.capabilities;
  return Array.isArray(capabilities) && capabilities.includes("sessionListSubscribe");
}

function featuresOf(initialized) {
  const ac = initialized?.agentCapabilities || {};
  return {
    providers: !!ac.providers,
    authStatus: !!ac.auth?.status,
    quota: !!ac.quota,
    list: supportsSessionAction(initialized, "list"),
    listSubscribe: listSubscriptionSupported(initialized)
  };
}

function normalizeAccount(account) {
  const a = asObject(account);
  if (!a || typeof a.label !== "string" || !a.label) return null;
  const out = { label: a.label };
  for (const key of ["description", "name", "email", "organization"]) {
    if (typeof a[key] === "string") out[key] = a[key];
  }
  if (typeof a.active === "boolean") out.active = a.active;
  return out;
}

function normalizeAuth(params) {
  const p = asObject(params);
  if (!p) return null;
  const state = typeof p.state === "string" && p.state ? p.state : "unknown";
  const accounts = Array.isArray(p.accounts) ? p.accounts.map(normalizeAccount).filter(Boolean) : [];
  return { state, accounts };
}

function normalizeLegacyAuth(params) {
  const p = asObject(params);
  const legacy = asObject(p?.authStatus);
  if (!legacy) return null;
  const kind = typeof legacy.kind === "string" ? legacy.kind : "";
  if (kind === "none") return { state: "unauthenticated", accounts: [] };
  if (!kind || kind === "unknown") return { state: "unknown", accounts: [] };
  const account = { label: typeof legacy.label === "string" && legacy.label ? legacy.label : kind, active: true };
  if (typeof legacy.detail === "string") account.description = legacy.detail;
  const raw = asObject(legacy.account);
  for (const key of ["name", "email", "organization"]) {
    if (typeof raw?.[key] === "string") account[key] = raw[key];
  }
  return { state: "authenticated", accounts: [account] };
}

function normalizeQuotaMeter(meter) {
  const m = asObject(meter);
  if (!m || typeof m.meterId !== "string" || !m.meterId) return null;
  const out = { meterId: m.meterId };
  for (const key of ["label", "unit", "window", "resetsAt", "status"]) {
    if (typeof m[key] === "string") out[key] = m[key];
  }
  for (const key of ["usedPercent", "used", "limit", "remaining"]) {
    if (typeof m[key] === "number" && Number.isFinite(m[key])) out[key] = m[key];
  }
  return out;
}

function normalizeQuota(params) {
  const p = asObject(params);
  if (!p) return null;
  const pools = (Array.isArray(p.pools) ? p.pools : []).map(pool => {
    const x = asObject(pool);
    if (!x || typeof x.poolId !== "string" || !x.poolId) return null;
    const out = { poolId: x.poolId };
    for (const key of ["label", "description", "url", "state"]) {
      if (typeof x[key] === "string") out[key] = x[key];
    }
    out.meters = (Array.isArray(x.meters) ? x.meters : []).map(normalizeQuotaMeter).filter(Boolean);
    return out;
  }).filter(Boolean);
  return { pools };
}

function normalizeSessionRow(row) {
  const x = asObject(row);
  if (!x || typeof x.sessionId !== "string" || !x.sessionId) return null;
  const out = { sessionId: x.sessionId };
  for (const key of ["cwd", "title", "updatedAt"]) {
    if (typeof x[key] === "string") out[key] = x[key];
  }
  return out;
}

function normalizeSessions(value) {
  return (Array.isArray(value) ? value : []).map(normalizeSessionRow).filter(Boolean);
}

function normalizeChanges(params) {
  const p = asObject(params);
  if (!p || typeof p.subscriptionId !== "string" || !p.subscriptionId) return null;
  return { subscriptionId: p.subscriptionId, sessions: normalizeSessions(p.sessions), removed: strings(p.removed) };
}

/**
 * Open a control connection, emit an initial snapshot for the requested topics,
 * then emit live changes until the signal aborts or the Agent exits. The
 * returned promise settles after the connection is closed and unsubscribed.
 */
export async function watchAgentControl(opts = {}, { topics, onEvent, refreshMs = 30000 } = {}) {
  const wanted = normalizeTopics(topics);
  if (!wanted.length) throw new AcpError("At least one control topic is required", "bad_request");
  const emit = event => { try { onEvent?.({ ...event, agent: opts.agent }); } catch {} };
  let listReady = false, subscriptionId = null, subscriptionSupported = false, closed = false;
  let authPushed = false, quotaPushed = false;
  let lastAuth = null, lastQuota = null;
  const pendingChanges = [];
  const onNotification = (method, params) => {
    if (closed) return;
    if (method === "auth/status_update" || method === "_auth/status_update") {
      const auth = method === "auth/status_update" ? normalizeAuth(params) : normalizeLegacyAuth(params);
      if (!auth) return;
      authPushed = true;
      lastAuth = auth;
      emit({ type: "auth", auth });
      return;
    }
    if (method === "quota/status_update") {
      const quota = normalizeQuota(params);
      if (!quota) return;
      quotaPushed = true;
      lastQuota = quota;
      emit({ type: "quota", quota });
      return;
    }
    if (method === "_session/list/changes" && subscriptionSupported) {
      const change = normalizeChanges(params);
      if (!change || change.subscriptionId !== subscriptionId) return;
      if (!listReady) pendingChanges.push(change);
      else emit({ type: "sessions_changed", ...change });
    }
  };
  const connection = await openRemoteAcpWatch(opts, { onNotification });
  const { controller, ready } = connection;
  const features = featuresOf(controller.initialize);
  const cwd = ready.protocolCwd;
  let refresh = null;
  try {
    if (wanted.includes("status")) {
      if (!features.providers && !features.authStatus && !features.quota) {
        emit({ type: "status", supported: false, reason: "unsupported", features });
      } else {
        const requests = [];
        if (features.providers) requests.push(["providers", "providers/list", {}]);
        if (features.authStatus) requests.push(["auth", "auth/status", {}]);
        if (features.quota) requests.push(["quota", "quota/status", {}]);
        const results = await Promise.allSettled(requests.map(async ([field, method, params]) => ({ field, value: await controller.request(method, params) })));
        const out = { type: "status", supported: true, features, providers: null, auth: null, quota: null, errors: {} };
        results.forEach((result, index) => {
          const field = requests[index][0];
          if (result.status === "rejected") {
            const error = result.reason;
            out.errors[field] = error?.code || error?.message || "failed";
            return;
          }
          if (field === "providers") out.providers = result.value.value;
          else if (field === "auth") { if (!authPushed) out.auth = result.value.value; }
          else if (field === "quota") { if (!quotaPushed) out.quota = result.value.value; }
        });
        // A field already delivered by a push is left out of the snapshot, so
        // the client keeps the newer push instead of replacing it with null.
        if (authPushed) delete out.auth;
        if (quotaPushed) delete out.quota;
        if (out.auth) lastAuth = out.auth;
        if (out.quota) lastQuota = out.quota;
        emit(out);
      }
    }
    if (wanted.includes("sessions")) {
      if (!features.list || !features.listSubscribe) {
        emit({ type: "sessions", supported: false, reason: !features.list ? "list_unsupported" : "subscribe_unsupported", features });
      } else {
        try {
          const subscription = await controller.request("_session/list/subscribe", { cwd });
          subscriptionId = typeof subscription?.subscriptionId === "string" && subscription.subscriptionId ? subscription.subscriptionId : null;
          if (!subscriptionId) throw new AcpError("Adapter omitted subscriptionId", "subscribe_invalid_response");
          subscriptionSupported = true;
          const list = await controller.request("session/list", { cwd });
          emit({ type: "sessions", supported: true, sessions: normalizeSessions(list?.sessions), nextCursor: typeof list?.nextCursor === "string" ? list.nextCursor : null, features });
          listReady = true;
          for (const change of pendingChanges.splice(0)) emit({ type: "sessions_changed", ...change });
        } catch (error) {
          emit({ type: "sessions", supported: false, reason: error?.code || "subscribe_failed", error: String(error?.message || error), features });
        }
      }
    }
    // A standalone control connection has no session turns to make Claude re-read
    // its login; a low-frequency request asks the Agent to probe again. Pushes still
    // win in between, and only a changed value is sent.
    refresh = refreshMs > 0 && (features.authStatus || features.quota) ? setInterval(async () => {
      if (closed) return;
      if (features.authStatus) {
        try {
          const auth = normalizeAuth(await controller.request("auth/status", {}));
          if (auth && JSON.stringify(auth) !== JSON.stringify(lastAuth)) { lastAuth = auth; emit({ type: "auth", auth }); }
        } catch {}
      }
      if (features.quota) {
        try {
          const quota = normalizeQuota(await controller.request("quota/status", {}));
          if (quota && JSON.stringify(quota) !== JSON.stringify(lastQuota)) { lastQuota = quota; emit({ type: "quota", quota }); }
        } catch {}
      }
    }, refreshMs) : null;
    refresh?.unref?.();
    const aborted = deferred();
    const onAbort = () => aborted.resolve("aborted");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) onAbort();
    const outcome = await Promise.race([aborted.promise, controller.exited.then(() => "exited", () => "exited")]);
    opts.signal?.removeEventListener("abort", onAbort);
    closed = true;
    if (refresh) clearInterval(refresh);
    if (outcome === "exited") emit({ type: "error", code: "control_closed", error: "Agent control connection ended" });
    if (subscriptionId && outcome === "aborted") {
      try { await controller.request("_session/list/unsubscribe", { subscriptionId }); } catch {}
    }
    try { await controller.close(); } catch {}
  } catch (error) {
    closed = true;
    if (refresh) clearInterval(refresh);
    try { await controller.close(); } catch {}
    throw error;
  }
}

export { normalizeAuth, normalizeLegacyAuth, normalizeQuota, normalizeChanges, normalizeTopics };
