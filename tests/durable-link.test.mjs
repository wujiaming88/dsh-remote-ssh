import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createDurableLink} from '../lib/durable-link.js';
const gate=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
// The owner's digest of an operation, as the link computes it: a keyed hash of the canonical arguments.
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const digestOf=(token,method,args)=>createHmac('sha256',createHmac('sha256',token).update('dsh-acp-broker/1 operation digest').digest()).update(canonical({method,args})).digest('hex');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function harness(t,{onFrame,onSpawn,...options}={}){
  const identity={id:randomUUID(),epoch:randomUUID(),token:randomBytes(32).toString('hex'),binding:{generation:'g'}};
  const children=[];
  const spawn=()=>{
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
    child.send=value=>child.stdout.write(JSON.stringify(value)+'\n');
    child.kill=()=>{if(child.killed)return;child.killed=true;child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();queueMicrotask(()=>child.emit('close',null,'SIGTERM'));};
    const index=children.push(child)-1;let input='';
    child.stdin.on('data',chunk=>{
      input+=chunk;let end;
      while((end=input.indexOf('\n'))>=0){
        const frame=JSON.parse(input.slice(0,end));input=input.slice(end+1);
        if(onFrame?.(frame,child,index,identity)===false)continue;
        if(frame.type==='attach')queueMicrotask(()=>child.send({type:'attached',id:identity.id,epoch:identity.epoch,binding:identity.binding,headSeq:0,fence:1,state:{status:'ready'}}));
        if(frame.type==='query')queueMicrotask(()=>child.send({type:'operations',operations:frame.opIds.map(opId=>({opId,status:'not_found'}))}));
      }
    });
    onSpawn?.(child,index);return child;
  };
  const link=createDurableLink({identity,launchSpec:{command:'fake',args:[],bootstrap:{v:1,type:'bootstrap'}},spawn,retryDelays:[5],...options});
  t.after(()=>link.close());return {link,children,identity};
}

test('slow event persistence applies stdout backpressure instead of an unbounded promise queue',{timeout:5000},async t=>{
  const blocked=gate(),drained=gate();let received=0;
  const {link,children}=harness(t,{async onEvent(){received++;if(received===1)await blocked.promise;if(received===400)drained.resolve();}});
  await link.start();
  const wire=Array.from({length:400},(_,index)=>JSON.stringify({type:'event',event:{generation:'g',seq:index+1,text:'x'.repeat(4096)}})+'\n').join('');
  children[0].stdout.write(wire);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(received,1);assert.equal(children[0].stdout.isPaused(),true);
  blocked.resolve();await drained.promise;
  await new Promise(resolve=>setImmediate(resolve));assert.equal(children[0].stdout.isPaused(),false);
});

test('every reconnect has a handshake timeout and stream errors detach only the link',{timeout:5000},async t=>{
  const reconnected=gate();let connections=0;
  const {link,children}=harness(t,{startTimeoutMs:80,
    onFrame(frame,_child,index){if(index===1&&frame.type==='attach')return false;},
    onConnection(value){if(value.state==='connected'&&++connections===2)reconnected.resolve();}});
  await link.start();
  assert.ok(children[0].stdout.listenerCount('error'));assert.ok(children[0].stderr.listenerCount('error'));
  children[0].stdout.emit('error',new Error('broken SSH pipe'));
  await reconnected.promise;
  assert.ok(children.length>=3);assert.equal(children[1].killed,true);
});

test('durable initial attach and every reconnect await Kerberos maintenance',{timeout:5000},async t=>{
  const first=gate(),respawned=gate();let calls=0,failNext=false;
  const {link,children}=harness(t,{profile:{authMethod:'kerberos'},
    beforeSsh:async(_profile,signal)=>{calls++;assert.equal(signal.aborted,false);if(calls===1)await first.promise;if(failNext)throw Object.assign(Error('KDC unavailable'),{code:'kerberos_refresh_failed'});},
    onSpawn(_child,index){if(index===1)respawned.resolve();}});
  const starting=link.start();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);assert.equal(children.length,0);first.resolve();await starting;assert.equal(children.length,1);
  failNext=true;children[0].stdout.emit('error',Error('network reset'));await respawned.promise;
  assert.equal(calls,2);assert.equal(children.length,2);
});

