import { spawn as spawnSsh } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { buildDurableLaunchSpec } from './durable-launch.js';

const unknown = reason => ({ kind: 'unknown', reason });
const text = value => typeof value === 'string' && value.length > 0;
const seq = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_REPLAY_BYTES = 64 * 1024 * 1024;
const remoteReasons = new Map([
  ['authentication_failed', 'identity-conflict'], ['epoch_mismatch', 'identity-conflict'],
  ['remote_binding_mismatch', 'identity-conflict'], ['writer_fenced', 'identity-conflict'],
  ['remote_broker_lost', 'missing-owner'], ['remote_owner_starting', 'owner-transition'],
  ['remote_owner_alive', 'owner-transition'], ['remote_transition_in_progress', 'owner-transition'],
  ['cursor_gap', 'cursor-conflict'], ['bad_attach', 'cursor-conflict'],
]);

function classify(frame, identity, cursor, detachment) {
  const { binding: { generation } } = identity;
  if (frame.id !== identity.id || frame.epoch !== identity.epoch || frame.generation !== generation ||
      JSON.stringify(frame.binding) !== JSON.stringify(identity.binding)) return unknown('identity-conflict');
  if (frame.headSeq !== cursor) return unknown('cursor-conflict');
  if (frame.persistenceFailure || frame.outcome === 'unknown' || frame.state?.persistenceError ||
      frame.state?.outcome === 'unknown') return unknown('persistence-unknown');
  if (frame.sleeping !== undefined && typeof frame.sleeping !== 'boolean') return unknown('invalid-snapshot');
  const evidence = { id: identity.id, epoch: identity.epoch, generation, headSeq: cursor };
  if (frame.sleeping === true) {
    // A live broker also sets `sleeping` while draining. Only the standalone
    // helper reports a receipt and a definite process-exit observation.
    if (frame.terminal !== false || frame.ownerAlive !== false) return unknown('owner-transition');
    if (frame.state?.status !== 'detached') return unknown('invalid-snapshot');
    return { kind: 'sleeping', ...evidence, ...(seq(frame.sleptAt) ? { sleptAt: frame.sleptAt } : {}), ...(detachment ? { detachment } : {}) };
  }
  // This proves a durable terminal receipt, not that a PID can be reaped.
  if (frame.terminal === true && frame.state?.status === 'closed') return { kind: 'terminal', ...evidence };
  if (frame.terminal === undefined && frame.fence === null && text(frame.state?.status) &&
      !['closed', 'closing'].includes(frame.state.status)) return { kind: 'attached', ...evidence };
  return unknown('invalid-snapshot');
}

/**
 * A bounded, point-in-time observation of one persisted owner. The only
 * replay payload returned is a lone canonical detachment from a sleep receipt. The caller must
 * recheck the same locator and local cursor before publishing the evidence.
 * A short observer is still a peer to the live broker: older workers may
 * restart their idle window on attach. Do not poll at that window's cadence.
 */
