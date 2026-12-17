// A test file that runs itself again in the DSH's Electron must stop at once when DSH_NODE_EXECUTABLE is a plain node,
// instead of asking for a child of its own: on 2026-12-17 four such files filled the owner's machine with processes.
// The guard is checked on a small file of the same shape, written for the occasion and held to a depth of two, so that a
// guard that failed would end in this test and not on the owner's machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';

const helper = fileURLToPath(new URL('./helpers/render-child.mjs', import.meta.url));
const FIXTURE = `import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { markRenderChild, stopUnlessElectron } from ${JSON.stringify(helper)};
stopUnlessElectron('fixture.test.mjs');
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (!installed) test('the fixture asks for itself in a child', () => {
  const depth = Number(process.env.FIXTURE_DEPTH || 0);
  const env = { ...process.env, FIXTURE_DEPTH: String(depth + 1) }; markRenderChild(env);
  if (depth >= 2) return; // the end of the road, should the guard fail
  const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
`;

test('the environment of a child carries the app\x27s Node, no test-runner context, and the mark', () => {
  const env = { NODE_TEST_CONTEXT: 'child-v8', KEEP: '1' };
  assert.equal(markRenderChild(env), env);
  assert.deepEqual(env, { KEEP: '1', ELECTRON_RUN_AS_NODE: '1', DSH_TEST_CHILD: '1' });
});

test('a marked process that is not the DSH\x27s Electron stops with the reason; an unmarked one goes on', () => {
  const { DSH_TEST_CHILD } = process.env;
  delete process.env.DSH_TEST_CHILD;
  assert.doesNotThrow(() => stopUnlessElectron('a.test.mjs'), 'a file run on its own is not a child and is not stopped');
  process.env.DSH_TEST_CHILD = '1';
  assert.throws(() => stopUnlessElectron('a.test.mjs'), /a\.test\.mjs was asked for as the child of a test, but DSH_NODE_EXECUTABLE did not name the DSH\x27s Electron.*run in circles/);
  if (DSH_TEST_CHILD === undefined) delete process.env.DSH_TEST_CHILD; else process.env.DSH_TEST_CHILD = DSH_TEST_CHILD;
});

test('a file of that shape, asked for under a plain node, fails at once: the child stops at the guard, and nothing is asked further', t => {
  const dir = mkdtempSync('/tmp/self-spawn-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'fixture.test.mjs'), FIXTURE);
  const env = { ...process.env, DSH_NODE_EXECUTABLE: process.execPath, FIXTURE_DEPTH: '0' }; delete env.NODE_TEST_CONTEXT; delete env.DSH_TEST_CHILD;
  // Without the guard every level would pass, the second would ask for nothing, and the file would succeed: a failure with
  // the guard's words is the child having stopped at the first level.
  const result = spawnSync(process.execPath, ['--test', join(dir, 'fixture.test.mjs')], { env, encoding: 'utf8', timeout: 120000 });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  // The runner reports a file's failure, with what the file printed, on its own output.
  assert.match(result.stdout, /DSH_NODE_EXECUTABLE did not name the DSH\x27s Electron/);
  assert.equal((result.stdout.match(/DSH_NODE_EXECUTABLE did not name the DSH\x27s Electron/g) || []).length, 2, 'said once by the child, once more in its parent\x27s report');
});
