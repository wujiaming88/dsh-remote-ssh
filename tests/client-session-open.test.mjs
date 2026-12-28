import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SessionClient } from '../src/client/session.js';
import { streamAcpSubscription } from '../lib/stream-liveness.js';

// Opening a Session that already has a binding asks for its page of history
// together with the resume of the remote owner. The journal is local; the owner
// may be a world away. These pin what each of the two is allowed to say — the
// page for the conversation, the resume for the owner — in whichever order they
// land, and what becomes of an attempt when either of them fails.
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const ev=(seq,patch)=>({generation:'g',seq,sessionId:'native-acp',...patch});
// What the Host has on record for the Session, and what its owner answers now.
// They disagree on purpose: everything they disagree on is the owner's to say.
const recorded={id:'acp',sessionId:'native-acp',agent:'claude',status:'ready',busy:false,pendingPermissions:[],pendingElicitations:[],config:{},capabilities:{},commands:[{name:'recorded'}],title:'Recorded title'};
const live={...recorded,status:'prompting',busy:true,pendingPermissions:[{requestId:'approval'}],commands:[{name:'live'}],title:'Live title'};
const journal=[ev(1,{type:'user_message',requestId:'saved',text:'hello'}),ev(2,{type:'text',text:'hi'})];
const pageOf=(events=journal,session=recorded)=>({ok:true,events,cursor:{generation:'g',seq:events.at(-1)?.seq??0},oldestSeq:events[0]?.seq??null,hasEarlier:events.length>0,session});
const texts=state=>state.items.map(item=>item.text);

// `subscribe` replaces the fake subscription, for the tests that run the real one.
function opened(t,{binding=recorded,owner=live,page=pageOf(),subscribe}={}) {
  const calls=[],waiting={};
  const answer={acpEvents:page,acpResume:{ok:true,session:owner},acpRecreate:{ok:true,session:owner,recreated:true},acpStart:{ok:true,session:owner}};
  // A test holds the answer to a request to decide the order things land in:
  // each `hold` takes the next request of that method, in order.
  const queues={};
  const hold=method=>{const held=deferred();(queues[method]||(queues[method]=[])).push(held);return held;};
  const api=(method,args,signal)=>{
    calls.push({method,args,signal});
    const held=queues[method]?.shift();
    return held?held.promise:Promise.resolve(answer[method]);
  };
  let receive=null;
  const stream=(method,args,signal,onEvent)=>{
    calls.push({method,args,signal});receive=onEvent;
    if(subscribe)return subscribe(args,signal,onEvent);
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true}));
  };
  const client=new SessionClient({sessionId:'dsh',remote:true,workspace:{id:'w'},backend:{type:'claude'},binding},{api,stream});
  t.after(()=>client.dispose());
  const attach=()=>calls.find(call=>call.method==='acpAttach');
  return {client,calls,hold,attach,answers:answer,methods:()=>calls.map(call=>call.method),event:value=>receive(value)};
}

test('the page of history is asked for with the resume, and can be read while the resume is still on its way',async t=>{
  const {client,hold,attach,calls}=opened(t);const resume=hold('acpResume');
  const pending=client.connect();
  assert.deepEqual(calls.map(call=>call.method),['acpEvents','acpResume'],'both are on their way before either is answered');
  assert.deepEqual(calls[0].args,{id:'acp',limit:2000,turnWindow:{minTurns:3},tail:true},'the page a Session opens with, as before');
  await tick();
  assert.deepEqual(texts(client.state),['hello','hi'],'the conversation is the journal\'s');
  assert.equal(client.state.hasEarlier,true);assert.equal(client.state.oldestSeq,1);
  assert.equal(client.state.loading,false);assert.equal(client.state.connecting,true);assert.equal(client.state.resuming,false);
  assert.equal(client.state.connected,false,'nothing is live: the owner has not answered and nothing is subscribed');
  assert.equal(client.ready,false);
  resume.resolve({ok:true,session:live});await pending;
  assert.equal(client.ready,true);assert.equal(client.state.connecting,false);
  assert.deepEqual(attach().args.cursor,{generation:'g',seq:2},'the subscription starts where the page ended');
  assert.deepEqual(client.state.commands,[{name:'live'}],'what the owner is doing is the resume\'s to say');
  assert.deepEqual(client.state.permissions,[{requestId:'approval'}]);assert.equal(client.state.running,true);assert.equal(client.state.title,'Live title');
});

