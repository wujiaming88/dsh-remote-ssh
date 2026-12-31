import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {connectionPresentation} from '../src/client/stream-view-model.js';
import {transportErrorDetails} from '../src/client/transport-error.js';

const createElement=(type,props,...children)=>({type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}});
Object.assign(globalThis,{h:createElement,ui:{Button:'Button'},NativeIcon:'NativeIcon',transportErrorDetails});
function component(file,name){const url=new URL('../src/client/'+file,import.meta.url),source=readFileSync(url,'utf8');return runInThisContext(source.replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+`\n${name};`,{filename:url.href});}
const children=tree=>{const value=tree?.props?.children;return Array.isArray(value)?value.filter(Boolean):[value].filter(Boolean);}
function find(node,predicate,found=[]){if(!node||typeof node!=='object')return found;if(predicate(node))found.push(node);for(const child of children(node))find(child,predicate,found);return found;}
function text(node){if(node==null||typeof node==='boolean')return '';if(typeof node==='string'||typeof node==='number')return String(node);return children(node).map(text).join('');}
// Minimal React with a per-render hook cursor, mirroring real React: slots are
// allocated once per mount position and reused on later renders.
// Minimal React with a per-render hook cursor. useState/useEffect slots are
// keyed by call position and reused across renders; `useRef` identities are
// stable per mount in real React, so refs are allocated once and never reset.
function hookRuntime(){const states=[],refs=[],effects=[];let cursor=0,ei=0,pending=[];const React={useState(initial){const i=cursor++;if(!(i in states))states[i]=typeof initial==='function'?initial():initial;return[states[i],next=>{states[i]=typeof next==='function'?next(states[i]):next;}];},
  useRef(initial){const key='ref'+cursor++;if(!(key in refs))refs[key]={current:initial};return refs[key];},
  useEffect(effect,deps){const i=ei++,prev=effects[i],changed=!prev||!deps||!prev.deps||prev.deps.length!==deps.length||deps.some((v,k)=>!Object.is(v,prev.deps[k]));if(!changed)return;prev?.cleanup?.();const record={deps,cleanup:null};effects[i]=record;pending.push(()=>{record.cleanup=effect()||null;});},
};React.useLayoutEffect=React.useEffect;return{render(component,props){globalThis.React=React;cursor=0;ei=0;pending=[];return component(props);},async flush(){for(const fn of pending)fn();pending=[];await new Promise(r=>setImmediate(r));},unmount(){for(const e of effects)e?.cleanup?.();}};}
const ConnectionStatusBar=component('connection-status.js','ConnectionStatusBar');
const t=key=>key;

const state=(binding,extra={})=>({binding,connecting:false,connected:false,everConnected:true,...extra});
const offline={remoteExecution:{id:'owner'},status:'prompting',transportState:'detached',lastTransportError:'ssh: connect to host 10.0.0.1 port 22: Connection timed out'};

test('automatic reconnection shows one quiet notice with no action',async()=>{
  const runtime=hookRuntime();
  const auto={kind:'reconnecting',labelKey:'flow.remoteReconnecting',titleKey:'flow.reconnectingTitle',tone:'neutral',manual:false};
  const tree=runtime.render(ConnectionStatusBar,{presentation:auto,onRetry:()=>assert.fail('must not be wired'),busy:false,t});
  const live=find(tree,n=>n.props?.className==='rssh-connection-live');
  assert.equal(live.length,2,'both fixed-role live regions stay mounted');
  const alert=live.find(n=>n.props.role==='alert'),status=live.find(n=>n.props.role==='status');
  assert.ok(alert&&status,'roles never mutate; each region keeps one role');
  assert.equal(children(alert).length,0,'alert region is empty during recovery');
  assert.equal(status.props['aria-live'],'polite');
  assert.match(text(status),/flow\.reconnectingTitle/,'status region carries the recovery notice');
  assert.equal(find(tree,n=>n.type==='Button').length,0,'no Retry while reconnecting');
  assert.equal(find(tree,n=>n.type==='details').length,0,'no raw error while reconnecting');
  assert.doesNotMatch(text(tree),/Connection timed out/);
  runtime.unmount();
});

test('only the in-progress glyph spins; settled states stay still',()=>{
  const runtime=hookRuntime();
  const spinOf=presentation=>find(runtime.render(ConnectionStatusBar,{presentation,onRetry:()=>{},busy:false,t}),n=>n.type==='NativeIcon')[0].props.className;
  // In progress: reconnecting, syncing, resuming → the refresh arc turns, so the
  // user sees that recovery is live rather than a frozen notice.
  assert.equal(spinOf({kind:'reconnecting',titleKey:'flow.reconnectingTitle',tone:'neutral',manual:false}),'rssh-connection-icon-spin');
  assert.equal(spinOf({kind:'syncing',titleKey:'flow.syncingTitle',tone:'neutral',manual:false}),'rssh-connection-icon-spin');
  assert.equal(spinOf({kind:'resuming',titleKey:'flow.resumingTitle',tone:'neutral',manual:false}),'rssh-connection-icon-spin');
  // A failure waits on the user and a closed session is final: nothing moves.
  assert.equal(spinOf(connectionPresentation(state(offline))),undefined,'warning does not spin');
  assert.equal(spinOf({kind:'closed',labelKey:null,titleKey:'flow.closedReadOnly',tone:'neutral',manual:false}),undefined,'shield does not spin');
  runtime.unmount();
});