test('closing durable link during credential maintenance cancels without spawning SSH',async t=>{
  const {link,children}=harness(t,{profile:{authMethod:'kerberos'},startTimeoutMs:1000,
    beforeSsh:async(_profile,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('cancelled'),{code:'ssh_cancelled'})),{once:true}))});
  const starting=link.start();await new Promise(resolve=>setImmediate(resolve));await link.close();
  await assert.rejects(starting,{code:'remote_detached'});assert.equal(children.length,0);
});

const wakeSpec=()=>({command:'fake',args:[],bootstrap:{v:1,type:'bootstrap',wake:{epoch:'asleep',headSeq:0},workerSource:'fixture',workerHash:'digest',detachedIdleMs:60000}});
const expired=()=>Object.assign(Error('wake permit expired'),{code:'wake_permit_expired'});

test('wake stderr markers are bounded, split-safe and never report raw text',async t=>{
  const observed=[];
  const h=harness(t,{launchSpec:wakeSpec(),onFrame(frame,child){
    if(frame.type==='attach'){
      child.stderr.write('private noise\n[dsh-acp-wake-stage] wake-agent');
      child.stderr.write('-start 1345\n[dsh-acp-wake-stage] wake-agent-start 735\n');
      child.stderr.write('[dsh-acp-wake-stage] wake-worker-setup 700000\n');
      child.stderr.write('[dsh-acp-wake-stage] wake-helper-ready 0\n');
    }
  }});
  await h.link.start((...p)=>observed.push(p));
  assert.deepEqual(observed.filter(([p])=>p.startsWith('wake-')),[['wake-agent-start',1345],['wake-helper-ready',0]]);
});

test('an expired wake cannot spawn after awaited credentials or write after an interrupted local setup',async t=>{
  const credentials=gate();let usable=true,written=0;
  const beforeSpawn=harness(t,{launchSpec:wakeSpec(),profile:{authMethod:'kerberos'},beforeSsh:()=>credentials.promise,
    beforeWakeCommit(){if(!usable)throw expired();}});
  const waiting=beforeSpawn.link.start();await tick();usable=false;credentials.resolve();
  await assert.rejects(waiting,{code:'wake_permit_expired'});assert.equal(beforeSpawn.children.length,0);
  usable=true;
  const afterSpawn=harness(t,{launchSpec:wakeSpec(),onSpawn(){usable=false;},onFrame(){written++;},
    beforeWakeCommit(){if(!usable)throw expired();}});
  await assert.rejects(afterSpawn.link.start(),{code:'wake_permit_expired'});
  assert.equal(afterSpawn.children[0].killed,true);assert.equal(written,0);
});

test('a disconnected unconfirmed wake is never submitted a second time',async t=>{
  const frames=[];
  const {link,children}=harness(t,{launchSpec:wakeSpec(),onFrame(frame,child){frames.push(frame.type);
    if(frame.type==='attach'){queueMicrotask(()=>child.stdout.emit('error',Error('lost after write')));return false;}}});
  await assert.rejects(link.start(),{code:'remote_wake_unconfirmed'});
  await delay(25);assert.deepEqual(frames,['bootstrap','attach']);assert.equal(children.length,1);
});

const continuationSpec=()=>({command:'fake',args:[],bootstrap:{v:1,type:'bootstrap',wakeContinuation:1}});
const offer=(id,headSeq=0)=>({v:1,type:'wake_offer',id:id.id,epoch:id.epoch,binding:id.binding,generation:'g',headSeq,nonce:'nonce-abcdefghijk'});

