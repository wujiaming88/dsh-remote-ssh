import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {SessionClient} from '../src/client/session.js';
import {connectionPresentation,remoteConnectionPresentation,remoteSleeping,SYNC_GRACE_MS} from '../src/client/stream-view-model.js';
import {runningTailPresentation} from '../src/client/running-tail-model.js';

// Since 3.0.0-rc.161 an idle remote owner sleeps (lib/owner-governor.js, lib/durable-session.js hibernate): the Host's
// record says so with `remoteExecution.sleeping === true`. Waking it takes about 3.3 s on a real host. A page left open
// on it is answered by a standby (lib/stream-liveness.js) that wakes nothing; a message, or opening the Session, wakes it.
// These pin what the page says in each of those moments: asleep is a calm notice with no action, a wake is said to be one
// from its first moment, and a standby's clean end is not told as a drop. Nothing is read as sleep without the Host's word.

// What the Host keeps for a sleeping owner, as its store gives it to the page (lib/acp.js record): `detached` as status
// and as transport, and the owner locator saying that it sleeps.
const execution={id:'owner-1',epoch:'sleeping-epoch',protocol:'dsh-acp-broker/1',taskStatus:'detached',lastRemoteSeq:2,sleeping:true,sleptAt:1_700_000_000_000};
const stored={id:'acp',sessionId:'native-acp',agent:'claude',status:'detached',busy:false,cursor:{generation:'g',seq:2},transportState:'detached',remoteExecution:execution,
  pendingPermissions:[],pendingElicitations:[],config:{},capabilities:{},commands:[]};
// The facade a page holds while the owner sleeps: on the Host's helper, its link up (lib/stream-liveness.js `standby`).
const standby={...stored,transportState:'connected'};
// The owner once woken: nothing says `sleeping` any more (lib/durable-session.js clearSleeping).
const awake={...stored,status:'ready',transportState:'connected',remoteExecution:{id:'owner-1',epoch:'epoch-2',protocol:'dsh-acp-broker/1',taskStatus:'ready',lastRemoteSeq:2}};
const state=(binding,extra={})=>({binding,connecting:false,connected:true,everConnected:true,...extra});

// ---- What is read as sleep, and what a sleeping owner is not ----
test('sleep is read only from the Host\'s `remoteExecution.sleeping === true`',()=>{
  assert.equal(remoteSleeping(state(standby)),true);
  for(const binding of [null,{},awake,{...standby,remoteExecution:{}},{...standby,remoteExecution:{sleeping:false}},{...standby,remoteExecution:{sleeping:'true'}},
    {...standby,remoteExecution:{sleeping:null}},{...standby,remoteExecution:undefined},{...stored,remoteExecution:{id:'owner-1',taskStatus:'detached'},status:'detached',transportState:'detached'}])
    assert.equal(remoteSleeping({binding}),false,JSON.stringify(binding));
  assert.equal(remoteSleeping(undefined),false);
});

test('a sleeping owner at rest is not offline: no failure and no Retry, and the composer\'s gate stays open',()=>{
  // On its helper, and only in the Host's store: both are how a sleeping owner rests.
  for(const binding of [standby,stored])assert.deepEqual(remoteConnectionPresentation(state(binding)),{closed:false,offline:false,retryable:false},JSON.stringify(binding));
  // A binding that does not say `sleeping` keeps its ordinary reading: a detached transport is a failure to retry.
  const {sleeping:_dropped,...restless}=execution;
  assert.deepEqual(remoteConnectionPresentation(state({...stored,remoteExecution:restless})),{closed:false,offline:true,retryable:true});
  // A link that is really down is read as for an awake owner.
  assert.deepEqual(remoteConnectionPresentation(state({...standby,transportState:'disconnected'})),{closed:false,offline:true,retryable:true});
  assert.deepEqual(remoteConnectionPresentation(state({...standby,transportState:'reconnecting'})),{closed:false,offline:true,retryable:false});
  assert.deepEqual(remoteConnectionPresentation(state({...standby,status:'closed'})),{closed:true,offline:false,retryable:false});
});