const sleeping={...recorded,status:'detached',transportState:'detached',remoteExecution:{sleeping:true}};
const awake={...live,transportState:'connected',remoteExecution:{sleeping:false}};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function captureWake(t){
  const rows=[];t.mock.method(console,'info',(tag,entry)=>{assert.equal(tag,'[remote-wake]');rows.push(entry);});return rows;
}
test('subscribers stop showing the wake on the owner response, without waiting for history or claiming connection',async t=>{
  const rows=captureWake(t);const {client,hold,calls,attach}=opened(t,{binding:sleeping,owner:awake});
  const history=hold('acpEvents'),seen=[];client.subscribe(()=>seen.push(client.getSnapshot()));
  const opening=client.connect();assert.equal(seen.at(-1).waking,true);await tick();
  assert.equal(seen.at(-1).waking,false);assert.equal(seen.at(-1).binding.title,awake.title);
  assert.equal(seen.at(-1).connecting,true);assert.equal(seen.at(-1).connected,false);assert.equal(client.ready,false);assert.equal(attach(),undefined);
  assert.deepEqual(texts(seen.at(-1)),[]);history.resolve(pageOf(journal,sleeping));await opening;
  assert.equal(seen.at(-1).binding.remoteExecution.sleeping,false);assert.deepEqual(texts(seen.at(-1)),['hello','hi']);
  const {wakeTraceId}=calls.find(x=>x.method==='acpResume').args;assert.match(wakeTraceId,uuid);
  assert.deepEqual(rows.map(x=>x.phase),['waiting_published','history_request','resume_request','resume_response','resume_published','history_response','history_published']);
  for(const [i,row] of rows.entries()){
    assert.deepEqual(Object.keys(row).sort(),['elapsedMs','phase','side','wakeTraceId']);assert.equal(row.side,'client');assert.equal(row.wakeTraceId,wakeTraceId);
    assert.ok(Number.isSafeInteger(row.elapsedMs)&&row.elapsedMs>=(rows[i-1]?.elapsedMs??0));
  }
});
test('history cannot dismiss a sleeping owner wait; a standby answer can, even when the logger fails',async t=>{
  t.mock.method(console,'info',()=>{throw Error('console unavailable')});
  const {client,hold}=opened(t,{binding:sleeping});const owner=hold('acpResume'),seen=[];client.subscribe(()=>seen.push(client.getSnapshot()));
  const opening=client.connect();await tick();assert.equal(seen.at(-1).waking,true);assert.deepEqual(texts(seen.at(-1)),['hello','hi']);
  owner.resolve({ok:true,session:sleeping});await opening;assert.equal(seen.at(-1).waking,false);assert.equal(client.ready,true);
});
test('a healthy open does not trace; unavailable wake telemetry never prevents a sleeping owner resume',async t=>{
  const rows=captureWake(t);const healthy=opened(t);await healthy.client.connect();
  assert.equal('wakeTraceId' in healthy.calls.find(x=>x.method==='acpResume').args,false);assert.deepEqual(rows,[]);
  t.mock.method(crypto,'randomUUID',()=>{throw Error('unavailable')});const cold=opened(t,{binding:sleeping,owner:awake});await cold.client.connect();
  assert.equal(cold.client.ready,true);assert.equal(cold.client.state.waking,false);assert.deepEqual(rows,[]);
});
test('late replies cannot settle the replacement wake or retire its single-flight promise after returning',async t=>{
  const rows=captureWake(t),{client,hold,calls}=opened(t,{binding:sleeping,owner:awake});
  const oldOwner=hold('acpResume'),oldPage=hold('acpEvents');const old=client.connect();client.suspend();client.resume();
  const newOwner=hold('acpResume');const replacement=client.connect();await tick();assert.equal(client.state.waking,true);
  oldOwner.resolve({ok:true,session:sleeping});oldPage.resolve({ok:false,code:'remote_access_denied',error:'stale'});await old;
  assert.equal(client.connect(),replacement);assert.equal(client.state.waking,true);assert.equal(client.state.connecting,true);assert.equal(client.state.failure,null);
  newOwner.resolve({ok:true,session:awake});await replacement;assert.equal(client.state.waking,false);assert.equal(client.ready,true);
  const ids=calls.filter(x=>x.method==='acpResume').map(x=>x.args.wakeTraceId);assert.equal(new Set(ids).size,2);
  assert.deepEqual(rows.filter(x=>x.phase==='resume_published').map(x=>x.wakeTraceId),[ids[1]]);
});
test('an access refusal from the old history request cannot invalidate a retry of the wake',async t=>{
  captureWake(t);const h=opened(t,{binding:sleeping});const oldPage=h.hold('acpEvents'),lost=h.hold('acpResume');
  const first=h.client.connect();lost.resolve({ok:false,error:'failed to open'});await first;
  const resumed=h.hold('acpResume');const retry=h.client.connect();await tick();
  oldPage.resolve({ok:false,code:'remote_access_denied',error:'old attempt'});await tick();
  assert.equal(h.client.state.waking,true);assert.equal(h.client.state.failure,null);
  resumed.resolve({ok:true,session:awake});await retry;assert.equal(h.client.ready,true);
});
test('a repeated standby control snapshot cannot veto the awake receipt, or an old standby undo an observed wake',async t=>{
  captureWake(t);
  for(const [duringResume,receipt] of [[sleeping,awake],[awake,sleeping]]){
    const {client,hold}=opened(t,{binding:sleeping});const owner=hold('acpResume'),page=hold('acpEvents');
    const seen=[];client.subscribe(()=>seen.push(client.getSnapshot()));const opening=client.connect();
    client.receive({type:'snapshot',state:{...duringResume,cursor:client.state.cursor}});
    owner.resolve({ok:true,session:receipt});await tick();
    assert.equal(seen.at(-1).binding.remoteExecution.sleeping,false);assert.equal(seen.at(-1).waking,false);
    page.resolve(pageOf(journal,sleeping));await opening;assert.equal(client.state.binding.remoteExecution.sleeping,false);
  }
});
test('a wake cannot replace a newer terminal snapshot with the resume receipt',async t=>{
  captureWake(t);const {client,hold}=opened(t,{binding:sleeping});const owner=hold('acpResume');const opening=client.connect();await tick();
  client.markClosed({...awake,status:'closed',lastError:'ended'});owner.resolve({ok:true,session:awake});await opening;
  assert.equal(client.state.binding.status,'closed');assert.equal(client.state.waking,false);assert.equal(client.ready,false);
});
test('wake failures are traced by phase without logging remote error details',async t=>{
  const rows=captureWake(t),h=opened(t,{binding:sleeping});const denied=h.hold('acpResume');const open=h.client.connect();
  denied.resolve({ok:false,code:'remote_error',error:'secret error text'});await open;assert.equal(h.client.state.waking,false);
  assert.equal(rows.at(-1).phase,'resume_failed');const other=opened(t,{binding:sleeping,owner:awake});const page=other.hold('acpEvents');const opening=other.client.connect();await tick();
  page.reject(Error('secret error text'));await opening;assert.equal(other.client.state.waking,false);
  assert.deepEqual(rows.slice(-2).map(x=>x.phase),['history_failed','open_failed']);assert.doesNotMatch(JSON.stringify(rows),/secret/);
});