test('one link waits for old journal and permit before committing a continuation',async t=>{
  const journal=gate(),allowed=gate(),asking=gate(),sent=[];let selected,persisted=false;
  const nextEpoch=randomUUID();
  const {link,children}=harness(t,{launchSpec:continuationSpec(),onEvent:()=>journal.promise,
    async prepareWakeOffer(message){selected=message;asking.resolve();await allowed.promise;return {
      bootstrap:{wake:{epoch:message.epoch,headSeq:message.headSeq,nextEpoch}},persist(){persisted=true;}};},
    onFrame(frame,child,_index,id){sent.push(frame.type);
      if(frame.type==='attach'){child.send({type:'event',event:{generation:'g',seq:1}});child.send(offer(id,1));return false;}
      if(frame.type==='wake_commit'){assert.equal(persisted,true);assert.equal(frame.nonce,selected.nonce);
        child.send({type:'attached',id:id.id,epoch:nextEpoch,binding:id.binding,headSeq:1,fence:1});}
      if(frame.type==='ack')assert.equal(frame.epoch,nextEpoch);
    }});
  const opening=link.start();await tick();assert.equal(selected,undefined);assert.deepEqual(sent,['bootstrap','attach']);
  journal.resolve();await asking.promise;assert.deepEqual(sent,['bootstrap','attach']);
  allowed.resolve();assert.equal((await opening).epoch,nextEpoch);
  assert.equal(children.length,1);assert.deepEqual(sent.slice(0,4),['bootstrap','attach','wake_commit','ack']);
});

test('closing a continuation cancels permit admission without committing',async t=>{
  const asking=gate(),decline=gate(),sent=[];
  const {link,children}=harness(t,{launchSpec:continuationSpec(),
    async prepareWakeOffer(_message,{signal}){signal.addEventListener('abort',()=>decline.resolve(),{once:true});asking.resolve();await decline.promise;},
    onFrame(frame,child,_index,id){sent.push(frame.type);if(frame.type==='attach'){child.send(offer(id));return false;}}});
  const opening=link.start();await asking.promise;await link.close();await decline.promise;
  await assert.rejects(opening,{code:'remote_detached'});assert.deepEqual(sent,['bootstrap','attach']);assert.equal(children.length,1);
});

test('an unmatched continuation cursor never reaches permit or persistence',async t=>{
  let asked=0;
  const {link,children}=harness(t,{launchSpec:continuationSpec(),prepareWakeOffer(){asked++;},
    onFrame(frame,child,_index,id){if(frame.type==='attach'){child.send(offer(id,1));return false;}}});
  await assert.rejects(link.start(),{code:'remote_wake_invalid'});assert.equal(asked,0);assert.equal(children.length,1);
});

test('a lost continuation commit is never resent on a second link',async t=>{
  const sent=[];let durable=false;
  const {link,children}=harness(t,{launchSpec:continuationSpec(),prepareWakeOffer(message){return {
    bootstrap:{wake:{epoch:message.epoch,headSeq:message.headSeq,nextEpoch:randomUUID()}},persist(){durable=true;}};},
    onFrame(frame,child,_index,id){sent.push(frame.type);
      if(frame.type==='attach'){child.send(offer(id));return false;}
      if(frame.type==='wake_commit'){assert.equal(durable,true);queueMicrotask(()=>child.stdout.emit('error',Error('lost after commit')));}
    }});
  await assert.rejects(link.start(),{code:'remote_wake_unconfirmed'});await delay(25);
  assert.deepEqual(sent,['bootstrap','attach','wake_commit']);assert.equal(children.length,1);
});

test('expiry during durable write rolls back the unsent intent',async t=>{
  let elapsed=false,rollbacks=0,frames=0;
  const {link}=harness(t,{launchSpec:wakeSpec(),onFrame(){frames++;},
    beforeWakeCommit(){if(elapsed)throw expired();},persistWakeCommit(){elapsed=true;return ()=>{rollbacks++;};}});
  await assert.rejects(link.start(),{code:'wake_permit_expired'});
  assert.deepEqual([rollbacks,frames],[1,0]);
});

