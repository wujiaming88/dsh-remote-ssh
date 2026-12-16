import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {randomBytes,randomUUID} from 'node:crypto';
import {createDurableLink} from '../lib/durable-link.js';

const settle=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const noProbe=signals=>signals.filter(([,name])=>name!==0);

// A stand-in ssh that owns a process group. The group is signalled only through the injected kill
// primitive, so no real process is ever reached: TERM and KILL make its members leave and its
// child emit `close`, unless the test says the group ignores TERM or cannot be reaped at all.
// `kill(0)` answers like the kernel's: success while a member is left, ESRCH once the group is empty.
// `grouped:false` is a child with no pid at all; `leaderless` one with a pid that leads no group.
function harness(t,{grouped=true,leaderless=false,...options}={}){
  const identity={id:randomUUID(),epoch:randomUUID(),token:randomBytes(32).toString('hex'),binding:{generation:'g'}};
  const children=[],signals=[],counts=new Map(),ignoresTerm=new Set();
  let denied=false,unreapable=false;
  const count=pid=>counts.get(pid)||0;
  const leave=pid=>counts.set(pid,Math.max(0,count(pid)-1));
  const killProcess=(target,name)=>{
    const pid=-target;signals.push([target,name]);
    if(denied)throw Object.assign(new Error('operation not permitted'),{code:'EPERM'});
    // A child with a pid that leads no group: the kernel knows no such process group.
    if(leaderless)throw Object.assign(new Error('no such process group'),{code:'ESRCH'});
    if(name===0){if(count(pid))return true;throw Object.assign(new Error('no such process group'),{code:'ESRCH'});}
    if(name==='SIGTERM'&&ignoresTerm.has(pid)||name==='SIGKILL'&&unreapable)return;
    counts.delete(pid);
    for(const child of children)if(child.pid===pid&&!child.exited)queueMicrotask(()=>child.exit());
  };
  const spawn=()=>{
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
    if(grouped){child.pid=100000+children.length;if(!leaderless)counts.set(child.pid,count(child.pid)+1);}
    // Without a group (a failed spawn, or Windows) the child's own kill() is all there is.
    child.kill=name=>{signals.push([child.pid??null,name]);if(name==='SIGTERM'&&ignoresTerm.has(child.pid??null))return;queueMicrotask(()=>child.exit());};
    child.exit=()=>{if(child.exited)return;child.exited=true;leave(child.pid);child.emit('close',null,'SIGTERM');};
    child.send=value=>child.stdout.write(JSON.stringify(value)+'\n');
    let input='';
    child.stdin.on('data',chunk=>{
      input+=chunk;let end;
      while((end=input.indexOf('\n'))>=0){
        const frame=JSON.parse(input.slice(0,end));input=input.slice(end+1);
        if(frame.type==='attach')queueMicrotask(()=>child.send({type:'attached',id:identity.id,epoch:identity.epoch,binding:identity.binding,headSeq:0,fence:1,state:{status:'ready'}}));
        if(frame.type==='query')queueMicrotask(()=>child.send({type:'operations',operations:frame.opIds.map(opId=>({opId,status:'not_found'}))}));
      }
    });
    children.push(child);return child;
  };
  const link=createDurableLink({identity,launchSpec:{command:'fake',args:[],bootstrap:{v:1,type:'bootstrap'}},spawn,retryDelays:[5],closeGraceMs:1000,
    ...(grouped?{kill:killProcess}:{}),...options});
  t.after(()=>link.close());
  return {link,children,signals,ignoresTerm,
    linger:pid=>counts.set(pid,count(pid)+1),leave,
    deny(value){denied=value;},unreapable(value){unreapable=value;}};
}

test('close waits for the SSH process to really exit, and an orderly exit is not killed',{timeout:5000},async t=>{
  const f=harness(t);await f.link.start();const child=f.children[0];f.ignoresTerm.add(child.pid);
  let returned=false;const closing=f.link.close().then(()=>returned=true);
  await settle(30);
  assert.equal(returned,false,'close has not returned while the process lives');
  assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM']],'the whole group was asked to leave');
  child.exit();await closing;
  assert.equal(returned,true);
  assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM']],'a process that left on its own is never killed');
});

test('a group that outlives its child is waited for, and a member that leaves on its own is not killed',{timeout:5000},async t=>{
  const f=harness(t);await f.link.start();const child=f.children[0];f.ignoresTerm.add(child.pid);
  let returned=false;const closing=f.link.close().then(()=>returned=true);
  await settle(30);f.linger(child.pid);child.exit();await settle(30);
  assert.equal(returned,false,'the child closed; a member of its group is still there');
  f.leave(child.pid);const began=Date.now();await closing;
  assert.equal(returned,true);assert.ok(Date.now()-began<500,'the probe saw the group empty well before the grace ended');
  assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM']],'nothing was killed');
});

test('a group that ignores TERM is killed once after the grace, and close returns once that kill took effect',{timeout:5000},async t=>{
  const f=harness(t,{closeGraceMs:60});await f.link.start();const child=f.children[0];f.ignoresTerm.add(child.pid);
  const began=Date.now();await f.link.close();const waited=Date.now()-began;
  assert.ok(waited>=50,'the grace was given to TERM first');assert.ok(waited<600,'and the whole wait stayed well within twice the grace');
  assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM'],[-child.pid,'SIGKILL']]);
  const seen=f.signals.length;await settle(80);
  assert.equal(f.signals.length,seen,'every timer of the terminated group is cleared once it is gone');
});

