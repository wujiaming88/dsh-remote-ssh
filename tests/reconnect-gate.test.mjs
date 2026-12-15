import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {createReconnectGate,reconnectDelay} from '../lib/reconnect-gate.js';
import {createDurableLink} from '../lib/durable-link.js';
import {createScheduler} from '../lib/scheduler.js';

const settle=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,ms=2000){const end=performance.now()+ms;while(!predicate()){if(performance.now()>end)throw new Error('condition was not reached');await settle(2);}}
const nearlyZero=()=>1-1e-9;

test('full jitter draws from (0, base] of the attempt\'s back-off',()=>{
  assert.equal(reconnectDelay(0,undefined,()=>0),500,'the base is the inclusive upper bound');
  assert.equal(reconnectDelay(1,[500,1000,2000,4000],()=>0.5),500);
  assert.ok(reconnectDelay(3,undefined,nearlyZero)>0,'zero is the exclusive lower bound');
  assert.deepEqual([0,1,2,3,4,9,-1].map(attempt=>reconnectDelay(attempt,undefined,()=>0)),[500,1000,2000,4000,4000,4000,500],'the base grows with the attempt and stays at the last step');
  assert.equal(reconnectDelay(2,[50,60],()=>0),60);
  assert.equal(reconnectDelay(0,[],()=>0),500,'no back-off given means the default');
  assert.equal(reconnectDelay(0,'soon',()=>0),500);
  assert.equal(reconnectDelay(0,undefined,()=>1),0,'a draw outside [0, 1) is clamped');
  assert.equal(reconnectDelay(0,undefined,()=>-3),500);
  assert.equal(reconnectDelay(0,undefined,()=>NaN),500);
  assert.equal(reconnectDelay(0,['soon'],()=>0),0);
  const spread=new Set(Array.from({length:50},()=>reconnectDelay(0,[100],Math.random)));assert.ok(spread.size>10&&[...spread].every(value=>value>0&&value<=100));
});

test('the gate waits the drawn jitter before taking a turn',async()=>{
  const slow=createReconnectGate({rand:()=>0,retryDelays:[60]}),fast=createReconnectGate({rand:nearlyZero,retryDelays:[60]});const order=[];
  const began=performance.now();
  await Promise.all([slow.waitForTurn('h',0).then(()=>order.push('slow')),fast.waitForTurn('h',0).then(()=>order.push('fast'))]);
  assert.deepEqual(order,['fast','slow']);assert.ok(performance.now()-began>=55,'the full back-off was actually waited');
  const gate=createReconnectGate({rand:()=>0,retryDelays:[30]});const waiting=gate.waitForTurn('h',0);
  assert.equal(gate.metrics().waiting,1,'a link sleeping off its jitter counts as waiting');
  const release=await waiting;assert.equal(gate.metrics().waiting,0);release();
});

test('links of one host take turns while other hosts do not wait',async()=>{
  const gate=createReconnectGate({retryDelays:[0]});
  const first=await gate.waitForTurn('host-a',0);
  const second=gate.waitForTurn('host-a',0),other=await gate.waitForTurn('host-b',0);
  let metrics=gate.metrics();
  assert.equal(metrics.waiting,1);assert.equal(metrics.inflight,2);
  assert.deepEqual(metrics.hosts,{'host-a':{waiting:1,inflight:1},'host-b':{waiting:0,inflight:1}});
  assert.ok(metrics.maxWaitMs>=0);
  first();first();
  const secondRelease=await second;metrics=gate.metrics();
  assert.equal(metrics.waiting,0);assert.equal(metrics.inflight,2,'releasing twice does not pass the turn twice');
  secondRelease();other();
  assert.deepEqual(gate.metrics(),{waiting:0,inflight:0,maxWaitMs:metrics.maxWaitMs,hosts:{}});
});

test('the longest wait is recorded',async()=>{
  const gate=createReconnectGate({retryDelays:[0]});const held=await gate.waitForTurn('h',0);
  const queued=gate.waitForTurn('h',0);await settle(25);held();
  const release=await queued;
  assert.ok(gate.metrics().maxWaitMs>=20,'the queued turn waited for the holder');
  release();assert.equal(gate.metrics().inflight,0);
});

test('an aborted waiter leaves the queue and is never given a turn',async()=>{
  const gate=createReconnectGate({rand:()=>0,retryDelays:[0]});const held=await gate.waitForTurn('h',0);
  const queued=new AbortController(),sleeping=new AbortController();
  const waiting=gate.waitForTurn('h',0,{signal:queued.signal});
  const dozing=gate.waitForTurn('h',0,{signal:sleeping.signal,retryDelays:[1000]});
  assert.equal(gate.metrics().waiting,2);
  queued.abort();sleeping.abort();
  await assert.rejects(waiting,error=>error===queued.signal.reason);
  await assert.rejects(dozing,error=>error===sleeping.signal.reason);
  assert.equal(gate.metrics().waiting,0);assert.equal(gate.metrics().hosts.h.waiting,0);
  const done=new AbortController();done.abort();
  await assert.rejects(gate.waitForTurn('h',0,{signal:done.signal}),error=>error===done.signal.reason);
  assert.equal(gate.metrics().waiting,0,'a signal already aborted never counts as waiting');
  // Aborted in the same tick the turn arrives: the turn was already handed over, so it must still be released.
  const raced=new AbortController(),next=gate.waitForTurn('h',0,{signal:raced.signal});
  held();raced.abort();
  const release=await next;assert.equal(gate.metrics().inflight,1);release();
  assert.deepEqual(gate.metrics().hosts,{});
});

