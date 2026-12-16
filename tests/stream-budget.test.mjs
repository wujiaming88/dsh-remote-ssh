// The bound over every HTTP event stream of the Host at once: what the streams hold back from their sockets — the
// frames waiting in their own queues and the bytes Node accepted but has not written — may not exceed
// MAX_GLOBAL_PENDING_BYTES, whatever number of streams there are. A frame that would push the Host past it is handled
// like one that overflows its own stream: that stream is detached and reconnects from its durable cursor. An open
// stream also holds its facade, so the Host's idle LRU never lets go of a Session somebody is looking at.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { MAX_PENDING_BYTES, MAX_GLOBAL_PENDING_BYTES, DRAIN_TIMEOUT_MS, streamAcpSubscription } from '../lib/stream-liveness.js';

class Clock {
  now = 0; nextId = 0; timers = new Map();
  setInterval = (callback, period) => { const handle = { id: ++this.nextId, unref() {} }; this.timers.set(handle, { callback, period, at: this.now + period }); return handle; };
  clearInterval = handle => this.timers.delete(handle);
  setTimeout = (callback, delay) => { const handle = this.setInterval(callback, delay); this.timers.get(handle).once = true; return handle; };
  clearTimeout = this.clearInterval;
  advance(ms) {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.now = due[1].at;
      if (due[1].once) this.timers.delete(due[0]); else due[1].at += due[1].period;
      due[1].callback();
    }
    this.now = until;
  }
}
class Response extends EventEmitter {
  frames = []; writableEnded = false; writableLength = 0; destroyed = false; closed = false; ends = 0;
  writeHead() {}
  write(line) {
    assert.ok(!this.writableEnded && !this.destroyed && !this.closed, 'no write after response close');
    this.frames.push(JSON.parse(line));
    return this.onWrite?.(this.frames.at(-1)) ?? true;
  }
  end() { this.ends++; this.writableEnded = true; this.emit('close'); }
  destroy() { this.destroyed = true; this.emit('close'); }
}
const KB = 1024;
const frame = (seq, kilobytes) => ({ type: 'update', seq, text: 'x'.repeat(kilobytes * KB - 64) });
const bytes = event => Buffer.byteLength(JSON.stringify(event) + '\n');

/** One Host: every stream of it shares `activeStreams`. Each stream has its own fake Session whose events the test emits. */
function host() {
  const activeStreams = new Set(), clock = new Clock(), streams = [];
  // `prepare` runs before the stream starts, to shape its Session or its request.
  const open = async ({ prepare, ...options } = {}) => {
    const req = new EventEmitter(), res = new Response(), subscribers = new Set(), held = { retains: 0, releases: 0 };
    const session = {
      eventsSince: () => ({ reset: false }),
      subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
      retain() { held.retains++; return () => { held.releases++; }; },
    };
    const stream = { req, res, subscribers, held, session,
      start: extra => streamAcpSubscription({ session, req, res, cursor: 'generation:6', activeStreams, permitted: () => true,
        setInterval: clock.setInterval, clearInterval: clock.clearInterval, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...extra }),
      emit: event => { for (const fn of [...subscribers]) fn(event); },
    };
    prepare?.(stream);
    stream.close = await stream.start(options);
    streams.push(stream);
    return stream;
  };
  return { activeStreams, clock, streams, open };
}
function clean(stream) {
  assert.equal(stream.res.listenerCount('drain'), 0); assert.equal(stream.subscribers.size, 0);
  assert.equal(stream.held.retains, stream.held.releases, 'the facade is held exactly as long as the stream lives');
}

test('the global bound is twice the ceiling of one stream, and a single stream under its own ceiling never meets it', async () => {
  assert.equal(MAX_GLOBAL_PENDING_BYTES, 2 * MAX_PENDING_BYTES);
  const h = host(), a = await h.open();
  a.res.onWrite = () => false;
  a.emit(frame(8, 16));
  assert.equal(a.res.destroyed, false, 'a legal 16 MiB record, queued, is far from both bounds');
  assert.equal(h.activeStreams.size, 1);
  a.res.onWrite = () => true; a.res.emit('drain'); a.close(); clean(a);
  const b = await h.open();
  b.res.onWrite = () => false;
  b.res.writableLength = MAX_PENDING_BYTES;
  b.emit(frame(8, 1));
  assert.equal(b.res.destroyed, true, 'the ceiling of one stream is unchanged and judged first'); clean(b);
});

