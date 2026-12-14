import test from 'node:test';
import assert from 'node:assert/strict';
import {OngoingLoaderClock} from '../src/client/ongoing-loader-clock.js';

// The clock of an ongoing loader (DSH 0.3.0-rc.1, dsh-client-ui-primitives/src/client/ongoingLoaderClock.ts, copied
// whole): it writes each loader's negative animation-delay so that loaders appearing at different moments turn in
// phase on the document clock, and it re-anchors a loader whose animations the engine restarted.
//
// The page is stood in for by what the clock touches: the frames it asks for (run when a test says, with the
// timestamp the test gives), the document timeline the engine reports an animation start against, and the loader's
// own element, which keeps the phase written to it, its attribute and its listeners. Nothing here reads a running
// animation, as the clock itself never does.

const PERIOD = 1500;
const RESTART = 'data-state-dot-restart';

/** A page with hand-run frames, whose loaders are made by `loader()`. Without a timeline, as jsdom: no start can be reported against one. */
function page(t, { timeline = true } = {}) {
  const frames = new Map(); let nextHandle = 1;
  // The clock's own reading of now, when it has no frame or timeline to go by: fixed, so a test can say what it wrote.
  const NOW = 777.5;
  t.mock.method(performance, 'now', () => NOW);
  const globals = {
    requestAnimationFrame: callback => { frames.set(nextHandle, callback); return nextHandle++; },
    cancelAnimationFrame: handle => { frames.delete(handle); },
    document: { timeline: timeline ? { currentTime: undefined } : undefined },
  };
  for (const [key, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else delete globalThis[key]; });
  }
  /** Run the frames asked for, as one frame with the given timestamp. */
  const frame = now => { const asked = [...frames.values()]; frames.clear(); for (const callback of asked) callback(now); };
  /** The time the engine reports for an animation that starts now. */
  const reportAt = now => { if (timeline) globals.document.timeline.currentTime = now; };
  /** One loader's element, with the phase written to it and the engine's events as it receives them. */
  const loader = () => {
    const listeners = new Map(), attributes = new Set();
    return {
      style: { values: {}, setProperty(name, value) { this.values[name] = value; } },
      phase() { return this.style.values['--rssh-state-dot-phase']; },
      addEventListener(type, listener, capture) {
        const key = `${type}/${capture ? 'capture' : 'bubble'}`;
        if (!listeners.has(key)) listeners.set(key, new Set());
        listeners.get(key).add(listener);
      },
      removeEventListener(type, listener, capture) { listeners.get(`${type}/${capture ? 'capture' : 'bubble'}`)?.delete(listener); },
      listening() { return [...listeners.values()].reduce((count, set) => count + set.size, 0); },
      hasAttribute: name => attributes.has(name),
      setAttribute: name => attributes.add(name),
      removeAttribute: name => attributes.delete(name),
      start() { for (const listener of listeners.get('animationstart/bubble') ?? []) listener(); },
      cancel() { for (const listener of listeners.get('animationcancel/capture') ?? []) listener(); },
    };
  };
  return { frame, reportAt, loader, frames, now: NOW };
}

/** The delay a loader anchored at `now` is given: it had started `now` milliseconds into the period. */
const phaseAt = now => `${-(now % PERIOD)}ms`;
const delayOf = element => Number(element.phase().slice(1, -2));

test('a loader is given a phase when it starts, anchored on the next frame, and released when it stops', t => {
  const { frame, loader, frames, now } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start();
  // Before any frame: the commit fallback, from the clock's own reading of now — negative, and inside the period.
  assert.equal(element.phase(), phaseAt(now));
  assert.equal(element.listening(), 2, 'it listens for the engine’s starts and for cancels'); assert.equal(frames.size, 1, 'and has asked for one frame');
  const at = 100_000;
  frame(at);
  assert.equal(element.phase(), phaseAt(at), 'the frame anchors the loader at its own timestamp'); assert.equal(frames.size, 0, 'one frame is all an anchored loader asks for');
  assert.deepEqual(clock.phase, { kind: 'anchored', anchor: at, acceptedFrame: null });
  clock.stop();
  assert.equal(element.listening(), 0, 'released: no listener is left'); assert.equal(frames.size, 0);
  clock.stop();
  assert.equal(element.listening(), 0, 'and stopping twice is safe');

  const early = loader(), stopped = new OngoingLoaderClock(early);
  stopped.start(); stopped.stop();
  assert.equal(frames.size, 0, 'stopped before its frame: the frame is given up too'); assert.equal(early.listening(), 0);
});

test('two loaders that appear at different moments are given phases that keep them in step on the document clock', t => {
  const { frame, loader } = page(t);
  const first = loader(), second = loader();
  new OngoingLoaderClock(first).start(); frame(1000);
  new OngoingLoaderClock(second).start(); frame(1250);
  assert.equal(first.phase(), phaseAt(1000)); assert.equal(second.phase(), phaseAt(1250));
  // Each delay is how far into the period its loader was when it was anchored; the two differ by the time between
  // their frames, which is exactly what keeps animations that began at different moments on one clock.
  assert.equal(delayOf(second) - delayOf(first), 250);
});