// ---- The notices ----
test('asleep: one calm notice in the polite region, no action, no detail and nothing to expand',()=>{
  const presentation=connectionPresentation(state(standby));
  assert.deepEqual(presentation,{kind:'sleeping',labelKey:null,titleKey:'flow.sleepingTitle',tone:'neutral',manual:false});
  assert.equal(presentation.detailKey,undefined);assert.equal(presentation.causeKey,undefined);assert.equal(presentation.attempt,undefined);
  // The bar owns this state: the running line knows the Session is not to be watched and stays still.
  assert.equal(runningTailPresentation(state(standby)).unobservable,true);
});

test('waking: said from its first moment, before the grace window, in place of "connecting"',()=>{
  // Opening a sleeping Session: its resume wakes the owner, and takes seconds.
  const opening=state(stored,{connecting:true,connected:false,everConnected:false,waking:true,connectingAt:1000});
  const first=connectionPresentation(opening,{now:()=>1001});
  assert.deepEqual(first,{kind:'waking',labelKey:null,titleKey:'flow.wakingTitle',tone:'neutral',manual:false});
  assert.equal(connectionPresentation(opening,{now:()=>1000+SYNC_GRACE_MS+5000}).kind,'waking','still waking after the window, with nothing to expand');
  // A message sent from a page on the standby: the stream is up, the wake is asked by the message.
  assert.equal(connectionPresentation(state(standby,{waking:true})).kind,'waking');
  // Without the Host's word that the owner sleeps, nothing is said to be a wake: the same wait is the ordinary connection.
  const restless=state({...stored,remoteExecution:{id:'owner-1',taskStatus:'detached'}},{connecting:true,connected:false,everConnected:false,waking:true,connectingAt:1000});
  assert.equal(connectionPresentation(restless,{now:()=>1000+SYNC_GRACE_MS+1}).titleKey,'flow.connectingTitle');
  assert.equal(connectionPresentation(state(awake,{waking:true})),null);
});

test('a standby that ended because the owner was woken elsewhere is not told as a drop',()=>{
  // The standby ends with a clean EOF (lib/stream-liveness.js) and the page attaches again a second later.
  const reattaching=state(standby,{connected:false,subscriptionDiagnostic:{reason:'eof',code:null,retryAttempt:1},disconnectedAt:1000});
  const presentation=connectionPresentation(reattaching,{now:()=>1000+SYNC_GRACE_MS+1});
  assert.deepEqual(presentation,{kind:'sleeping',labelKey:null,titleKey:'flow.sleepingTitle',tone:'neutral',manual:false});
  // The same end for an owner that is not asleep is still "Syncing…" with its cause, as before.
  const ordinary=state(awake,{connected:false,subscriptionDiagnostic:{reason:'eof',code:null,retryAttempt:1},disconnectedAt:1000});
  const syncing=connectionPresentation(ordinary,{now:()=>1000+SYNC_GRACE_MS+1});
  assert.equal(syncing.kind,'syncing');assert.equal(syncing.causeKey,'flow.streamReasonEof');assert.equal(syncing.attempt,1);
});

test('every other drop of a sleeping owner\'s stream is still told, with its cause',()=>{
  for(const [diagnostic,causeKey,causeCode] of [
    [{reason:'error',code:'http_503',retryAttempt:2},'flow.streamReasonError','http_503'],
    [{reason:'heartbeat_timeout',code:null,retryAttempt:2},'flow.streamReasonHeartbeat',null],
  ]){
    const presentation=connectionPresentation(state(standby,{connected:false,transportError:'Connection heartbeat timed out',subscriptionDiagnostic:diagnostic,disconnectedAt:1000}),{now:()=>1000+SYNC_GRACE_MS+1});
    assert.equal(presentation.kind,'syncing');assert.equal(presentation.causeKey,causeKey);assert.equal(presentation.causeCode,causeCode);assert.equal(presentation.manual,false);
  }
  // A stream that is down with no word yet is silent inside the window and named after it, as for any Session.
  const silent=state(standby,{connected:false,disconnectedAt:1000});
  assert.equal(connectionPresentation(silent,{now:()=>1001}),null);
  assert.equal(connectionPresentation(silent,{now:()=>1000+SYNC_GRACE_MS+1}).kind,'syncing');
});