test('failure to persist the target never writes the wake bootstrap',async t=>{
  let frames=0;
  const {link,children}=harness(t,{launchSpec:wakeSpec(),onFrame(){frames++;},
    persistWakeCommit(){throw Object.assign(Error('storage unavailable'),{code:'store_unavailable'});}});
  await assert.rejects(link.start(),{code:'store_unavailable'});
  assert.equal(children[0].killed,true);assert.equal(frames,0);
});

test('a different new epoch cannot confirm a pinned wake',async t=>{
  const launchSpec=wakeSpec();launchSpec.bootstrap.wake.nextEpoch=randomUUID();
  let persisted=0;const {link}=harness(t,{launchSpec,onIdentity(){persisted++;}});
  await assert.rejects(link.start(),{code:'remote_binding_mismatch'});
  assert.equal(persisted,0);
});

test('the old sleeping epoch cannot confirm a replacement',async t=>{
  let persisted=0;
  const {link,children}=harness(t,{launchSpec:wakeSpec(),onIdentity(){persisted++;},onFrame(frame,child,_index,id){
    if(frame.type!=='attach')return;
    child.send({type:'attached',id:id.id,epoch:'asleep',binding:id.binding,headSeq:0,fence:1});return false;
  }});
  await assert.rejects(link.start(),{code:'remote_binding_mismatch'});
  assert.equal(persisted,0);assert.equal(children.length,1);
});

test('a confirmed wake reconnects to the authenticated epoch without replaying the mutation or checking the old permit',async t=>{
  const boot=[],resumed=gate();let usable=true;
  const {link,children,identity}=harness(t,{launchSpec:wakeSpec(),beforeWakeCommit(){if(!usable)throw expired();},
    onFrame(frame,_child,index){if(frame.type==='bootstrap')boot.push(frame);if(index===1&&frame.type==='ack')resumed.resolve();}});
  await link.start();usable=false;children[0].stdout.emit('error',Error('lost after confirmation'));
  await Promise.race([resumed.promise,delay(1000).then(()=>assert.fail('expected attach-only reconnect'))]);
  assert.equal(boot.length,2);assert.equal(boot[0].wake.epoch,'asleep');assert.equal(boot[1].identity.epoch,identity.epoch);
  for(const key of ['wake','workerSource','workerHash','detachedIdleMs'])assert.equal(Object.hasOwn(boot[1],key),false);
});

test('operation input is immutable and a result for another payload never settles it as success',async t=>{
  const sent=gate();
  const {link}=harness(t,{onFrame(frame,child){if(frame.type==='call'){sent.resolve(frame);child.send({type:'result',opId:frame.opId,digest:'not-the-same-arguments',ok:true,value:'wrong task'});}}});
  const args={text:'original',requestId:'one'};
  const operation=link.call('prompt',args,{opId:'one'});args.text='mutated';
  assert.equal((await sent.promise).args.text,'original');
  await assert.rejects(operation,{code:'operation_conflict'});
});

test('bounded outbox refuses additional operations without dropping existing identities',async t=>{
  const {link}=harness(t,{onFrame(frame){if(frame.type==='attach')return false;}});
  for(let index=0;index<1024;index++)void link.call('prompt',{text:'queued',requestId:String(index)},{opId:String(index)});
  await assert.rejects(link.call('prompt',{text:'overflow'},{opId:'overflow'}),{code:'remote_outbox_full'});
  await link.close();
});

