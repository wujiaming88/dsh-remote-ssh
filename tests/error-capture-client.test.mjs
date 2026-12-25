// What the client does when the work on an answer fails — which is the only way a request can fail here: the client's own
// `api()` never rejects, it answers every failure as data, and what can genuinely throw is what a page does with an answer
// (an answer whose `entries` is not a list, a date that is no date) or a service of the app that refuses. Each test drives the
// real module through tests/helpers/client-standins.mjs, gives the real `api()` the JSON a Host or a proxy could answer, and
// looks at what the person is shown. The runner of node:test fails a test itself on a rejection nobody handles, and
// `rejections` says so in words where a test ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mount,newHooks,unmountAll,nodes,text,page,rejections,settle} from './helpers/client-standins.mjs';

const view=page();
// What is answered, through the client's own `api()`: every request is recorded, and answered with the JSON `byMethod` gives
// (or with no body when it gives undefined), as the app's transport would deliver it.
function answers(t,byMethod,status=200){
  const calls=[],nativeFetch=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{
    const method=new URL(url,'http://dsh.invalid').pathname.split('/').pop(),args=JSON.parse(init.body);calls.push({method,args});
    const value=byMethod(method,args),code=typeof status==='function'?status(method,args):status;
    return new Response(value===undefined?'':JSON.stringify(value),{status:code,headers:value===undefined?{}:{'content-type':'application/json'}});
  };
  t.after(()=>{globalThis.fetch=nativeFetch;});return calls;
}
const byClass=(tree,name)=>nodes(tree,node=>node.props?.className===name);
const byRole=(tree,role)=>nodes(tree,node=>node.props?.role===role);
const button=(tree,label)=>nodes(tree,node=>typeof node.props?.onClick==='function'&&text(node)===label)[0];
const shown=tree=>nodes(tree,node=>typeof node.type==='string'&&node.type!=='style').map(text).filter(Boolean);

test('a file lookup behind an @-mention whose answer cannot be read as a list leaves the panel empty, as a failed lookup does; a well-formed answer lists its files as before',async t=>{
  const {ChatPane}=await import('../src/client/chat.js');
  let answer={ok:true,entries:null};const calls=answers(t,method=>method==='sessionFiles'?answer:{ok:true});
  t.after(unmountAll);const none=rejections(t);
  const state={items:[],turns:[],binding:{id:'b1',sessionId:'r1',status:'ready'},connected:true,everConnected:true,loading:false,failure:null,error:'',config:{},capabilities:{},commands:[],
    permissions:[],elicitations:[],queuedMessages:[],suggestions:[],hasEarlier:false,oldestSeq:null,cursor:{generation:'g1',seq:0},running:false,resuming:false,connecting:false};
  const composerState={draft:'',quotes:[],attachments:[],sending:false,readingFiles:false,uploads:{},error:'',pendingKind:null};
  const composer={getSnapshot:()=>composerState,subscribe:()=>()=>{},setDraft(){},addQuote(){},removeQuote(){},setAttachments(){},receiveFiles:async()=>[]};
  const client={state,subscribe:()=>()=>{},getSnapshot:()=>state,composer,imageLoader:{peek:()=>null},history:async()=>{},action:async()=>({}),connect:async()=>{},ensureConnected(){}};
  const clients={peek:()=>client,acquire:()=>({client,release(){}})};
  const realsetTimeout=globalThis.setTimeout,pause=()=>new Promise(resolve=>realsetTimeout(resolve,30));
  globalThis.setTimeout=(fn,ms,...rest)=>realsetTimeout(fn,0,...rest);t.after(()=>{globalThis.setTimeout=realsetTimeout;});
  // The pane hands the conversation to a component of its own; that one is drawn here, with hooks of its own that last.
  const outer=newHooks(),inner=newHooks(),props={backend:{sessionId:'r1'},clients};
  const draw=()=>{const shell=mount(ChatPane,props,outer);return mount(shell.type,shell.props,inner);};
  const editor=tree=>nodes(tree,node=>typeof node.type==='function'&&node.type.name==='NativeComposerView')[0].props.editor;
  const panel=tree=>nodes(tree,node=>node.props?.className==='ra-acp-cmd-panel')[0];
  draw();view.flushFrames();let tree=draw();
  // An answer that says yes and gives no list: reading it is what fails.
  editor(tree).onChange({target:{value:'see @read'}});tree=draw();assert.ok(panel(tree),'the mention panel is open while the lookup is out');
  await pause();tree=draw();
  // The panel asks the Host for the conversations that may be referred to as well, with what was typed after `@`.
  assert.deepEqual(calls.map(call=>[call.method,call.args.action,call.args.path,call.args.query]),[['acpSessionMetrics',undefined,undefined,undefined],['sessionFiles','list','.',undefined],['sessionReferenceCandidates',undefined,undefined,'read']]);
  assert.match(text(panel(tree)),/^acp\.noFiles$/,'nothing is listed that could not be read, and the panel says so as a failed lookup does');
  assert.equal(nodes(tree,node=>typeof node.props?.className==='string'&&node.props.className.startsWith('ra-acp-cmd-row')).length,0);
  // An answer that says no: the same, as it was before.
  answer={ok:false,error:{code:'remote_access_denied',message:'not yours'}};editor(tree).onChange({target:{value:'see @readm'}});tree=draw();await pause();tree=draw();
  assert.match(text(panel(tree)),/^acp\.noFiles$/);
  // An answer that can be read is listed as it was before.
  answer={ok:true,entries:[{name:'readme.md',type:'file'},{name:'notes.txt',type:'file'}]};editor(tree).onChange({target:{value:'see @readme'}});tree=draw();await pause();tree=draw();
  const rows=nodes(tree,node=>typeof node.props?.className==='string'&&node.props.className.startsWith('ra-acp-cmd-row'));
  assert.deepEqual(rows.map(row=>row.props.title),['readme.md']);
  await none();
});

