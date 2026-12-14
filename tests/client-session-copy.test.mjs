// The entry the plugin registers is drawn through its guard; what these tests look at is what that entry draws.
const drawn=(entry,props)=>{const element=entry(props);if(element&&typeof element.type==='function'&&typeof element.type.prototype?.render==='function')return new element.type(element.props).render();return element&&!element.$$typeof&&element&&typeof element.type==='function'?element.type(element.props):element;};
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {formatError} from '../src/client/api.js';
const react={Fragment:'Fragment'};
const h=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)});
const ui={Modal:'Modal',Button:'Button'};
let apiImpl;
globalThis.__dshClientCopyTest={shared:{api:(...args)=>apiImpl(...args),h,ui,useT:()=>key=>key,formatError,NAMESPACE:'namespace'}};
registerHooks({resolve(specifier,context,next){
  if(specifier==='react')return{url:'dsh-test:copy-react',shortCircuit:true};
  if(specifier==='./shared.js'&&context.parentURL?.includes('/src/client/session-copy.js'))return{url:'dsh-test:copy-shared',shortCircuit:true};
  return next(specifier,context);
},load(url,context,next){
  if(url==='dsh-test:copy-react')return{format:'module',source:'export default globalThis.__dshClientCopyTest.react;',shortCircuit:true};
  if(url==='dsh-test:copy-shared')return{format:'module',source:"const s=globalThis.__dshClientCopyTest.shared;export const api=s.api,h=s.h,ui=s.ui,useT=s.useT,formatError=s.formatError,NAMESPACE=s.NAMESPACE;",shortCircuit:true};
  return next(url,context);
}});
globalThis.__dshClientCopyTest.react=react;
const {installSessionCopy,messages}=await import('../src/client/session-copy.js');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
function findNodes(node,type,found=[]){if(!node||typeof node!=='object')return found;if(node.type===type)found.push(node);for(const child of node.children||[])findNodes(child,type,found);for(const value of Object.values(node.props||{}))if(value&&typeof value==='object')findNodes(value,type,found);return found;}
function fixture(handle,{selected='source',activePanelId=null}={}){
  const registrations=[],overlays=[],cleanups=[],calls=[],opened=[],notices=[],refreshes=[],catalogRows={};let selectedId=selected,panelId=activePanelId,openError=null;
  apiImpl=async(method,args,signal)=>{calls.push({method,args,signal});return handle(method,args);};
  const ctx={locale:{bind:()=>key=>key},sessions:{list:{getSnapshot:()=>({byId:catalogRows})},refresh:async()=>{refreshes.push('sessions');catalogRows.child={blank:true};}},workspaces:{list:{}},layout:{panelInfo:{getSnapshot:()=>({activePanelId:panelId})}},uiSession:{adapter:{current:{getSnapshot:()=>({key:selectedId})}}},uiWorkspace:{openSession:async id=>{if(!catalogRows[id])throw Error('sessions.retain: unknown session '+id);opened.push(id);if(openError)throw openError;}},
    contextMenus:{register:value=>{registrations.push(value);return()=>{};},notify:(...args)=>notices.push(args)},
    slots:{inject:(_name,factory)=>factory(),register:(value,component)=>{overlays.push({...value,component});return()=>{};}},effect:fn=>{const cleanup=fn();if(typeof cleanup==='function')cleanups.push(cleanup);}};
  installSessionCopy(ctx);const registration=registrations[0],overlay=overlays[0],injected=overlay.inject();
  return{ctx,registration,overlay,injected,calls,opened,notices,cleanups,refreshes,catalogRows,setSelected:id=>{selectedId=id;},setPanel:id=>{panelId=id;},setOpenError:error=>{openError=error;},snapshot:()=>injected.hooks.copyDialog.getSnapshot()};
}

test('native session menu appears for durable remote history regardless of source state',async()=>{
  const f=fixture(async method=>method==='sessionActions'?{ok:true,remote:true,canCopy:true,closed:true,archived:true,busy:true,title:'Source'}:{ok:true,sessionId:'child'});
  assert.equal(f.registration.target,'session');assert.equal(f.registration.order,400);
  const actions=await f.registration.resolve({sessionId:'source',displayTitle:'Source'});assert.equal(actions[0].id,'copy-to-new-session');
  assert.deepEqual(await f.registration.resolve({kind:'sessionHeader',sessionId:'source'}),[]);
  const local=fixture(async()=>({ok:true,remote:false,canCopy:false}));assert.deepEqual(await local.registration.resolve({sessionId:'local'}),[]);
  const selection=fixture(async()=>({ok:true,remote:true,selectionRequired:true,canCopy:false}));assert.deepEqual(await selection.registration.resolve({sessionId:'blank'}),[]);
});