test('a group even SIGKILL cannot reap stops the wait at twice the grace, and its timers are cleaned',{timeout:5000},async t=>{
  const f=harness(t,{closeGraceMs:60});await f.link.start();const child=f.children[0];f.ignoresTerm.add(child.pid);f.unreapable(true);
  const began=Date.now();await f.link.close();const waited=Date.now()-began;
  assert.ok(waited>=110,'the grace, then the bounded wait after the kill');assert.ok(waited<600);
  assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM'],[-child.pid,'SIGKILL']]);
  const seen=f.signals.length;await settle(80);
  assert.equal(f.signals.length,seen,'no probe and no second kill outlive the wait');
});

test('close waits for the group of an earlier attempt as well as for the current one',{timeout:5000},async t=>{
  const f=harness(t);await f.link.start();const first=f.children[0];f.ignoresTerm.add(first.pid);
  // The ssh process closed on its own — which starts a reconnect — while a member of its group stayed.
  f.linger(first.pid);first.exit();
  await settle(20);assert.ok(f.children.length>=2,'the link reconnected');
  assert.deepEqual(noProbe(f.signals),[[-first.pid,'SIGTERM']],'the member that stayed was asked to leave at once');
  let returned=false;const closing=f.link.close().then(()=>returned=true);
  await settle(30);assert.equal(returned,false,'the current process left on TERM; the earlier group has not');
  f.leave(first.pid);await closing;
  assert.equal(f.children[1].exited,true);
  assert.deepEqual(noProbe(f.signals),[[-first.pid,'SIGTERM'],[-f.children[1].pid,'SIGTERM']]);
});

test('a group whose members cannot be inspected keeps close waiting until it can be seen empty',{timeout:5000},async t=>{
  const f=harness(t);await f.link.start();const child=f.children[0];f.deny(true);f.ignoresTerm.add(child.pid);
  let returned=false;const closing=f.link.close().then(()=>returned=true);
  await settle(30);child.exit();await settle(30);
  assert.equal(returned,false,'a refused probe (EPERM) is a group that may still have members');
  f.deny(false);await closing;
  assert.equal(returned,true);assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM']],'the refused TERM is not an error');
});

test('a child without a process group is waited for through its own close event',{timeout:5000},async t=>{
  const f=harness(t,{grouped:false});await f.link.start();const child=f.children[0];f.ignoresTerm.add(null);
  let returned=false;const closing=f.link.close().then(()=>returned=true);
  await settle(30);assert.equal(returned,false,'the child has not closed yet');
  assert.deepEqual(f.signals,[[null,'SIGTERM']],'its own kill() was asked, and no group was signalled');
  child.exit();await closing;
  assert.deepEqual(f.signals,[[null,'SIGTERM']]);
});

test('a child that leads no process group is signalled itself, and waited for through its own close event',{timeout:5000},async t=>{
  const f=harness(t,{leaderless:true,closeGraceMs:60});await f.link.start();const child=f.children[0];f.ignoresTerm.add(child.pid);
  let returned=false;const closing=f.link.close().then(()=>returned=true);
  await settle(30);assert.equal(returned,false,'the child ignored TERM, so close() is still waiting');
  await closing;assert.equal(returned,true);assert.equal(child.exited,true);
  const sent=f.signals.filter(([,name])=>name!==0);
  assert.deepEqual(sent,[[-child.pid,'SIGTERM'],[child.pid,'SIGTERM'],[-child.pid,'SIGKILL'],[child.pid,'SIGKILL']],'each signal went to the group first, then to the child itself');
});

test('an operation still pending is told the link is detached before close() returns, and a second close() is the same wait',{timeout:5000},async t=>{
  const f=harness(t);await f.link.start();const child=f.children[0];f.ignoresTerm.add(child.pid);
  const pending=f.link.call('prompt',{text:'held',requestId:'held'},{opId:'held'});
  // What a caller holds: the operation's outcome, taken up only once the close it began has returned. Told
  // earlier than that, it would be a rejection nobody is listening to yet.
  const outcome=(async()=>pending)();
  const closing=f.link.close();
  await settle(30);assert.equal(f.link.close(),closing,'a second close() shares the wait of the first');
  child.exit();await closing;
  await assert.rejects(outcome,{code:'remote_detached',message:/Local connection detached/});
  await assert.rejects(f.link.call('prompt',{text:'later',requestId:'later'},{opId:'later'}),{code:'remote_detached'});
});

test('close() after the link failed waits for the process the failure asked to leave',{timeout:5000},async t=>{
  const f=harness(t);await f.link.start();const child=f.children[0];f.ignoresTerm.add(child.pid);
  child.send({type:'fatal',error:{code:'remote_broker_error',message:'the owner failed'}});
  await settle(20);assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM']],'the failure asked the group to leave');
  let returned=false;const closing=f.link.close().then(()=>returned=true);
  await settle(30);assert.equal(returned,false,'close() waits for that same process');
  child.exit();await closing;
  assert.deepEqual(noProbe(f.signals),[[-child.pid,'SIGTERM']],'and asks for nothing more');
});
