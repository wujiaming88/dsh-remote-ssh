import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, createAcpRuntime } from '../lib/acp.js';

const unused = () => { throw new Error('not used'); };
const runtimeIn = (t, dir) => { const runtime = createAcpRuntime({ storePath: join(dir, 'sessions.json'), connectImpl: unused }); t.after(() => runtime.shutdown()); return runtime; };

// The Host is tested against a stand-in runtime. This is the check that the
// real runtime offers every method the Host calls on it: a rebuild was refused
// with `runtime.detach is not a function` because the stand-in had a method the
// real one did not.
test('every method the Host calls on the runtime is one the real runtime has', t => {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-contract-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const host = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
  const runtime = runtimeIn(t, dir);
  // `runtime.name(...)` and the guarded `runtime.name?.(...)`, as the Host writes them.
  const called = [...host.matchAll(/\bruntime\.([A-Za-z_]+)(\?\.)?\(/g)].map(match => match[1]);
  assert.equal(called.includes('detach'), true, 'the scan sees the call that failed');
  const missing = [...new Set(called)].filter(name => typeof runtime[name] !== 'function');
  assert.deepEqual(missing, []);
});

test('the Host can let go of a Session for a rebuild without ending anything remote', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-detach-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  let closed = 0;
  const connectImpl = () => ({ async setMode() { return {}; }, async setConfig() { return {}; }, async close() { closed++; }, async dispose() {},
    ready: Promise.resolve({ sessionId: 'remote-1', protocolCwd: '/remote', initialize: { protocolVersion: 1, agentCapabilities: {} },
      sessionResponse: { sessionId: 'remote-1', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] }, configOptions: [] } }) });
  const storePath = join(dir, 'sessions.json');
  const runtime = createAcpRuntime({ storePath, connectImpl, startTimeoutMs: 1000 }); t.after(() => runtime.shutdown());
  await runtime.create({ id: 's1', profile: { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' }, remotePath: '/remote', dshSessionId: 'd1', agent: 'traecli', permission: 'default' });
  assert.deepEqual(await runtime.detach('s1', 'owner-recreate'), { ok: true, detached: true, closed: false, id: 's1', dshSessionId: 'd1' });
  assert.equal(runtime.get('s1'), null, 'the Host no longer holds it');
  assert.equal(closed, 0, 'nothing was asked of the remote');
  const record = new AcpStore({ storePath }).get('s1');
  assert.equal(record.detachedReason, 'owner-recreate'); assert.equal(record.closedAt, undefined, 'nothing was closed');
  assert.deepEqual(await runtime.detach('never-there', 'owner-recreate'), { ok: false, detached: false, id: 'never-there' });
});
