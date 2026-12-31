import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, hostRuntimeDefaults, normalizeHostRuntime, validateWorkspace, validateSessionBackendSelection } from '../lib/config.js';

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

test('a backend selection carries its Runtime host only as a valid profile id', () => {
  const selected = validateSessionBackendSelection({ type: 'claude', permission: 'acceptEdits', runtimeProfileId: 'p1' });
  assert.equal(selected.runtimeProfileId, 'p1');
  assert.equal(selected.permission, 'acceptEdits');
  for (const runtimeProfileId of [1, 'a\nb', 'x'.repeat(1025)]) assert.throws(() => validateSessionBackendSelection({ type: 'claude', permission: 'plan', runtimeProfileId }), { code: 'invalid_backend' });
});
