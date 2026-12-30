// The whole Session's observed steps, model/tool time, TTFT and TPS, asked for by the composer's statistics pill.
import React from 'react';
import { api } from './shared.js';
import { pendingRetryDelay } from './furnace-model.js';
import { turnSignature } from './session-ledger-model.js';

// The Host answers a reading only when the step ledger has caught up with the last stop; until then the caller retries.
export function readSessionMetrics(result) {
  if (!result?.ok || result.state !== 'ready') return null;
  const source = result.metrics;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const duration = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const turns = count(source?.turns), steps = count(source?.steps);
  const llmMs = duration(source?.llmMs), toolMs = duration(source?.toolMs);
  if (turns === null || steps === null || llmMs === null || toolMs === null) return null;
  const ttft = source?.ttft && Number.isInteger(source.ttft.count) && source.ttft.count > 0 && Number.isFinite(source.ttft.averageMs) && source.ttft.averageMs >= 0
    ? { count: source.ttft.count, averageMs: source.ttft.averageMs } : null;
  const tps = typeof source?.tps === 'number' && Number.isFinite(source.tps) && source.tps >= 0 ? source.tps : null;
  return { turns, steps, llmMs, toolMs, ttft, tps };
}

export function useSessionMetrics(state, dshSessionId) {
  const bindingId = state?.binding?.id, signature = turnSignature(state?.turns);
  const [reading, setReading] = React.useState(null);
  React.useEffect(() => {
    if (!bindingId || !dshSessionId) { setReading(null); return; }
    let cancelled = false, timer = null, attempt = 0;
    const ask = () => {
      api('acpSessionMetrics', { id: bindingId, dshSessionId }).then(result => {
        if (cancelled) return;
        if (result?.ok && result.state === 'pending') {
          setReading(null);
          timer = setTimeout(ask, pendingRetryDelay(attempt++));
          return;
        }
        const metrics = readSessionMetrics(result);
        setReading(metrics === null ? null : { bindingId, signature, metrics });
      });
    };
    ask();
    return () => { cancelled = true; if (timer !== null) clearTimeout(timer); };
  }, [bindingId, dshSessionId, signature]);
  // A reading is shown only for the same binding and the same turn boundary state it was measured for.
  return reading?.bindingId === bindingId && reading?.signature === signature ? reading.metrics : null;
}
