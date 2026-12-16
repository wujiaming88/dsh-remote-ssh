import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {createReconnectGate,reconnectDelay} from '../lib/reconnect-gate.js';
import {createDurableLink} from '../lib/durable-link.js';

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
  assert.match(host, /const reconnectGate = createReconnectGate\(\)/);
  assert.match(host, /runtimeFactory\(\{[^\n]*\breconnectGate\b/);
  assert.match(session, /reconnectGate: options\.reconnectGate/);
  assert.match(session, /\breconnectKey:/);
});