test('automatic recovery shows the title alone; only actionable states keep a detail line',()=>{
  const runtime=hookRuntime();
  const detailLines=presentation=>find(runtime.render(ConnectionStatusBar,{presentation,onRetry:()=>{},busy:false,t}),n=>n.props?.className==='rssh-connection-detail');
  // Driven by the real resolver, not hand-built fixtures, so the contract is
  // about what users actually see in each connection state.
  const ready={id:'a',status:'ready',transportState:'connected',remoteExecution:{taskStatus:'ready'}};
  const offlineReconnecting={...offline,transportState:'reconnecting'};
  const noDetail={
    reconnecting: connectionPresentation(state(offlineReconnecting)),
    syncing:      connectionPresentation(state(ready,{connected:false})),
    resuming:     connectionPresentation(state(ready,{resuming:true})),
    closed:       connectionPresentation(state({...ready,status:'closed'})),
  };
  for(const [name,p] of Object.entries(noDetail)){
    assert.ok(p,'resolver returns a state for '+name);
    assert.equal(p.detailKey,undefined,name+' carries no detail key');
    assert.equal(detailLines(p).length,0,name+' renders the title alone');
  }
  // These two tell the user what to do, so they must keep their guidance.
  // The agent failure needs a HEALTHY stream: with the stream down the resolver
  // reports `syncing` first (transport → stream → agent ordering).
  for(const [name,p] of Object.entries({
    transportFailure: connectionPresentation(state(offline)),
    agentFailure:     connectionPresentation(state({...ready,status:'error'},{error:'agent crashed',connected:true})),
  })){
    assert.ok(p.detailKey,name+' keeps its detail key');
    assert.equal(detailLines(p).length,1,name+' renders exactly one detail line');
  }
  runtime.unmount();
});

test('a real failure offers Retry and keeps the raw SSH error collapsed behind View details',async()=>{
  const runtime=hookRuntime();let clicks=0;
  const failed=connectionPresentation(state(offline));
  assert.equal(failed.manual,true);
  const tree=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>clicks++,busy:false,t});
  assert.equal(tree.props['data-tone'],'error');
  const alert=find(tree,n=>n.props?.role==='alert')[0],status=find(tree,n=>n.props?.role==='status')[0];
  assert.equal(alert.props['aria-live'],'assertive','a failure needing the user is announced assertively');
  assert.equal(children(status).length,0,'status region is empty during a failure');
  const buttons=find(tree,n=>n.type==='Button');assert.equal(buttons.length,1,'exactly one action');
  assert.ok(children(alert).includes(buttons[0]),'Retry lives inside the alert region');
  buttons[0].props.onClick();assert.equal(clicks,1);
  const details=find(tree,n=>n.type==='details')[0];assert.ok(details,'raw error is present');
  assert.notEqual(details.props.open,true,'collapsed by default');
  // R2: the collapsible diagnostic must be OUTSIDE both atomic live regions, so
  // expanding it never re-announces the region (the SSH stderr can be huge).
  assert.ok(children(tree).includes(details),'details is a direct child of the bar');
  assert.ok(!children(alert).includes(details)&&!children(status).includes(details),'details is outside the live regions');
  const raw=find(tree,n=>n.type==='pre')[0];assert.match(text(raw),/Connection timed out/);
  assert.match(text(details),/flow\.viewDetails/);
  runtime.unmount();
});

test('the browser-stream error is folded into the bar instead of a loose alert',()=>{
  const runtime=hookRuntime();
  const syncing=connectionPresentation(state({id:'a',status:'ready',transportState:'connected',remoteExecution:{taskStatus:'ready'}},{connected:false,transportError:'heartbeat timeout'}));
  assert.equal(syncing.kind,'syncing');assert.equal(syncing.manual,false);
  const tree=runtime.render(ConnectionStatusBar,{presentation:syncing,onRetry:()=>{},busy:false,t});
  const details=find(tree,n=>n.type==='details')[0];assert.ok(details,'stream error has a collapsible home');
  assert.match(text(find(tree,n=>n.type==='pre')[0]),/heartbeat timeout/);
  assert.equal(find(tree,n=>n.type==='Button').length,0,'a stream hiccup is not a manual failure');
  runtime.unmount();
});