// A stand-in ssh that attaches only when the test says so.
function links(t,gate){
  const identity={id:randomUUID(),epoch:randomUUID(),token:randomBytes(32).toString('hex'),binding:{generation:'g'}};
  const make=()=>{
    const children=[];
    const spawn=()=>{
      const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
      child.send=value=>child.stdout.write(JSON.stringify(value)+'\n');
      child.kill=()=>{if(child.killed)return;child.killed=true;child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();queueMicrotask(()=>child.emit('close',null,'SIGTERM'));};
      child.stdin.on('data',()=>{});children.push(child);return child;
    };
    const link=createDurableLink({identity,launchSpec:{command:'fake',args:[],bootstrap:{v:1,type:'bootstrap'}},spawn,retryDelays:[1],startTimeoutMs:5000,reconnectGate:gate,reconnectKey:'host-a'});
    t.after(()=>link.close());
    const attach=child=>child.send({type:'attached',id:identity.id,epoch:identity.epoch,binding:identity.binding,headSeq:0,fence:1,state:{status:'ready'}});
    return {link,children,attach};
  };
  const a=make(),b=make(),started=[a.link.start(),b.link.start()];
  a.attach(a.children[0]);b.attach(b.children[0]);
  const dropped=async()=>{await Promise.all(started);for(const f of [a,b])f.children[0].stdout.emit('error',Error('network reset'));};
  return {a,b,dropped};
}

test('two links of one host reconnect one at a time through the shared gate',{timeout:5000},async t=>{
  const gate=createReconnectGate({rand:nearlyZero});const {a,b,dropped}=links(t,gate);
  await dropped();
  await until(()=>a.children.length+b.children.length===3);
  assert.deepEqual(gate.metrics().hosts,{'host-a':{waiting:1,inflight:1}},'one new ssh while the other link waits its turn');
  const [first,second]=a.children.length===2?[a,b]:[b,a];
  first.attach(first.children[1]);
  await until(()=>first.children.length+second.children.length===4);
  assert.deepEqual(gate.metrics().hosts,{'host-a':{waiting:0,inflight:1}},'the turn passed on with the first attach');
  second.attach(second.children[1]);
  await until(()=>gate.metrics().inflight===0);
  assert.deepEqual(gate.metrics().hosts,{});
});

test('a link closed while it waits gives up its place without reconnecting',{timeout:5000},async t=>{
  const gate=createReconnectGate({rand:nearlyZero});const {a,b,dropped}=links(t,gate);
  await dropped();
  await until(()=>gate.metrics().inflight===1&&gate.metrics().waiting===1);
  const [first,second]=a.children.length===2?[a,b]:[b,a];
  second.link.close();
  await settle(20);
  assert.equal(gate.metrics().waiting,0);assert.equal(second.children.length,1);
  first.attach(first.children[1]);
  await until(()=>gate.metrics().inflight===0);
  assert.equal(second.children.length,1,'the released turn went to nobody');
});

test('a link closed as the turn reaches it releases the turn instead of attaching',{timeout:5000},async t=>{
  const gate=createReconnectGate({rand:nearlyZero});const {a,b,dropped}=links(t,gate);
  await dropped();
  await until(()=>gate.metrics().inflight===1&&gate.metrics().waiting===1);
  const [first,second]=a.children.length===2?[a,b]:[b,a];
  // Output from the first reconnect hands the turn over; the second link is closed before it can act on that.
  first.children[1].stdout.write('\n');second.link.close();
  await settle(20);
  assert.equal(gate.metrics().inflight,0);assert.equal(second.children.length,1);
});