test('sleep yields to what matters more: a persistence failure, a closed Session, a link that is down, an Agent error',()=>{
  const persistence=connectionPresentation(state({...standby,remoteExecution:{...execution,persistenceError:'ENOSPC'}}));
  assert.equal(persistence.kind,'persistence');assert.equal(persistence.manual,true);
  assert.equal(connectionPresentation(state({...standby,status:'closed'})).kind,'closed');
  const down=connectionPresentation(state({...standby,transportState:'disconnected',lastTransportError:'ssh exited 255'}));
  assert.equal(down.kind,'failed');assert.equal(down.manual,true);assert.equal(down.detail,'ssh exited 255');
  const reconnecting=connectionPresentation(state({...standby,transportState:'reconnecting'}));
  assert.equal(reconnecting.kind,'reconnecting');assert.equal(reconnecting.causeKey,'flow.transportReasonReconnecting');
  // An owner that is not asleep and failed is told so, as before.
  assert.equal(connectionPresentation(state({...awake,status:'error',remoteExecution:{taskStatus:'error'}},{error:'agent crashed'})).titleKey,'flow.agentFailedTitle');
});

test('both locales name the two states, and the bar registers them once',()=>{
  const source=readFileSync(new URL('../src/client/connection-status.js',import.meta.url),'utf8');
  const zh=source.slice(source.indexOf('zh:{'),source.indexOf('en:{')),en=source.slice(source.indexOf('en:{'));
  assert.match(zh,/'flow\.sleepingTitle':'远端会话已休眠 · 发送消息时会自动唤醒（通常需要几秒）'/);
  assert.match(zh,/'flow\.wakingTitle':'正在唤醒远端…'/);
  assert.match(en,/'flow\.sleepingTitle':'The remote session is asleep · Sending a message wakes it automatically \(usually a few seconds\)'/);
  assert.match(en,/'flow\.wakingTitle':'Waking the remote session…'/);
  for(const key of ['flow.sleepingTitle','flow.wakingTitle'])assert.equal(source.split(`'${key}':`).length-1,2,key+' in both tables');
});

// ---- The bar ----
const createElement=(type,props,...children)=>({type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}});
Object.assign(globalThis,{h:createElement,ui:{Button:'Button'},NativeIcon:'NativeIcon'});
function component(file,name){const url=new URL('../src/client/'+file,import.meta.url),source=readFileSync(url,'utf8');return runInThisContext(source.replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+`\n${name};`,{filename:url.href});}
const children=tree=>{const value=tree?.props?.children;return Array.isArray(value)?value.filter(Boolean):[value].filter(Boolean);};
function find(node,predicate,found=[]){if(!node||typeof node!=='object')return found;if(predicate(node))found.push(node);for(const child of children(node))find(child,predicate,found);return found;}
function text(node){if(node==null||typeof node==='boolean')return '';if(typeof node==='string'||typeof node==='number')return String(node);return children(node).map(text).join('');}
// Minimal React with a per-render hook cursor, as tests/client-connection-status.test.mjs has it.
function hookRuntime(){const states=[],refs=[],effects=[];let cursor=0,ei=0,pending=[];const React={useState(initial){const i=cursor++;if(!(i in states))states[i]=typeof initial==='function'?initial():initial;return[states[i],next=>{states[i]=typeof next==='function'?next(states[i]):next;}];},
  useRef(initial){const key='ref'+cursor++;if(!(key in refs))refs[key]={current:initial};return refs[key];},
  useEffect(effect,deps){const i=ei++,prev=effects[i],changed=!prev||!deps||!prev.deps||prev.deps.length!==deps.length||deps.some((v,k)=>!Object.is(v,prev.deps[k]));if(!changed)return;prev?.cleanup?.();const record={deps,cleanup:null};effects[i]=record;pending.push(()=>{record.cleanup=effect()||null;});},
};React.useLayoutEffect=React.useEffect;return{render(component,props){globalThis.React=React;cursor=0;ei=0;pending=[];return component(props);},unmount(){for(const e of effects)e?.cleanup?.();}};}
const ConnectionStatusBar=component('connection-status.js','ConnectionStatusBar');
const t=key=>key;

