// One Host request only. Nothing from a Session, SSH stderr or a thrown error belongs in these logs.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const phases = new Set(['received', 'record-ready', 'closed', 'reuse-live', 'side-session', 'permit-wait', 'permit-acquired',
  'wake-offer', 'wake-commit', 'wake-helper-enter', 'wake-worker-spawned', 'wake-helper-ready', 'wake-worker-setup', 'wake-agent-start',
  'resume-start', 'ssh-spawn', 'launcher', 'attached', 'resume-returned', 'completed', 'failed']);

export function createResumeHandler(ensureRunning, logger, writeLine) {
  return async args => {
    const wakeTraceId = args?.wakeTraceId;
    if (typeof wakeTraceId !== 'string' || wakeTraceId.length !== 36 || !uuid.test(wakeTraceId)) return { ok: true, session: (await ensureRunning(args)).state };
    const start = performance.now();
    let previous = start, finished = false;
    const observe = (phase, remoteMs) => {
      if (finished || !phases.has(phase)) return;
      const now = performance.now();
      const line = '[remote-wake] ' + JSON.stringify({ wakeTraceId, side: 'host', phase, at: new Date().toISOString(),
        elapsedMs: Math.round(now - start), deltaMs: Math.round(now - previous),
        ...((phase === 'wake-worker-setup' || phase === 'wake-agent-start') && Number.isSafeInteger(remoteMs) && remoteMs >= 0 && remoteMs <= 600000 ? { remoteMs } : {}) });
      previous = now;
      try { logger?.info?.(line); } catch {}
      try { writeLine(line); } catch {}
    };
    observe('received');
    try {
      const { state } = await ensureRunning(args, { observe });
      observe('completed');
      return { ok: true, session: state };
    } catch (error) {
      observe('failed');
      throw error;
    } finally { finished = true; }
  };
}