test('the page speaks for the conversation and the resume for the owner, whichever lands first',async t=>{
  // The resume lands first: the owner has answered, its conversation is not read yet.
  const first=opened(t);const page=first.hold('acpEvents');
  const pending=first.client.connect();await tick();await tick();
  assert.deepEqual(texts(first.client.state),[],'nothing is shown that has not been read');
  assert.deepEqual(first.client.state.commands,[{name:'live'}]);assert.equal(first.client.ready,false,'not before its conversation is read');
  page.resolve(pageOf());await pending;
  assert.deepEqual(texts(first.client.state),['hello','hi']);
  assert.deepEqual(first.client.state.commands,[{name:'live'}],'a page read before the owner answered does not write its older word over it');
  assert.deepEqual(first.client.state.permissions,[{requestId:'approval'}]);assert.equal(first.client.state.running,true);
  assert.equal(first.client.state.title,'Live title');assert.equal(first.client.ready,true);
  // The page lands first: the owner's word replaces what the record said.
  const second=opened(t);const resume=second.hold('acpResume');
  const opening=second.client.connect();await tick();
  assert.deepEqual(texts(second.client.state),['hello','hi']);assert.equal(second.client.state.running,false,'the record is all there is so far');
  resume.resolve({ok:true,session:live});await opening;
  assert.deepEqual(second.client.state.commands,[{name:'live'}]);assert.deepEqual(second.client.state.permissions,[{requestId:'approval'}]);
  assert.equal(second.client.state.running,true);assert.deepEqual(texts(second.client.state),['hello','hi']);
});