test('the sleeping notice is a settled line in the polite region: nothing to click, nothing to expand, nothing turning',()=>{
  const runtime=hookRuntime();
  const tree=runtime.render(ConnectionStatusBar,{presentation:connectionPresentation(state(standby)),onRetry:()=>assert.fail('asleep is not retryable'),busy:false,t});
  assert.equal(tree.props['data-kind'],'sleeping');assert.equal(tree.props['data-tone'],'neutral');
  const live=find(tree,n=>n.props?.className==='rssh-connection-live');
  const alert=live.find(n=>n.props.role==='alert'),status=live.find(n=>n.props.role==='status');
  assert.equal(children(alert).length,0,'nothing is announced assertively: there is no fault');
  assert.match(text(status),/flow\.sleepingTitle/,'the notice is a polite status');
  assert.equal(status.props['aria-live'],'polite');
  assert.equal(find(tree,n=>n.type==='Button').length,0,'no Retry');
  assert.equal(find(tree,n=>n.type==='details').length,0,'no View details');
  const icon=find(tree,n=>n.type==='NativeIcon')[0];
  assert.equal(icon.props.name,'pause','the pause mark');assert.equal(icon.props.className,undefined,'and it does not turn');
  runtime.unmount();
});

test('the waking notice turns, and offers nothing to click',()=>{
  const runtime=hookRuntime();
  const tree=runtime.render(ConnectionStatusBar,{presentation:connectionPresentation(state(standby,{waking:true})),onRetry:()=>assert.fail('a wake is automatic'),busy:false,t});
  assert.equal(tree.props['data-kind'],'waking');assert.equal(tree.props['data-tone'],'neutral');
  const status=find(tree,n=>n.props.role==='status')[0];
  assert.match(text(status),/flow\.wakingTitle/);
  assert.deepEqual(children(find(tree,n=>n.props.role==='alert')[0]),[]);
  assert.equal(find(tree,n=>n.type==='Button').length,0);assert.equal(find(tree,n=>n.type==='details').length,0);
  const icon=find(tree,n=>n.type==='NativeIcon')[0];
  assert.equal(icon.props.name,'refresh');assert.equal(icon.props.className,'rssh-connection-icon-spin','a wake is in progress');
  runtime.unmount();
});

// ---- The client ----
// A SessionClient with the Host replaced: every request and stream is kept, a stream stays open until the test ends it,
// and time moves only when the test fires a timer.
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const ev=(seq,patch)=>({generation:'g',seq,sessionId:'native-acp',...patch});
const journal=[ev(1,{type:'user_message',requestId:'saved',text:'hello'}),ev(2,{type:'text',text:'hi'})];
const texts=client=>client.state.items.map(item=>item.text);
function harness(t,{binding=stored,owner=awake,answers={}}={}) {
  const calls=[],streams=[],timers=new Map();let timerId=0;
  const later=(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id;};
  const cancel=id=>timers.delete(id);
  const api=async(method,args)=>{
    calls.push({method,args});
    if(answers[method])return answers[method](args);
    if(method==='acpEvents')return{ok:true,events:journal,cursor:{generation:'g',seq:2},oldestSeq:1,hasEarlier:false,session:binding};
    return{ok:true,session:typeof owner==='function'?owner():owner};
  };
  const stream=(method,args,signal,emit)=>{
    calls.push({method,args});
    return new Promise((resolve,reject)=>{
      const row={method,args,signal,emit,resolve,reject};streams.push(row);
      signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true});
    });
  };
  const client=new SessionClient({sessionId:'dsh',remote:true,workspace:{id:'w'},backend:{type:'claude'},binding},{api,stream,setTimeout:later,clearTimeout:cancel});
  t.after(()=>client.dispose());
  const streamOf=method=>streams.filter(row=>row.method===method).at(-1);
  async function fire(ms){const matches=[...timers].filter(([,timer])=>timer.ms===ms);assert.ok(matches.length,`missing ${ms}ms timer`);for(const [id,timer] of matches){timers.delete(id);timer.fn();}await tick();}
  // Opens the Session onto a standby: the owner answers asleep, and the subscription is one (lib/stream-liveness.js): replay, then the sleeping facade's snapshot.
  async function onStandby(snapshot=standby){
    const opening=client.connect();await tick();
    const attach=streamOf('acpAttach');attach.emit({type:'replay',reset:false,cursor:attach.args.cursor});attach.emit({type:'snapshot',state:snapshot});await opening;await tick();
    assert.equal(client.state.connected,true);
  }
  return{client,calls,streams,streamOf,fire,onStandby,methods:()=>calls.map(call=>call.method)};
}