test('a first attach given a wait of its own gives up after that wait',{timeout:5000},async t=>{
  // An Agent whose start is declared to take minutes: the launcher keeps waiting, and so must this first attach.
  const silent=harness(t,{firstAttachTimeoutMs:60,onFrame(){return false;}});
  const began=Date.now();
  await assert.rejects(silent.link.start(),error=>error.code==='remote_attach_timeout');
  assert.ok(Date.now()-began<2500,'it waited for that wait, not for the usual 75 s');
});

// A stand-in reconnect gate (lib/reconnect-gate.js): each wait is recorded, and granted when the test says so.
function gateHarness(){const turns=[];return {turns,reconnectGate:{waitForTurn(key,retry,{retryDelays,signal}){const turn={key,retry,retryDelays,signal,released:false};turns.push(turn);return new Promise(resolve=>{turn.grant=()=>resolve(()=>{turn.released=true;});});}}};}

test('with a reconnect gate a dropped link attaches again only once the host grants its turn, and holds it until that attach answers',{timeout:5000},async t=>{
  const {turns,reconnectGate}=gateHarness();
  const {link,children}=harness(t,{reconnectGate,reconnectKey:'host|user|22'});
  await link.start();
  children[0].stdout.emit('error',Error('network reset'));
  await tick();
  assert.equal(turns.length,1);assert.equal(turns[0].retry,0);assert.equal(turns[0].key,'host|user|22');assert.deepEqual(turns[0].retryDelays,[5]);assert.equal(turns[0].signal.aborted,false);
  assert.equal(children.length,1,'nothing attaches before the turn is granted');
  turns[0].grant();await tick();
  assert.equal(children.length,2,'the link attached again once the turn was granted');
  await tick();
  assert.equal(turns[0].released,true,'the turn went back once the new attach answered');
});

test('the link reports how long it was gone once it is back, and nothing for a first attach',{timeout:5000},async t=>{
  const {turns,reconnectGate}=gateHarness();const reported=[];
  const {link,children}=harness(t,{reconnectGate,reconnectKey:'host|user|22',onReconnected:ms=>reported.push(ms)});
  await link.start();
  assert.deepEqual(reported,[],'a first attach is not a recovery');
  children[0].stdout.emit('error',Error('network reset'));
  await tick();
  assert.deepEqual(reported,[],'nothing is reported while the link is down');
  turns[0].grant();await tick();await tick();
  assert.equal(children.length,2);
  assert.equal(reported.length,1,'the recovery is reported once the link is back');
  assert.ok(Number.isFinite(reported[0])&&reported[0]>=0,'as the milliseconds the person was without the link');
});

// A report that throws is not the link's to fail: the recovery stands.
test('a recovery report that throws does not fail the recovered link',{timeout:5000},async t=>{
  const {turns,reconnectGate}=gateHarness();
  const {link,children}=harness(t,{reconnectGate,reconnectKey:'host|user|22',onReconnected:()=>{throw new Error('reporter broke');}});
  await link.start();
  children[0].stdout.emit('error',Error('network reset'));
  await tick();
  turns[0].grant();await tick();await tick();
  assert.equal(children.length,2);
  assert.equal(turns[0].released,true,'the turn went back once the recovered attach answered, as for any recovery');
});

test('a turn the host grants after the link closed is given back at once, and nothing attaches', { timeout: 5000 }, async t => {
  const { turns, reconnectGate } = gateHarness();
  const { link, children } = harness(t, { reconnectGate, reconnectKey: 'h' });
  await link.start();
  children[0].stdout.emit('error', Error('network reset'));
  await tick();
  await link.close();
  turns[0].grant(); await tick();
  assert.equal(turns[0].released, true, 'the turn is not held by a link that closed');
  assert.equal(children.length, 1, 'no attach was started for it');
});

