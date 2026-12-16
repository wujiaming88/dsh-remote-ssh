import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SessionClient} from '../src/client/session.js';
import {SessionClientPool} from '../src/client/session-pool.js';
import {ComposerSession} from '../src/client/composer-session.js';
import {api,stream} from '../src/client/api.js';
import {connectionGraceRemaining,SYNC_GRACE_MS} from '../src/client/stream-view-model.js';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const backend=id=>({sessionId:id,remote:true,workspace:{id:'w',profileId:'p',mirrorPath:'/local',remotePath:'/remote'},cwd:'/local',remoteCwd:'/remote',backend:{type:'claude'},binding:null});
const snapshot=id=>({id:`acp:${id}`,sessionId:id,status:'ready',busy:false,pendingPermissions:[],pendingElicitations:[],config:{},capabilities:{}});
const ev=(seq,patch={})=>({generation:'g',seq,sessionId:'a',...patch});
function harness(t,options={}) {
  const calls=[],streams=[],timers=new Map(),data=new Map();let timerId=0;
  const later=(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id;};
  const cancel=id=>timers.delete(id);
  const storage={getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)};
  const api=async(method,args,signal)=>{
    calls.push({method,args,signal});
    if(options.api){const value=await options.api(method,args,signal);if(value!==undefined)return value;}
    const id=args.dshSessionId||args.id?.slice(4)||'a',session=snapshot(id);
    if(method==='acpEvents')return {ok:true,session,events:[],cursor:{generation:'g',seq:0},oldestSeq:0,hasEarlier:false};
    return {ok:true,session};
  };
  const stream=(method,args,signal,emit)=>{
    calls.push({method,args,signal});
    if(options.stream){const value=options.stream(method,args,signal,emit);if(value!==undefined)return value;}
    return new Promise((resolve,reject)=>{
      const row={method,args,signal,emit,resolve,reject};streams.push(row);
      const abort=()=>{if(!options.deferAbortRejection)reject(Object.assign(new Error('Browser subscription detached'),{code:'cancelled'}));};
      if(signal.aborted){abort();return;}
      signal.addEventListener('abort',abort,{once:true});
      if(method==='acpAttach'&&!options.manualAttach)emit({type:'replay',reset:false});
    });
  };
  const pool=new SessionClientPool({storage,setTimeout:later,clearTimeout:cancel,...options,
    createClient:(b,deps)=>new SessionClient(b,{...deps,api,stream,setTimeout:later,clearTimeout:cancel})});
  t.after(async()=>{pool.dispose();await tick();});
  async function acquire(id){const lease=pool.acquire(typeof id==='string'?backend(id):id);await lease.client.connect();return lease;}
  async function fire(ms){const matches=[...timers].filter(([,timer])=>timer.ms===ms);assert.ok(matches.length,`missing ${ms}ms timer`);for(const [id,timer] of matches){timers.delete(id);timer.fn();}await tick();}
  const attached=id=>streams.filter(s=>s.method==='acpAttach'&&s.args.id===`acp:${id}`).at(-1);
  return {pool,calls,streams,timers,data,acquire,fire,attached};
}

test('A → B → A reuses a healthy client, transcript and one attach without replaying startup',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').emit(ev(1,{type:'text',text:'retained'}));
  a.release();const b=await h.acquire('b');b.release();const back=await h.acquire('a');
  assert.equal(back.client,a.client);assert.equal(back.client.state.items[0].text,'retained');assert.equal(back.client.state.connected,true);
  assert.equal(h.calls.filter(c=>c.method==='acpStart'&&c.args.dshSessionId==='a').length,1);
  assert.equal(h.streams.filter(s=>s.method==='acpAttach'&&s.args.id==='acp:a').length,1);
});
// A reader that comes back from the pool waits for its subscription again. Measured from the moment that
// subscription was closed on leaving, the grace window (stream-view-model.js) is long over by the return, and every
// return to a conversation opened on a notice for the few hundred milliseconds the attach took. The window starts at
// the return instead.
test('a reader taken back from the pool waits from its return: the grace window of its re-attach starts again',async t=>{
  const pending=harness(t,{manualAttach:true}),first=await pending.acquire('a');
  const away=Date.now()-60000;
  first.client.suspend();first.client.state={...first.client.state,connectingAt:away};
  assert.equal(connectionGraceRemaining(first.client.state,{now:()=>away+60001}),0,'before the return the window is over');
  first.client.resume();
  const fresh=connectionGraceRemaining(first.client.state,{now:()=>Date.now()+1});assert.ok(fresh>=SYNC_GRACE_MS-50&&fresh<=SYNC_GRACE_MS,'from the return it starts again: '+fresh);
  const live=harness(t),second=await live.acquire('a');
  assert.equal(second.client.state.connected,true);
  second.client.suspend();
  assert.equal(typeof second.client.state.disconnectedAt,'number','leaving closes the subscription');
  second.client.state={...second.client.state,disconnectedAt:away};
  assert.equal(connectionGraceRemaining(second.client.state,{now:()=>away+60001}),0);
  second.client.resume();
  const again=connectionGraceRemaining(second.client.state,{now:()=>Date.now()+1});assert.ok(again>=SYNC_GRACE_MS-50&&again<=SYNC_GRACE_MS,'from the return it starts again: '+again);
  const settled=harness(t),third=await settled.acquire('a');
  third.client.suspend();third.client.state={...third.client.state,disconnectedAt:null,connectingAt:null};
  third.client.resume();
  assert.equal(connectionGraceRemaining(third.client.state,{now:()=>Date.now()+60000}),null,'a live reader that never waited owes no window and no notice');
});
test('pool forwards the durable DSH Session id when its remote root turn starts',async t=>{
  const starts=[],h=harness(t,{onTurnStart:id=>starts.push(id)}),a=await h.acquire('a');h.attached('a').emit(ev(1,{type:'turn_start',turnId:'t'}));
  assert.deepEqual(starts,['a']);a.release();
});

test('StrictMode release/reacquire cancels idle disposal and retains one subscription',async t=>{
  const h=harness(t),first=await h.acquire('a');first.release();first.release();
  const second=await h.acquire('a');assert.equal(second.client,first.client);
  assert.equal([...h.timers.values()].filter(v=>v.ms===600000).length,0);
  assert.equal(h.streams.length,1);assert.equal(h.pool.entries.get('a').leases,1);
});
test('LRU keeps two live subscriptions, suspends detached readers and preserves their drafts and attachments',async t=>{
  const h=harness(t),a=await h.acquire('a');
  a.client.composer.setDraft('unsent');a.client.composer.setAttachments([{id:'file',name:'notes.txt',text:'kept'}]);a.release();
  const b=await h.acquire('b');b.release();const c=await h.acquire('c');
  assert.equal(h.pool.entries.size,2);assert.equal(a.client.disposed,false);assert.equal(a.client.suspended,true);assert.equal(h.attached('a').signal.aborted,true);
  assert.ok(!h.calls.some(c=>['acpCancel','acpClose'].includes(c.method)));
  c.release();const restored=await h.acquire('a');assert.equal(restored.client,a.client);
  assert.equal(restored.client.composer.getSnapshot().draft,'unsent');assert.equal(restored.client.composer.getSnapshot().attachments[0].text,'kept');
});
test('the Session image loader survives suspension and is disposed only with its client binding',async t=>{
  const h=harness(t),a=await h.acquire('a'),loader=a.client.imageLoader,dispose=loader.dispose;let calls=0;
  loader.dispose=()=>{calls++;dispose();};
  a.release();const b=await h.acquire('b');b.release();const c=await h.acquire('c');c.release();
  assert.equal(a.client.suspended,true);assert.equal(calls,0);
  const restored=await h.acquire('a');assert.equal(restored.client.imageLoader,loader);assert.equal(calls,0);
  restored.release();h.pool.dispose();assert.equal(calls,1);
});