test('a fatal agent error on a healthy link is a manual failure that does not blame the network',()=>{
  const runtime=hookRuntime();
  const fatal=connectionPresentation(state({id:'a',status:'error',transportState:'connected',remoteExecution:{taskStatus:'error'}},{connected:true,error:'agent crashed'}));
  assert.equal(fatal.kind,'failed');assert.equal(fatal.manual,true);
  assert.equal(fatal.titleKey,'flow.agentFailedTitle');
  assert.equal(fatal.detail,'agent crashed','the real reason is preserved for View details');
  let clicks=0;
  const tree=runtime.render(ConnectionStatusBar,{presentation:fatal,onRetry:()=>clicks++,busy:false,t});
  const buttons=find(tree,n=>n.type==='Button');assert.equal(buttons.length,1,'Retry is restored for this state');
  buttons[0].props.onClick();assert.equal(clicks,1);
  runtime.unmount();
});

test('a fatal transport failure names the lost connection, and an adapter exit names the Agent, with the shell noise removed',()=>{
  const runtime=hookRuntime();
  const message='ACP adapter 退出（code=255, signal=null） | stderr: bash: cannot set terminal process group (-1): Inappropriate ioctl for device\nbash: no job control in this shell\nRead from remote host 10.0.0.1: Broken pipe';
  const lost=connectionPresentation(state({id:'a',status:'error',transportState:'connected',remoteExecution:{taskStatus:'error'}},{connected:true,error:message}));
  assert.equal(lost.kind,'failed');assert.equal(lost.manual,true);
  assert.equal(lost.titleKey,'flow.connectionLostTitle');
  assert.equal(lost.detailKey,'flow.connectionLostDetail');
  const tree=runtime.render(ConnectionStatusBar,{presentation:lost,onRetry:()=>{},busy:false,t});
  const raw=text(find(tree,n=>n.type==='pre')[0]);
  assert.match(raw,/Read from remote host/);
  assert.doesNotMatch(raw,/cannot set terminal process group|no job control/);
  const adapter=connectionPresentation(state({id:'a',status:'error',transportState:'connected',remoteExecution:{taskStatus:'error'}},{connected:true,error:'ACP adapter 退出（code=1, signal=null）'}));
  assert.equal(adapter.titleKey,'flow.adapterFailedTitle');
  assert.equal(adapter.detailKey,'flow.adapterFailedDetail');
  runtime.unmount();
});

test('details stay collapsed by default and are force-closed when the connection state changes',async()=>{
  const runtime=hookRuntime();
  const failed=connectionPresentation(state(offline));
  const first=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>{},busy:false,t});
  const details=find(first,n=>n.type==='details')[0];
  assert.notEqual(details.props.open,true,'collapsed by default; native element owns toggling');
  assert.equal(details.props.onToggle,undefined,'no controlled-toggle loop');
  // Simulate the user expanding the native element, then a state change.
  // The minimal createElement keeps `ref` as a plain prop so the test can act
  // as the native element the component collapses on a state change.
  const refDetails=find(first,n=>n.type==='details')[0];
  const element={open:true};refDetails.props.ref.current=element;
  const auto={kind:'reconnecting',titleKey:'flow.reconnectingTitle',tone:'neutral',manual:false};
  const changed=runtime.render(ConnectionStatusBar,{presentation:auto,onRetry:()=>{},busy:false,t});await runtime.flush();
  assert.equal(element.open,false,'a state change collapses stale details');
  assert.equal(find(changed,n=>n.type==='details').length,0,'raw error disappears once recovery starts');
  runtime.unmount();
});

test('a closed session is a read-only notice with no action and no detail line',()=>{
  const runtime=hookRuntime();
  const closed={kind:'closed',labelKey:null,titleKey:'flow.closedReadOnly',tone:'neutral',manual:false};
  const tree=runtime.render(ConnectionStatusBar,{presentation:closed,onRetry:()=>assert.fail('closed is not retryable'),busy:false,t});
  assert.equal(find(tree,n=>n.type==='Button').length,0);
  assert.equal(find(tree,n=>n.type==='p').length,1,'title only');
  assert.match(text(tree),/flow\.closedReadOnly/);
  runtime.unmount();
});

test('busy retry disables the single action instead of duplicating it',()=>{
  const runtime=hookRuntime();
  const failed=connectionPresentation(state(offline));
  const tree=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>{},busy:true,t});
  const buttons=find(tree,n=>n.type==='Button');assert.equal(buttons.length,1);
  assert.equal(buttons[0].props.disabled,true);assert.match(text(buttons[0]),/status\.retrying/);
  runtime.unmount();
});

