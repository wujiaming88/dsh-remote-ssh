import test from 'node:test';
import assert from 'node:assert/strict';
import {RemoteTurnRecorder} from '../lib/remote-turn-recorder.js';

const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return{promise,resolve};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

// A recorder over stand-in registries: only the prewarm pass is exercised, so no native Session is made.
// Every journal read is recorded; one may be held until the test lets it finish.
async function fixture(t,{boundaries}={}) {
  const reads=[],hold={ids:new Set(),waiting:new Map(),gate:null};
  const recorder=await RemoteTurnRecorder.create({
    sessionProjections:{register:async()=>({stateOf(){return {};},dispose:async()=>{}})},sessions:{get:()=>undefined,flush:async()=>{}},
    ...(boundaries===null?{}:{turnBoundaries:async id=>{
      reads.push(id);
      if(hold.ids.has(id)){hold.waiting.get(id)?.resolve();await hold.gate.promise;}
      if(boundaries?.fails?.has(id))throw Object.assign(new Error('disk'),{code:'EIO'});
    }}),
  });
  t.after(()=>recorder.dispose());
  // Holds the reads of these journals until released; `waiting(id)` resolves once such a read began.
  const holdNext=(...ids)=>{hold.ids=new Set(ids);hold.waiting=new Map(ids.map(id=>[id,deferred()]));hold.gate=deferred();};
  return {recorder,reads,holdNext,waiting:id=>hold.waiting.get(id).promise,release(){hold.gate.resolve();}};
}

test('a pass reads every journal in the order given and its done promise settles once it has ended',async t=>{
  const f=await fixture(t),pass=f.recorder.prewarm(['a','b','c']);
  assert.equal(typeof pass,'function');assert.equal(typeof pass.done?.then,'function');
  await pass.done;
  assert.deepEqual(f.reads,['a','b','c']);assert.equal(f.recorder.passes.size,0,'a finished pass is not kept');
  await f.recorder.dispose();
});

test('one journal that cannot be read is not the others',async t=>{
  const f=await fixture(t,{boundaries:{fails:new Set(['b'])}});
  await f.recorder.prewarm(['a','b','c']).done;
  assert.deepEqual(f.reads,['a','b','c']);
});

test('aborting the Host signal ends the pass with the read in flight and opens no further journal',async t=>{
  const host=new AbortController(),f=await fixture(t);f.holdNext('a');
  const pass=f.recorder.prewarm(['a','b','c'],host.signal);
  await f.waiting('a');host.abort();
  let ended=false;pass.done.then(()=>ended=true);await tick();
  assert.equal(ended,false,'the read in flight is not abandoned');
  f.release();await pass.done;
  assert.deepEqual(f.reads,['a'],'the next journal was never opened');
});

test('a signal that has already aborted opens no journal at all',async t=>{
  const host=new AbortController();host.abort();
  const f=await fixture(t);
  await f.recorder.prewarm(['a','b'],host.signal).done;
  assert.deepEqual(f.reads,[]);
});

test('stop() ends the pass the same way, with the read in flight finishing first',async t=>{
  const f=await fixture(t);f.holdNext('a');
  const pass=f.recorder.prewarm(['a','b']);await f.waiting('a');pass();
  let ended=false;pass.done.then(()=>ended=true);await tick();assert.equal(ended,false);
  f.release();await pass.done;
  assert.deepEqual(f.reads,['a']);
});

test('dispose waits for the read in flight, opens no further journal, and a pass asked for afterwards reads nothing',async t=>{
  const f=await fixture(t);f.holdNext('a');
  const pass=f.recorder.prewarm(['a','b','c']);await f.waiting('a');
  let disposed=false;const disposing=f.recorder.dispose().then(()=>disposed=true);
  await tick();assert.equal(disposed,false,'dispose waits for the journal being read');
  f.release();await pass.done;await disposing;
  assert.equal(disposed,true);assert.deepEqual(f.reads,['a']);
  await f.recorder.prewarm(['x']).done;
  assert.deepEqual(f.reads,['a'],'a disposed recorder prewarms nothing');
});

test('dispose waits for every pass in flight',async t=>{
  const f=await fixture(t);f.holdNext('a','b');
  const first=f.recorder.prewarm(['a','c']),second=f.recorder.prewarm(['b','d']);
  await Promise.all([f.waiting('a'),f.waiting('b')]);let disposed=false;const disposing=f.recorder.dispose().then(()=>disposed=true);
  await tick();assert.equal(disposed,false);
  f.release();await Promise.all([first.done,second.done,disposing]);
  assert.equal(disposed,true);assert.deepEqual(f.reads,['a','b'],'each pass ended with the journal it was reading');
});

test('a recorder without a boundary source, or an empty list, runs a pass that reads nothing',async t=>{
  const none=await fixture(t,{boundaries:null});
  await none.recorder.prewarm(['a','b']).done;assert.deepEqual(none.reads,[]);
  const f=await fixture(t);
  await f.recorder.prewarm(null).done;await f.recorder.prewarm([]).done;
  assert.deepEqual(f.reads,[]);
});