export async function inspectRemoteOwner({ locator, profile, beforeSsh, env, sshPath,
  spawn = spawnSsh, signal, timeoutMs = 5000 } = {}) {
  const { protocol, id, token, epoch, binding, lastRemoteSeq } = locator || {};
  if (protocol !== 'dsh-acp-broker/1' || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(id) ||
      typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || !text(epoch) || !record(binding) ||
      !text(binding.generation) || !text(binding.agent) || !text(binding.remoteRuntimeDir) || !seq(lastRemoteSeq)) {
    return unknown('invalid-locator');
  }
  // Never send a credential to a different endpoint because a profile ID
  // was reused or edited. Use the runtime path from the persisted binding.
  if (!profile || String(profile.host || '') !== binding.host || String(profile.user || '') !== binding.user ||
      Number(profile.port || 22) !== binding.port || String(profile.proxyJump || '') !== binding.proxyJump ||
      (binding.profileId && String(profile.id || '') !== binding.profileId)) return unknown('identity-conflict');
  if (signal?.aborted) return unknown('cancelled');
  const budget = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 30000) : 5000;
  const lifetime = new AbortController();
  return new Promise(resolve => {
    let child, done = false;
    const cancel = () => finish(unknown('cancelled'));
    const timer = setTimeout(() => finish(unknown('timeout')), budget);
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      lifetime.abort();
      if (child) {
        // Only this local SSH process (and its own proxy group), never the owner.
        if (spawn === spawnSsh && process.platform !== 'win32' && child.pid && child.exitCode === null && child.signalCode === null) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        }
        child.kill('SIGKILL');
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      }
      resolve(result);
    }
    signal?.addEventListener('abort', cancel, { once: true });
    const failed = () => finish(unknown('transport-unavailable'));
    void (async () => {
      // Snapshot the binding before awaiting credentials; never accept a new
      // epoch or a different endpoint at the end of an older inspection.
      const identity = { id, token, epoch, binding: JSON.parse(JSON.stringify(binding)) };
      const authProfile = { ...profile };
      const launch = buildDurableLaunchSpec({ profile: authProfile, sshPath, identity, agent: binding.agent,
        remotePath: binding.remotePath, remoteRuntimeDir: binding.remoteRuntimeDir, workerSource: '',
        nodePath: locator.nodePath, create: false, readyWaitMs: Math.min(budget, 1000), exitWaitMs: 0 });
      if ((authProfile.authMethod || (authProfile.keyPath ? 'key' : 'kerberos')) === 'kerberos' && beforeSsh) {
        await beforeSsh(authProfile, lifetime.signal);
      }
      if (done) return;
      child = spawn(launch.command, launch.args, { env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
      child.on('error', failed);
      child.once('close', failed);
      child.stdin.on('error', failed);
      child.stdout.on('error', failed);
      child.stderr.on('error', failed);
      child.stderr.resume(); // Never log or include remote stderr/error text in the result.
      let parts = [], bytes = 0, total = 0, cursor = lastRemoteSeq;
      let detachment;
      child.stdout.on('data', chunk => {
        if (done) return;
        total += chunk.length;
        if (total > MAX_REPLAY_BYTES) return finish(unknown('replay-limit'));
        let start = 0;
        while (start < chunk.length) {
          const end = chunk.indexOf(10, start);
          const line = chunk.subarray(start, end < 0 ? chunk.length : end);
          bytes += line.length;
          if (bytes > MAX_FRAME_BYTES) return finish(unknown('replay-limit'));
          parts.push(line);
          if (end < 0) break;
          let frame;
          try { frame = JSON.parse(Buffer.concat(parts, bytes).toString('utf8')); }
          catch { return finish(unknown('invalid-snapshot')); }
          parts = []; bytes = 0; start = end + 1;
          if (frame?.v !== 1) return finish(unknown('invalid-snapshot'));
          if (frame.type === 'attached') return finish(classify(frame, identity, cursor, detachment));
          if (frame.type === 'fatal' || frame.type === 'error') {
            return finish(unknown(remoteReasons.get(frame.error?.code) || 'remote-unavailable'));
          }
          if (frame.type === 'event') {
            const event = frame.event;
            if (event?.eventVersion !== 1 || event.generation !== identity.binding.generation ||
                !seq(event.seq) || event.seq !== cursor + 1) return finish(unknown('cursor-conflict'));
            detachment = cursor === lastRemoteSeq && event.type === 'lifecycle' && event.status === 'detached' &&
                typeof event.ts === 'number' && Number.isFinite(event.ts) && event.ts > 0 ? event : undefined;
            cursor = event.seq;
          } else if (frame.type !== 'state') return finish(unknown('invalid-snapshot'));
        }
      });
      // Keep stdin open until the response: EOF tears down the helper. This
      // is the only write; no RPC, acknowledgement, query, or detach frame.
      child.stdin.write(JSON.stringify(launch.bootstrap) + '\n' + JSON.stringify({
        v: 1, type: 'attach', mode: 'observe', id, token, epoch, consumerId: randomUUID(), afterSeq: lastRemoteSeq,
      }) + '\n');
    })().catch(failed);
  });
}