test('the page does not speak for how far the connection has got',async t=>{
  const {client,hold}=opened(t,{binding:{...recorded,transportState:'detached'}});hold('acpResume');
  const pending=client.connect();await tick();
  assert.deepEqual(texts(client.state),['hello','hi']);
  assert.equal(client.state.connecting,true,'the resume is still on its way');
  assert.equal(client.state.resuming,true,'and it is a recovery');
  assert.equal(client.state.failure,null);
});

test('what is written to the journal after the page was read still arrives',async t=>{
  const {client,event}=opened(t);await client.connect();
  event(ev(3,{type:'user_message',requestId:'later',text:'written meanwhile'}));
  assert.deepEqual(texts(client.state),['hello','hi','written meanwhile']);
  assert.equal(client.state.connected,true);
});

test('a Session whose journal is still empty subscribes from its head',async t=>{
  const {client,attach}=opened(t,{page:pageOf([])});await client.connect();
  assert.deepEqual(texts(client.state),[]);assert.deepEqual(attach().args.cursor,{generation:'g',seq:0});
});

test('a page from a replacement journal opens on that journal',async t=>{
  const replacement=[{...ev(1,{type:'user_message',requestId:'new',text:'new journal'}),generation:'replacement'}];
  const {client,attach}=opened(t,{page:{...pageOf(replacement),reset:true,cursor:{generation:'replacement',seq:1}}});
  await client.connect();
  assert.deepEqual(texts(client.state),['new journal']);assert.deepEqual(client.state.cursor,{generation:'replacement',seq:1});
  assert.deepEqual(attach().args.cursor,{generation:'replacement',seq:1});
});

test('a resume that fails after the page was read leaves the conversation on screen and says what happened',async t=>{
  const {client,hold,methods}=opened(t);const resume=hold('acpResume');
  const pending=client.connect();await tick();
  assert.deepEqual(texts(client.state),['hello','hi']);
  resume.resolve({ok:false,code:'binding_mismatch',error:'Workspace identity changed after this Session was bound'});await pending;
  assert.deepEqual(texts(client.state),['hello','hi']);
  assert.equal(client.state.error,'Workspace identity changed after this Session was bound');assert.equal(client.state.failure.code,'binding_mismatch');
  assert.equal(client.state.connecting,false);assert.equal(client.ready,false);
  assert.equal(methods().includes('acpAttach'),false);
});

test('a page that cannot be read fails the attempt once the owner has answered',async t=>{
  const {client,hold,methods}=opened(t);const page=hold('acpEvents');
  const pending=client.connect();await tick();
  page.resolve({ok:false,code:'acp_not_found',error:'ACP Session not found in the current versioned store'});await pending;
  assert.equal(client.state.error,'ACP Session not found in the current versioned store');assert.equal(client.state.failure.code,'acp_not_found');
  assert.deepEqual(texts(client.state),[]);
  assert.deepEqual(methods(),['acpEvents','acpResume'],'nothing is subscribed to a conversation that could not be read');
});

test('a page that fails while the resume is still on its way is reported once, when the resume answers',async t=>{
  const {client,hold,methods}=opened(t);const page=hold('acpEvents'),resume=hold('acpResume');
  const pending=client.connect();await tick();
  page.reject(new Error('network down'));await tick();await tick();
  assert.equal(client.state.error,'','nothing is said of the page on its own: the owner has not answered yet');
  resume.resolve({ok:true,session:live});await pending;
  assert.equal(client.state.error,'network down');assert.equal(client.state.failure.code,undefined);
  assert.deepEqual(methods(),['acpEvents','acpResume']);
});