test('clicking Retry hands focus to the target before the retry starts',()=>{
  const runtime=hookRuntime();const order=[];
  const failed=connectionPresentation(state(offline));
  const tree=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>order.push('retry'),busy:false,t,onReturnFocus:()=>order.push('focus')});
  const button=find(tree,n=>n.type==='Button')[0];
  button.props.onClick();
  // Focus moves while the button still exists; the retry starts afterwards.
  assert.deepEqual(order,['focus','retry']);
  // A plain re-render of the automatic state does not touch focus on its own.
  const auto={kind:'reconnecting',titleKey:'flow.reconnectingTitle',tone:'neutral',manual:false};
  const next=runtime.render(ConnectionStatusBar,{presentation:auto,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  assert.equal(find(next,n=>n.type==='Button').length,0,'the Retry button is gone during recovery');
  assert.deepEqual(order,['focus','retry'],'no effect-driven focus churn afterwards');
  runtime.unmount();
});

// The residual: focus parked on <summary> or on Retry WITHOUT a click, and the
// connection then recovers by itself. The bar's host div is removed and the
// browser drops focus to <body>. Browsers fire no `blur` on a removed element,
// so the flag recorded by onFocus still holds the truth on the recovery render.
test('focus parked inside the bar is returned to the editor when the connection recovers on its own',()=>{
  const runtime=hookRuntime();const order=[];
  const failed=connectionPresentation(state(offline));
  const tree=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>order.push('retry'),busy:false,t,onReturnFocus:()=>order.push('focus')});
  const bar=find(tree,n=>n.props?.className==='rssh-connection-bar')[0];
  assert.equal(typeof bar.props.onFocus,'function');assert.equal(typeof bar.props.onBlur,'function');
  bar.props.onFocus();                       // user tabs onto 查看详情
  const after=runtime.render(ConnectionStatusBar,{presentation:null,onRetry:()=>order.push('retry'),busy:false,t,onReturnFocus:()=>order.push('focus')});
  assert.equal(after,null,'bar renders nothing once connected');
  assert.deepEqual(order,['focus'],'focus was handed off exactly once, with no click and no retry');
  // Handed off once only: the flag is consumed.
  runtime.render(ConnectionStatusBar,{presentation:null,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  assert.deepEqual(order,['focus']);
  runtime.unmount();
});

test('focus never inside the bar is left alone on recovery',()=>{
  const runtime=hookRuntime();const order=[];
  const failed=connectionPresentation(state(offline));
  runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  // User is typing in the editor; connection drops and recovers.
  runtime.render(ConnectionStatusBar,{presentation:null,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  assert.deepEqual(order,[],'the editor keeps its focus; nothing steals it');
  // Focus that entered and then left the bar before recovery is not handed off.
  const again=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  const bar=find(again,n=>n.props?.className==='rssh-connection-bar')[0];
  bar.props.onFocus();bar.props.onBlur();    // tabbed in, then tabbed out
  runtime.render(ConnectionStatusBar,{presentation:null,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  assert.deepEqual(order,[],'a stale focus flag is cleared by blur');
  runtime.unmount();
});

test('a state change that keeps the bar does not touch focus',()=>{
  const runtime=hookRuntime();const order=[];
  const failed=connectionPresentation(state(offline));
  const first=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  find(first,n=>n.props?.className==='rssh-connection-bar')[0].props.onFocus();
  // failed -> reconnecting: the bar is still rendered, focus stays where it is
  // (the Retry button is gone, so the browser moves it; we do not interfere).
  const auto={kind:'reconnecting',titleKey:'flow.reconnectingTitle',tone:'neutral',manual:false};
  runtime.render(ConnectionStatusBar,{presentation:auto,onRetry:()=>{},busy:false,t,onReturnFocus:()=>order.push('focus')});
  assert.deepEqual(order,[],'only the removal of the bar hands focus off');
  runtime.unmount();
});

test('a recovering connection renders nothing while the component stays mounted',async()=>{
  // The bar does not unmount on recovery; it returns null. The focus handoff
  // itself is a layout-effect cleanup whose timing (before DOM removal) cannot
  // be modelled by this fixture, so its contract lives in
  // tests/client-connection-focus.test.mjs. Here we pin the precondition it
  // relies on: the same mounted instance transitions to null.
  const runtime=hookRuntime();
  const failed=connectionPresentation(state(offline));
  const first=runtime.render(ConnectionStatusBar,{presentation:failed,onRetry:()=>{},busy:false,t});
  assert.equal(first.type,'div');
  const after=runtime.render(ConnectionStatusBar,{presentation:null,onRetry:()=>{},busy:false,t});
  assert.equal(after,null,'renders nothing once connected without unmounting');
  runtime.unmount();
});

test('a healthy connection renders nothing',()=>{
  const runtime=hookRuntime();
  assert.equal(runtime.render(ConnectionStatusBar,{presentation:null,onRetry:()=>{},busy:false,t}),null);
  runtime.unmount();
});
