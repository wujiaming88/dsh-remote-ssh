import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, createConfiguration, normalizeOwnerSleep, ownerSleepDefaults, OWNER_SLEEP_KEYS, remoteSubagentDefaults } from '../lib/config.js';

const GIB = 1024 ** 3;

test('owner sleep settings default to keeping resident; automatic sleeping is opt-in', () => {
  assert.deepEqual(ownerSleepDefaults(), { enabled: false, autoAgents: ['claude', 'codex', 'pi', 'traecli', 'hermes'], minPromptedTurns: 1, idleMs: 1_800_000,
    detachedIdleMs: 0,
    residentOwnersPerHost: 0, residentOwnersGlobal: 0, memoryHighWaterBytes: 4 * GIB, hardQuota: false, sweepIntervalMs: 60_000, hibernateSpacingMs: 5000,
    wakeConcurrencyPerHost: 2, wakeConcurrencyGlobal: 2, wakeRetryJitter: 0.25, verifyPerSweepPerHost: 2 });
  assert.deepEqual(Object.keys(ownerSleepDefaults()), [...OWNER_SLEEP_KEYS]);
  assert.deepEqual(normalizeOwnerSleep(undefined), ownerSleepDefaults());
  assert.deepEqual(normalizeOwnerSleep(null), ownerSleepDefaults());
  const value = ownerSleepDefaults();
  value.autoAgents.push('other');
  assert.deepEqual(ownerSleepDefaults().autoAgents, ['claude', 'codex', 'pi', 'traecli', 'hermes'], 'the default allow-list is a fresh array every time');
  assert.deepEqual(normalizeOwnerSleep({ enabled: true, autoAgents: ['pi'], minPromptedTurns: 0, idleMs: 5, residentOwnersPerHost: 0, residentOwnersGlobal: 1, memoryHighWaterBytes: 0,
    hardQuota: true, sweepIntervalMs: 0, hibernateSpacingMs: 1, wakeConcurrencyPerHost: 3, wakeConcurrencyGlobal: 0, wakeRetryJitter: 0, verifyPerSweepPerHost: 0 }),
    { enabled: true, autoAgents: ['pi'], minPromptedTurns: 0, idleMs: 5, residentOwnersPerHost: 0, residentOwnersGlobal: 1, memoryHighWaterBytes: 0,
      detachedIdleMs: 0,
      hardQuota: true, sweepIntervalMs: 0, hibernateSpacingMs: 1, wakeConcurrencyPerHost: 3, wakeConcurrencyGlobal: 0, wakeRetryJitter: 0, verifyPerSweepPerHost: 0 });
  assert.deepEqual(normalizeOwnerSleep({ autoAgents: ['claude', 'codex', 'pi', 'traecli', 'hermes', 'another-agent'] }).autoAgents.length, 6, 'an Agent not built into the plugin is kept on the list; it simply never matches');
  const listed = normalizeOwnerSleep({ autoAgents: ['pi'] });
  assert.deepEqual(normalizeOwnerSleep({ autoAgents: ['pi'] }), listed);
  assert.notEqual(listed.autoAgents, normalizeOwnerSleep({ autoAgents: ['pi'] }).autoAgents);
});

test('owner sleep settings refuse unknown keys, wrong types, duplicates and negative numbers', () => {
  assert.equal(normalizeOwnerSleep({ detachedIdleMs: 60_000 }).detachedIdleMs, 60_000);
  for (const detachedIdleMs of [59_999, 86_400_001]) assert.throws(() => normalizeOwnerSleep({ detachedIdleMs }), { code: 'invalid_owner_sleep' });
  for (const bad of ['x', [], 0, true,
    { unknown: true }, { enabled: 'yes' }, { hardQuota: 1 }, { autoAgents: 'claude' }, { autoAgents: [1] }, { autoAgents: [''] }, { autoAgents: ['a b'] }, { autoAgents: ['a\nb'] },
    { autoAgents: ['claude', 'claude'] }, { autoAgents: new Array(33).fill('a').map((name, index) => 'a' + index) }, { autoAgents: ['x'.repeat(65)] },
    { minPromptedTurns: -1 }, { minPromptedTurns: 1.5 }, { idleMs: '1000' }, { residentOwnersPerHost: NaN }, { residentOwnersGlobal: Infinity }, { memoryHighWaterBytes: -1 },
    { sweepIntervalMs: -5 }, { hibernateSpacingMs: 0.5 }, { wakeConcurrencyPerHost: '1' }, { wakeConcurrencyGlobal: -1 },
    { wakeRetryJitter: -0.01 }, { wakeRetryJitter: 1.01 }, { wakeRetryJitter: '0.5' }, { wakeRetryJitter: NaN }]) {
    assert.throws(() => normalizeOwnerSleep(bad), error => error.code === 'invalid_owner_sleep', JSON.stringify(bad));
  }
  assert.equal(normalizeOwnerSleep({ wakeRetryJitter: 1 }).wakeRetryJitter, 1);
  assert.equal(normalizeOwnerSleep({ wakeRetryJitter: null }).wakeRetryJitter, 0.25, 'an unset field is the default, not zero');
});

