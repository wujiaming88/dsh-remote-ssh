// The overview page's one command, on a real host: lib/furnace.js through the plugin's real ssh executor, scheduler
// and multiplexer, so that the page's promises are kept by the connections themselves and not only by a stand-in.
// Opt in by naming the host:
//   DSH_REAL_HOST='{"id":"devbox","name":"devbox","host":"10.0.0.1","user":"me","authMethod":"kerberos","remoteRoot":"~"}' \
//   DSH_REAL_HOST_LOCK=host node --test tests/furnace-real-host.test.mjs
// Nothing here starts an Agent. Every ssh process the plugin starts is counted: a host with a Session running is sent
// nothing at all; an idle one is read once a minute at most, over the plugin's own connection — made for the reading
// when none stands, as a host one can connect to is online. One directory of this machine is used, for the connection's
// socket, and removed at the end.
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
  test('the overview sends nothing to a host with a Session running, reads an idle one at most once a minute on the plugin\x27s usual terms, and knows a host online once it has answered', async t => {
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

    // Nothing stands for the host and it is idle: the page reads it all the same — a host one can connect to is
    // online, as the owner has it — on the plugin's own terms, behind everything else: one command, and the plugin's
    // connection made to carry it.
    let before = started.length;
    const first = await read();
    assert.equal(first.reason, 'read');
    assert.equal(typeof first.metrics?.cpu?.percent, 'number', 'the processor was read');
    assert.equal(started.length, before + 1, 'one command');
    assert.equal((await furnace.snapshot({ range: '7d' })).hosts[0].state, 'online', 'and the host is online from its answer');
    // The master is made beside the command and stands once the host has answered it.
    for (let i = 0; i < 100 && mux.metrics().hosts[key]?.live !== true; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(mux.metrics().hosts[key]?.live, true, 'the connection stands');
    const controlPath = mux.metrics().hosts[key].path;

    // A Session is running on the host: the page sends nothing, not even over the connection that stands.
    sessions = [{ id: 'acp_0123456789abcdef0123456789abcdef', profileId: target.id, status: 'prompting', busy: true }];
    before = started.length;
    assert.deepEqual(await read(), { reason: 'busy', metrics: first.metrics }, 'nothing is asked; the reading of the last minutes is shown');
    assert.equal(started.length, before, 'a host with a Session running is sent nothing at all');

    // The host is idle: asked again at once, the same reading stands and nothing more is sent for a minute.
    sessions = [];
    before = started.length;
    assert.equal((await read()).metrics, first.metrics, 'the same reading stands');
    assert.equal(started.length, before, 'and nothing more was sent');
    // Asked for by hand, it is read anew, carried by the connection that already stands.
    const again = await furnace.resources({ profileId: target.id, refresh: true });
    assert.equal(again.reason, 'read');
    assert.equal(started.length, before + 1, 'one command');
    assert.ok(started.at(-1).includes(controlPath), 'carried by the connection that already stands');
    assert.equal(started.at(-1).includes('ControlPersist'), false, 'and it is not a master of its own');
  });
}