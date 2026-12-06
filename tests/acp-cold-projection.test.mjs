import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, createAcpRuntime } from '../lib/acp.js';

test('the reader is told how a stored Session stands, not why its owner was lost', t => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-cold-projection-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storePath = join(dir, 'sessions.json');
  const connectImpl = () => ({ async setMode() { return {}; }, async setConfig() { return {}; }, async close() {}, async dispose() {},
    ready: Promise.resolve({ sessionId: 'remote-1', protocolCwd: '/remote', initialize: { protocolVersion: 1, agentCapabilities: {} },
      sessionResponse: { sessionId: 'remote-1', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] }, configOptions: [] } }) });
  const runtime = createAcpRuntime({ storePath, connectImpl, startTimeoutMs: 1000 });
  const created = runtime.create({ id: 's1', profile: { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' }, remotePath: '/remote', dshSessionId: 'd1', agent: 'traecli', permission: 'default' });
  return created.then(session => session.close().catch(() => {})).then(() => runtime.shutdown()).then(() => {
    // Why an owner was lost stays in the record, where the Host reads it.
    const store = new AcpStore({ storePath });
    store.upsert({ ...store.get('s1'), remoteExecution: { id: 'run-1', protocol: 'dsh-acp-broker/1', epoch: 'e1', taskStatus: 'detached', busy: false, pendingTurns: 0, lastRemoteSeq: 1, persistenceError: 'disk full', outcome: 'unknown' } });
    const cold = createAcpRuntime({ storePath, connectImpl, startTimeoutMs: 1000 }); t.after(() => cold.shutdown());
    const [state] = cold.list({ dshSessionId: 'd1' });
    assert.equal(state.remoteExecution.id, 'run-1'); assert.equal(state.remoteExecution.taskStatus, 'detached'); assert.equal(state.remoteExecution.epoch, 'e1');
    assert.equal('outcome' in state.remoteExecution, false); assert.equal('persistenceError' in state.remoteExecution, false);
    assert.equal(store.get('s1').remoteExecution.outcome, 'unknown');
  });
});