// The Host owns one gate and hands it to every durable link with a per-host key: a Host that
// resumes after a stall reconnects a host's Sessions one at a time, with jitter, not all at once.
test('the Host gives every durable link one per-host reconnect gate', () => {
  const host = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
  const session = readFileSync(new URL('../lib/durable-session.js', import.meta.url), 'utf8');
  // Stage 2 hands the gate the Host's scheduler, so that a reconnect is a permit of its reconnect lane; a gate
  // made without one keeps taking turns on its own.
  assert.match(host, /const reconnectGate = createReconnectGate\((?:\{ scheduler \})?\)/);
  assert.match(host, /runtimeFactory\(\{[^\n]*\breconnectGate\b/);
  assert.match(session, /reconnectGate: options\.reconnectGate/);
  assert.match(session, /\breconnectKey:/);
});

// With the Host's scheduler, a reconnect waits its jitter and then a permit of the host's reconnect lane; the lane
// queues it, bounds it and makes it wait for an open circuit. The gate's shape of metrics is kept.
test('given a scheduler, the turn is a permit of the reconnect lane, taken after the jitter and released once', async t => {
  const scheduler=createScheduler({limits:{lanes:{reconnect:{host:1,global:1}}}});t.after(()=>scheduler.shutdown());
  const gate=createReconnectGate({scheduler,rand:()=>0,retryDelays:[30]}),asked=[];
  const acquire=scheduler.acquire.bind(scheduler);scheduler.acquire=(...args)=>{asked.push(args.slice(1));return acquire(...args);};
  const began=performance.now(),first=await gate.waitForTurn('h',0,{retryDelays:[30]});
  assert.ok(performance.now()-began>=25,'the jitter was waited first');
  assert.deepEqual(asked,[['reconnect',{priority:undefined,signal:undefined,waitOnBreaker:true,maxHoldMs:undefined}]]);
  const second=gate.waitForTurn('h',0,{priority:'foreground',maxHoldMs:5});
  await settle(5);
  let metrics=gate.metrics();
  assert.deepEqual({...metrics,maxWaitMs:0},{waiting:1,inflight:1,maxWaitMs:0,hosts:{h:{inflight:1,waiting:1}}});assert.ok(metrics.maxWaitMs>=0,'the longest wait is the lane\'s');
  first();first();
  const release=await second;
  assert.equal(gate.metrics().inflight,1,'releasing twice does not pass the turn twice');
  release();assert.deepEqual({...gate.metrics(),maxWaitMs:0},{waiting:0,inflight:0,maxWaitMs:0,hosts:{}});
  assert.deepEqual(asked[1],['reconnect',{priority:'foreground',signal:undefined,waitOnBreaker:true,maxHoldMs:5}]);
});

test('given a scheduler, a link sleeping off its jitter counts as waiting, an aborted one leaves, and a turn not granted in time is waited for again', async t => {
  const scheduler=createScheduler({limits:{queueTimeoutMs:40}});t.after(()=>scheduler.shutdown());
  const gate=createReconnectGate({scheduler,rand:()=>0,retryDelays:[60]});
  const sleeping=gate.waitForTurn('h',0),abort=new AbortController();
  const cancelled=gate.waitForTurn('h',0,{signal:abort.signal,retryDelays:[1000]});
  assert.deepEqual(gate.metrics(),{waiting:2,inflight:0,maxWaitMs:0,hosts:{h:{inflight:0,waiting:2}}},'both are waiting, one of them only for its jitter');
  abort.abort();await assert.rejects(cancelled,error=>error===abort.signal.reason);
  assert.equal(gate.metrics().waiting,1);const releaseSleeping=await sleeping;assert.equal(gate.metrics().inflight,1);
  // The lane is full, so the next turn is not granted within the queue timeout: it is asked for again, and gets its turn later.
  const queued=new AbortController(),next=gate.waitForTurn('h',0,{signal:queued.signal,retryDelays:[0]});
  await settle(60);assert.equal(gate.metrics().hosts.h.waiting,1,'still waiting after the first ask ran out');
  releaseSleeping();const turn=await next;turn();
  const held=await gate.waitForTurn('h',0,{retryDelays:[0]});
  const waiting=gate.waitForTurn('h',0,{signal:queued.signal,retryDelays:[0]});
  await settle(5);assert.equal(gate.metrics().hosts.h.waiting,1);queued.abort();
  await assert.rejects(waiting,error=>error===queued.signal.reason,'an aborted waiter leaves the lane\'s queue with the signal\'s own reason');
  assert.equal(gate.metrics().hosts.h.waiting,0);held();
  const gone=new AbortController();gone.abort();
  await assert.rejects(gate.waitForTurn('h',0,{signal:gone.signal}),error=>error===gone.signal.reason);
  scheduler.shutdown();
  await assert.rejects(gate.waitForTurn('h',0,{retryDelays:[0]}),error=>error.code==='ssh_cancelled');
});

test('two links of one host reconnect one at a time through the scheduler as they did through the gate alone',{timeout:5000},async t=>{
  const scheduler=createScheduler(),gate=createReconnectGate({scheduler,rand:nearlyZero});t.after(()=>scheduler.shutdown());
  const {a,b,dropped}=links(t,gate);
  await dropped();
  await until(()=>a.children.length+b.children.length===3);
  assert.deepEqual(gate.metrics().hosts,{'host-a':{waiting:1,inflight:1}},'one new ssh while the other link waits its turn');
  const [first,second]=a.children.length===2?[a,b]:[b,a];
  first.attach(first.children[1]);
  await until(()=>first.children.length+second.children.length===4);
  assert.deepEqual(gate.metrics().hosts,{'host-a':{waiting:0,inflight:1}},'the turn passed on with the first attach');
  second.attach(second.children[1]);
  await until(()=>gate.metrics().inflight===0);
  assert.deepEqual(gate.metrics().hosts,{});
});
