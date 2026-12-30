const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const label = value => typeof value === 'string' && value.trim() ? value : null;
function selectedLabel(group, value) {
  return label(group?.options?.find(option => String(option.value) === String(value))?.name) || label(value);
}

// ACP usage.used is current context, not cumulative input/output tokens.
// usage.cost is cumulative session cost, not this turn's invoice.
export function usageDetails(state) {
  const usage = state.usage || {}, config = state.config || {}, binding = state.binding || {};
  const used = nonnegative(usage.used), capacity = nonnegative(usage.size);
  const percent = used !== null && capacity !== null && capacity > 0 ? used / capacity * 100 : null;
  const amount = nonnegative(usage.cost?.amount);
  const modeId = config.modes?.currentModeId || config.mode;
  // Which model is really answering. A Claude Code adapter reports `model:
  // "default"` for every Session — a placeholder, not a name — and carries the
  // resolved model under its own nativeMeta key, where it differs per Session
  // (kimi-k3-1-pro, deepseek-v4-1-flash, glm-5-4…). The adapter's own answer
  // wins over the config label; a generic `default` is not shown as a model.
  const reportedModel = label(usage.nativeMeta?.['_claude/model']) || label(usage.model);
  const configured = label(config.models?.currentValue ?? config.model);
  const model = reportedModel && !/^default$/i.test(reportedModel) ? reportedModel
    : selectedLabel(config.models, configured) || configured;
  return {
    agent: label(binding.agentLabel) || label(binding.agent),
    model,
    reasoning: selectedLabel(config.reasoning, config.reasoning?.currentValue ?? config.reasoningEffort),
    mode: label(config.modes?.availableModes?.find(mode => mode.id === modeId)?.name) || label(modeId),
    used, capacity: capacity > 0 ? capacity : null,
    remaining: percent === null ? null : Math.max(0, capacity - used), percent,
    barPercent: percent === null ? 0 : Math.min(100, percent),
    tone: percent >= 100 ? 'error' : percent >= 90 ? 'warning' : 'normal',
    cost: amount === null ? null : { amount, currency: label(usage.cost.currency) },
    status: state.permissions?.length || state.elicitations?.length ? 'waiting'
      : state.running ? 'running' : binding.status === 'error' ? 'error' : 'ready',
    connected: state.connected === true,
    pendingTurns: nonnegative(binding.pendingTurns),
  };
}
export function formatTokens(value) {
  return nonnegative(value) === null ? '—' : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
}
export function formatCompactTokens(value) {
  if (nonnegative(value) === null) return '—';
  if (value < 1000) return formatTokens(value);
  const divisor = value >= 1e9 ? 1e9 : value >= 1e6 ? 1e6 : 1e3;
  const unit = divisor === 1e9 ? 'G' : divisor === 1e6 ? 'M' : 'K';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value / divisor) + unit;
}
// The native composer UsagePill formats through token-format.ts: whole K/M
// from 100 up, one decimal below 100, and never G. The overview's own compact
// format above is a separate presentation and stays as it was.
export function formatPillTokens(value) {
  if (nonnegative(value) === null) return '—';
  if (value < 1000) return formatTokens(value);
  const scaled = candidate => candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10);
  return value < 1e6 ? `${scaled(value / 1000)}K` : `${scaled(value / 1e6)}M`;
}
export function usageSummary(details) {
  if (details.used !== null) return { kind: 'context', value: `${formatCompactTokens(details.used)} tok` };
  return null;
}
export function formatPercentage(value) {
  return nonnegative(value) === null ? '—' : `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value)}%`;
}
// A Session's running cost is money a reader compares against a price list, so
// it reads to cents. Below one cent it is NOT rounded to "0.00": a turn that
// cost 0.0000004 is a real charge, and zero would be a false reading — there the
// digits are kept down to the first significant one.
export function formatCost(cost) {
  if (!cost || nonnegative(cost.amount) === null) return '—';
  const amount = cost.amount;
  const digits = amount === 0 || amount >= 0.01 ? 2 : Math.min(20, Math.max(2, -Math.floor(Math.log10(amount)) + 1));
  const text = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: digits }).format(amount);
  return cost.currency ? `${text} ${cost.currency}` : text;
}
// The native statistics dialog's compact duration (ui-chat StatsPills.formatDuration):
// seconds below a minute, then whole minutes and seconds, with the locale's own units.
export function formatStatDuration(ms, t) {
  const value = nonnegative(ms);
  if (value === null) return '—';
  const seconds = value / 1000;
  if (seconds < 60) return t('duration.compactSeconds', { seconds: Math.round(seconds * 10) / 10 });
  const whole = Math.round(seconds);
  return t('duration.compactMinutes', { minutes: Math.floor(whole / 60), seconds: whole % 60 });
}
// The native TPS figure (ui-chat message-chrome.formatTokensPerSecond): whole tokens from ten up, one decimal below.
export function formatTokensPerSecond(tps) {
  const value = nonnegative(tps);
  if (value === null) return '—';
  return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10);
}
// ACP's own `cost` is a cumulative figure for the whole Session. This is a
// per-turn sum over the token detail instead. codex and claude both report
// that detail in `stop.response.usage`; the values are per turn and fall again
// from one turn to the next, so summing them is the only way to answer "how
// much has this Session used in total". Each field is summed only over the
// turns that reported it, and is null when none did. What is reported follows
// the agent's own build, not its name: the same agent reported nothing in one
// Session (journal with two bare stops) and full detail in another.
export function usageRollup(state) {
  const turns = Object.values(state.turns || {});
  const fields = ['input', 'cacheRead', 'cacheWrite', 'output', 'total'];
  const sums = {};
  for (const field of fields) {
    let sum = 0, reported = 0;
    for (const turn of turns) {
      const value = nonnegative(turn?.tokens?.[field]);
      if (value !== null) { sum += value; reported += 1; }
    }
    sums[field] = reported > 0 ? sum : null;
  }
  // Cache hit is recomputed from the sums rather than averaged per turn, so a
  // 30M-token turn outweighs a 20K one as it should.
  const read = sums.cacheRead ?? 0, write = sums.cacheWrite ?? 0, uncached = sums.input ?? 0;
  const denominator = read + write + uncached;
  const cacheHit = sums.cacheRead !== null && denominator > 0 ? read / denominator * 100 : null;
  const reportedTurns = turns.filter(turn => turn?.tokens && typeof turn.tokens === 'object').length;
  const compactions = Object.keys(state.compactions || {}).length;
  return { ...sums, cacheHit, reportedTurns, compactions };
}
// The pill readings, as plain segments the view joins with the dock's
// separator glyph. A segment is omitted rather than shown as "—": the native
// pills only ever print what the projection actually has.
// Activity: observed turns and steps, with the whole-Session TPS when measured,
// exactly as the native ActivityPill reads them. No observed step means no pill.
export function activityReading(metrics, t) {
  const turns = metrics?.turns, steps = metrics?.steps;
  if (!Number.isSafeInteger(turns) || !Number.isSafeInteger(steps) || steps <= 0) return [];
  const segments = [t('stats.counts', { turns, steps })];
  if (typeof metrics.tps === 'number' && Number.isFinite(metrics.tps) && metrics.tps >= 0)
    segments.push(t('stats.tokensPerSecond', { tps: formatTokensPerSecond(metrics.tps) }));
  return segments;
}
// Usage: whole-Session tokens, plus the cache-hit share when any input was
// billed. The pill follows the data, never the agent's name: all three agents
// seen here have reported this detail (codex and Claude under camelCase
// `usage`, pi under snake_case `_meta.quota.token_count`), and a Session whose
// stops carry none gets no pill — the same way the native pill hides for a
// Session that never billed.
export function usageReading(rollup, t) {
  const segments = [];
  if (rollup.total !== null && rollup.total > 0) segments.push(t('stats.tokens', { value: formatPillTokens(rollup.total) }));
  if (rollup.cacheHit !== null) segments.push(t('stats.cacheHit', { percent: formatCacheHit(rollup.cacheHit) }));
  return segments;
}
// The native pill prints an integer share, and adds a decimal only when
// rounding would turn a real miss into a false 100%.
export function formatCacheHit(value) {
  if (nonnegative(value) === null) return '—';
  const whole = Math.round(value);
  if (whole < 100) return String(whole);
  if (value >= 100) return '100';
  return new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
}
// Session statistics are the ACP facts we can count: settled turns and session age.
// `completed` and `cancelled` are kept apart on purpose. A reader who sent six
// prompts and stopped two of them knows there were six; folding the stops into
// the total hides something they did, and dropping them makes the count look
// wrong. `interrupted` (a turn whose stop never arrived) is tracked separately
// again: nobody chose it, so it is not reported as a user cancel.
export function sessionStats(state) {
  const turns = Object.values(state.turns || {});
  const started = nonnegative(state.binding?.startedAt);
  const created = nonnegative(state.binding?.createdAt);
  const startedAt = started !== null && started > 0 ? started : created !== null && created > 0 ? created : null;
  const count = status => turns.filter(turn => turn.status === status).length;
  const localRunning = count('running');
  // Running is the owner's fact, not this reader's. The local projection can
  // only know a turn is running because a `turn_start` arrived; it cannot know
  // the turn is still running now. `state.running` is set from the owner's own
  // `busy` on every snapshot and every `stop`, so it wins whenever it exists.
  //   owner says idle            -> 0, whatever a lost stop left behind
  //   owner says busy            -> the local count, or 1 before turn_start
  //   owner has not said (void)  -> the local count alone
  const running = state.running === false ? 0
    : state.running === true ? Math.max(localRunning, 1)
    : localRunning;
  return {
    completed: count('completed'),
    cancelled: count('cancelled'),
    interrupted: count('interrupted'),
    running,
    startedAt,
  };
}
export function formatElapsed(ms) {
  if (nonnegative(ms) === null) return '—';
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  return `${minutes}m ${total % 60}s`;
}