test('a refusal the Host signs without words is not reported as "HTTP 200": what is shown is the plugin\u2019s own sentence, and a status is named only when nothing acceptable was answered',async()=>{
  const {api,formatError}=await import('../src/client/api.js');
  const nativeFetch=globalThis.fetch;
  const answering=(body,status)=>{globalThis.fetch=async()=>new Response(body,{status,headers:body?{'content-type':'application/json'}:{}});};
  try{
    answering(JSON.stringify({ok:false,error:{code:'asleep'}}),200);const silent=await api('saveHostPreferences',{});
    assert.deepEqual(silent,{code:'asleep',ok:false,error:''},'the Host\u2019s code is kept, and no reason is invented');
    assert.equal(formatError(silent,''),'','a caller that offers its own sentence is told there was nothing to show');
    assert.equal(formatError(silent),'Request failed','one that offers nothing shows the general sentence, not a status');
    answering(JSON.stringify({ok:false,error:{code:'asleep',message:'the Host cannot stay awake'}}),200);
    assert.deepEqual(await api('saveHostPreferences',{}),{code:'asleep',message:'the Host cannot stay awake',ok:false,error:'the Host cannot stay awake'},'the Host\u2019s words are shown as they are');
    answering('',500);assert.deepEqual(await api('saveHostPreferences',{}),{ok:false,code:'http_500',error:'HTTP 500'},'a request that was not answered at all names its status');
    answering('<!doctype html>',200);assert.deepEqual(await api('saveHostPreferences',{}),{ok:false,code:'http_200',error:''},'a page answered in the Host\u2019s place is a failure without words, not "HTTP 200"');
  }finally{globalThis.fetch=nativeFetch;}
});

test('a Kerberos credential whose expiry is no date is not shown with an empty slot: what is said is that it is still being checked, or the sentence that carries no expiry',async t=>{
  const {SettingsSection}=await import('../src/client/settings.js');
  let kerberos={enabled:true,managed:true,supported:true,phase:'idle',credential:'valid',expiresAt:'not a date',lastRefreshedAt:'not a date either'};
  answers(t,method=>method==='getHostPreferences'?{ok:true,preventHostSleep:true,kerberosAutoRefresh:true,kerberos}:method==='listForwards'?{ok:true,forwards:[]}:{ok:true,profiles:[],workspaces:[]});
  t.after(unmountAll);const none=rejections(t);
  // The page as it stands once its requests are answered.
  const pageShown=async()=>{const hooks=newHooks();mount(SettingsSection,{},hooks);await settle();return shown(mount(SettingsSection,{},hooks));};
  let texts=await pageShown();
  assert.ok(texts.includes('rssh.settings.kerberosChecking'),'a credential said to be valid with no readable expiry is said to be still being checked — not "valid until" with nothing after it');
  assert.ok(!texts.some(value=>/kerberosValid|kerberosLastRefresh|kerberosAuthRequiredValid|kerberosRefreshFailedValid/.test(value)),'no sentence with an empty expiry or refresh slot is shown');
  // The same credential after a failed refresh: the sentence that carries no expiry says what happened.
  kerberos={...kerberos,lastError:{code:'kerberos_refresh_failed'}};texts=await pageShown();
  assert.ok(texts.includes('rssh.settings.kerberosRefreshFailed')&&!texts.includes('rssh.settings.kerberosRefreshFailedValid'));
  // An expiry and a refresh time that can be read are shown as they were before.
  kerberos={...kerberos,expiresAt:'2031-01-02T03:04:05Z',lastRefreshedAt:'2031-01-01T00:00:00Z',lastError:null};texts=await pageShown();
  assert.ok(texts.some(value=>value.startsWith('rssh.settings.kerberosValid')),'the expiry is shown when it can be read');
  assert.ok(texts.some(value=>value.startsWith('rssh.settings.kerberosLastRefresh')),'and when it was last refreshed');
  await none();
});