test('a start the engine reports inside the creation window is accepted, and a different one re-anchors the loader', t => {
  const { frame, reportAt, loader, frames } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  // Chromium reports a start 16–34 ms after the frame that created the run.
  reportAt(1016); element.start();
  assert.deepEqual(clock.phase, { kind: 'anchored', anchor: 1000, acceptedFrame: 1016 }); assert.equal(frames.size, 0);
  reportAt(1016); element.start();
  assert.equal(clock.phase.acceptedFrame, 1016, 'the same report again — the three animations start together — changes nothing');
  // A different batch on an accepted anchor means the run was replaced: the animations are suspended and anchored again.
  reportAt(1033); element.start();
  assert.equal(clock.phase.kind, 'suspended'); assert.equal(element.hasAttribute(RESTART), true, 'the stylesheet suspends the three animations meanwhile');
  assert.equal(frames.size, 1, 'for one restoring frame');
  frame(1033);
  assert.equal(frames.size, 1, 'a frame that shares the restart’s own timestamp is not the one to restore on');
  frame(1050);
  assert.equal(element.hasAttribute(RESTART), false, 'restored: the attribute goes with the new anchor'); assert.equal(element.phase(), phaseAt(1050));
  assert.deepEqual(clock.phase, { kind: 'measuring', frames: [1050], reportFrame: null }); assert.equal(frames.size, 1, 'and the frames that follow are sampled');
  reportAt(1066); element.start();
  assert.equal(clock.phase.reportFrame, 1066, 'a report on the second frame is on time');
  frame(1066); frame(1083); frame(1100); frame(1116); frame(1133);
  // R1−R0 fits the cadence: the run began on its first rendered frame, and is accepted for good.
  assert.deepEqual(clock.phase, { kind: 'anchored', anchor: 1050, acceptedFrame: 1066 }); assert.equal(frames.size, 0);
});

test('a start reported against a time before the anchor sets the loader from now; one after the window re-anchors it', t => {
  const { frame, reportAt, loader, now } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  reportAt(999); element.start();
  assert.equal(element.phase(), phaseAt(now), 'no frame of the engine is later than this report, so the loader is set from now');
  assert.equal(clock.phase.acceptedFrame, null, 'and the report is not taken as the creation run');
  reportAt(1040); element.start();
  assert.equal(clock.phase.acceptedFrame, 1040, 'the last moment inside the window still counts as the creation run');

  const other = loader(), replaced = new OngoingLoaderClock(other);
  replaced.start(); frame(1000);
  reportAt(1041); other.start();
  assert.equal(replaced.phase.kind, 'suspended', 'a start 41 ms after the anchor belongs to a run that replaced this one');
});

test('a run that never starts within its samples expires, and a start that comes after that anchors it again', t => {
  const { frame, reportAt, loader, frames } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  reportAt(1050); element.start(); frame(1050); frame(1066);
  assert.equal(clock.phase.kind, 'measuring', 'a recovery attempt is measured');
  frame(1083); frame(1100); frame(1116); frame(1133); frame(1150);
  assert.equal(clock.phase.kind, 'expired', 'six frames and no start: the run the re-anchor was for never became active'); assert.equal(frames.size, 0, 'so no more frames are asked for');
  reportAt(1200); element.start();
  assert.equal(clock.phase.kind, 'suspended'); assert.equal(frames.size, 1, 'the run that finally appeared is anchored as a fresh one');
});

test('a run whose first frame comes later than its restore frame is anchored again at the end of its samples', t => {
  const { frame, reportAt, loader, frames } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  reportAt(1050); element.start(); frame(1050); frame(1066);
  // The frame after the restore one is late, by more than twice the cadence; the rest keep it.
  frame(1116); reportAt(1116); element.start();
  frame(1133); frame(1150); frame(1166);
  assert.deepEqual(clock.phase.frames, [1066, 1116, 1133, 1150, 1166], 'the restore frame, then the late one and three more');
  frame(1183);
  assert.equal(clock.phase.kind, 'suspended', 'R1−R0 does not fit the cadence: the run did not begin on its first frame');
  assert.equal(frames.size, 1); assert.equal(element.hasAttribute(RESTART), true);
});

test('while a recovery is measured, a first report on a late frame restarts at once, and a second, different report restarts too', t => {
  const { frame, reportAt, loader, frames } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  reportAt(1050); element.start(); frame(1050); frame(1066);
  frame(1083); frame(1100); frame(1116);
  assert.deepEqual(clock.phase.frames, [1066, 1083, 1100, 1116], 'R0 to R3');
  reportAt(1116); element.start();
  assert.equal(clock.phase.kind, 'suspended', 'a first report against the fourth frame is beyond the on-time ones: it is not waited for');
  frame(1116); frame(1133); frame(1150);
  reportAt(1150); element.start();
  assert.equal(clock.phase.kind, 'measuring'); assert.equal(clock.phase.reportFrame, 1150, 'reported against R1 of the new attempt: on time');
  reportAt(1166); element.start();
  assert.equal(clock.phase.kind, 'suspended', 'a second, different report without a cancel: the run was replaced');
  assert.ok(frames.size <= 1);
});