test('idle expiry closes only the browser subscription and return resumes the retained transcript',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').emit(ev(1,{type:'text',text:'retained'}));a.release();await h.fire(600000);
  assert.equal(h.pool.peek(backend('a')),a.client);assert.equal(a.client.disposed,false);assert.equal(a.client.suspended,true);assert.equal(h.attached('a').signal.aborted,true);
  const back=await h.acquire('a');assert.equal(back.client,a.client);assert.equal(back.client.state.items[0].text,'retained');
  assert.equal(h.calls.filter(c=>c.method==='acpStart'&&c.args.dshSessionId==='a').length,1);
  assert.equal(h.calls.filter(c=>c.method==='acpEvents'&&c.args.id==='acp:a').length,1);
  assert.equal(h.streams.filter(s=>s.method==='acpAttach'&&s.args.id==='acp:a').length,2);
  const b=await h.acquire('b');h.pool.dispose();await tick();
  assert.equal(b.client.disposed,true);assert.equal(h.timers.size,0);
  assert.throws(()=>h.pool.acquire(backend('c')),/disposed/);
});
test('suspended retention is bounded and disposing the overflow still closes only browser state',async t=>{
  const h=harness(t,{maxSuspended:1}),a=await h.acquire('a');a.release();
  const b=await h.acquire('b');b.release();const c=await h.acquire('c');c.release();
  assert.equal(a.client.suspended,true);
  const d=await h.acquire('d');d.release();
  assert.equal(a.client.disposed,true);assert.equal(b.client.suspended,true);
  assert.equal(h.pool.suspended.size,1);assert.equal(h.pool.entries.size,2);
  assert.ok(!h.calls.some(call=>['acpCancel','acpClose'].includes(call.method)));
});
test('an immediate return cannot let the aborted subscription clear or retry the new attachment',async t=>{
  const h=harness(t),a=await h.acquire('a');a.release();
  const idle=[...h.timers].find(([,timer])=>timer.ms===600000);assert.ok(idle);
  h.timers.delete(idle[0]);idle[1].fn();
  const back=await h.acquire('a');await tick();
  assert.equal(back.client,a.client);assert.equal(back.client.state.connected,true);
  assert.equal(h.streams.filter(row=>row.method==='acpAttach'&&!row.signal.aborted).length,1);
  assert.equal([...h.timers.values()].some(timer=>timer.ms===1000),false);
});
test('a binding change while suspended disposes stale transcript and uncertain composer state',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').emit(ev(1,{type:'text',text:'private old binding'}));
  a.client.composer.setDraft('do not transfer');a.release();
  const b=await h.acquire('b');b.release();const c=await h.acquire('c');c.release();assert.equal(a.client.suspended,true);
  const replacement=await h.acquire({...backend('a'),binding:{id:'replacement'}});
  assert.notEqual(replacement.client,a.client);assert.equal(a.client.disposed,true);
  assert.equal(replacement.client.state.items.length,0);assert.equal(replacement.client.composer.getSnapshot().draft,'');
});
test('canonical path refinement cannot strand a connected binding behind the client loading gate',async t=>{
  const h=harness(t),initial={...backend('a'),workspace:{...backend('a').workspace,remotePath:'~'},remoteCwd:'~',binding:{...snapshot('a'),remotePath:'~'}};
  const first=await h.acquire(initial);first.client.composer.setDraft('retained');
  first.client.state={...first.client.state,binding:{...first.client.state.binding,remotePath:'/remote'}};
  const refined={...initial,workspace:{...initial.workspace,remotePath:'/remote'},remoteCwd:'/remote',canonicalRemotePath:'/remote',binding:{...initial.binding,remotePath:'/remote'}};
  assert.equal(h.pool.peek(refined),first.client);
  const second=h.pool.acquire(refined);assert.equal(second.client,first.client);assert.equal(second.client.composer.getSnapshot().draft,'retained');
  assert.equal(h.pool.peek({...refined,binding:{...refined.binding,id:'replacement'}}),null);
});
test('mutable mode/model and null-to-created binding preserve identity; changed bindings do not',async t=>{
  const h=harness(t),a=await h.acquire('a');a.release();
  const changed={...backend('a'),backend:{type:'claude',model:'new',permission:'plan'},binding:{id:'acp:a'}};
  const same=await h.acquire(changed);assert.equal(same.client,a.client);same.release();
  const other=await h.acquire({...changed,binding:{id:'replacement'}});assert.notEqual(other.client,a.client);assert.equal(a.client.disposed,true);
});
test('profile/workspace identity changes never reuse an older projected transcript',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').emit(ev(1,{type:'text',text:'old workspace'}));a.release();
  const b=await h.acquire({...backend('a'),workspace:{...backend('a').workspace,profileId:'different'}});
  assert.notEqual(a.client,b.client);assert.equal(b.client.state.items.length,0);
});
test('an ACK received while UI is detached reconciles draft and attachments before remount',async t=>{
  const h=harness(t),a=await h.acquire('a'),draft=a.client.composer;
  draft.setDraft('hello');draft.setAttachments([{id:'file',name:'n.txt',text:'body'}]);
  const pending=a.client.sendDraft();await tick();const prompt=h.streams.find(s=>s.method==='acpPrompt');a.release();
  h.attached('a').emit(ev(1,{type:'request_ack',requestId:prompt.args.requestId}));
  assert.equal(draft.pending,null);assert.equal(draft.getSnapshot().sending,false);assert.equal(draft.getSnapshot().draft,'');
  assert.deepEqual(draft.getSnapshot().attachments,[]);assert.equal(h.data.get('remote-acp.draft.v3.a'),'');
  const back=await h.acquire('a');assert.equal(back.client.composer,draft);
  prompt.resolve();await pending;
});
test('uncertain send survives connection eviction and retries the same UUID and original operation',async t=>{
  const h=harness(t),a=await h.acquire('a');a.client.composer.setDraft('hello');
  const first=a.client.sendDraft();await tick();const original=h.streams.find(s=>s.method==='acpPrompt');
  const failed=assert.rejects(first,/lost/);original.reject(new Error('lost acknowledgment'));await failed;
  const requestId=original.args.requestId;a.release();const b=await h.acquire('b');b.release();const c=await h.acquire('c');c.release();
  const back=await h.acquire('a');back.client.publish({running:true});
  const retry=back.client.sendDraft('retry');await tick();const last=h.streams.filter(s=>s.method==='acpPrompt').at(-1);
  assert.equal(last.args.requestId,requestId);assert.equal(h.calls.filter(c=>c.method==='acpSteer').length,0);
  h.attached('a').emit(ev(1,{type:'request_ack',requestId}));last.resolve();await retry;
});
test('ACK does not clear a newer draft or replacement attachment identities',async t=>{
  const h=harness(t),a=await h.acquire('a'),draft=a.client.composer;
  draft.setDraft('old');draft.setAttachments([{id:'old',name:'n',text:'old'}]);
  const send=a.client.sendDraft();await tick();const prompt=h.streams.find(s=>s.method==='acpPrompt');
  draft.setDraft('new');draft.setAttachments([{id:'new',name:'n',text:'new'}]);
  h.attached('a').emit(ev(1,{type:'request_ack',requestId:prompt.args.requestId}));
  assert.equal(draft.getSnapshot().draft,'new');assert.equal(draft.getSnapshot().attachments[0].id,'new');
  prompt.resolve();await send;
});
test('stale completion cannot release a newer attempt for the same pending request',()=>{
  const composer=new ComposerSession('a',null);composer.setDraft('hello');
  const first=composer.begin('prompt');composer.finish(first.request,first.attempt,new Error('unknown'));
  assert.throws(()=>composer.begin('steer'),{code:'submission_mode_locked'});
  const next=composer.begin('prompt');assert.equal(next.request.requestId,first.request.requestId);assert.equal(next.request.kind,'prompt');
  composer.finish(first.request,first.attempt);assert.equal(composer.getSnapshot().sending,true);
  composer.acknowledge(next.request.requestId);assert.equal(composer.getSnapshot().sending,false);
});
test('history replay, empty reset and generation changes cannot disconnect a healthy stream',async t=>{
  const h=harness(t),a=await h.acquire('a'),client=a.client;
  assert.equal(client.state.connected,true);h.attached('a').emit({type:'replay',reset:true,cursor:{generation:'g',seq:0}});
  assert.equal(client.state.connected,true);await client.history(10);assert.equal(client.state.connected,true);
  h.attached('a').emit(ev(2,{type:'text',text:'x',generation:'new'}));assert.equal(client.state.connected,true);
  assert.equal(client.state.everConnected,true);
});
test('attach opening uses its own budget before the established-stream heartbeat starts',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  assert.equal([...h.timers.values()].some(timer=>timer.ms===45000),false,'opening must not be treated as a missed heartbeat');
  assert.equal([...h.timers.values()].some(timer=>timer.ms===120000),true,'opening remains bounded');
  first.emit({type:'replay',reset:false});
  assert.equal([...h.timers.values()].some(timer=>timer.ms===120000),false);
  await h.fire(30000);
  await h.fire(45000);
  assert.equal(first.signal.aborted,true);
  assert.equal(a.client.state.subscriptionDiagnostic.reason,'heartbeat_timeout');
});
test('an actually stalled attach open times out and reattaches without waiting forever',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  await h.fire(120000);
  assert.equal(first.signal.aborted,true);
  assert.equal(a.client.state.subscriptionDiagnostic.reason,'attach_timeout');
  await h.fire(1000);
  assert.notEqual(h.attached('a'),first);
});
test('a probed standby takes over a silent stream before the watchdog disconnects it',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));
  await h.fire(30000);
  const standby=h.attached('a');
  assert.notEqual(standby,first);
  assert.equal(first.signal.aborted,false,'the old stream remains active while the standby opens');
  assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.subscriptionDiagnostic,null);
  standby.emit(ev(2,{type:'text',text:'standby'}));
  assert.equal(first.signal.aborted,true,'only an established standby retires the primary');
  assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.subscriptionDiagnostic,null);
  assert.equal([...h.timers.values()].some(timer=>timer.ms===1000),false,'proactive replacement is not a failure retry');
  standby.emit(ev(3,{type:'text',text:'standby continued'}));
  assert.equal(a.client.state.cursor.seq,3,'a promoted standby keeps consuming frames after its first');
  first.emit(ev(4,{type:'text',text:'late primary'}));
  assert.equal(a.client.state.cursor.seq,3,'a retired primary cannot overwrite the standby cursor');
});
test('primary recovery cancels a pending standby without changing ownership',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));await h.fire(30000);
  const standby=h.attached('a');assert.notEqual(standby,first);
  first.emit(ev(2,{type:'text',text:'recovered'}));
  assert.equal(standby.signal.aborted,true);
  assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.cursor.seq,2);
  assert.equal(a.client.state.subscriptionDiagnostic,null);
});
test('a failed standby probe does not disconnect the still-owned primary',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));await h.fire(30000);
  const standby=h.attached('a');standby.reject(new Error('probe unavailable'));await tick();
  assert.equal(first.signal.aborted,false);
  assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.subscriptionDiagnostic,null);
  assert.equal([...h.timers.values()].some(timer=>timer.ms===1000),false);
});
test('standby authorization denial invalidates the whole client without retaining the primary',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'secret'}));a.client.composer.setDraft('private');await h.fire(30000);
  h.attached('a').reject(Object.assign(new Error('denied'),{code:'remote_access_denied'}));await tick();
  assert.equal(first.signal.aborted,true);assert.equal(a.client.retryBlocked,true);
  assert.equal(a.client.state.items.length,0);assert.equal(a.client.composer.getSnapshot().draft,'');
  assert.equal([...h.timers.values()].some(timer=>timer.ms<=45000),false);
});
test('late denial from a cancelled standby cannot invalidate a recovered primary',async t=>{
  const h=harness(t,{manualAttach:true,deferAbortRejection:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));a.client.composer.setDraft('kept');await h.fire(30000);
  const standby=h.attached('a');first.emit(ev(2,{type:'text',text:'recovered'}));
  assert.equal(standby.signal.aborted,true);assert.equal(a.client.retryBlocked,false);
  standby.reject(Object.assign(new Error('late denial'),{code:'remote_access_denied'}));await tick();
  assert.equal(a.client.retryBlocked,false);assert.equal(first.signal.aborted,false);
  assert.equal(a.client.state.cursor.seq,2);assert.equal(a.client.composer.getSnapshot().draft,'kept');
});
test('suspending during a probe aborts both subscriptions without scheduling recovery',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit({type:'replay',reset:false});await h.fire(30000);const standby=h.attached('a');
  a.client.suspend();await tick();
  assert.equal(first.signal.aborted,true);assert.equal(standby.signal.aborted,true);
  assert.equal([...h.timers.values()].some(timer=>[1000,30000,45000,120000].includes(timer.ms)),false);
});
test('heartbeat is not transcript data and renews the watchdog without changing cursor',async t=>{
  const h=harness(t),a=await h.acquire('a');const before=a.client.state.cursor;
  h.attached('a').emit({type:'heartbeat'});
  assert.equal(a.client.state.cursor,before);assert.equal(a.client.state.items.length,0);assert.equal(a.client.events.size,0);
  assert.equal([...h.timers.values()].filter(v=>v.ms===45000).length,1);
});
test('EOF retries from the newest cursor without repeating start/resume or idling a running turn',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').emit(ev(5,{type:'turn_start',turnId:'t'}));
  h.attached('a').resolve();await tick();assert.equal(a.client.state.connected,false);assert.equal(a.client.state.running,true);
  assert.deepEqual(a.client.state.subscriptionDiagnostic,{reason:'eof',code:null,retryAttempt:1});
  await h.fire(1000);assert.equal(h.attached('a').args.cursor.seq,5);assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.subscriptionDiagnostic,null);
  assert.equal(h.calls.filter(c=>c.method==='acpStart'||c.method==='acpResume').length,1);
});
for(const mode of ['warm','suspended','cold'])test(`Host disconnect and reopen restores long command rosters without duplicates (${mode} client)`,async t=>{
  const initial=Array.from({length:48},(_,i)=>({name:`skill-${i}`,description:'中文说明 / mixed English '.repeat(30)}));
  let roster=initial;
  const cursor={generation:'g',seq:10};
  const restored=()=>({...snapshot('a'),transportState:'connected',cursor,commands:roster});
  const h=harness(t,{maxSuspended:mode==='cold'?0:12,api:(method,args)=>{
    if(method==='acpResume'&&args.id==='acp:a')return {ok:true,session:restored()};
    if(method==='acpEvents'&&args.id==='acp:a')return {ok:true,session:restored(),events:[ev(10,{type:'text',text:'retained history'})],cursor,oldestSeq:10,hasEarlier:true};
  }});
  const a=await h.acquire('a');a.client.composer.setDraft('/');
  const original=h.attached('a');
  original.emit({type:'snapshot',state:{...restored(),transportState:'disconnected'}});
  assert.equal(a.client.state.binding.transportState,'disconnected');
  original.reject(new Error('Host network disconnected'));await tick();
  assert.equal(a.client.state.connected,false);a.release();
  if(mode!=='warm'){await h.fire(600000);assert.equal(a.client.disposed,mode==='cold');assert.equal(a.client.suspended,mode==='suspended');}
  roster=[{name:'skills',description:'List available skills'},...initial];
  const back=await h.acquire({...backend('a'),binding:{id:'acp:a'}});
  assert.equal(back.client===a.client,mode!=='cold');
  assert.equal(back.client.state.connected,true);
  assert.equal(back.client.state.binding.transportState,'connected');
  assert.equal(back.client.composer.getSnapshot().draft,'/');
  const current=h.attached('a');
  current.emit(ev(11,{type:'commands',commands:roster}));
  current.emit(ev(11,{type:'commands',commands:roster}));
  assert.equal(back.client.state.commands.length,49);
  assert.deepEqual(back.client.state.commands,roster);
  assert.equal(new Set(back.client.state.commands.map(item=>item.name)).size,49);
  assert.equal(h.calls.filter(call=>call.method==='acpStart').length,1);
  assert.equal(h.calls.filter(call=>call.method==='acpResume').length,1);
  assert.equal(h.streams.filter(row=>!row.signal.aborted&&row!==original).length,1);
  assert.ok(!h.calls.some(call=>['acpPrompt','acpQueue','acpSteer','acpCancel','acpClose'].includes(call.method)));
});