test('opening a sleeping Session says it is waking it, while the conversation is already readable',async t=>{
  const resume=deferred();
  const h=harness(t,{answers:{acpResume:()=>resume.promise}});
  const opening=h.client.connect();await tick();
  assert.equal(h.client.state.waking,true,'the resume wakes the owner, and that is what the wait is called');
  assert.equal(h.client.state.connecting,true);assert.equal(h.client.state.resuming,false);
  assert.equal(connectionPresentation(h.client.state,{now:()=>Date.now()+SYNC_GRACE_MS+1}).kind,'waking');
  assert.deepEqual(texts(h.client),['hello','hi'],'history is not held for the owner');
  resume.resolve({ok:true,session:awake});await opening;
  assert.equal(h.client.state.waking,false,'the woken owner\'s snapshot ends the wake');
  assert.equal(remoteSleeping(h.client.state),false);assert.equal(h.client.state.connecting,false);
  assert.notEqual(connectionPresentation(h.client.state,{now:()=>Date.now()+SYNC_GRACE_MS+1})?.kind,'waking');
  assert.deepEqual(h.methods(),['acpEvents','acpResume','acpAttach']);
});

test('a resume that fails, or that finds the Session closed, ends the wake',async t=>{
  const refused=harness(t,{answers:{acpResume:async()=>({ok:false,code:'remote_wake_failed',error:'The remote launcher did not replace the sleeping owner'})}});
  await refused.client.connect();
  assert.equal(refused.client.state.waking,false);assert.equal(refused.client.state.failure.code,'remote_wake_failed');
  assert.equal(refused.client.state.error,'The remote launcher did not replace the sleeping owner');
  const closed=harness(t,{owner:{...standby,status:'closed',lastError:'ended'}});
  await closed.client.connect();
  assert.equal(closed.client.state.binding.status,'closed');assert.equal(closed.client.state.waking,false);assert.equal(closed.client.retryBlocked,true);
});

test('a Session whose owner is not asleep is never said to be waking',async t=>{
  const resume=deferred();
  const h=harness(t,{binding:{...stored,remoteExecution:{id:'owner-1',taskStatus:'detached'}},answers:{acpResume:()=>resume.promise}});
  const opening=h.client.connect();await tick();
  assert.equal(h.client.state.waking,false);
  assert.equal(connectionPresentation(h.client.state,{now:()=>Date.now()+SYNC_GRACE_MS+1}).titleKey,'flow.connectingTitle','the same wait, named as before');
  resume.resolve({ok:true,session:awake});await opening;
  assert.equal(h.client.state.waking,false);
});

test('a message to a sleeping owner is a wake until the owner\'s first event',async t=>{
  const h=harness(t,{owner:()=>h.awake||standby});await h.onStandby();
  assert.equal(connectionPresentation(h.client.state).kind,'sleeping');
  h.client.composer.setDraft('wake up');
  const sending=h.client.sendDraft();await tick();
  const prompt=h.streamOf('acpPrompt');assert.ok(prompt,'the message is sent, and it is what wakes the owner');
  assert.equal(h.client.state.waking,true);assert.equal(connectionPresentation(h.client.state).kind,'waking');
  // The sleeping facade reports itself once more while it is being replaced (lib/durable-session.js dispose): still asleep, still waking.
  const attach=h.streamOf('acpAttach');attach.emit({type:'snapshot',state:{...standby,status:'detached',transportState:'detached'}});
  assert.equal(h.client.state.waking,true);assert.equal(connectionPresentation(h.client.state).kind,'waking','not a failure');
  // The owner's first event: it is awake and at work.
  const requestId=h.client.composer.pending.requestId;
  prompt.emit(ev(3,{type:'request_ack',requestId}));
  assert.equal(h.client.state.waking,false,'the first event ends the wake');
  prompt.emit(ev(4,{type:'user_message',requestId,text:'wake up'}));prompt.emit(ev(5,{type:'turn_start',turnId:'t1'}));
  prompt.emit({type:'snapshot',state:{...awake,cursor:{generation:'g',seq:5}}});
  assert.equal(remoteSleeping(h.client.state),false,'the woken owner\'s snapshot replaces the sleeping record');
  h.awake={...awake,cursor:{generation:'g',seq:5},busy:true};
  prompt.resolve();await sending;
  assert.equal(h.client.state.waking,false);assert.equal(h.client.state.running,true);assert.equal(connectionPresentation(h.client.state),null);
  assert.equal(h.client.composer.getSnapshot().sending,false);
});