test('frames held back by other streams count: a stream whose frame would push the Host past the bound is detached, the others keep theirs', async () => {
  const h = host(), a = await h.open({ maxGlobalPendingBytes: 8 * KB, prepare: stream => { stream.res.onWrite = () => false; } });
  for (const seq of [8, 9, 10]) a.emit(frame(seq, 2));
  const queued = [8, 9, 10].reduce((sum, seq) => sum + bytes(frame(seq, 2)), 0);
  assert.ok(queued > 5 * KB && queued < 8 * KB, `three frames of about 2 KiB are queued (${queued} bytes)`);
  assert.equal(a.res.frames.length, 1, 'only the replay frame was accepted by the response; everything after it waits');
  // The bytes Node accepted for another response count too.
  const b = await h.open({ maxGlobalPendingBytes: 8 * KB });
  b.res.writableLength = 8 * KB - queued - bytes(frame(20, 1));
  b.emit(frame(20, 1));
  assert.equal(b.res.destroyed, false, 'exactly at the bound is accepted');
  assert.equal(h.activeStreams.size, 2);
  b.res.writableLength = 0;
  const c = await h.open({ maxGlobalPendingBytes: 8 * KB });
  c.emit(frame(30, 4));
  assert.equal(c.res.destroyed, true, 'a frame that would push the Host past the bound detaches its own stream');
  assert.equal(c.res.frames.length, 1, 'only its replay frame was written'); assert.equal(c.res.ends, 0);
  assert.equal(h.activeStreams.size, 2); assert.equal(a.res.destroyed, false); assert.equal(b.res.destroyed, false);
  // The other streams lose nothing of what they held, and go on under the bound.
  a.res.onWrite = () => true; a.res.emit('drain');
  assert.deepEqual(a.res.frames.map(f => f.seq), [undefined, 8, 9, 10], 'the replay frame, then everything that was queued, in order');
  b.emit(frame(21, 1)); assert.equal(b.res.frames.at(-1).seq, 21);
  a.close(); b.close(); clean(a); clean(b);
});

test('a stream of another kind in the shared set, or a Host that shares nothing, counts as nothing', async () => {
  const h = host();
  h.activeStreams.add(() => {});
  const a = await h.open({ maxGlobalPendingBytes: 4 * KB });
  a.emit(frame(8, 3));
  assert.equal(a.res.destroyed, false, 'a stream that cannot say what it holds is not counted'); a.close(); clean(a);
  // A stream with a set of its own sees only itself: under the default bound, the per-stream ceiling is then the only bound.
  const b = await h.open({ activeStreams: new Set([() => {}]) });
  b.res.onWrite = () => false;
  b.emit(frame(8, 2));
  assert.equal(b.res.destroyed, false); b.close(); clean(b);
});

test('an open stream holds its facade from before its first frame to its end, whichever way it ends', async () => {
  const h = host();
  // Closed by the client before it begins.
  const a = await h.open({ prepare: stream => { stream.res.closed = true; } });
  assert.equal(a.res.frames.length, 0); clean(a);
  // Ended by the client.
  const b = await h.open(); b.res.closed = true; b.res.emit('close');
  clean(b); assert.equal(b.held.retains, 1); assert.equal(b.held.releases, 1);
  // Ended by a drain timeout.
  const c = await h.open(); c.res.onWrite = () => false;
  c.emit(frame(8, 1)); assert.equal(c.held.releases, 0);
  h.clock.advance(DRAIN_TIMEOUT_MS); assert.equal(c.res.destroyed, true); clean(c);
  // Ended by the drain that follows a prompt.
  const d = await h.open({ prepare: stream => { stream.res.onWrite = () => false; }, prompt: () => Promise.resolve() });
  assert.equal(d.held.releases, 0); assert.equal(d.res.ends, 0);
  d.res.onWrite = () => true; d.res.emit('drain');
  assert.equal(d.res.ends, 1); clean(d);
  // Ended by revocation, noticed at its next heartbeat, and by an aborted request.
  const e = await h.open({ permitted: () => false }); assert.equal(e.held.releases, 0);
  h.clock.advance(15_000); assert.equal(e.res.frames.at(-1).code, 'remote_access_denied'); clean(e);
  const f = await h.open({ prepare: stream => { stream.req.aborted = true; } }); clean(f);
  // A Session without `retain` — not a durable facade — streams as before.
  const g = await h.open({ prepare: stream => { stream.session.retain = undefined; } });
  assert.equal(g.res.frames[0].type, 'replay'); g.close();
});