test('missing heartbeats abort only the HTTP subscription and trigger a real reconnect',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');a.client.publish({running:true});
  first.emit({type:'replay',reset:false});await h.fire(30000);
  await h.fire(45000);assert.equal(first.signal.aborted,true);assert.equal(a.client.state.connected,false);assert.equal(a.client.state.running,true);
  assert.deepEqual(a.client.state.subscriptionDiagnostic,{reason:'heartbeat_timeout',code:null,retryAttempt:1});
  await h.fire(1000);assert.notEqual(h.attached('a'),first);h.attached('a').emit({type:'replay',reset:false});assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.transportError,'');assert.equal(a.client.state.subscriptionDiagnostic,null);
});
test('authorization loss clears pooled sensitive state and stops retries until explicit reauthorization',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').emit(ev(1,{type:'text',text:'secret'}));a.client.composer.setDraft('private');a.release();
  const b=await h.acquire('b');h.attached('b').reject(Object.assign(new Error('denied'),{code:'remote_access_denied'}));await tick();
  assert.equal(a.client.state.items.length,0);assert.equal(b.client.state.items.length,0);assert.equal(a.client.composer.getSnapshot().draft,'');
  assert.equal(a.client.retryBlocked,true);assert.equal(b.client.retryBlocked,true);assert.equal([...h.timers.values()].some(v=>v.ms<=45000),false);
  await b.client.connect();assert.equal(b.client.state.connected,true);
});
test('missing remote runtime is explicit, not an endless attach retry or an automatic new Agent',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').reject(Object.assign(new Error('resume required'),{code:'acp_not_running'}));await tick();
  assert.equal(a.client.state.failure.code,'acp_not_running');assert.equal(a.client.retryBlocked,true);
  assert.equal([...h.timers.values()].some(v=>v.ms===1000),false);
  await a.client.connect();assert.equal(h.calls.filter(c=>c.method==='acpResume').length,1);assert.equal(a.client.state.connected,true);
});
test('pool belongs to plugin lifetime and UI detachment releases only its lease',()=>{
  const source=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
  const index=source('index.js'),chat=source('chat.js'),tail=source('transcript.js');
  assert.ok(index.indexOf('const clients=new SessionClientPool({onTurnStart:')<index.indexOf("slots.inject('main.conversation'"));
  assert.match(index,/ctx.effect\(\(\)=>\(\)=>clients.dispose\(\)\)/);
  assert.match(chat,/return \(\)=>lease.release\(\)/);assert.doesNotMatch(chat,/new SessionClient\(|next.dispose\(|onAcknowledged/);
  assert.match(chat,/useSyncExternalStore\(composer.subscribe,composer.getSnapshot/);
  assert.match(tail,/const presentation=runningTailPresentation\(state,Date\.now\(\),clock\)/);
  const tailBody=tail.slice(tail.indexOf('export function RunningTail'));
  assert.doesNotMatch(tailBody,/connectionLabelKey|'flow\.connecting'|'flow\.connection'|'flow\.remote|'flow\.sync/,'connection notices live only in the status bar: the row keeps its last words and stays still');
  assert.match(source('connection-status.js'),/export function ConnectionStatusBar/);
  assert.match(source('chat.js'),/h\(ConnectionStatusBar,\{presentation:connection,onRetry:mode=>client\.connect\(mode\)/);
  assert.match(source('running-tail-model.js'),/const unobservable=connectionPresentation\(state,\{now:\(\)=>now\}\)!==null;/,'the row takes the Session\'s reachability from the status bar\'s one source');
});


test('late startup and action responses cannot repopulate snapshots after access invalidation',async t=>{
  let completeStart,completeAction;
  const start=new Promise(resolve=>completeStart=resolve),action=new Promise(resolve=>completeAction=resolve);
  const h=harness(t,{api:method=>method==='acpStart'?start:method==='acpState'?action:undefined});
  const lease=h.pool.acquire(backend('a')),pending=lease.client.connect();
  h.pool.invalidate(Object.assign(new Error('revoked'),{code:'remote_access_denied'}));
  completeStart({ok:true,session:snapshot('a')});await pending;
  assert.equal(lease.client.state.binding,null);assert.equal(lease.client.state.failure.code,'remote_access_denied');
  await lease.client.connect();
  const read=lease.client.action('acpState');const rejected=assert.rejects(read,{code:'cancelled'});
  h.pool.invalidate(Object.assign(new Error('revoked again'),{code:'remote_access_denied'}));
  completeAction({ok:true,session:snapshot('a')});await rejected;assert.equal(lease.client.state.binding,null);
});
test('late history after revocation cannot restore transcript or trigger saved acknowledgments',async t=>{
  let complete;
  const history=new Promise(resolve=>complete=resolve);
  const h=harness(t,{api:(method,args)=>method==='acpEvents'&&args.beforeSeq?history:undefined}),a=await h.acquire('a');
  const pending=a.client.history(10),rejected=assert.rejects(pending,{code:'cancelled'});
  h.pool.invalidate(Object.assign(new Error('revoked'),{code:'remote_access_denied'}));
  complete({ok:true,session:snapshot('a'),events:[ev(1,{type:'text',text:'old private text'})],cursor:{generation:'g',seq:1}});
  await rejected;assert.equal(a.client.state.items.length,0);assert.equal(a.client.state.binding,null);
});
test('passive remount and new cached clients remain blocked after auth denial',async t=>{
  const h=harness(t),a=await h.acquire('a');h.pool.invalidate(Object.assign(new Error('revoked'),{code:'remote_access_denied'}));await tick();
  const count=h.calls.length;a.release();const again=h.pool.acquire(backend('a'));await again.client.ensureConnected();
  const other=h.pool.acquire(backend('b'));await other.client.ensureConnected();
  assert.equal(h.calls.length,count);assert.equal(other.client.retryBlocked,true);
  await again.client.connect();assert.equal(again.client.state.connected,true);assert.equal(h.pool.denied,null);
});
test('leased identity replacement is rejected without orphaning existing readers',async t=>{
  const h=harness(t),a=await h.acquire('a');
  const changed={...backend('a'),workspace:{...backend('a').workspace,profileId:'other'}};
  assert.throws(()=>h.pool.acquire(changed),{code:'binding_mismatch'});assert.equal(a.client.disposed,false);
  a.client.composer.setDraft('do not transfer');a.release();
  const next=await h.acquire(changed);assert.equal(next.client.composer.getSnapshot().draft,'');
  assert.equal([...h.pool.drafts.values()].some(d=>d.getSnapshot().draft==='do not transfer'),false);
});
test('identity changes after eviction cannot inherit a pending draft from another workspace',async t=>{
  const h=harness(t),a=await h.acquire('a');a.client.composer.setDraft('old workspace');a.release();
  const b=await h.acquire('b');b.release();const c=await h.acquire('c');c.release();
  const next=await h.acquire({...backend('a'),workspace:{...backend('a').workspace,profileId:'new-profile'}});
  assert.equal(next.client.composer.getSnapshot().draft,'');
});
test('Retry resumes a fatal runtime rather than merely retaining its old attach',async t=>{
  const h=harness(t),a=await h.acquire('a');h.attached('a').emit(ev(1,{type:'error',fatal:true,message:'runtime died'}));
  assert.equal(a.client.state.binding.status,'error');
  await a.client.connect();await tick();assert.equal(h.calls.filter(c=>c.method==='acpResume').length,1);
  assert.equal(a.client.state.binding.status,'ready');
});
test('explicit Retry reattaches a failed SSH owner even when its HTTP subscription is healthy',async t=>{
  const h=harness(t),a=await h.acquire('a');
  a.client.state={...a.client.state,binding:{...a.client.state.binding,transportState:'error',remoteExecution:{id:'owner'}}};
  assert.equal(a.client.state.connected,true);
  await a.client.connect();await tick();
  assert.equal(h.calls.filter(call=>call.method==='acpResume').length,1);
  assert.equal(h.calls.filter(call=>call.method==='acpStart').length,1);
});
test('a terminal prompt error retains the draft but releases its request; explicit send resumes with a fresh identity',async t=>{
  const h=harness(t),a=await h.acquire('a');a.client.composer.setDraft('继续');
  const first=a.client.composer.begin('prompt'),oldRequestId=first.request.requestId;
  a.client.composer.finish(first.request,first.attempt,Object.assign(new Error('ack unknown'),{code:'acknowledgment_unknown'}));
  assert.equal(a.client.composer.getSnapshot().pendingKind,'prompt');
  h.attached('a').emit(ev(1,{type:'error',requestId:oldRequestId,turnId:'turn',code:'prompt_failed',message:'API Error 429: quota exceeded',fatal:false}));
  h.attached('a').emit(ev(2,{type:'stop',requestId:oldRequestId,turnId:'turn',stopReason:'error',busy:false,submitted:true}));
  assert.equal(a.client.composer.pending,null);assert.equal(a.client.composer.getSnapshot().pendingKind,null);
  assert.equal(a.client.composer.getSnapshot().draft,'继续');assert.equal(a.client.composer.getSnapshot().sending,false);
  assert.match(a.client.composer.getSnapshot().error,/429/);
  h.attached('a').emit(ev(3,{type:'error',message:'runtime disposed',fatal:true}));assert.equal(a.client.state.binding.status,'error');
  const next=a.client.sendDraft();await tick();await tick();
  assert.equal(h.calls.filter(call=>call.method==='acpResume').length,1);
  const prompt=h.streams.find(stream=>stream.method==='acpPrompt');assert.ok(prompt);assert.notEqual(prompt.args.requestId,oldRequestId);
  h.attached('a').emit(ev(4,{type:'request_ack',requestId:prompt.args.requestId}));prompt.resolve();await next;
  assert.equal(a.client.composer.getSnapshot().draft,'');
  a.client.composer.setDraft('cancelled draft');const cancelled=a.client.composer.begin('prompt');
  a.client.composer.finish(cancelled.request,cancelled.attempt,Object.assign(new Error('ack unknown'),{code:'acknowledgment_unknown'}));
  h.attached('a').emit(ev(5,{type:'stop',requestId:cancelled.request.requestId,turnId:'cancelled-turn',stopReason:'cancelled',busy:false,submitted:true}));
  assert.equal(a.client.composer.pending,null);assert.equal(a.client.composer.getSnapshot().draft,'cancelled draft');assert.equal(a.client.composer.getSnapshot().error,'');
});
test('a message whose turn failed before it began — the journal has it, then the failure, then a stop that says it was not submitted — comes back to the composer as a new draft with the conversations it referred to, once, and goes again under a new identity',async t=>{
  const h=harness(t),a=await h.acquire('a');
  a.client.composer.setDraft('what do these say?');a.client.composer.addReference({sessionId:'s1',label:'A'});
  const sending=a.client.sendDraft();await tick();const prompt=h.streams.find(stream=>stream.method==='acpPrompt'),first=prompt.args.requestId;
  assert.deepEqual([prompt.args.text,prompt.args.references],['@A\n\nwhat do these say?',[{sessionId:'s1',label:'A'}]]);
  // The Host journalled the message: the composer let it go.
  h.attached('a').emit(ev(1,{type:'user_message',requestId:first,turnId:'t1',text:prompt.args.text,references:[{sessionId:'s1',label:'A',retainedMessages:3,omittedMessages:0}]}));
  assert.deepEqual([a.client.composer.getSnapshot().draft,a.client.composer.getSnapshot().references],['',[]]);
  // The failure of its turn alone brings nothing back: the turn may still be said to have begun.
  h.attached('a').emit(ev(2,{type:'error',requestId:first,turnId:'t1',code:'prompt_failed',message:'The connection to the Agent was closed',fatal:false}));
  assert.equal(a.client.composer.getSnapshot().draft,'');
  // Then the stop that says the Agent never got it.
  h.attached('a').emit(ev(3,{type:'stop',requestId:first,turnId:'t1',stopReason:'error',submitted:false,busy:false,pendingTurns:0}));
  const back=a.client.composer.getSnapshot();
  assert.deepEqual([back.draft,back.references,back.pendingKind,back.sending,back.error],['what do these say?',[{sessionId:'s1',label:'A'}],null,false,''],'the words and the conversation are back, as a draft that is no message yet');
  // In the conversation the message stays, as not sent; the failure is said with it.
  const kept=a.client.state.items.find(item=>item.type==='user'&&item.requestId===first);
  assert.deepEqual([kept.text,kept.delivery,kept.references],[ '@A\n\nwhat do these say?','cancelled',[{sessionId:'s1',label:'A',retainedMessages:3,omittedMessages:0}]]);
  assert.equal(a.client.state.items.some(item=>item.type==='error'&&item.requestId===first&&item.text==='The connection to the Agent was closed'),true);
  // The same journal read again — after a reconnection — brings nothing more back, and what was written since stays.
  a.client.composer.setDraft('typed since');a.client.composer.removeReference('s1');
  for(const seq of [1,2,3])a.client.receive(ev(seq,seq===1?{type:'user_message',requestId:first,turnId:'t1',text:'x'}:seq===2?{type:'error',requestId:first,turnId:'t1',code:'prompt_failed',message:'x',fatal:false}:{type:'stop',requestId:first,turnId:'t1',stopReason:'error',submitted:false,busy:false}));
  assert.deepEqual([a.client.composer.getSnapshot().draft,a.client.composer.getSnapshot().references],['typed since',[]]);
  // Sent again after the person put it back as it was: another identity, never the one the Host already holds.
  a.client.composer.setDraft('what do these say?');a.client.composer.addReference({sessionId:'s1',label:'A'});
  const again=a.client.sendDraft();await tick();const next=h.streams.filter(stream=>stream.method==='acpPrompt').at(-1);
  assert.notEqual(next.args.requestId,first);assert.deepEqual([next.args.text,next.args.references],['@A\n\nwhat do these say?',[{sessionId:'s1',label:'A'}]]);
  h.attached('a').emit(ev(4,{type:'request_ack',requestId:next.args.requestId}));prompt.resolve();await sending;next.resolve();await again;
  // A turn that began does not come back when it fails; nor does a message that was cancelled before it began.
  for(const [events,expected] of [[['user_message','turn_start','error','stop'],false],[['user_message','error','cancel'],false]]){
    a.client.composer.setDraft('next one');const pending=a.client.sendDraft();await tick();
    const stream=h.streams.filter(item=>item.method==='acpPrompt').at(-1),id=stream.args.requestId;let seq=10;
    for(const type of events)h.attached('a').emit(ev(seq++,type==='user_message'?{type,requestId:id,turnId:'t2',text:'next one'}:type==='turn_start'?{type,requestId:id,turnId:'t2'}
      :type==='error'?{type,requestId:id,turnId:'t2',code:'prompt_failed',message:'x',fatal:false}:type==='stop'?{type,requestId:id,turnId:'t2',stopReason:'error',submitted:true,busy:false}
      :{type:'stop',requestId:id,turnId:'t2',stopReason:'cancelled',submitted:false,busy:false}));
    assert.equal(a.client.composer.getSnapshot().draft,expected?'next one':'',events.join(' → '));
    h.attached('a').emit(ev(seq,{type:'request_ack',requestId:id}));stream.resolve();await pending;
  }
});
test('a ready binding after a terminal Agent error sends directly without session restoration',async t=>{
  const h=harness(t),a=await h.acquire('a');a.client.composer.setDraft('继续');const first=a.client.composer.begin('prompt');
  a.client.composer.finish(first.request,first.attempt,Object.assign(new Error('ack unknown'),{code:'acknowledgment_unknown'}));
  h.attached('a').emit(ev(1,{type:'error',requestId:first.request.requestId,turnId:'turn',message:'API 429',fatal:false}));
  h.attached('a').emit(ev(2,{type:'stop',requestId:first.request.requestId,turnId:'turn',stopReason:'error',busy:false,submitted:true}));
  assert.equal(a.client.state.binding.status,'ready');assert.equal(a.client.composer.pending,null);
  const next=a.client.sendDraft();await tick();assert.equal(h.calls.filter(call=>call.method==='acpResume').length,0);
  const prompt=h.streams.find(stream=>stream.method==='acpPrompt');assert.ok(prompt);assert.notEqual(prompt.args.requestId,first.request.requestId);
  assert.equal(a.client.state.resuming,false);h.attached('a').emit(ev(3,{type:'request_ack',requestId:prompt.args.requestId}));prompt.resolve();await next;
});
test('a successful terminal stop reconciles a missing ACK without retaining the sent draft',async t=>{
  const h=harness(t),a=await h.acquire('a');a.client.composer.setDraft('message');
  const pending=a.client.sendDraft();await tick();const prompt=h.streams.find(stream=>stream.method==='acpPrompt');
  h.attached('a').emit(ev(1,{type:'stop',requestId:prompt.args.requestId,turnId:'turn',stopReason:'end_turn',busy:false,submitted:true}));
  assert.equal(a.client.composer.pending,null);assert.equal(a.client.composer.getSnapshot().draft,'');assert.equal(a.client.composer.getSnapshot().sending,false);
  prompt.resolve();await pending;
});
test('history-only terminal events reconcile failed and successful submissions before the cursor advances',async t=>{
  let events=[];
  const h=harness(t,{api:method=>method==='acpEvents'?{ok:true,session:snapshot('a'),events,cursor:{generation:'g',seq:events.at(-1)?.seq||0},oldestSeq:0,hasEarlier:false}:undefined});
  const a=await h.acquire('a');a.client.composer.setDraft('继续');const failed=a.client.composer.begin('prompt');
  a.client.composer.finish(failed.request,failed.attempt,Object.assign(new Error('ack unknown'),{code:'acknowledgment_unknown'}));
  events=[ev(1,{type:'error',requestId:failed.request.requestId,turnId:'turn',message:'API 429',fatal:false}),ev(2,{type:'stop',requestId:failed.request.requestId,turnId:'turn',stopReason:'error',busy:false,submitted:true})];
  await a.client.history();assert.equal(a.client.state.cursor.seq,2);assert.equal(a.client.composer.pending,null);assert.equal(a.client.composer.getSnapshot().draft,'继续');
  a.client.composer.setDraft('successful');const succeeded=a.client.composer.begin('prompt');
  events=[ev(3,{type:'stop',requestId:succeeded.request.requestId,turnId:'next',stopReason:'end_turn',busy:false,submitted:true})];
  await a.client.history();assert.equal(a.client.state.cursor.seq,3);assert.equal(a.client.composer.pending,null);assert.equal(a.client.composer.getSnapshot().draft,'');
});
test('a failed runtime recovery retains the draft and never begins or submits a new request',async t=>{
  const h=harness(t,{api:async method=>{if(method==='acpResume')throw Object.assign(new Error('network unavailable'),{code:'network_error'});}});
  const a=await h.acquire('a');a.client.composer.setDraft('继续');h.attached('a').emit(ev(1,{type:'error',message:'runtime failed',fatal:true}));
  await assert.rejects(a.client.sendDraft(),{code:'network_error'});
  assert.equal(h.streams.filter(stream=>stream.method==='acpPrompt').length,0);assert.equal(a.client.composer.pending,null);
  assert.equal(a.client.composer.getSnapshot().draft,'继续');assert.equal(a.client.composer.getSnapshot().sending,false);
});
test('prompt EOF without an ACK stays explicitly uncertain and never clears the draft',async t=>{
  const h=harness(t),a=await h.acquire('a');a.client.composer.setDraft('message');
  const pending=a.client.sendDraft();await tick();const prompt=h.streams.find(s=>s.method==='acpPrompt');
  const failure=assert.rejects(pending,{code:'acknowledgment_unknown'});prompt.resolve();await failure;
  assert.equal(a.client.composer.pending.requestId,prompt.args.requestId);assert.equal(a.client.composer.getSnapshot().draft,'message');
  assert.match(a.client.composer.getSnapshot().error,/acknowledgment is unknown/);
});
test('prompt authorization denial cannot trigger a post-denial state query',async t=>{
  const h=harness(t),a=await h.acquire('a');a.client.composer.setDraft('message');
  const pending=a.client.sendDraft();await tick();const prompt=h.streams.find(s=>s.method==='acpPrompt');
  const failure=assert.rejects(pending,{code:'remote_access_denied'});
  prompt.reject(Object.assign(new Error('revoked'),{code:'remote_access_denied'}));await failure;
  assert.equal(h.calls.filter(c=>c.method==='acpState').length,0);assert.equal(a.client.state.binding,null);
});
test('non-JSON HTTP authorization failures retain 401/403 codes in both transports',async t=>{
  let status=401;
  t.mock.method(globalThis,'fetch',async()=>({ok:false,status,json:async()=>{throw new SyntaxError('HTML error page');}}));
  for(status of [401,403]){
    assert.equal((await api('acpState')).code,`http_${status}`);
    await assert.rejects(stream('acpAttach',{},new AbortController().signal,()=>{}),{code:`http_${status}`});
  }
});


test('late authorization error from an evicted prompt cannot clear new session data',async t=>{
  let rejectOld;
  const old=new Promise((resolve,reject)=>rejectOld=reject);
  const h=harness(t,{stream:method=>method==='acpPrompt'?old:undefined}),a=await h.acquire('a');
  a.client.composer.setDraft('old request');const pending=a.client.sendDraft();await tick();a.release();
  const b=await h.acquire('b');b.release();const c=await h.acquire('c');
  c.client.composer.setDraft('new private draft');h.attached('c').emit(ev(1,{type:'text',text:'new session'}));
  const rejected=assert.rejects(pending,{code:'remote_access_denied'});rejectOld(Object.assign(new Error('old denial'),{code:'remote_access_denied'}));await rejected;
  assert.equal(c.client.state.items[0].text,'new session');assert.equal(c.client.composer.getSnapshot().draft,'new private draft');assert.equal(h.pool.denied,null);
});
test('evicted pending requests cannot cross a changed ACP binding or canonical workspace root',async t=>{
  const h=harness(t),first={...backend('a'),canonicalRemotePath:'/root-one'};
  const a=await h.acquire(first);a.client.composer.setDraft('pending');const request=a.client.composer.begin('prompt');a.client.composer.finish(request.request,request.attempt,new Error('unknown'));
  a.release();const b=await h.acquire('b');b.release();const c=await h.acquire('c');c.release();
  const replacement=await h.acquire({...first,binding:{id:'different'}});
  assert.equal(replacement.client.composer.pending,null);assert.equal(replacement.client.composer.getSnapshot().draft,'');
  replacement.client.composer.setDraft('new pending');replacement.release();
  const d=await h.acquire('d');d.release();const e=await h.acquire('e');e.release();
  const changedRoot=await h.acquire({...first,canonicalRemotePath:'/root-two'});
  assert.equal(changedRoot.client.composer.getSnapshot().draft,'');
});
test('a replacement binding discovered only by startup also clears the old uncertain request',async t=>{
  let replacement=false;
  const h=harness(t,{maxSuspended:0,api:method=>replacement&&method==='acpStart'?{ok:true,session:{...snapshot('a'),id:'replacement'}}:undefined});
  const a=await h.acquire('a');a.client.composer.setDraft('pending');const first=a.client.composer.begin('prompt');a.client.composer.finish(first.request,first.attempt,new Error('unknown'));
  a.release();const b=await h.acquire('b');b.release();const c=await h.acquire('c');c.release();replacement=true;
  const next=await h.acquire('a');assert.equal(next.client.composer.pending,null);assert.equal(next.client.composer.getSnapshot().draft,'');
});
test('HTTP diagnostics retain only bounded protocol codes and reset on recovered delivery',async t=>{
  const h=harness(t),a=await h.acquire('a');
  h.attached('a').reject(Object.assign(new Error('private error payload'),{code:'private/path/token'}));await tick();
  assert.deepEqual(a.client.state.subscriptionDiagnostic,{reason:'error',code:'stream_error',retryAttempt:1});
  await a.client.history();assert.equal(a.client.state.subscriptionDiagnostic.reason,'error');
  a.client.receive({type:'replay',reset:true,cursor:{generation:'g',seq:0}});
  assert.equal(a.client.state.subscriptionDiagnostic.reason,'error');
  await h.fire(1000);assert.equal(a.client.state.subscriptionDiagnostic,null);
  h.attached('a').reject(Object.assign(new Error('unavailable'),{code:'http_503'}));await tick();
  assert.deepEqual(a.client.state.subscriptionDiagnostic,{reason:'error',code:'http_503',retryAttempt:1});
});
test('connection failures before the first frame back off up to ten seconds',async t=>{
  const h=harness(t,{stream:method=>method==='acpAttach'?Promise.reject(new Error('network unavailable')):undefined});
  const a=await h.acquire('a');await tick();
  for(const delay of [1000,2000,4000,8000,10000,10000])await h.fire(delay);
  assert.equal(a.client.state.connected,false);assert.equal(a.client.retryBlocked,false);
  assert.deepEqual(a.client.state.subscriptionDiagnostic,{reason:'error',code:'stream_error',retryAttempt:7});
  assert.equal(h.calls.filter(c=>c.method==='acpStart').length,1);
});

// Returning to the foreground. A hidden page gets its timers throttled to one
// tick a minute, so the 30s probe can be overdue while the stream is already
// stale. onVisible() must not wait for that timer.
test('onVisible probes an established stream immediately instead of waiting for the 30s timer',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));
  assert.equal(h.streams.length,1,'one stream before the page is shown');
  a.client.onVisible();await tick();
  const standby=h.attached('a');
  assert.notEqual(standby,first,'a standby was opened right away');
  assert.equal(h.streams.length,2);
  assert.equal(first.signal.aborted,false,'make-before-break: the old stream is kept until the standby proves itself');
  assert.equal(a.client.state.connected,true,'the reader never sees a disconnect');
  assert.equal(a.client.state.subscriptionDiagnostic,null);
  assert.equal([...h.timers.values()].some(timer=>timer.ms===1000),false,'a visibility probe is not a failure retry');
  // The standby proves itself and takes over, exactly as a timer-driven probe would.
  standby.emit(ev(2,{type:'text',text:'standby'}));
  assert.equal(first.signal.aborted,true);
  assert.equal(a.client.state.connected,true);
});
test('onVisible does not stack a second probe while one is already running',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));
  a.client.onVisible();await tick();
  const count=h.streams.length;
  a.client.onVisible();await tick();
  assert.equal(h.streams.length,count,'startProbe refuses while a probe is live');
  assert.equal(a.client.state.connected,true);
});
test('onVisible does nothing while the stream is still opening',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a');
  // No frame yet: `established` is false, so a probe would be meaningless.
  a.client.onVisible();await tick();
  assert.equal(h.streams.length,1,'no extra stream was opened');
  assert.equal(a.client.state.connected,false);
});
test('onVisible runs an overdue reconnect when no stream is held',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));
  // The server closes the stream; the client schedules a backoff retry.
  first.resolve();await tick();
  assert.equal(a.client.state.subscriptionDiagnostic?.reason,'eof');
  assert.equal([...h.timers.values()].some(timer=>timer.ms===1000),true,'a 1s retry is scheduled');
  const before=h.streams.length;
  a.client.onVisible();await tick();
  assert.equal(h.streams.length,before+1,'the throttled retry ran immediately');
  assert.equal([...h.timers.values()].some(timer=>timer.ms===1000),false,'and the timer it replaced is gone');
});
test('onVisible is inert when suspended, disposed, or retry-blocked',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));
  a.client.suspend();
  const n=h.streams.length;
  a.client.onVisible();await tick();
  assert.equal(h.streams.length,n,'suspended: no probe');
  a.client.resume();
  a.client.retryBlocked=true;
  a.client.onVisible();await tick();
  assert.equal(h.streams.length,n,'retry-blocked: no probe');
  a.client.retryBlocked=false;a.client.dispose();
  a.client.onVisible();await tick();
  assert.equal(h.streams.length,n,'disposed: no probe');
});
test('a probe opened by onVisible still takes over cleanly and leaves no stale timer',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'primary'}));
  a.client.onVisible();await tick();
  const standby=h.attached('a');
  standby.emit(ev(2,{type:'text',text:'standby'}));
  // After the takeover the client must have a live heartbeat and a live probe
  // timer again, so the normal cadence resumes without another onVisible.
  assert.equal([...h.timers.values()].filter(timer=>timer.ms===45000).length,1,'one heartbeat watchdog');
  assert.equal([...h.timers.values()].filter(timer=>timer.ms===30000).length,1,'one probe timer');
  assert.equal(first.signal.aborted,true);
  assert.equal(standby.signal.aborted,false);
});