test('a wake refused while the owner is still asleep ends with the owner said to be asleep',async t=>{
  const h=harness(t,{owner:standby});await h.onStandby();
  h.client.composer.setDraft('too soon');
  const sending=h.client.sendDraft();await tick();
  const prompt=h.streamOf('acpPrompt');assert.equal(h.client.state.waking,true);
  prompt.reject(Object.assign(new Error('The remote owner has not finished hibernating; retry in a moment'),{code:'owner_alive'}));
  await assert.rejects(sending,/has not finished hibernating/);
  assert.equal(h.client.state.waking,false,'the refused wake is over');
  assert.equal(h.client.state.composer,undefined);
  assert.equal(h.methods().at(-1),'acpState','the owner is asked for its word afterwards, as after any prompt stream');
  assert.equal(h.methods().filter(method=>method==='acpState').length,1,'once');
  assert.equal(connectionPresentation(h.client.state).kind,'sleeping','and its word is: still asleep');
  assert.match(h.client.composer.getSnapshot().error,/has not finished hibernating/,'the refusal itself is said by the composer');
});

test('a snapshot that no longer says the owner sleeps ends the wake, from an action as well',async t=>{
  const h=harness(t,{owner:()=>h.awake||standby});await h.onStandby();
  h.client.publish({waking:true});
  await h.client.action('acpState');
  assert.equal(h.client.state.waking,true,'a word that still says `sleeping` leaves the wake in flight');
  h.awake=awake;
  await h.client.action('acpState');
  assert.equal(h.client.state.waking,false,'the owner is awake');
  assert.equal(remoteSleeping(h.client.state),false);
});

test('a standby that ends because the owner was woken elsewhere is attached again without being told as a drop',async t=>{
  const h=harness(t,{owner:standby});await h.onStandby();
  const standbyStream=h.streamOf('acpAttach');standbyStream.resolve();await tick();
  // The client's own record of the end is as for any stream (its diagnostics are unchanged); only what is said of it differs.
  assert.equal(h.client.state.connected,false);
  assert.deepEqual(h.client.state.subscriptionDiagnostic,{reason:'eof',code:null,retryAttempt:1});
  const presentation=connectionPresentation(h.client.state,{now:()=>Date.now()+SYNC_GRACE_MS+1});
  assert.equal(presentation.kind,'sleeping','the bar keeps saying the owner sleeps');
  assert.equal(presentation.causeKey,undefined,'the EOF is not offered as a cause');assert.equal(presentation.attempt,undefined);
  await h.fire(1000);
  const again=h.streamOf('acpAttach');assert.ok(again,'a second attach, a second later');assert.notEqual(again,standbyStream);
  again.emit({type:'replay',reset:false,cursor:again.args.cursor});
  again.emit({type:'snapshot',state:awake});
  assert.equal(h.client.state.connected,true);assert.equal(remoteSleeping(h.client.state),false);
  assert.equal(connectionPresentation(h.client.state),null,'and nothing is said once the awake owner has answered');
  assert.deepEqual(h.methods().filter(method=>method!=='acpAttach'),['acpEvents','acpResume'],'no second resume: the wake was not asked for here');
});

test('a re-attach that fails after a standby ended is still told, with its cause',async t=>{
  const h=harness(t,{owner:standby});await h.onStandby();
  h.streamOf('acpAttach').resolve();await tick();
  await h.fire(1000);
  h.streamOf('acpAttach').reject(Object.assign(new Error('HTTP 503'),{code:'http_503'}));await tick();
  assert.deepEqual(h.client.state.subscriptionDiagnostic,{reason:'error',code:'http_503',retryAttempt:2});
  const presentation=connectionPresentation(h.client.state,{now:()=>Date.now()+SYNC_GRACE_MS+1});
  assert.equal(presentation.kind,'syncing');assert.equal(presentation.causeKey,'flow.streamReasonError');assert.equal(presentation.causeCode,'http_503');
  assert.equal(h.client.state.waking,false);
});
