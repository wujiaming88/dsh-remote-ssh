import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {randomBytes,randomUUID} from 'node:crypto';
import {createDurableLink} from '../lib/durable-link.js';

const gate=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
const settle=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,ms=2000){const end=performance.now()+ms;while(!predicate()){if(performance.now()>end)throw new Error('condition was not reached');await settle(2);}}
const queries=child=>child.frames.filter(frame=>frame.type==='query').length;
const events=count=>Array.from({length:count},(_,index)=>JSON.stringify({type:'event',event:{generation:'g',seq:index+1,text:'x'.repeat(4096)}})+'\n').join('');

// A stand-in ssh whose owner attaches at once and answers queries while owner.answer holds.
// Time is a dial: the link sees it advance only when the test turns it.
function harness(t,options={}){
  const identity={id:randomUUID(),epoch:randomUUID(),token:randomBytes(32).toString('hex'),binding:{generation:'g'}};
  const owner={answer:true},children=[],connections=[];let time=0;
  const spawn=()=>{
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.frames=[];
    child.send=value=>child.stdout.write(JSON.stringify(value)+'\n');
    child.kill=()=>{if(child.killed)return;child.killed=true;child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();queueMicrotask(()=>child.emit('close',null,'SIGTERM'));};
    let input='';
    child.stdin.on('data',chunk=>{
      input+=chunk;let end;
      while((end=input.indexOf('\n'))>=0){
        const frame=JSON.parse(input.slice(0,end));input=input.slice(end+1);child.frames.push(frame);
        if(frame.type==='attach')queueMicrotask(()=>child.send({type:'attached',id:identity.id,epoch:identity.epoch,binding:identity.binding,headSeq:0,fence:1,state:{status:'ready'}}));
        if(frame.type==='query'&&owner.answer)queueMicrotask(()=>child.send({type:'operations',operations:frame.opIds.map(opId=>({opId,status:'not_found'}))}));
      }
    });
    children.push(child);return child;
  };
  const link=createDurableLink({identity,launchSpec:{command:'fake',args:[],bootstrap:{v:1,type:'bootstrap'}},spawn,retryDelays:[60000],
    heartbeatMs:5,heartbeatTimeoutMs:1000,probeTimeoutMs:40,now:()=>time,
    onConnection:value=>connections.push(value),...options});
  t.after(()=>link.close());
  // The attached frame's completion lands a few microtasks after start() answers.
  return {link,children,connections,owner,async start(){await link.start();await settle(5);},advance(ms){time+=ms;}};
}
const reconnected=f=>f.connections.find(value=>value.state==='reconnecting');
// Frames stopped completing long ago while the socket keeps delivering bytes.
function suspect(f){
  const child=f.children[0],before=queries(child);
  f.advance(2000);child.stdout.write('\n');
  return {child,before};
}

test('bytes that never form a frame keep the link, and the owner\'s answer to the probe clears the suspicion',{timeout:5000},async t=>{
  const f=harness(t,{probeTimeoutMs:500});await f.start();
  const owner=f.owner;owner.answer=false;
  const {child,before}=suspect(f);
  const noise=setInterval(()=>child.stdout.write('\n'),3);t.after(()=>clearInterval(noise));
  await until(()=>queries(child)===before+1);
  await settle(25);
  assert.equal(queries(child),before+1,'one probe is out; no keepalive follows it until it is answered');
  child.send({type:'operations',operations:[]});
  await until(()=>queries(child)>before+1);
  await settle(550);
  assert.equal(reconnected(f),undefined,'an answered probe is not a failed one');
  owner.answer=true;await f.link.query([]);
});

test('a probe the owner does not answer disconnects with the heartbeat timeout',{timeout:5000},async t=>{
  const f=harness(t);await f.start();
  f.owner.answer=false;const {child}=suspect(f);
  await until(()=>reconnected(f));
  assert.equal(reconnected(f).code,'remote_heartbeat_timeout');assert.equal(child.killed,true);
  assert.equal(f.children.length,1,'the retry is a minute away');
});

test('a silent socket is disconnected by the timeout without a probe',{timeout:5000},async t=>{
  const f=harness(t);await f.start();
  const child=f.children[0];f.owner.answer=false;
  f.advance(2000);const before=queries(child);
  await until(()=>reconnected(f));
  assert.equal(reconnected(f).code,'remote_heartbeat_timeout');
  assert.equal(queries(child),before,'nothing was asked of a socket that had been silent for a full timeout');
});

test('wall-clock changes neither look like a stall nor hide one',{timeout:5000},async t=>{
  const f=harness(t);await f.start();
  const real=Date.now;t.after(()=>{Date.now=real;});
  Date.now=()=>real()+3600_000;
  await settle(40);
  assert.equal(reconnected(f),undefined,'an hour of wall-clock jump is not a silent socket');
  f.owner.answer=false;Date.now=()=>real()-3600_000;
  f.advance(2000);
  await until(()=>reconnected(f));
  assert.equal(reconnected(f).code,'remote_heartbeat_timeout','an hour of wall-clock rollback does not hide one');
});

test('backpressure the link applied itself is not a dead socket',{timeout:5000},async t=>{
  const blocked=gate();let calls=0;
  const f=harness(t,{onEvent(){if(++calls===1)return blocked.promise;}});await f.start();
  const child=f.children[0];f.owner.answer=false;
  child.stdout.write(events(400));
  await settle(20);assert.equal(child.stdout.isPaused(),true);
  f.advance(2000);const before=queries(child);
  await settle(60);
  assert.equal(reconnected(f),undefined);assert.equal(queries(child),before,'a stream this link paused is not asked anything');
  // The drain ends with new bytes on the socket, as it would in a live connection.
  child.stdout.write('\n');blocked.resolve();
  await until(()=>!child.stdout.isPaused());await settle(40);
  assert.equal(reconnected(f),undefined);
});

test('a probe that times out behind the link\'s own backpressure waits for the Host instead of disconnecting',{timeout:5000},async t=>{
  const blocked=gate();let calls=0;
  const f=harness(t,{probeTimeoutMs:200,onEvent(){if(++calls===1)return blocked.promise;}});await f.start();
  f.owner.answer=false;const {child,before}=suspect(f);
  await until(()=>queries(child)>before);
  child.stdout.write(events(400));
  await settle(20);assert.equal(child.stdout.isPaused(),true);
  await settle(230);
  assert.equal(reconnected(f),undefined,'the answer may be waiting behind bytes this link has not read');
  blocked.resolve();
  await until(()=>!child.stdout.isPaused());await settle(40);
  assert.equal(reconnected(f),undefined);
});