test('one native action creates and opens the child, with duplicate submits and late completion guarded',async()=>{
  const pending=deferred(),f=fixture(async(method,args)=>method==='sessionCopyToNew'?pending.promise:{ok:true,remote:true,canCopy:true,title:'Source'});
  const [action]=await f.registration.resolve({sessionId:'source'});await action.run();assert.equal(f.snapshot().busy,false);
  const first=f.injected.submitCopy(),second=f.injected.submitCopy();await second;await flush();
  const request=f.calls.find(call=>call.method==='sessionCopyToNew');assert.equal(f.calls.filter(call=>call.method==='sessionCopyToNew').length,1);
  assert.match(request.args.operationId,/^[0-9a-f-]{36}$/);assert.equal(f.snapshot().busy,true);
  f.injected.dismissCopy();pending.resolve({ok:true,sessionId:'child'});await first;await flush();
  assert.deepEqual(f.opened,[],'dismissed completion never steals navigation');assert.equal(f.snapshot(),null);assert.equal(f.notices.at(-1)[1],true);
  await f.notices.at(-1)[2].run();assert.deepEqual(f.opened,['child']);
});

test('visible completion opens only the unchanged source and failures retain the same operation for retry',async()=>{
  let attempt=0,lastOperation='';const f=fixture(async(method,args)=>{
    if(method==='sessionActions')return{ok:true,remote:true,canCopy:true,title:'Source'};
    lastOperation=args.operationId;if(attempt++===0)return{ok:false,code:'offline',error:'offline'};return{ok:true,sessionId:'child'};
  });
  const [action]=await f.registration.resolve({sessionId:'source'});await action.run();await f.injected.submitCopy();assert.match(f.snapshot().error,/offline/);
  const firstOperation=f.calls.find(call=>call.method==='sessionCopyToNew').args.operationId;
  await f.injected.submitCopy();assert.equal(f.calls.filter(call=>call.method==='sessionCopyToNew').length,2);assert.equal(firstOperation,lastOperation);
  assert.deepEqual(f.opened,['child']);assert.equal(f.snapshot(),null);
});

test('an active global panel prevents auto-navigation while the success action still opens the child',async()=>{
  const f=fixture(async method=>method==='sessionActions'?{ok:true,remote:true,canCopy:true,title:'Source'}:{ok:true,sessionId:'child'},{activePanelId:'settings'});
  const [action]=await f.registration.resolve({sessionId:'source',displayTitle:'Source'});await action.run();await f.injected.submitCopy();
  assert.deepEqual(f.opened,[]);assert.equal(f.snapshot(),null);await f.notices.at(-1)[2].run();assert.deepEqual(f.opened,['child']);
});

test('an automatic open failure keeps an explicit open action and untitled rows retain identity',async()=>{
  const f=fixture(async method=>method==='sessionActions'?{ok:true,remote:true,canCopy:true,title:null}:{ok:true,sessionId:'child'});
  const [action]=await f.registration.resolve({sessionId:'source',displayTitle:'Native title'});await action.run();assert.equal(f.snapshot().title,'Native title');
  f.setOpenError(Error('open failed'));await f.injected.submitCopy();assert.deepEqual(f.opened,['child']);assert.match(f.notices.at(-1)[0],/session.copyOpenFailed/);
  f.setOpenError(null);await f.notices.at(-1)[2].run();assert.deepEqual(f.opened,['child','child']);
});

test('late failure cannot replace another session dialog and disposal prevents late publication',async()=>{
  const pending=deferred(),f=fixture(async(method,args)=>method==='sessionCopyToNew'?pending.promise:{ok:true,remote:true,canCopy:true,title:'Source'});
  const [action]=await f.registration.resolve({sessionId:'source'});await action.run();const submitting=f.injected.submitCopy();await flush();
  const [other]=await f.registration.resolve({sessionId:'other'});await other.run();const current=f.snapshot();assert.equal(current.sessionId,'other');
  pending.resolve({ok:false,error:'failed'});await submitting;await flush();assert.strictEqual(f.snapshot(),current);assert.equal(f.notices.at(-1)[1],false);assert.equal(f.notices.at(-1)[2].label,'session.copyViewRetry');
  for(const cleanup of f.cleanups)cleanup();f.notices.at(-1)[2].run();assert.equal(f.snapshot(),null);
});

test('copy dialog renders accessible busy/error feedback and working controls',async()=>{
  const f=fixture(async()=>({ok:true,remote:true,canCopy:true})),calls=[];
  const dialog={title:'Source',busy:true,error:'failed',metadata:{canCopy:true}};
  const tree=drawn(f.overlay.component,{useCopyDialog:read=>read(dialog),dismissCopy:()=>calls.push('dismiss'),submitCopy:()=>calls.push('submit')});
  const buttons=findNodes(tree,'Button');assert.equal(buttons.length,2);assert.equal(buttons[1].props.disabled,true);assert.equal(buttons[1].props.loading,true);
  assert.equal(findNodes(tree,'p').filter(node=>node.props.role==='alert').length,1);assert.equal(findNodes(tree,'p').filter(node=>node.props.role==='status').length,1);
  // Since 3.0.0-rc.151 the busy dialog is one sentence (notes/session-lifecycle-inventory.md 9.2): 「已等待 N 秒；无需停留在本页。」 is gone.
  assert.equal(findNodes(tree,'p').some(node=>node.props.className==='rssh-session-copy-elapsed'),false,'no waiting-time line under it');
  assert.equal(findNodes(tree,'p').length,3,'the source, the description and the one status sentence');
  tree.props.onClose();assert.deepEqual(calls,['dismiss']);
  assert.equal(drawn(f.overlay.component,{useCopyDialog:read=>read(null),dismissCopy(){},submitCopy(){}}),null);
});

