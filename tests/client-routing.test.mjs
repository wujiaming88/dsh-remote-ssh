import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createBackendRouter,knownRemoteBlank,isNoAnswer,displayedSession} from '../src/client/router.js';
const settle=async()=>{for(let i=0;i<8;i++)await Promise.resolve()};
function setup(t){const pending=[],visible=[];const router=createBackendRouter({load:sessionId=>new Promise(resolve=>pending.push({sessionId,resolve})),show:value=>visible.push(value)});t.after(()=>router.dispose());return{router,pending,visible}}
const remote=sessionId=>({ok:true,sessionId,remote:true,workspace:{id:'w'},backend:{type:'claude'}});
test('pending lookup and session-not-found cannot acquire native Chat',async t=>{
 const {router,pending,visible,fire}=clocked(t);router.select('local');await settle();assert.equal(visible.at(-1),false);
 // A DSH Session the Host says is not there is asked about a few times more — the app may not have loaded it again yet — and claims nothing all the while.
 for(let i=0;i<3;i++){pending[i].resolve({ok:false,code:'session_not_found',error:'not found'});await settle();assert.equal(router.getSnapshot().phase,'loading','asked again: '+(i+1));await fire();}
 pending[3].resolve({ok:false,code:'session_not_found',error:'not found'});await settle();
 assert.equal(router.getSnapshot().phase,'error');assert.equal(router.getSnapshot().error,'not found');assert.equal(visible.at(-1),false);
 router.refresh();await settle();assert.equal(visible.at(-1),false);
});
test('late remote responses cannot seize a newer local session',async t=>{
 const {router,pending,visible}=setup(t);router.select('remote');await settle();router.select('local');await settle();
 pending[0].resolve(remote('remote'));await settle();assert.equal(router.getSnapshot().sessionId,'local');assert.equal(visible.at(-1),false);
 pending[1].resolve({ok:true,sessionId:'local',remote:false,backend:{type:'dsh'}});await settle();assert.equal(router.getSnapshot().phase,'native');
});
test('only complete remote identity and a supported backend own the surface',async t=>{
 for(const value of [{ok:true,sessionId:'s',remote:true,backend:{type:'claude'}},{...remote('s'),backend:{type:'unknown'}},{...remote('s'),backend:{type:'dsh'}},{...remote('s'),remote:false}]){
  const {router,pending,visible}=setup(t);router.select('s');await settle();pending[0].resolve(value);await settle();assert.equal(visible.at(-1),false);
 }
});
test('a confirmed remote owns one view and may retain its own failure state',async t=>{
 const {router,pending,visible}=setup(t);router.select('r');await settle();pending[0].resolve(remote('r'));await settle();assert.equal(visible.at(-1),true);
 router.refresh();await settle();pending[1].resolve({ok:false,error:'offline'});await settle();assert.equal(visible.at(-1),true);assert.equal(router.getSnapshot().ownsRemote,true);
 router.select('local');await settle();assert.equal(visible.at(-1),false);
});
test('wrong response identity fails closed and clearing selection releases ownership',async t=>{
 const {router,pending,visible}=setup(t);router.select('a');await settle();pending[0].resolve(remote('b'));await settle();assert.equal(visible.at(-1),false);
 router.select('');assert.equal(router.getSnapshot().phase,'native');assert.equal(visible.at(-1),false);
});
test('disposal prevents delayed requests and listeners from reviving UI',async t=>{
 const {router,pending,visible}=setup(t);let calls=0;router.subscribe(()=>calls++);router.select('s');await settle();router.dispose();const count=calls;
 pending[0].resolve(remote('s'));await settle();assert.equal(calls,count);assert.equal(visible.at(-1),false);
});

