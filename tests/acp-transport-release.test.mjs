import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { connectAcp } from "../lib/acp-transport.js";

const turn = () => new Promise(resolve => setImmediate(resolve));
const marker = "[dsh-acp-runtime] " + JSON.stringify({ type: "ready", cwd: "/work" }) + String.fromCharCode(10);
const mockPid = 1234567;
const posix = { skip: process.platform === "win32" };
async function fixture(t, { managedAdapter = true, pid = mockPid, group = {}, real = false } = {}) {
  const calls = [], requests = [];
  const sdk = {
    client() {
      return {
        onRequest() { return this; }, onNotification() { return this; },
        connectWith(_, run) {
          return run({ request(method) { requests.push(method); return method === "session/new" ? { sessionId: "session" } : {}; } });
        }
      };
    },
    ndJsonStream() {}
  };
  let adapter;
  if (!real) {
    adapter = Object.assign(new EventEmitter(), {
      pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      kill(signal) { calls.push(["child", signal]); }
    });
    const original = process.kill.bind(process);
    t.mock.method(process, "kill", (pgid, signal) => {
      if (pgid !== -mockPid) return original(pgid, signal);
      if (signal) calls.push(["group", signal]);
      if (group.error || group.gone) throw Object.assign(new Error("mock signal result"), { code: group.error || "ESRCH" });
      group.onSignal?.(signal, adapter);
      return true;
    });
  }
  const controller = await connectAcp({
    managedAdapter, sdk,
    launchSpec: { command: process.execPath, args: ["-e", "process.stderr.write(" + JSON.stringify(marker) + "); setInterval(() => {}, 1000)"] },
    spawn: real ? spawn : () => adapter
  });
  if (!real) adapter.stderr.write(marker);
  else t.after(() => { if (controller.adapter.exitCode === null && controller.adapter.signalCode === null) controller.adapter.kill("SIGKILL"); });
  await controller.ready;
  return { controller, adapter: controller.adapter, calls, requests };
}

function observation(promise) {
  let completed = false;
  promise.then(() => { completed = true; }, () => {});
  return () => completed;
}

test("ordinary SSH disposal stays best effort, never a remote adapter exit receipt", async t => {
  const { controller, calls, requests } = await fixture(t, { managedAdapter: false, pid: 0 });
  await controller.dispose();
  assert.deepEqual(calls, [["child", "SIGTERM"]]);
  assert.deepEqual(requests, ["initialize", "session/new"]);
  await assert.rejects(controller.waitForManagedAdapterExit(), { code: "adapter_release_unavailable" });
});

test("verified managed disposal waits for group absence after leader exit and stdio close", posix, async t => {
  const group = {};
  const { controller, adapter, calls, requests } = await fixture(t, { group });
  await assert.rejects(controller.waitForManagedAdapterExit(), { code: "adapter_release_unavailable" });
  const dispose = controller.dispose();
  const release = controller.waitForManagedAdapterExit();
  const released = observation(release);
  await dispose;
  assert.deepEqual(requests, ["initialize", "session/new"]);
  assert.deepEqual(calls, [["group", "SIGTERM"]]);
  adapter.emit("exit", 0, null); adapter.emit("close", 0, null);
  await turn();
  assert.equal(released(), false, "leader and stdio events alone cannot prove all group members exited");
  group.gone = true;
  await Promise.all([release, controller.waitForManagedAdapterExit()]);
  assert.deepEqual(calls, [["group", "SIGTERM"]]);
});

test("group absence alone is not proof until direct child exit is observed", posix, async t => {
  const { controller, adapter } = await fixture(t, { group: { gone: true } });
  await controller.dispose();
  const release = controller.waitForManagedAdapterExit();
  const released = observation(release);
  await turn();
  assert.equal(released(), false);
  adapter.emit("exit", 0, null);
  await release;
});

test("managed adapter escalates to SIGKILL and only resolves after verification", posix, async t => {
  const group = {
    onSignal(signal, adapter) {
      if (signal === "SIGKILL") {
        group.gone = true;
        adapter.emit("exit", null, signal);
      }
    }
  };
  const { controller, calls, requests } = await fixture(t, { group });
  await controller.close();
  await controller.waitForManagedAdapterExit();
  assert.deepEqual(calls, [["group", "SIGTERM"], ["group", "SIGKILL"]]);
  assert.deepEqual(requests, ["initialize", "session/new", "session/close"]);
});

test("managed disposal times out when SIGKILL is accepted but its group remains", posix, async t => {
  const { controller, adapter, calls } = await fixture(t);
  await controller.dispose();
  adapter.emit("exit", 0, null);
  await assert.rejects(controller.waitForManagedAdapterExit(), { code: "adapter_release_timeout" });
  assert.deepEqual(calls, [["group", "SIGTERM"], ["group", "SIGKILL"]]);
});

test("unsupported signal or missing managed group identity cannot prove exit", async t => {
  for (const options of [{ pid: 0 }, { group: { error: "EPERM" } }]) {
    await t.test(JSON.stringify(options), async sub => {
      const { controller } = await fixture(sub, options);
      await controller.dispose();
      await assert.rejects(controller.waitForManagedAdapterExit(), { code: "adapter_release_unavailable" });
    });
  }
});

test("kernel confirms exit of a real local detached fixture", posix, async t => {
  const { controller, adapter } = await fixture(t, { real: true });
  await controller.dispose();
  await controller.waitForManagedAdapterExit();
  assert.equal(adapter.signalCode, "SIGTERM");
  assert.throws(() => process.kill(-adapter.pid, 0), { code: "ESRCH" });
});