test('the configuration schema fills ownerSleep and connectionReuse with their defaults and keeps partial values', () => {
  const value = Config({});
  assert.deepEqual(value.ownerSleep.get(), ownerSleepDefaults());
  assert.equal(value.connectionReuse.get(), true);
  assert.deepEqual(Config({ ownerSleep: { enabled: true } }).ownerSleep.get(), { ...ownerSleepDefaults(), enabled: true });
  assert.deepEqual(Config({ ownerSleep: { autoAgents: ['pi'], hardQuota: true, wakeConcurrencyGlobal: 4 } }).ownerSleep.get(), { ...ownerSleepDefaults(), autoAgents: ['pi'], hardQuota: true, wakeConcurrencyGlobal: 4 });
  assert.equal(Config({ connectionReuse: false }).connectionReuse.get(), false);
  assert.deepEqual(Config({}).remoteSubagents.get(), remoteSubagentDefaults(), 'the remote subagent defaults are unchanged');
  assert.equal(Config({}).remoteSubagents.get().maxConcurrent, 4); assert.equal(Config({}).remoteSubagents.get().maxConcurrentPerHost, 2);
});

test('an older configuration without the fields gets the defaults; a change is validated before it is saved', async () => {
  const raw = { schemaVersion: 3, profiles: [], workspacesV3: [], preventHostSleep: true, kerberosAutoRefresh: false };
  const config = { schemaVersion: { get: () => raw.schemaVersion }, profiles: { get: () => raw.profiles }, workspacesV3: { get: () => raw.workspacesV3 }, preventHostSleep: { get: () => raw.preventHostSleep }, kerberosAutoRefresh: { get: () => raw.kerberosAutoRefresh },
    ownerSleep: { get: () => raw.ownerSleep }, connectionReuse: { get: () => raw.connectionReuse } };
  let edits = 0;
  const ctx = { fiber: { entry: { id: 'entry' } }, configEditor: { edit: async (_entry, change) => { edits++; Object.assign(raw, change(raw)); } } };
  const configuration = createConfiguration(ctx, config);
  const before = configuration.snapshot();
  assert.deepEqual(before.ownerSleep, ownerSleepDefaults(), 'an older configuration without the field gets the defaults');
  assert.equal(before.connectionReuse, true);
  assert.equal(raw.ownerSleep, undefined, 'nothing is written until something is saved');
  const told = [];
  const untell = configuration.subscribe(saved => told.push(saved.ownerSleep.hardQuota));
  const saved = await configuration.update(snapshot => ({ ...snapshot, connectionReuse: false, ownerSleep: { ...snapshot.ownerSleep, hardQuota: true, autoAgents: ['codex'] } }));
  assert.deepEqual(told, [true], 'whoever derives from the configuration is told of the saved owner sleep settings');
  assert.equal(saved.connectionReuse, false);
  assert.deepEqual(saved.ownerSleep, { ...ownerSleepDefaults(), hardQuota: true, autoAgents: ['codex'] });
  assert.deepEqual(raw.ownerSleep, saved.ownerSleep); assert.equal(raw.connectionReuse, false); assert.equal(edits, 1);
  assert.deepEqual(configuration.snapshot().ownerSleep, saved.ownerSleep, 'what was saved is read back as it was saved');
  assert.equal(configuration.snapshot().connectionReuse, false);
  untell(); untell();
  await configuration.update(snapshot => ({ ...snapshot, connectionReuse: true }));
  assert.deepEqual(told, [true], 'and is told no more once it unsubscribes');
  assert.equal(configuration.snapshot().connectionReuse, true);
  await assert.rejects(configuration.update(snapshot => ({ ...snapshot, ownerSleep: { ...snapshot.ownerSleep, idleMs: -1 } })), { code: 'invalid_owner_sleep' });
  assert.equal(edits, 2, 'an invalid change is refused before anything is written');
  await assert.rejects(configuration.update(snapshot => ({ ...snapshot, ownerSleep: { ...snapshot.ownerSleep, extra: 1 } })), { code: 'invalid_owner_sleep' });
  // A field that is not a volatile reference, as in an older Host, still yields the default.
  const bare = createConfiguration(ctx, { schemaVersion: config.schemaVersion, profiles: config.profiles, workspacesV3: config.workspacesV3 });
  assert.equal(bare.snapshot().connectionReuse, true); assert.deepEqual(bare.snapshot().ownerSleep, ownerSleepDefaults());
});

test('the launch policy reads only live owner settings, without cloning workspaces or profiles', () => {
  let schemaVersion = 3, policy;
  const unused = () => assert.fail('owner startup does not need the full configuration snapshot');
  const configuration = createConfiguration({}, { schemaVersion: { get: () => schemaVersion }, profiles: { get: unused },
    workspacesV3: { get: unused }, remoteSubagents: { get: unused }, ownerSleep: { get: () => policy } });
  assert.deepEqual(configuration.ownerSleep(), ownerSleepDefaults());
  policy = { enabled: true, autoAgents: ['codex'], detachedIdleMs: 60_000 };
  configuration.ownerSleep().autoAgents.push('other');
  assert.deepEqual(configuration.ownerSleep().autoAgents, ['codex']);
  assert.equal(configuration.ownerSleep().detachedIdleMs, 60_000);
  schemaVersion = 99;
  assert.throws(() => configuration.ownerSleep(), { code: 'configuration_schema_unsupported' });
});