test('blank routing uses explicit membership, never a shared directory or its descendants',()=>{
 const views = [{workspaceId:'local',sessionIds:['l']}, {workspaceId:'ssh',sessionIds:['r']}];
 const catalog = [{shellWorkspaceId:'ssh',mirrorPath:'/mirror'}];
 const blank = {blank:true,cwd:'/mirror'};
 assert.equal(knownRemoteBlank({...blank,cwd:'/elsewhere'},'r',views,catalog),true);
 assert.equal(knownRemoteBlank(blank,'l',views,catalog),false);
 assert.equal(knownRemoteBlank({...blank,cwd:'/mirror/sub'},'ungrouped',views,catalog),false);
 assert.equal(knownRemoteBlank({blank:false},'r',views,catalog),false);
 assert.equal(knownRemoteBlank(blank,'',views,catalog),false);
 assert.equal(knownRemoteBlank(blank,'r',[],catalog),false);
 assert.equal(knownRemoteBlank(blank,'r',views,[]),false);
});
test('known remote startup failures retain an error placeholder, not native Chat',async t=>{
 const {router,pending,visible}=setup(t);router.select('r',true,{blankWorkspace:true});await settle();
 assert.equal(visible.at(-1),true);assert.equal(router.getSnapshot().phase,'loading');assert.equal(router.getSnapshot().value,null);
 pending[0].resolve({ok:false,error:'backend unavailable'});await settle();assert.equal(visible.at(-1),true);assert.equal(router.getSnapshot().phase,'error');
 router.select('local',true,{});await settle();assert.equal(visible.at(-1),false);
});
test('backend-free workspaces own their blank-session placeholder',()=>{
 assert.equal(knownRemoteBlank({blank:true},'s',[{workspaceId:'ws',sessionIds:['s']}],[{shellWorkspaceId:'ws'}]),true);
});
test('unselected remote sessions show setup, never native or an active runtime',async t=>{
 const {router,pending,visible}=setup(t);router.select('s');await settle();
 pending[0].resolve({...remote('s'),backend:null,selectionRequired:true});await settle();
 assert.equal(router.getSnapshot().phase,'selection');assert.equal(visible.at(-1),true);
 router.refresh();await settle();pending[1].resolve({ok:false,error:'offline'});await settle();
 assert.equal(router.getSnapshot().phase,'error');assert.equal(visible.at(-1),true);
 router.refresh();await settle();pending[2].resolve(remote('s'));await settle();
 assert.equal(router.getSnapshot().phase,'remote');assert.equal(visible.at(-1),true);
});
test('a recorded remote session cannot be downgraded to a new Agent picker',async t=>{
 const {router,pending,visible}=setup(t);router.select('s',true,{recorded:true});await settle();
 pending[0].resolve({...remote('s'),backend:null,selectionRequired:true});await settle();
 assert.equal(router.getSnapshot().phase,'error');assert.equal(visible.at(-1),true);
});
test('native recorded remote facts cannot be downgraded by a missing private binding',async t=>{
 const {router,pending,visible}=setup(t);router.select('recorded',true,{recorded:true});await settle();
 pending[0].resolve({ok:true,sessionId:'recorded',remote:false,backend:{type:'dsh'}});await settle();
 assert.equal(visible.at(-1),true);assert.equal(router.getSnapshot().phase,'error');
});

test('a remote Session opened before shows the Host\u2019s last answer at once, and is asked again',async t=>{
  const {router,pending,visible}=setup(t);router.select('r');await settle();pending[0].resolve(remote('r'));await settle();const first=router.getSnapshot().value;
  router.select('other');await settle();assert.equal(router.getSnapshot().phase,'loading');
  router.select('r');
  // Before the Host answers: the conversation it last authorized, and no loader.
  assert.equal(router.getSnapshot().phase,'remote');assert.equal(router.getSnapshot().value,first);assert.equal(visible.at(-1),true);
  await settle();assert.equal(pending.length,3,'the Host is asked again all the same');
  pending[2].resolve({...remote('r'),archived:true});await settle();assert.equal(router.getSnapshot().value.archived,true,'what the Host answers now is what stands');
});
test('a remembered answer keeps the surface through a failed re-ask, and nothing is remembered of a native Session',async t=>{
  const {router,pending,visible}=setup(t);router.select('r');await settle();pending[0].resolve(remote('r'));await settle();
  router.select('x');await settle();router.select('r');await settle();pending[2].resolve({ok:false,error:'offline'});await settle();
  assert.equal(router.getSnapshot().phase,'error');assert.equal(router.getSnapshot().ownsRemote,true);assert.equal(visible.at(-1),true);
  router.select('n');await settle();pending[3].resolve({ok:true,sessionId:'n',remote:false,backend:{type:'dsh'}});await settle();assert.equal(router.getSnapshot().phase,'native');
  router.select('x');router.select('n');assert.equal(router.getSnapshot().phase,'loading','a native Session never owned the surface, so there is nothing to show for it');
});
test('the full-page loader waits 200 ms before it appears, and does not wait where motion is reduced',()=>{
  const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');
  assert.match(css,/\.rssh-status\[data-kind='loading'\] \{\s*opacity: 0;\s*animation: rssh-status-appear 0s 200ms forwards;\s*\}/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{\s*\.rssh-status\[data-kind='loading'\] \{ opacity: 1; animation: none; \}\s*\}/);
});

