// Per-turn footer facts: the context usage snapshot at stop and the authoritative
// completion timestamp. Never infer either from the current session or wall clock.
import {formatPillTokens,formatPercentage,formatTokens} from './usage-model.js';

const finiteNonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const firstNumber = (...values) => values.map(finiteNonnegative).find(value => value !== null) ?? null;

export function normalizeTurnUsage(response, model = null) {
  const usage = response?.usage && typeof response.usage === 'object' ? response.usage : null;
  const quota = response?._meta?.quota && typeof response._meta.quota === 'object' ? response._meta.quota : null;
  const counter = quota?.token_count && typeof quota.token_count === 'object' ? quota.token_count : null;
  const source = usage || counter;
  if (!source) return null;
  const input = firstNumber(source.inputTokens, source.input_tokens, source.uncachedInputTokens, source.uncached_input_tokens);
  const cacheRead = firstNumber(source.cachedReadTokens, source.cached_read_input_tokens, source.cachedInputTokens, source.cached_input_tokens);
  const cacheWrite = firstNumber(source.cachedWriteTokens, source.cache_creation_input_tokens, source.cached_write_tokens);
  const output = firstNumber(source.outputTokens, source.output_tokens);
  let total = firstNumber(source.totalTokens, source.total_tokens);
  if (total === null) {
    const values = [input, cacheRead, cacheWrite, output];
    if (values.every(value => value === null)) return null;
    total = values.reduce((sum, value) => sum + (value ?? 0), 0);
  }
  const denominator = (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  const cacheHit = denominator > 0 && cacheRead !== null ? cacheRead / denominator * 100 : null;
  const modelUsage = Array.isArray(quota?.model_usage) ? quota.model_usage : [];
  const quotaModel = typeof modelUsage[0]?.model === 'string' ? modelUsage[0].model : null;
  return { total, input, cacheRead, cacheWrite, output, cacheHit, model: model || quotaModel };
}

// ACP v2's `token_usage` update reports one model call. Its inputTokens
// includes the two cache counters, where the footer's input row is uncached
// input. A missing counter stays unknown instead of being counted as zero;
// one incomplete call makes that field unknown for the whole turn.
const ACP_COUNTER_FIELDS = ['total', 'input', 'cacheRead', 'cacheWrite', 'output'];
function acpCounter(usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  return {
    total: firstNumber(u.totalTokens, u.total_tokens),
    input: firstNumber(u.inputTokens, u.input_tokens),
    cacheRead: firstNumber(u.cachedReadTokens, u.cached_read_input_tokens, u.cachedInputTokens, u.cached_input_tokens),
    cacheWrite: firstNumber(u.cachedWriteTokens, u.cache_creation_input_tokens, u.cached_write_tokens),
    output: firstNumber(u.outputTokens, u.output_tokens)
  };
}
export function normalizeAcpTokenUsage(usage, model = null) {
  const raw = acpCounter(usage);
  const total = raw.total ?? (raw.input !== null && raw.output !== null ? raw.input + raw.output : null);
  if (total === null) return null;
  const complete = raw.input !== null && raw.cacheRead !== null && raw.cacheWrite !== null;
  const input = complete ? raw.input - raw.cacheRead - raw.cacheWrite : null;
  if (input !== null && input < 0) return null;
  const denominator = (input ?? 0) + (raw.cacheRead ?? 0) + (raw.cacheWrite ?? 0);
  const cacheHit = complete && denominator > 0 ? raw.cacheRead / denominator * 100 : null;
  return { total, input, cacheRead: raw.cacheRead, cacheWrite: raw.cacheWrite, output: raw.output, cacheHit, model: typeof model === 'string' && model.trim() ? model : null };
}
export function emptyAcpTokenUsage() {
  return { calls: 0, sums: { total: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    complete: { total: true, input: true, cacheRead: true, cacheWrite: true, output: true }, model: null };
}
export function accumulateAcpTokenUsage(previous, usage, model = null) {
  const base = previous && typeof previous === 'object' ? previous : emptyAcpTokenUsage();
  const next = { ...base, calls: (base.calls || 0) + 1, sums: { ...base.sums }, complete: { ...base.complete } };
  if (typeof model === 'string' && model.trim() && !next.model) next.model = model;
  const call = normalizeAcpTokenUsage(usage, model);
  for (const field of ACP_COUNTER_FIELDS) {
    if (call && call[field] !== null) next.sums[field] += call[field];
    else next.complete[field] = false;
  }
  return next;
}
export function summarizeAcpTokenUsage(accumulator, model = null) {
  if (!accumulator || !(accumulator.calls > 0) || !accumulator.complete?.total) return null;
  const sum = field => accumulator.complete?.[field] ? finiteNonnegative(accumulator.sums?.[field]) : null;
  const total = sum('total');
  if (total === null) return null;
  const input = sum('input'), cacheRead = sum('cacheRead'), cacheWrite = sum('cacheWrite'), output = sum('output');
  const denominator = (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  const cacheHit = input !== null && cacheRead !== null && cacheWrite !== null && denominator > 0 ? cacheRead / denominator * 100 : null;
  const named = typeof model === 'string' && model.trim() ? model : (typeof accumulator.model === 'string' && accumulator.model.trim() ? accumulator.model : null);
  return { total, input, cacheRead, cacheWrite, output, cacheHit, model: named };
}

export function turnUsageText(usage) {
  if (!usage || usage.total === null) return null;
  return `${formatTokens(usage.total)} tok`;
}

// The app's dialog gives a row to a field only when it was reported (DSH 0.4.0-rc.2, dsh-client-ui-chat/src/client/chat/TurnUsagePanel.tsx):
// a field nobody reported has no row, not a dash. A zero cache write is omitted, as the native DeepSeek per-turn
// dialog shows no such row and the composer's own UsagePill drops it too.
export function turnUsageRows(usage, labels) {
  if (!usage) return [];
  const rows = [];
  if (usage.model) rows.push([labels.model, usage.model]);
  if (usage.cacheHit !== null) rows.push([labels.cacheHit, formatPercentage(usage.cacheHit)]);
  const counts = [[labels.input, usage.input], [labels.cacheRead, usage.cacheRead], [labels.cacheWrite, usage.cacheWrite], [labels.output, usage.output]];
  for (const [name, value] of counts) {
    if (value !== null && !(name === labels.cacheWrite && value === 0)) rows.push([name, `${formatTokens(value)} tok`]);
  }
  return rows;
}

export function formatTurnTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function turnMessageMeta(turn = {}) {
  const tokens = turn?.tokens && typeof turn.tokens === 'object' ? turn.tokens : null;
  const total = finiteNonnegative(tokens?.total);
  const endedAt = finiteNonnegative(turn?.endedAt);
  return {
    usage: total === null ? null : tokens,
    tokens: total === null ? null : formatPillTokens(total),
    endedAt,
    time: formatTurnTime(endedAt),
    dateTime: endedAt === null ? null : new Date(endedAt).toISOString(),
  };
}