test('a page refused for access ends the attempt, and the owner\'s later answer changes nothing',async t=>{
  const {client,hold,methods}=opened(t);const page=hold('acpEvents'),resume=hold('acpResume');
  const pending=client.connect();await tick();
  page.resolve({ok:false,code:'remote_access_denied',error:'Session access is not granted to this Peer'});await tick();
  assert.equal(client.state.binding,null);assert.equal(client.state.failure.code,'remote_access_denied');assert.deepEqual(texts(client.state),[]);
  resume.resolve({ok:true,session:live});await pending;
  assert.equal(client.state.binding,null,'a later answer cannot revive an invalidated client');
  assert.equal(methods().includes('acpAttach'),false);
});

test('a client disposed or suspended while its page is on its way does not apply it',async t=>{
  const disposed=opened(t);const latePage=disposed.hold('acpEvents');const opening=disposed.client.connect();
  disposed.client.dispose();latePage.resolve(pageOf());await opening;
  assert.deepEqual(texts(disposed.client.state),[]);assert.equal(disposed.attach(),undefined);
  const suspended=opened(t);const heldPage=suspended.hold('acpEvents'),heldResume=suspended.hold('acpResume');
  const pending=suspended.client.connect();suspended.client.suspend();
  heldPage.resolve(pageOf());heldResume.resolve({ok:true,session:live});await pending;
  assert.deepEqual(texts(suspended.client.state),[]);assert.equal(suspended.attach(),undefined);
});

test('a resume that reports a closed owner closes the Session with its conversation still readable',async t=>{
  const {client,methods}=opened(t,{owner:{...recorded,status:'closed',lastError:'ended'}});await client.connect();
  assert.equal(client.state.binding.status,'closed');assert.equal(client.ready,false);assert.equal(client.retryBlocked,true);
  assert.deepEqual(texts(client.state),['hello','hi']);assert.equal(methods().includes('acpAttach'),false);
});

test('a recreate reads no journal until the owner has answered: it is about to discard one it cannot vouch for',async t=>{
  const {client,hold,methods}=opened(t,{binding:{...recorded,remoteExecution:{persistenceError:'owner lost'}}});const recreate=hold('acpRecreate');
  const pending=client.connect('recreate');
  assert.deepEqual(methods(),['acpRecreate']);
  await tick();assert.deepEqual(methods(),['acpRecreate']);
  recreate.resolve({ok:true,session:live,recreated:true});await pending;
  assert.deepEqual(methods(),['acpRecreate','acpEvents','acpAttach']);assert.deepEqual(texts(client.state),['hello','hi']);
});

test('a Session with no binding yet starts as before: nothing is read before there is an owner to read',async t=>{
  const {client,hold,methods}=opened(t,{binding:null});const start=hold('acpStart');
  const pending=client.connect();
  assert.deepEqual(methods(),['acpStart']);assert.equal(client.state.loading,true);
  start.resolve({ok:true,session:live});await pending;
  assert.deepEqual(methods(),['acpStart','acpEvents','acpAttach']);
  assert.deepEqual(texts(client.state),['hello','hi']);assert.equal(client.state.loading,false);
});

test('connecting twice while a Session is opening asks for the page and the resume once',async t=>{
  const {client,methods}=opened(t);
  await Promise.all([client.connect(),client.connect()]);
  assert.deepEqual(methods(),['acpEvents','acpResume','acpAttach']);
});

test('a healthy client asked to connect again asks for neither the page nor the resume',async t=>{
  const {client,methods}=opened(t);await client.connect();
  client.publish({connected:false});await client.connect();
  // Its subscription is still being opened, so that one is kept.
  assert.deepEqual(methods(),['acpEvents','acpResume','acpAttach']);
});