// The Host is asked again when it has not answered: a clock moved by hand stands in for time.
function clocked(t){const pending=[],visible=[],timers=[];
  const router=createBackendRouter({load:sessionId=>new Promise((resolve,reject)=>pending.push({sessionId,resolve,reject})),show:value=>visible.push(value),
    later:(fn,ms)=>{timers.push({fn,ms});return timers.length},cancelTimer:id=>{if(timers[id-1])timers[id-1].fn=null},askAgainAfter:[500,1000,2000]});
  t.after(()=>router.dispose());
  const fire=async()=>{const next=timers.find(timer=>timer.fn);assert.ok(next,'a re-ask is waiting');const fn=next.fn;next.fn=null;fn();await settle();};
  const waiting=()=>timers.filter(timer=>timer.fn).length;
  return{router,pending,visible,timers,fire,waiting}}
const unanswered=code=>({ok:false,code,error:code});

test('when the Host has not answered it is asked again, further apart each time, and what is on screen does not change meanwhile',async t=>{
  const {router,pending,visible,timers,fire,waiting}=clocked(t);
  router.select('r',true,{recorded:true});await settle();
  assert.equal(router.getSnapshot().phase,'loading');assert.equal(router.getSnapshot().ownsRemote,true,"the page has reason to show the plugin's own loading state");
  const shown=visible.length;
  pending[0].resolve(unanswered('network_error'));await settle();
  assert.equal(router.getSnapshot().phase,'loading','nothing is declared failed while it is only unanswered');
  assert.equal(visible.length,shown,'and nothing new is shown');
  await fire();assert.equal(pending.length,2,'asked again');assert.equal(timers[0].ms,500);
  pending[1].resolve(unanswered('unauthenticated'));await settle();await fire();assert.equal(pending.length,3,'the app letting no request through is no answer either');
  assert.deepEqual(timers.map(timer=>timer.ms),[500,1000],'each wait longer than the one before');
  pending[2].resolve(remote('r'));await settle();
  assert.equal(router.getSnapshot().phase,'remote');assert.equal(visible.at(-1),true);
  assert.equal(waiting(),0,'an answer ends the asking');
});

test('a conversation already shown stays on screen, unchanged, while the Host is asked again about it',async t=>{
  const {router,pending,visible,fire}=clocked(t);
  router.select('r');await settle();pending[0].resolve(remote('r'));await settle();
  const shown=visible.length;
  router.refresh();await settle();pending[1].resolve(unanswered('http_503'));await settle();
  assert.equal(router.getSnapshot().phase,'remote','the conversation it had is not replaced by a failure');assert.equal(visible.length,shown);
  await fire();pending[2].resolve(remote('r'));await settle();
  assert.equal(router.getSnapshot().phase,'remote');assert.equal(visible.at(-1),true);
});

test('after the last re-ask it fails as it did before, and is asked no more',async t=>{
  const {router,pending,fire,waiting}=clocked(t);
  router.select('r');await settle();
  for(let i=0;i<3;i++){pending[i].resolve(unanswered('http_404'));await settle();await fire();}
  pending[3].resolve(unanswered('http_404'));await settle();
  assert.equal(router.getSnapshot().phase,'error');assert.equal(router.getSnapshot().error,'http_404');
  assert.equal(router.getSnapshot().ownsRemote,false,'nothing is claimed of a Session the page has no reason to show');
  assert.equal(pending.length,4,'the first ask and three more');assert.equal(waiting(),0);
});

