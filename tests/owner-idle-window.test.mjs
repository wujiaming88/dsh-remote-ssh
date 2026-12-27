import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerIdleWindow } from '../lib/owner-idle-window.js';

test('the whole quiet window must be unbroken, including work between checks', () => {
  let clock = 0;
  const w = createOwnerIdleWindow({ idleMs: 100, now: () => clock });
  assert.equal(w.ready(true), false);
  clock = 99; assert.equal(w.ready(true), false);
  w.reset(); // A connection opened and closed between checks.
  clock = 1000; assert.equal(w.ready(true), false);
  clock = 1100; assert.equal(w.ready(false), false);
  clock = 1200; assert.equal(w.ready(true), false);
  clock = 1300; assert.equal(w.ready(true), true);
});

test('a nonpositive or invalid deadline never silently retires a process', () => {
  for (const idleMs of [null, 0, -1, 1.5, Infinity]) assert.throws(() => createOwnerIdleWindow({ idleMs }), TypeError);
  assert.equal(createOwnerIdleWindow({ idleMs: 10_000 }).ready(true), false);
});