// The real subscription, on the wire, with the reader. Between the page and the
// subscription there is now a resume, which can take as long as the remote
// takes; the owner may write to the journal meanwhile.
function realSubscription(session) {
  return (args,signal,onEvent) => {
    const req=new EventEmitter(),res=new EventEmitter(),activeStreams=new Set();
    res.writeHead=()=>{};res.write=line=>{onEvent(JSON.parse(line));return true;};res.end=()=>{res.writableEnded=true;};
    return streamAcpSubscription({session,req,res,cursor:args.cursor,permitted:()=>true,activeStreams,setInterval:()=>({unref(){}}),clearInterval:()=>{}})
      .then(close=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>{close();reject(Object.assign(new Error('aborted'),{name:'AbortError'}));},{once:true});}));
  };
}

test('what the owner wrote to the journal while it was being resumed is neither missed nor held against its snapshot',async t=>{
  const written=[...journal,ev(3,{type:'user_message',requestId:'meanwhile',text:'written while resuming'})];
  const owner={...recorded,cursor:{generation:'g',seq:written.length},status:'prompting',busy:true,transportState:'connected',pendingPermissions:[{requestId:'approval'}],commands:[{name:'live'}]};
  const session={generation:'g',eventsSince:()=>({reset:false}),
    subscribe(write,{cursor}){for(const event of written)if(event.seq>(cursor?.seq||0))write({...event,replay:true});return()=>{};},
    state:()=>owner,subscribeState:()=>()=>{}};
  const {client,hold,methods}=opened(t,{subscribe:realSubscription(session)});const resume=hold('acpResume');
  const pending=client.connect();await tick();
  assert.deepEqual(texts(client.state),['hello','hi']);assert.deepEqual(client.state.cursor,{generation:'g',seq:2});
  // The owner answers later than it wrote: by then the journal is one event further on.
  resume.resolve({ok:true,session:{...live,transportState:'reconnecting'}});await pending;
  assert.deepEqual(methods(),['acpEvents','acpResume','acpAttach']);
  assert.deepEqual(texts(client.state),['hello','hi','written while resuming'],'replayed before the snapshot, so the snapshot is not refused for skipping history');
  assert.equal(client.state.binding.transportState,'connected','the owner\u2019s opening snapshot was accepted');
  assert.deepEqual(client.state.permissions,[{requestId:'approval'}]);assert.equal(client.state.running,true);
  assert.equal(client.state.connected,true);assert.equal(client.ready,true);
});


// A turn the journal shows as open — it began, and no stop followed — is not
// the owner's to declare finished or lost. Only the owner's `busy` says, and
// only once the owner has answered.
const openTurn=[ev(1,{type:'user_message',requestId:'saved',text:'hello'}),ev(2,{type:'turn_start',turnId:'open'})];
const turnStates=state=>Object.values(state.turns).map(turn=>turn.status);

test('an open turn is not written off before the owner has said whether it is idle',async t=>{
  const {client,hold}=opened(t,{page:pageOf(openTurn)});const resume=hold('acpResume');
  const pending=client.connect();await tick();
  assert.deepEqual(texts(client.state),['hello']);
  assert.deepEqual(turnStates(client.state),['running'],'the journal shows the turn open, and that is all that is known');
  resume.resolve({ok:true,session:{...live,busy:true}});await pending;
  assert.deepEqual(turnStates(client.state),['running'],'the owner is working: the turn is open');
});
test('an open turn the idle owner never finished is written off once the owner says it is idle',async t=>{
  const first=opened(t,{page:pageOf(openTurn)});const resume=first.hold('acpResume');
  const pending=first.client.connect();await tick();
  resume.resolve({ok:true,session:{...live,busy:false,status:'ready',pendingPermissions:[]}});await pending;
  assert.deepEqual(turnStates(first.client.state),['interrupted']);
  // And when the owner's answer lands before the page does.
  const idle={...live,busy:false,status:'ready',pendingPermissions:[]};
  const second=opened(t,{page:pageOf(openTurn),owner:idle});const page=second.hold('acpEvents');
  const opening=second.client.connect();await tick();
  page.resolve(pageOf(openTurn));await opening;
  assert.deepEqual(turnStates(second.client.state),['interrupted']);
});

