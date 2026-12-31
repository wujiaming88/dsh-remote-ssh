import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, hostRuntimeDefaults, normalizeHostRuntime, normalizeHostRuntimeDefaults, validateWorkspace, validateSessionBackendSelection } from '../lib/config.js';

test('Host Runtime settings default to a keep-awake Host with automatic continuation off', () => {
  assert.deepEqual(hostRuntimeDefaults(), { defaultProfileId: '', autoContinue: false, keepAwake: true });
  assert.deepEqual(normalizeHostRuntime(undefined), hostRuntimeDefaults());
  assert.deepEqual(normalizeHostRuntime(null), hostRuntimeDefaults());
  assert.deepEqual(normalizeHostRuntime({ defaultProfileId: 'p1', autoContinue: true, keepAwake: false }), { defaultProfileId: 'p1', autoContinue: true, keepAwake: false });
  const fresh = hostRuntimeDefaults(); fresh.defaultProfileId = 'changed'; assert.equal(hostRuntimeDefaults().defaultProfileId, '');
});

test('Host Runtime settings refuse unknown keys, wrong types and unsafe profile ids', () => {
  for (const bad of ['x', [], 0, true, { unknown: true }, { autoContinue: 'yes' }, { keepAwake: 1 }, { defaultProfileId: 1 }, { defaultProfileId: 'a\nb' }, { defaultProfileId: 'a\0b' }, { defaultProfileId: 'x'.repeat(1025) }]) {
    assert.throws(() => normalizeHostRuntime(bad), { code: 'invalid_host_runtime' }, JSON.stringify(bad));
  }
});

test('Config fills the Host Runtime group and keeps a partial saved value', () => {
  assert.deepEqual(Config({}).hostRuntime.get(), hostRuntimeDefaults());
  assert.deepEqual(Config({ hostRuntime: { autoContinue: true } }).hostRuntime.get(), { defaultProfileId: '', autoContinue: true, keepAwake: true });
  assert.deepEqual(Config({ hostRuntime: { defaultProfileId: 'p1', keepAwake: false } }).hostRuntime.get(), { defaultProfileId: 'p1', autoContinue: false, keepAwake: false });
});

test('a Host Runtime workspace keeps its local identity without a profile, while a remote workspace still needs one', () => {
  const local = '/tmp/local-project';
  assert.deepEqual(validateWorkspace({ id: 'w1', mode: 'host-runtime', profileId: '', title: 'local', mirrorPath: local, remotePath: local, shellWorkspaceId: 'native-1' }),
    { id: 'w1', mode: 'host-runtime', profileId: '', title: 'local', mirrorPath: local, shellWorkspaceId: 'native-1', remotePath: local });
  assert.throws(() => validateWorkspace({ id: 'w3', mode: 'host-runtime', profileId: '', title: 'local', mirrorPath: local, remotePath: 'relative' }), { code: 'invalid_workspace' });
  assert.throws(() => validateWorkspace({ id: 'w4', profileId: '', title: 'remote', mirrorPath: local, remotePath: '/remote' }), { code: 'invalid_workspace' });
  assert.deepEqual(validateWorkspace({ id: 'w5', profileId: 'p1', title: 'remote', mirrorPath: local, remotePath: '/remote', shellWorkspaceId: 'n' }),
    { id: 'w5', profileId: 'p1', title: 'remote', mirrorPath: local, shellWorkspaceId: 'n', remotePath: '/remote' });
});

test('Host Runtime workspace defaults accept only the supported Agent, permission and Runtime host', () => {
  const local = '/tmp/local-project';
  assert.equal(normalizeHostRuntimeDefaults(undefined), undefined);
  assert.equal(normalizeHostRuntimeDefaults({}), undefined);
  assert.deepEqual(normalizeHostRuntimeDefaults({ agent: 'claude', permission: 'acceptEdits', profileId: 'p1' }), { agent: 'claude', permission: 'acceptEdits', profileId: 'p1' });
  assert.deepEqual(normalizeHostRuntimeDefaults({ agent: 'codex', permission: 'plan', profileId: '' }), { agent: 'codex', permission: 'plan', profileId: '' });
  for (const bad of [null, [], 'x', { unknown: true }, { agent: 'pi' }, { agent: 1 }, { permission: 'bypass' }, { permission: 'default' }, { profileId: 1 }]) {
    assert.throws(() => normalizeHostRuntimeDefaults(bad), { code: 'invalid_workspace' }, JSON.stringify(bad));
  }
  assert.deepEqual(validateWorkspace({ id: 'w6', mode: 'host-runtime', profileId: '', title: 'local', mirrorPath: local, remotePath: local, shellWorkspaceId: 'native-2', defaults: { agent: 'codex', permission: 'plan', profileId: 'p1' } }),
    { id: 'w6', mode: 'host-runtime', profileId: '', title: 'local', mirrorPath: local, shellWorkspaceId: 'native-2', remotePath: local, defaults: { agent: 'codex', permission: 'plan', profileId: 'p1' } });
  assert.throws(() => validateWorkspace({ id: 'w7', mode: 'host-runtime', profileId: '', title: 'local', mirrorPath: local, remotePath: local, defaults: { permission: 'bypass' } }), { code: 'invalid_workspace' });
});

test('a backend selection carries its Runtime host only as a valid profile id', () => {
  const selected = validateSessionBackendSelection({ type: 'claude', permission: 'acceptEdits', runtimeProfileId: 'p1' });
  assert.equal(selected.runtimeProfileId, 'p1');
  assert.equal(selected.permission, 'acceptEdits');
  for (const runtimeProfileId of [1, 'a\nb', 'x'.repeat(1025)]) assert.throws(() => validateSessionBackendSelection({ type: 'claude', permission: 'plan', runtimeProfileId }), { code: 'invalid_backend' });
});