test('a Host setting the Host refuses to save is put back, and said with the plugin\u2019s own sentence when the Host gave none, with the Host\u2019s words when it did, and with the status when nothing was answered',async t=>{
  const {SettingsSection}=await import('../src/client/settings.js');
  let refusal={ok:false,error:{code:'asleep',message:''}},status=200;
  answers(t,method=>method==='saveHostPreferences'?refusal:method==='getHostPreferences'?{ok:true,preventHostSleep:true,kerberosAutoRefresh:true,kerberos:{enabled:true,managed:true,supported:true,phase:'idle',credential:'valid',expiresAt:'2031-01-02T03:04:05Z'}}
    :method==='listForwards'?{ok:true,forwards:[]}:{ok:true,profiles:[],workspaces:[]},method=>method==='saveHostPreferences'?status:200);
  t.after(unmountAll);const none=rejections(t);const hooks=newHooks();
  mount(SettingsSection,{},hooks);await settle();let tree=mount(SettingsSection,{},hooks);
  const box=label=>nodes(tree,node=>node.props?.label===label&&typeof node.props?.onChange==='function')[0];
  const alerts=()=>byRole(tree,'alert').map(text).filter(Boolean);
  assert.ok(box('rssh.settings.preventSleepTitle')&&box('rssh.settings.kerberosTitle'),'both settings are offered');
  // A refusal that the Host signs without a word.
  box('rssh.settings.preventSleepTitle').props.onChange(false);await settle();tree=mount(SettingsSection,{},hooks);
  assert.deepEqual(alerts(),['rssh.settings.preventSleepFailed'],'the plugin\u2019s sentence is shown — not "HTTP 200"');
  assert.equal(box('rssh.settings.preventSleepTitle').props.checked,true,'and the setting is put back');
  // A refusal in the Host's words.
  refusal={ok:false,error:{code:'asleep',message:'the Host cannot stay awake'}};
  box('rssh.settings.kerberosTitle').props.onChange(false);await settle();tree=mount(SettingsSection,{},hooks);
  assert.equal(alerts().at(-1),'the Host cannot stay awake');assert.equal(box('rssh.settings.kerberosTitle').props.checked,true);
  // A request that was not answered at all.
  status=503;refusal=undefined;
  box('rssh.settings.preventSleepTitle').props.onChange(false);await settle();tree=mount(SettingsSection,{},hooks);
  assert.equal(alerts()[0],'HTTP 503','the status is what there is to say then');
  await none();
});

test('a terminal service that refuses the launcher shell answers with the service\u2019s own failure instead of leaving the opening unresolved',async()=>{
  const {openRemoteTerminal}=await import('../src/client/workspace-views-model.js');
  const chosen=[];const webTerminals={launchShells:async()=>({shells:[{path:'/bin/sh'},{path:'/bin/zsh'}],selectedShell:'/bin/zsh'}),inventory:async()=>({read:async()=>[]}),
    watch:()=>()=>{},selectShell(path){chosen.push(path);if(path==='/bin/sh')throw new Error('shell refused');}};
  const answer=await openRemoteTerminal({webTerminals,sidebarRight:{openTab(){}},sessionId:'s1',launcher:'/bin/sh',setTimer:()=>1,clearTimer(){}});
  assert.deepEqual(answer,{ok:false,code:'terminal_service_failed',error:'shell refused'});
  assert.deepEqual(chosen,['/bin/sh','/bin/zsh'],'the remembered shell is put back after the refusal');
});

test('housekeeping of the terminal service that throws while the answer is given does not keep the answer back',async()=>{
  const {openRemoteTerminal}=await import('../src/client/workspace-views-model.js');
  let fire=null;const webTerminals={launchShells:async()=>({shells:[{path:'/bin/sh'}],selectedShell:'/bin/zsh'}),inventory:async()=>({read:async()=>[]}),
    watch:()=>()=>{throw new Error('watcher stuck');},selectShell(path){if(path==='/bin/zsh')throw new Error('cannot restore');}};
  const opening=openRemoteTerminal({webTerminals,sidebarRight:{openTab(){}},sessionId:'s1',launcher:'/bin/sh',setTimer:fn=>{fire=fn;return 1;},clearTimer(){}});
  await settle();assert.equal(typeof fire,'function','the opening waits for the terminal to start');
  fire();const answer=await opening;
  assert.deepEqual(answer,{ok:false,code:'terminal_not_started'},'the timeout is still the answer, although the watcher and the remembered shell could not be put back');
});
