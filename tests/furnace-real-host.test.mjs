// The overview page's one command, on a real host: lib/furnace.js through the plugin's real ssh executor, scheduler
// and multiplexer, so that the page's promises are kept by the connections themselves and not only by a stand-in.
// Opt in by naming the host:
//   DSH_REAL_HOST='{"id":"devbox","host":"10.0.0.1","user":"me","authMethod":"kerberos","remoteRoot":"~"}' \
//   DSH_REAL_HOST_LOCK=host node --test tests/furnace-real-host.test.mjs
// Nothing here starts an Agent. Every ssh process the plugin starts is counted: a host with a Session running is sent
// nothing at all; an idle one is read once a minute at most, over a connection that already stands; and no connection
// is ever made for the page. One directory of this machine is used, for the connection's socket, and removed at the end.
import nodeTest from 'node:test';
import { realHostTest } from './helpers/real-host-lock.mjs';

// This test uses no Agent, so it shares the host's lock with whatever else runs there.
const test = realHostTest(nodeTest);
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { connectionKey, createSshExecutor } from '../lib/ssh.js';
import { createScheduler } from '../lib/scheduler.js';
import { createSshMux } from '../lib/ssh-mux.js';
import { createHostMetrics } from '../lib/host-metrics.js';
import { createFurnace } from '../lib/furnace.js';

const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;

if (!target) {
  test('the overview on a real host: skipped — name the host with DSH_REAL_HOST to run it', { skip: true }, () => {});
} else {
  test('the overview sends nothing to a host with a Session running, reads an idle one once over a standing connection, and never makes a connection', async t => {
    // Under /tmp and by its real name: the socket's path must be short enough for the host's limit, and canonical.
    const dir = realpathSync(mkdtempSync('/tmp/fx-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // Every ssh process the plugin starts, as its command line.
    const started = [];
    const scheduler = createScheduler();
    const mux = createSshMux({ socketDir: dir, scheduler, beforeSsh: async () => {}, limits: { fallbackDir: null } });
    const ssh = createSshExecutor({ scheduler, mux, spawnFn(executable, args, options) { started.push(args.join(' ')); return spawn(executable, args, options); } });
    t.after(() => mux.shutdown());
    const hostMetrics = createHostMetrics({ ssh, profiles: () => [target] });
    let sessions = [];
    const activity = { peek: () => ({ events: [], complete: true }), ensure: () => Promise.resolve(), prewarm: () => { const stop = () => {}; stop.done = Promise.resolve(); return stop; } };
    const furnace = createFurnace({ profiles: () => [target], sessions: () => sessions, activity, hostMetrics,
      breakerOf: () => scheduler.state(connectionKey(target)), standingOf: () => mux.metrics().hosts[connectionKey(target)]?.live === true });
    const key = connectionKey(target);
    const read = () => furnace.resources({ profileId: target.id });

    // Nothing stands for the host and it is idle: the page is told so, and no connection is made for it.
    let before = started.length;
    assert.equal((await read()).reason, 'no_standing_connection');
    assert.equal(started.length, before, 'no connection was made for the page');

    // A Session's own command — any command of the plugin's, here `true` — leaves the plugin's connection standing.
    assert.equal((await ssh.run(target, 'true')).ok, true);
    // The master is made beside the command and stands once the host has answered it.
    for (let i = 0; i < 100 && mux.metrics().hosts[key]?.live !== true; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(mux.metrics().hosts[key]?.live, true, 'the connection stands');
    const controlPath = mux.metrics().hosts[key].path;

    // A Session is running on the host: the page sends nothing, not even over the connection that stands.
    sessions = [{ id: 'acp_0123456789abcdef0123456789abcdef', profileId: target.id, status: 'prompting' }];
    before = started.length;
    assert.deepEqual(await read(), { reason: 'busy', metrics: null });
    assert.equal(started.length, before, 'a host with a Session running is sent nothing at all');

    // The host is idle: one reading, carried by the standing connection, and no more of it for a minute.
    sessions = [];
    before = started.length;
    const first = await read();
    assert.equal(first.reason, 'read');
    assert.equal(typeof first.metrics?.cpu?.percent, 'number', 'the processor was read');
    assert.equal(started.length, before + 1, 'one command');
    assert.ok(started.at(-1).includes(controlPath), 'carried by the connection that already stands');
    assert.equal(started.at(-1).includes('ControlPersist'), false, 'and it is not a master of its own');
    assert.equal((await read()).metrics, first.metrics, 'asked again at once, the same reading stands');
    assert.equal(started.length, before + 1, 'and nothing more was sent');

    // The standing connection goes, as it does when a Session ends: nothing is made for the page.
    mux.invalidate(key);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(mux.metrics().hosts[key]?.live, false, 'the connection is gone');
    before = started.length;
    const after = await read();
    assert.equal(after.reason, 'no_standing_connection');
    assert.equal(started.length, before, 'and the page made none');
    assert.ok(!started.some(line => line.includes('-M ') && !line.includes('-O')), 'no master was ever asked to stand for the page');
    // Asked for by hand, the same host is read though no connection stands: the connection is the person's own, as for any command
    // of the plugin's — seen in the owner's window on 2026-12-17, where the card had no figures to show for a while after it was asked.
    before = started.length;
    const byHand = await furnace.resources({ profileId: target.id, refresh: true });
    assert.equal(byHand.reason, 'read');
    assert.equal(typeof byHand.metrics?.cpu?.percent, 'number', 'the processor was read for the person who asked');
    assert.ok(started.length > before, 'a command was sent for them');
  });
}