// A reader who rotates through many Sessions (the reported case: ~19 live
// owners) was rebuilding a client on nearly every switch, because the old
// ceiling of 12 suspended clients evicted the rest. The ceiling is now a
// count top AND an item budget: many small Sessions all stay resumable, while
// a few huge ones give way first.
test('many small Sessions all stay suspended and resume without rebuilding',async t=>{
  const h=harness(t),ids=Array.from({length:20},(_,i)=>'s'+i),clients=[];
  for(const id of ids){const lease=await h.acquire(id);clients.push(lease.client);lease.release();}
  assert.equal(h.pool.suspended.size,18,'18 suspended; the 2 most recent stay warm in entries');
  assert.equal(h.pool.suspended.size+h.pool.entries.size,20,'every Session is retained across both pools');
  for(const c of clients)assert.equal(c.disposed,false,'nothing was disposed');
  // Returning to the very first one resumes the SAME client: its transcript
  // and binding are still there, so this is a re-attach, not a cold start.
  const again=h.pool.acquire(backend('s0'));
  assert.equal(again.client,clients[0],'resumed, not rebuilt');
  assert.equal(again.client.state.everConnected,true,'it has been up before: "Syncing", not "Connecting"');
  again.release();
});
test('the item budget evicts the largest transcript first, not the least recently used',async t=>{
  const h=harness(t,{maxSuspendedItems:1000});
  const tiny=await h.acquire('tiny');tiny.release();
  const huge=await h.acquire('huge');huge.release();
  const mid=await h.acquire('mid');mid.release();
  // Push all three out of the warm set so the budget can see them.
  const w1=await h.acquire('w1');w1.release();const w2=await h.acquire('w2');w2.release();
  assert.ok([tiny,huge,mid].every(l=>l.client.suspended),'all three are suspended');
  // Fabricate projected sizes: tiny=10, mid=300, huge=900 (total 1210 > 1000).
  huge.client.state.items=Array.from({length:900});
  mid.client.state.items=Array.from({length:300});
  tiny.client.state.items=Array.from({length:10});
  h.pool.trimSuspended();
  assert.equal(huge.client.disposed,true,'the one that frees the most goes first');
  assert.equal(mid.client.disposed,false);assert.equal(tiny.client.disposed,false);
  // 310 <= 1000: the budget is satisfied, nothing else is touched.
  h.pool.trimSuspended();
  assert.equal(mid.client.disposed,false);assert.equal(tiny.client.disposed,false);
});
test('the count ceiling still applies even when every transcript is small',async t=>{
  const h=harness(t,{maxSuspended:3,maxSuspendedItems:1e9}),clients=[];
  // Trimming happens when a client is suspended, i.e. when the 4th Session
  // pushes the 3rd out of the warm set — not on release of a warm one.
  for(const id of ['a','b','c','d']){const lease=await h.acquire(id);clients.push(lease.client);lease.release();}
  assert.equal(clients[0].disposed,false,'still under the ceiling: a, b, c suspended, d warm');
  const e=await h.acquire('e');clients.push(e.client);e.release();
  // Suspended is now a,b,c — exactly at the ceiling, nothing evicted yet.
  assert.equal(clients[0].disposed,false);
  // The 6th Session suspends d and pushes a out.
  const f=await h.acquire('f');clients.push(f.client);f.release();
  assert.equal(clients[0].disposed,true,'a is the least recently used beyond the ceiling');
  assert.equal(h.pool.suspended.size,3,'the hard top still holds');
  assert.equal(clients[1].suspended,true);assert.equal(clients[2].suspended,true);assert.equal(clients[3].suspended,true);
  // e and f are the warm pair now, so neither is suspended.
  assert.equal(clients[4].suspended,false);
});
test('a mounted suspended reader is never evicted to satisfy the item budget',async t=>{
  const h=harness(t,{maxSuspendedItems:100});
  const held=await h.acquire('held');held.release();
  const other=await h.acquire('other');other.release();
  held.client.state.items=Array.from({length:5000});
  other.client.state.items=Array.from({length:5000});
  // Re-acquire `held` so it has a lease; the budget is massively over.
  const lease=h.pool.acquire(backend('held'));
  h.pool.trimSuspended();
  assert.equal(held.client.disposed,false,'a reader with a lease is untouchable');
  assert.equal(lease.client,held.client);
  lease.release();
});