test('a report timestamped with a late frame, delivered only after a further frame was sampled, restarts at that sample', t => {
  const { frame, reportAt, loader, frames } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  reportAt(1050); element.start(); frame(1050); frame(1066);
  frame(1083); frame(1100); frame(1116); frame(1133);
  assert.deepEqual(clock.phase.frames, [1066, 1083, 1100, 1116, 1133], 'R0 to R4');
  // The engine dates the start at R3, but the event reaches the element only after R4 was sampled.
  reportAt(1116); element.start();
  assert.equal(clock.phase.reportFrame, 1116, 'recorded first: R4 was the last frame, so it was not judged against R3 at once');
  frame(1150);
  assert.equal(clock.phase.kind, 'suspended', 'at the next sample R3 is seen to be beyond the on-time frames R1 and R2');
  assert.equal(frames.size, 1, 'one restoring frame'); assert.equal(element.hasAttribute(RESTART), true);
});

test('a cancel from outside the clock restarts on the next start; the clock’s own suspension is not a reason', t => {
  const { frame, reportAt, loader } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  element.cancel();
  assert.equal(clock.interrupted, true, 'noted: the engine cancelled the run for a reason of its own'); assert.equal(clock.phase.kind, 'anchored', 'and nothing is done until a start says a new run exists');
  reportAt(1016); element.start();
  assert.equal(clock.phase.kind, 'suspended', 'the new run is anchored afresh'); assert.equal(clock.interrupted, false);
  element.cancel();
  assert.equal(clock.interrupted, false, 'a cancel that follows the clock’s own suspension is the engine obeying it, not a new reason');
  frame(1016); frame(1050); frame(1066);
  reportAt(1066); element.start();
  assert.equal(clock.phase.reportFrame, 1066);
  element.cancel();
  assert.equal(clock.interrupted, true); assert.equal(clock.phase.reportFrame, null, 'a cancel while measuring withdraws the report the samples were to confirm');
});

test('a start that arrives before the mount frame is anchored uses the moment of the event', t => {
  const { reportAt, loader, frames, now } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start();
  assert.equal(clock.phase.kind, 'creating');
  reportAt(1000); element.start();
  assert.equal(element.phase(), phaseAt(now)); assert.equal(clock.phase.kind, 'creating', 'the creation frame still has its turn'); assert.equal(frames.size, 1);
});

test('a start reported while the loader is suspended changes nothing', t => {
  const { frame, reportAt, loader, frames } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  reportAt(1050); element.start();
  assert.equal(clock.phase.kind, 'suspended');
  reportAt(1066); element.start();
  assert.equal(clock.phase.kind, 'suspended'); assert.equal(frames.size, 1, 'one restoring frame is asked for, not two');
  assert.equal(element.phase(), phaseAt(1000), 'and the phase is left to the frame that restores it');
});

test('where the document has no timeline to report against, a start sets the loader from now and asks for nothing', t => {
  const { frame, loader, frames, now } = page(t, { timeline: false });
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  assert.equal(element.phase(), phaseAt(1000));
  element.start();
  assert.equal(element.phase(), phaseAt(now), 'the commit fallback: jsdom paints no animation, and the loader still turns from its own start');
  assert.equal(frames.size, 0); assert.deepEqual(clock.phase, { kind: 'anchored', anchor: 1000, acceptedFrame: null });
});

test('stopping while a recovery is sampled gives up the sample, and leaves nothing asked for', t => {
  const { frame, reportAt, loader, frames } = page(t);
  const element = loader(), clock = new OngoingLoaderClock(element);
  clock.start(); frame(1000);
  reportAt(1050); element.start(); frame(1050); frame(1066);
  assert.equal(clock.phase.kind, 'measuring'); assert.equal(frames.size, 1, 'a sample is asked for');
  clock.stop();
  assert.equal(frames.size, 0); assert.equal(clock.sampleFrame, 0); assert.equal(clock.anchorFrame, 0); assert.equal(element.listening(), 0);
});

test('the phase the clock writes is a negative delay inside the period, whatever the time', t => {
  const { frame, loader } = page(t);
  // One loader per time: a loader is anchored by one frame and then asks for no other.
  for (const at of [0, 1, 1499, 1500, 1501, 90_000, 1_000_003]) {
    const element = loader(), clock = new OngoingLoaderClock(element);
    clock.start(); frame(at);
    assert.equal(element.phase(), phaseAt(at), `at ${at}`); assert.ok(delayOf(element) >= 0 && delayOf(element) < PERIOD, `at ${at}: ${element.phase()}`);
    assert.deepEqual(clock.phase, { kind: 'anchored', anchor: at, acceptedFrame: null });
  }
});