test('what the Host answered stands, and is not asked again',async t=>{
  const {router,pending,waiting}=clocked(t);
  router.select('r',true,{recorded:true});await settle();
  pending[0].resolve({ok:false,code:'binding_mismatch',error:'ACP identity does not match the authoritative DSH workspace'});await settle();
  assert.equal(router.getSnapshot().phase,'error');assert.equal(router.getSnapshot().error,'ACP identity does not match the authoritative DSH workspace');
  assert.equal(router.getSnapshot().ownsRemote,true,'a recorded conversation keeps the plugin\'s own failure, with its way to ask again');
  assert.equal(pending.length,1);assert.equal(waiting(),0);
});

test('leaving the conversation, asking again by hand, or disposing, ends a re-ask that was waiting',async t=>{
  const {router,pending,timers,fire,waiting}=clocked(t);
  router.select('r');await settle();pending[0].resolve(unanswered('network_error'));await settle();
  assert.equal(waiting(),1);
  router.refresh();await settle();assert.equal(pending.length,2,'asked again at once');assert.equal(timers[0].fn,null,'the one that was waiting is dropped');
  pending[1].resolve(unanswered('network_error'));await settle();assert.equal(waiting(),1);
  router.select('other');await settle();assert.equal(waiting(),0,'a re-ask is not left waiting for a conversation that is no longer open');
  pending[2].resolve(unanswered('network_error'));await settle();assert.equal(waiting(),1);
  router.dispose();assert.equal(waiting(),0);
});

test('only a request that got no answer is one to ask again',()=>{
  for(const code of ['network_error','unauthenticated','http_404','http_503'])assert.equal(isNoAnswer(code),true,String(code));
  for(const code of ['binding_mismatch','backend_selection_required','workspace_unavailable','cancelled',undefined,''])assert.equal(isNoAnswer(code),false,String(code));
});

test('a recorded conversation the Host says is not there is taken back as soon as the Host finds it',async t=>{
  const {router,pending,visible,fire}=clocked(t);
  router.select('r',true,{recorded:true});await settle();
  pending[0].resolve({ok:false,code:'session_not_found',error:'DSH Session not found'});await settle();
  assert.equal(router.getSnapshot().phase,'loading');assert.equal(router.getSnapshot().ownsRemote,true,'the plugin\'s own loading state, not the app\'s native view, while the app loads the Session again');
  assert.equal(visible.at(-1),true);
  await fire();pending[1].resolve(remote('r'));await settle();
  assert.equal(router.getSnapshot().phase,'remote');assert.equal(visible.at(-1),true);
});

test("the Session the plugin's view is about is the app's current one, unless the app is showing another one through the view still",()=>{
  assert.equal(displayedSession('a',new Set()),'a',"nothing is shown through the view: the app's current Session");
  assert.equal(displayedSession('a',new Set(['a'])),'a');
  assert.equal(displayedSession('b',new Set(['a'])),'a',"the app's current Session has moved to another while this one is still on screen");
  assert.equal(displayedSession('',new Set(['a'])),'a','the app naming no Session at all is no reason to leave the one on screen');
  assert.equal(displayedSession(undefined,new Set(['c','a'])),'c','otherwise the first one shown, in the order they were shown');
  assert.equal(displayedSession('a',null),'a');
});

test("the view tells which Session the app is showing through it, and that is what decides while it is on screen",()=>{
  const entry=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8');
  assert.match(entry,/const id = displayedSession\(current\.getSnapshot\(\)\.key, shown\);/);
  assert.match(entry,/viewShown: id => \{[\s\S]*?shown\.add\(String\(id\)\); \}, viewHidden: id => \{[\s\S]*?shown\.delete\(String\(id\)\);/);
  assert.match(entry,/useEffect\(\(\) => \{ props\.viewShown\?\.\(props\.sessionId\); return \(\) => props\.viewHidden\?\.\(props\.sessionId\); \}, \[props\.sessionId\]\);/);
});