// The silent re-attach grace window is keyed off a timestamp the client stamps
// when the subscription goes down. It must be stamped on every drop path, and
// cleared on recovery, or the bar could hide a stall forever.
test('the client stamps when the stream drops and clears it on recovery',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'hi'}));
  assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.disconnectedAt,null,'healthy: no stamp');
  // The server closes the stream: a stamp appears.
  first.resolve();await tick();
  assert.equal(a.client.state.connected,false);
  assert.equal(typeof a.client.state.disconnectedAt,'number','stamped on the drop');
  const stampedAt=a.client.state.disconnectedAt;
  // Re-attach succeeds: the stamp is cleared.
  await h.fire(1000);
  const second=h.attached('a');
  second.emit(ev(2,{type:'text',text:'back'}));
  assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.disconnectedAt,null,'cleared on recovery');
  // Drop again: a FRESH stamp, not the old one.
  second.resolve();await tick();
  assert.equal(typeof a.client.state.disconnectedAt,'number');
  assert.ok(a.client.state.disconnectedAt>=stampedAt,'a new drop gets a new stamp');
});
// The grace window of a first connection (stream-view-model.js) is keyed off the
// moment that connection began. The client stamps it when it asks the Host for
// the owner, and clears it with the subscription's first frame.
test('the client stamps when its first connection begins and clears it with the first frame',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a');
  assert.equal(typeof a.client.state.connectingAt,'number','stamped when the page first asked for the owner');
  assert.equal(a.client.state.everConnected,false,'and the subscription has not been up yet');
  const first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'hi'}));
  assert.equal(a.client.state.connected,true);
  assert.equal(a.client.state.connectingAt,null,'cleared on the first frame');
});

test('suspend stamps the drop so a resumed client can be silenced while it re-attaches',async t=>{
  const h=harness(t,{manualAttach:true}),a=await h.acquire('a'),first=h.attached('a');
  first.emit(ev(1,{type:'text',text:'hi'}));
  a.client.suspend();
  assert.equal(a.client.state.connected,false);
  assert.equal(typeof a.client.state.disconnectedAt,'number','suspend is the commonest drop: a Session switch');
});