test('a reconnect wait ended by the gate itself fails the link; one ended by closing the link does not', { timeout: 5000 }, async t => {
  let waits = 0;
  const reconnectGate = { waitForTurn(_key, _retry, { signal }) { waits++; return new Promise((_resolve, reject) => {
    if (waits === 1) signal.addEventListener('abort', () => reject(Object.assign(Error('reconnect cancelled'), { code: 'reconnect_cancelled' })), { once: true });
    else reject(Object.assign(Error('no attempt left'), { code: 'reconnect_exhausted' }));
  }); } };
  const states = [];
  const { link, children } = harness(t, { reconnectGate, reconnectKey: 'h', onConnection: value => states.push(value.state) });
  await link.start();
  children[0].stdout.emit('error', Error('network reset'));
  await tick(); await link.close();
  assert.equal(waits, 1); assert.ok(!states.includes('error'), 'closing the link while it waits is not a failure of the link');
  const other = harness(t, { reconnectGate, reconnectKey: 'h', onConnection: value => states.push(value.state) });
  await other.link.start();
  other.children[0].stdout.emit('error', Error('network reset'));
  await tick(); await tick();
  assert.equal(waits, 2); assert.ok(states.includes('error'), 'a gate that gives up fails the link');
  await assert.rejects(other.link.call('prompt', { text: 'late', requestId: 'late' }, { opId: 'late' }), { code: 'remote_detached' });
});

test('after a reconnect, an operation whose outcome the owner no longer knows is rejected as unknown, and one it still holds is answered by its later result', { timeout: 5000 }, async t => {
  const { link, children, identity } = harness(t, { onFrame(frame, child, index) {
    if (index !== 1 || frame.type !== 'query') return;
    const digest = opId => digestOf(identity.token, 'prompt', { text: opId, requestId: opId });
    queueMicrotask(() => child.send({ type: 'operations', operations: [{ opId: 'unknown', status: 'unknown', digest: digest('unknown') }, { opId: 'held', status: 'pending', digest: digest('held') }] }));
    return false;
  } });
  await link.start();
  const unknown = link.call('prompt', { text: 'unknown', requestId: 'unknown' }, { opId: 'unknown' });
  const held = link.call('prompt', { text: 'held', requestId: 'held' }, { opId: 'held' });
  children[0].stdout.emit('error', Error('network reset'));
  for (let tries = 0; children.length < 2 && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, 20));
  await assert.rejects(unknown, { code: 'remote_outcome_unknown', message: /was not resent/ });
  children[1].send({ type: 'result', opId: 'held', ok: true, value: 'kept', digest: digestOf(identity.token, 'prompt', { text: 'held', requestId: 'held' }) });
  assert.equal(await held, 'kept', 'the operation the owner still held was neither resent nor dropped');
});

test('a stdio that refuses one operation fails that operation alone, and the link goes on', { timeout: 5000 }, async t => {
  let refuse = true;
  const { link, children, identity } = harness(t, { onSpawn(child) { const write = child.stdin.write.bind(child.stdin); child.stdin.write = (chunk, callback) => { if (refuse && String(chunk).includes('"type":"call"')) throw Error('stdio refused the write'); return write(chunk, callback); }; } });
  await link.start();
  await assert.rejects(link.call('prompt', { text: 'one', requestId: 'one' }, { opId: 'one' }), /^Error: stdio refused the write$/);
  refuse = false;
  const two = link.call('prompt', { text: 'two', requestId: 'two' }, { opId: 'two' });
  children[0].send({ type: 'result', opId: 'two', ok: true, value: 'two', digest: digestOf(identity.token, 'prompt', { text: 'two', requestId: 'two' }) });
  assert.equal(await two, 'two', 'the link is still attached, and the refused operation is not retried behind the caller');
});

test('a spawn that fails ends the link with that failure and starts nothing', { timeout: 5000 }, async t => {
  const { link, children } = harness(t, { spawn() { throw Error('ssh could not be started'); } });
  await assert.rejects(link.start(), /^Error: ssh could not be started$/);
  assert.equal(children.length, 0);
  await assert.rejects(link.call('prompt', { text: 'late', requestId: 'late' }, { opId: 'late' }), { code: 'remote_detached' });
});