test('a page still on its way from an attempt that has ended is not applied by the attempt that followed',async t=>{
  const lost={...recorded,remoteExecution:{persistenceError:'owner lost'}};
  const {client,hold,methods,answers}=opened(t,{binding:lost});
  const stale=hold('acpEvents'),refused=hold('acpResume');
  // The first attempt: its resume is refused, its page is still on its way.
  const first=client.connect();await tick();
  refused.resolve({ok:false,code:'owner_lost',error:'The owner is lost'});await first;
  assert.equal(client.state.failure.code,'owner_lost');assert.deepEqual(texts(client.state),[]);
  // The reader gives up on that owner: a recreate, which reads the journal it
  // creates — a page that speaks for the Session it created.
  answers.acpEvents={...pageOf(),session:{...recorded,id:'acp-recreated'}};
  const recreated=hold('acpRecreate');const second=client.connect('recreate');
  recreated.resolve({ok:true,session:{...live,id:'acp-recreated'},recreated:true});await second;
  assert.deepEqual(methods(),['acpEvents','acpResume','acpRecreate','acpEvents','acpAttach']);
  assert.deepEqual(texts(client.state),['hello','hi']);
  // Only now does the page of the ended attempt land.
  stale.resolve(pageOf([ev(1,{type:'user_message',requestId:'old',text:'from the attempt that ended'})]));await tick();await tick();
  assert.deepEqual(texts(client.state),['hello','hi'],'the page of an attempt that has ended changes nothing');
  assert.equal(client.ready,true);
});

test('a resume refused for access ends the attempt, and the page that lands afterwards changes nothing',async t=>{
  const {client,hold}=opened(t);const page=hold('acpEvents'),resume=hold('acpResume');
  const pending=client.connect();await tick();
  resume.resolve({ok:false,code:'remote_access_denied',error:'Session access is not granted to this Peer'});await pending;
  assert.equal(client.state.binding,null);assert.equal(client.state.failure.code,'remote_access_denied');
  page.resolve(pageOf());await tick();await tick();
  assert.deepEqual(texts(client.state),[]);assert.equal(client.state.binding,null);
});

test('the queue is the owner\u2019s: a page read before the owner answered does not restore what the owner has since consumed',async t=>{
  const consumed={...live,queuedMessages:[],cursor:{generation:'g',seq:5}};
  const {client,hold}=opened(t,{page:{...pageOf(),session:{...recorded,queuedMessages:[{requestId:'queued',text:'still here'}],cursor:{generation:'g',seq:2}}}});
  const page=hold('acpEvents');
  const pending=client.connect();await tick();await tick();
  assert.deepEqual(client.state.queuedMessages,[],'the owner answered first, and has no queue');
  page.resolve({...pageOf(),session:{...recorded,queuedMessages:[{requestId:'queued',text:'still here'}],cursor:{generation:'g',seq:2}}});await pending;
  assert.deepEqual(client.state.queuedMessages,[],'the page\u2019s older word on the queue is not taken');
  assert.deepEqual(texts(client.state),['hello','hi']);
});

test('a response that is not a page of this Session is not merged into it, and is said so',async t=>{
  const other=opened(t,{page:{...pageOf(),session:{...recorded,id:'another-session'}}});await other.client.connect();
  assert.equal(other.client.state.error,'Invalid ACP history response');assert.deepEqual(texts(other.client.state),[]);
  assert.equal(other.client.ready,false);assert.equal(other.methods().includes('acpAttach'),false);
  const notAPage=opened(t,{page:{ok:true,session:recorded,cursor:{generation:'g',seq:0}}});await notAPage.client.connect();
  assert.equal(notAPage.client.state.error,'Invalid ACP history response');assert.equal(notAPage.client.state.loading,false);
  // A page with no Session attached at all is still a page of this conversation.
  const bare=opened(t,{page:{...pageOf(),session:undefined}});await bare.client.connect();
  assert.deepEqual(texts(bare.client.state),['hello','hi']);assert.equal(bare.client.ready,true);
});