test('real injected overlay props wire the X, footer Close and Create controls',async()=>{
  const f=fixture(async method=>method==='sessionActions'?{ok:true,remote:true,canCopy:true,title:'Source'}:{ok:true,sessionId:'child'});
  const [action]=await f.registration.resolve({sessionId:'source',displayTitle:'Source'});
  const render=()=>drawn(f.overlay.component,{useCopyDialog:read=>read(f.snapshot()),dismissCopy:f.injected.dismissCopy,submitCopy:f.injected.submitCopy});
  await action.run();let tree=render();tree.props.onClose();assert.equal(f.snapshot(),null,'Modal X uses the injected dismissCopy');
  await action.run();tree=render();findNodes(tree,'Button')[0].props.onClick();assert.equal(f.snapshot(),null,'footer Close uses the same injected dismissal');
  await action.run();tree=render();await findNodes(tree,'Button')[1].props.onClick();assert.deepEqual(f.opened,['child'],'Create uses the injected submitCopy');assert.equal(f.snapshot(),null);
});

test('a busy copy starts no clock, and closing the dialog does not cancel its completion',async()=>{
  // The dialog counted seconds once a second while busy; since 3.0.0-rc.151 nothing is counted, so no interval is started.
  let finish;const gate=new Promise(resolve=>{finish=resolve;}),originalSet=global.setInterval;let started=0;
  global.setInterval=()=>{started++;return 17;};
  try{
    const f=fixture(async method=>{if(method==='sessionActions')return{ok:true,remote:true,canCopy:true,title:'Source'};await gate;return{ok:true,sessionId:'child',context:{records:1}};});
    const [action]=await f.registration.resolve({sessionId:'source',displayTitle:'Source'});await action.run();const pending=f.injected.submitCopy();
    assert.equal(f.snapshot().busy,true);assert.equal('elapsedSeconds' in f.snapshot(),false,'nothing is counted');assert.equal(started,0,'and no clock is started');
    f.injected.dismissCopy();assert.equal(f.snapshot(),null);finish();await pending;assert.equal(f.snapshot(),null,'late completion does not reopen the dismissed dialog');
  }finally{global.setInterval=originalSet;}
});

test('copy performs one sequential follow-up when a pre-copy list baseline omitted the child',async()=>{
  const f=fixture(async method=>method==='sessionActions'?{ok:true,remote:true,canCopy:true,title:'Source'}:{ok:true,sessionId:'child'});let attempt=0;
  f.ctx.sessions.refresh=async()=>{f.refreshes.push('sessions');if(++attempt===2)f.catalogRows.child={blank:true};};
  const [action]=await f.registration.resolve({sessionId:'source',displayTitle:'Source'});await action.run();await f.injected.submitCopy();
  assert.equal(attempt,2);assert.deepEqual(f.opened,['child']);assert.equal(f.notices.at(-1)[0],'session.copyCreated');
});

test('source-reference creation stays successful when catalog refresh fails and explicit open retries',async()=>{
  const f=fixture(async method=>method==='sessionActions'?{ok:true,remote:true,canCopy:true,title:'Source'}:{ok:true,sessionId:'child',context:{records:0,sourceKind:'source-reference'}});
  f.ctx.sessions.refresh=async()=>{f.refreshes.push('sessions');throw Error('list offline');};
  const [action]=await f.registration.resolve({sessionId:'source',displayTitle:'Source'});await action.run();await f.injected.submitCopy();
  assert.deepEqual(f.refreshes,['sessions']);assert.deepEqual(f.opened,[]);assert.equal(f.notices.at(-1)[0],'session.copyCreatedListPending');assert.equal(f.notices.at(-1)[1],true);
  f.ctx.sessions.refresh=async()=>{f.refreshes.push('sessions');f.catalogRows.child={blank:false};};await f.notices.at(-1)[2].run();assert.deepEqual(f.opened,['child']);
});

test('copy dialog describes the closed flow in both locales',()=>{
  assert.equal('session.copyElapsed' in messages.zh,false,'the waiting-time sentence is gone from both tables');assert.equal('session.copyElapsed' in messages.en,false);
  for(const key of ['session.copyToNew','session.copyDescription','session.copyCreate','session.copyCreating','session.copyCreated','session.copyCreatedListPending','session.copyListUnavailable','session.copyOpenFailed','session.copyBackground','session.copyRetry','session.copyViewRetry','session.copySource','session.copyUntitled']){assert.equal(typeof messages.zh[key],'string',key);assert.equal(typeof messages.en[key],'string',key);}
});