test('an owner that is gone without a record is not retried forever: the reader can rebuild it explicitly',async t=>{
  // No persistence failure here. The Host refused to attach because the
  // original owner left no record of how it ended, and refuses every retry alike.
  const {client,hold,methods,answers,calls}=opened(t,{binding:recorded});
  const refused={ok:false,code:'remote_broker_lost',error:'The original remote owner is unavailable; its outcome is unknown and no prompt was resent'};
  const first=hold('acpResume');const opening=client.connect();await tick();
  first.resolve(refused);await opening;
  assert.equal(client.state.failure.code,'remote_broker_lost');
  assert.equal(methods().includes('acpRecreate'),false,'a lost owner without the reboot marker still waits for the reader');
  // The reader gives up on that owner: the rebuild is sent with its confirmation.
  answers.acpEvents={...pageOf(),session:{...recorded,id:'acp-rebuilt'}};
  const rebuilt=hold('acpRecreate');const second=client.connect('recreate');await tick();
  assert.equal(methods().filter(method=>method==='acpRecreate').length,1);
  rebuilt.resolve({ok:true,session:{...live,id:'acp-rebuilt'},recreated:true});await second;
  assert.deepEqual(methods(),['acpEvents','acpResume','acpRecreate','acpEvents','acpAttach']);
  assert.equal(calls.find(call=>call.method==='acpRecreate').args.resumeSession,undefined,'an explicit rebuild keeps its fresh-Agent meaning');
});

test('a host-rebooted socket loss rebuilds the remote owner once without a click',async t=>{
  const {client,hold,methods,calls}=opened(t,{binding:recorded});
  const failures=[]; client.subscribe(()=>{if(client.state.failure)failures.push(client.state.failure.code);});
  const refused={ok:false,code:'remote_broker_lost',socketGone:true,error:'The original remote owner is unavailable; its outcome is unknown and no prompt was resent'};
  const first=hold('acpResume');const opening=client.connect();await tick();
  first.resolve(refused);await opening;
  assert.deepEqual(methods(),['acpEvents','acpResume','acpRecreate','acpEvents','acpAttach']);
  assert.deepEqual(calls.find(call=>call.method==='acpRecreate').args,{id:'acp',dshSessionId:'dsh',confirm:true,resumeSession:true});
  assert.equal(client.ready,true);assert.equal(client.state.connecting,false);assert.equal(client.state.failure,null);
  assert.deepEqual(failures,[],'the reader never sees the lost-owner failure card');
});
test('a subscription that finds the rebooted host socket gone rebuilds the remote owner once',async t=>{
  let rejectFirst, attachCalls=0;
  const {client,methods,calls}=opened(t,{binding:recorded,subscribe:(args,signal)=>{
    attachCalls++;
    return new Promise((resolve,reject)=>{
      if(attachCalls===1)rejectFirst=reject;
      signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true});
    });
  }});
  await client.connect();
  assert.equal(attachCalls,1);assert.equal(client.ready,true);
  const error=Object.assign(new Error('The original remote owner is unavailable; its outcome is unknown and no prompt was resent'),{
    code:'remote_broker_lost',result:{ok:false,code:'remote_broker_lost',error:{code:'remote_broker_lost',message:'The original remote owner is unavailable; its outcome is unknown and no prompt was resent',socketGone:true}},
  });
  rejectFirst(error);
  for(let i=0;i<20&&(client.connecting||!methods().includes('acpRecreate'));i++)await tick();
  assert.equal(methods().filter(method=>method==='acpRecreate').length,1);
  assert.deepEqual(calls.find(call=>call.method==='acpRecreate').args,{id:'acp',dshSessionId:'dsh',confirm:true,resumeSession:true});
  assert.equal(client.state.failure,null);assert.equal(client.ready,true);
});

test('another failure is not rebuilt by that action: it is an ordinary resume',async t=>{
  const {client,hold,methods}=opened(t,{binding:recorded});
  const refused={ok:false,code:'ssh_connection_failed',error:'SSH connection failed'};
  const first=hold('acpResume');const opening=client.connect();await tick();
  first.resolve(refused);await opening;
  assert.equal(client.state.failure.code,'ssh_connection_failed');
  const resumed=hold('acpResume');const second=client.connect('recreate');await tick();
  resumed.resolve(refused);await second.catch(()=>{});
  assert.equal(methods().includes('acpRecreate'),false);
  assert.equal(methods().filter(method=>method==='acpResume').length,2);
});
