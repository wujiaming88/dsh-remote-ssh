import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {acpItemId} from '../src/client/presentation.js';
import {responseCopyParts,activeRootScope,actionLabel,processTreeSummary,connectionLabelKey,connectionPresentation,connectionGraceRemaining,remoteRecoveryRequired,streamDiagnostic,transportDiagnostic,SYNC_GRACE_MS} from '../src/client/stream-view-model.js';
import {toolFlowModel,toolBodyParts,rawDetailEntries} from '../src/client/tool-model.js';
import {runningTailPresentation} from '../src/client/running-tail-model.js';
const tail=patch=>runningTailPresentation(state(patch));
const scope=JSON.stringify(['root','turn']);
const state=patch=>({connected:true,running:true,binding:{sessionId:'root'},turns:{[scope]:{status:'running',startSeq:10}},items:[],permissions:[],elicitations:[],...patch});
const assistant=(sessionId,turnId,text,seq)=>({type:'assistant',key:'a'+seq,sessionId,turnId,text,seq,lastSeq:seq});

test('connection labels distinguish browser message subscription from remote SSH',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
  assert.equal(connectionLabelKey(state({binding,connected:false,everConnected:false})),'flow.syncConnecting');
  for(const reason of ['error','heartbeat_timeout',undefined])assert.equal(connectionLabelKey(state({binding,connected:false,everConnected:true,subscriptionDiagnostic:{reason}})),'flow.syncReconnecting');
  assert.equal(connectionLabelKey(state({binding,connected:false,everConnected:true,subscriptionDiagnostic:{reason:'eof'}})),'flow.syncResuming');
  assert.equal(connectionLabelKey(state({binding})) ,null);
  const detached={...binding,transportState:'detached'};
  assert.equal(connectionLabelKey(state({binding:detached,resuming:true,connected:false})),'flow.remoteResuming');
  assert.equal(tail({binding:detached,resuming:true,connected:false}).unobservable,true,'a binding being resumed is a connection state, not progress');
});
test('healthy durable owner acquisition is message connection, not remote recovery',()=>{
  for(const binding of [
    {id:'a',status:'ready',transportState:'connected',remoteExecution:{taskStatus:'ready'}},
    {id:'a',status:'detached',transportState:'detached',remoteExecution:{taskStatus:'ready'}},
    {id:'a',status:'prompting',transportState:'reconnecting',remoteExecution:{taskStatus:'prompting'}},
    {id:'a',status:'ready',transportState:'disconnected',remoteExecution:{taskStatus:'ready'}},
  ])assert.equal(remoteRecoveryRequired(binding),false,JSON.stringify(binding));
  assert.equal(remoteRecoveryRequired({id:'a',status:'error',remoteExecution:{taskStatus:'ready'}}),true);
  assert.equal(remoteRecoveryRequired({id:'a',status:'ready',remoteExecution:{taskStatus:'error'}}),true);
  assert.equal(remoteRecoveryRequired({id:'a',status:'detached',transportState:'detached'}),true);
  assert.equal(remoteRecoveryRequired({id:'a',status:'ready',transportState:'connected'}),false);
  const binding={id:'a',status:'detached',transportState:'detached',remoteExecution:{taskStatus:'ready'}};
  // An in-flight connection is always automatic recovery: never a manual
  // failure, so the UI can never show "failed" and a Retry button at once.
  const retrying=state({binding,connecting:true,connected:false,everConnected:false});
  assert.equal(connectionLabelKey(retrying),'flow.syncConnecting');
  assert.equal(connectionPresentation(retrying).manual,false);
  assert.equal(runningTailPresentation(retrying).unobservable,true,'the first connection being made is the bar\'s to say; the row waits still');
  assert.equal(connectionLabelKey(state({binding,connecting:true,connected:false,everConnected:true})),'flow.syncResuming');
});
test('connection presentation is mutually exclusive and offers Retry only for real failures',()=>{
  const offline={remoteExecution:{id:'owner'},status:'prompting',transportState:'detached'};
  const idle=state({binding:offline,connecting:false,connected:false,everConnected:true});
  assert.equal(connectionPresentation(idle).kind,'failed');
  assert.equal(connectionPresentation(idle).manual,true);
  assert.equal(connectionPresentation(idle).tone,'error');
  assert.equal(connectionPresentation(idle).labelKey,null,'the status bar owns this state, not the tail');
  assert.equal(connectionPresentation(state({binding:offline,connecting:true,connected:false})).manual,false,'a clicked Retry is in flight');
  assert.equal(connectionPresentation(state({binding:{...offline,transportState:'reconnecting'}})).manual,false,'automatic SSH recovery');
  assert.equal(connectionPresentation(state({binding:{...offline,status:'closed'}})).kind,'closed');
  assert.equal(connectionPresentation(state({binding:{...offline,transportState:'connected'},connected:true})),null);
  const state1={binding:{remoteExecution:{},status:'error',remoteExecution:{taskStatus:'ready'}},resuming:true};
  assert.equal(connectionPresentation(state1).kind,'resuming');
});
test('actual SSH transport recovery takes precedence over subscription state',()=>{
  for(const connected of [false,true]){
    const binding={remoteExecution:{id:'owner'},status:'prompting',transportState:'reconnecting'};
    assert.equal(connectionLabelKey(state({binding,connected,subscriptionDiagnostic:{reason:'eof'}})),'flow.remoteReconnecting');
    assert.equal(connectionLabelKey(state({binding:{...binding,transportState:'connecting'},connected})),'flow.remoteConnecting');
    for(const transportState of ['error','disconnected','detached'])assert.equal(connectionLabelKey(state({binding:{...binding,transportState},connected})),null);
    assert.equal(connectionLabelKey(state({binding:{...binding,status:'closed'},connected})),null);
  }
});
test('running tail defers every connection notice to the single status bar',()=>{
  const source=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  // The row keeps its place and its last words whenever the bar is owed, and is still; during the silent
  // re-attach grace window the bar shows nothing and the row moves on, because nothing is wrong.
  assert.match(source,/'data-still':presentation\.unobservable\?'':undefined/,'the row is still exactly when the bar is owed');
  assert.match(source,/const presentation=runningTailPresentation\(state,Date\.now\(\),clock\)/);
  assert.equal(runningTailPresentation(state({connected:false,everConnected:true,disconnectedAt:Date.now()-500})).unobservable,false,'not still while the bar is deliberately silent');
  assert.doesNotMatch(source,/connectionLabelKey/,'tail never renders a connection label');
  for(const key of ['remoteConnecting','remoteResuming','remoteReconnecting','syncConnecting','syncResuming','syncReconnecting'])assert.equal(source.split(`'flow.${key}':`).length-1,2);
});

test('default response copy is precisely the visible part; whole turn is explicitly separate',()=>{
  const item={text:'Second part'};
  assert.deepEqual(responseCopyParts(item,{responseTail:true,responseText:'First part\n\nSecond part'}),{part:'Second part',turn:'First part\n\nSecond part'});
  assert.deepEqual(responseCopyParts(item,{responseTail:false,responseText:'First part\n\nSecond part'}),{part:'Second part',turn:null});
  assert.deepEqual(responseCopyParts(item,{responseTail:true,responseText:'Second part'}),{part:'Second part',turn:null});
});
test('an idle Session with no open Turn has no running line, even with old output or background child activity',()=>{
  assert.equal(tail({running:false,turns:{},items:[assistant('root','old','Old reply',99)]}),null);
  assert.equal(tail({running:false,turns:{},items:[{type:'subagent',subagent:{state:'running',sessionId:'child'}}]}),null);
});
test('a connection notice keeps the line still, and structured pending requests take precedence over task progress',()=>{
  const lost=tail({connected:false,everConnected:true,permissions:[{}]});
  assert.equal(lost.unobservable,true);assert.equal(lost.ticking,false,'the clock does not run while the Session cannot be observed');
  assert.equal(lost.state,'approval','the words stay what was last true: a person is waited for');
  assert.equal(tail({connected:false}).unobservable,true);
  assert.equal(tail({running:false,permissions:[{}],elicitations:[{}]}).state,'approval');
  assert.equal(tail({running:false,elicitations:[{}]}).state,'answer');
});
test('plain external authorization prose does not synthesize waiting or approval state',()=>{
  const items=[assistant('root','turn','请授权 https://accounts.example.test/verify?code=DEMO',11)];
  const line=tail({items});
  assert.equal(line.state,'diving');assert.equal(line.waiting,false,'prose is not a request');
  assert.equal(tail({items,running:false,turns:{}}),null);
});
test('active root turn never borrows reply status from history or children',()=>{
  const items=[assistant('root','old','Old reply',12),assistant('child','child-turn','Child reply',13)];
  assert.equal(tail({items}).state,'diving');assert.equal(tail({items}).scope,scope,'the open Turn is the root one');
  assert.equal(tail({items,turns:{}}).scope,null);
  assert.equal(activeRootScope({[scope]:{status:'running',startSeq:1},'["child","c"]':{status:'running',startSeq:50}},'root'),scope);
});
test('explicit running tool progress wins over interleaved commentary and reflects updates',()=>{
  const a={type:'tool',key:'tool1',tool:{sessionId:'root',turnId:'turn',status:'in_progress',title:'Run tests',kind:'execute',seq:20}};
  const b={type:'tool',key:'tool2',tool:{sessionId:'root',turnId:'turn',status:'pending',title:'Read file',seq:19}};
  const result=tail({items:[a,b,assistant('root','turn','Commentary',21)]});
  assert.equal(result.state,'tools');assert.equal(result.tools.count,2);assert.equal(result.tools.kind,'execute','the latest running call is the one named');
});
test('stopped thoughts and non-text plan updates do not masquerade as active reply generation',()=>{
  const items=[assistant('root','turn','Commentary',11),{type:'plan',sessionId:'root',turnId:'turn',seq:12}];
  assert.equal(tail({items}).state,'diving');
  assert.equal(tail({items:[{type:'thought',sessionId:'root',turnId:'turn',seq:15,streaming:false}]}).state,'diving');
});
test('mixed tool results expose every diff, terminal and distinct text section',()=>{
  const parts=toolBodyParts(toolFlowModel({diffs:[{path:'x',newText:'new'}],terminals:[{output:'first',exitStatus:0},{output:'second',exitStatus:2}],output:'Additional explanation',status:'completed'}));
  assert.deepEqual(parts.map(part=>part.kind),['diff','terminal','terminal','text']);
  assert.equal(parts[1].output,'first');assert.equal(parts[2].output,'second');assert.equal(parts[3].text,'Additional explanation');
  assert.equal(parts[2].exitCode,2);
});
test('a later failing terminal is not silently hidden behind the successful first terminal',()=>{
  const model=toolFlowModel({terminals:[{output:'ok',exitStatus:0},{output:'failure detail',exitStatus:9}],status:'completed'});
  assert.equal(model.failed,true);assert.equal(model.error,'failure detail');
});
test('mixed output de-duplicates only identical supplied terminal text, not distinct text',()=>{
  assert.deepEqual(toolBodyParts(toolFlowModel({terminals:[{output:'same'}],output:'same'})).map(part=>part.kind),['terminal']);
  assert.deepEqual(toolBodyParts(toolFlowModel({terminals:[{output:'same'}],output:'same\nextra'})).map(part=>part.kind),['terminal','text']);
});
test('completed terminals with unknown exit remain unknown rather than spinning or inventing success',()=>{
  const [part]=toolBodyParts(toolFlowModel({terminals:[{output:'result'}],status:'completed'}));
  assert.equal(part.running,false);assert.equal(part.exitCode,undefined);
});
test('diagnostic identity is retained behind the single raw payload entry',()=>{
  const identity=rawDetailEntries({sessionId:'s',turnId:'t',agentId:'a'}).find(entry=>entry.key==='identity');
  assert.deepEqual(identity.value,{agentId:'a',sessionId:'s',turnId:'t'});
});
test('first structured terminal inherits tool exit metadata, without applying it to other terminals',()=>{
  const parts=toolBodyParts(toolFlowModel({status:'completed',exitCode:9,terminals:[{output:'failed'},{output:'unknown'}]}));
  assert.equal(parts[0].exitCode,9);assert.equal(parts[1].exitCode,undefined);assert.equal(parts[1].running,false);
});
test('distinct tool output and content text both remain visible; exact duplicates are rendered once',()=>{
  let parts=toolBodyParts(toolFlowModel({output:'summary',content:[{type:'text',text:'important detail'}]}));
  assert.deepEqual(parts.map(part=>part.text),['summary','important detail']);
  parts=toolBodyParts(toolFlowModel({output:'same',content:[{type:'text',text:'same'}]}));assert.equal(parts.length,1);
});
test('execute metadata remains visible alongside a diff without an explicit terminal array',()=>{
  const parts=toolBodyParts(toolFlowModel({kind:'execute',rawInput:{command:'apply patch'},cwd:'/workspace',exitCode:7,diffs:[{path:'x',newText:'new'}]}));
  assert.deepEqual(parts.map(part=>part.kind),['diff','terminal']);
  assert.equal(parts[1].command,'apply patch');assert.equal(parts[1].cwd,'/workspace');assert.equal(parts[1].exitCode,7);
});
test('settled thinking and plans use neutral labels instead of contradictory active descriptions',()=>{
  const t=key=>key;
  assert.equal(actionLabel({type:'thought'},t,false),'acp.thought');
  assert.equal(actionLabel({type:'plan',entries:[{status:'in_progress',content:'Old step'}]},t,false),'acp.plan');
});
test('group failure summaries include nested failures once and tolerate malformed cycles',()=>{
  const owner={type:'subagent',key:'owner',subagent:{sessionId:'root',turnId:'turn',taskId:'sub',state:'completed'}};
  const child={type:'tool',key:'failed-child',tool:{sessionId:'child',toolCallId:'c',status:'failed'}};
  const map={[acpItemId(owner)]:[child],[acpItemId(child)]:[child]};
  const summary=processTreeSummary({items:[owner],settled:true},map);
  assert.equal(summary.failedCount,1);assert.equal(summary.runningItem,null);
});
test('transcript commits process identity and gives every nested list an independent projection hook',()=>{
  const source=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  assert.match(source,/const hidden=responseHidden\(entry,policy,foldedScopes\)/);
  assert.doesNotMatch(source,/policy\.stepGrouping==='history'|allItems/);
  assert.match(source,/onRead:/);assert.match(source,/processTreeSummary\(entry,built\.map\)/);
  const hook=source.split('function useTranscriptEntries(items,turns,finalResponses) {')[1].split('\n}')[0];
  assert.match(hook,/const previous=React\.useRef\(\[\]\)/);
  assert.match(hook,/transcriptEntries\(items,\{turns,previousEntries:previous\.current,finalResponses\}\)/);
  assert.match(hook,/React\.useLayoutEffect\(\(\)=>\{previous\.current=entries;\},\[entries\]\)/);
  const nested=source.split('function NestedTranscriptEntries')[1].split('\n}')[0];
  assert.match(nested,/const entries=useTranscriptEntries\(children,turns,finalResponses\)/);
  assert.doesNotMatch(nested,/previous|allItems/);
  assert.equal(source.split('useTranscriptEntries(top,turns,finalResponses)').length-1,1);
  assert.equal(source.split('useTranscriptEntries(children,turns,finalResponses)').length-1,1);
  assert.match(source,/text:copy\.part/);assert.match(source,/copyTurn/);
  const cards=readFileSync(new URL('../src/client/cards.js',import.meta.url),'utf8');
  assert.match(cards,/props\.renderNested\?props\.renderNested/);
  assert.match(cards,/toolBodyParts\(model\)/);assert.match(cards,/maxLines:20/);
  assert.match(cards,/case 'interaction_receipt'/); // fallback renderer also supports receipts
});

// Every drop of the browser subscription must be explainable through "View
// details". Before this, a plain EOF (the Host closing the stream, which is
// normal and happens on every Host-side stream rotation) only populated
// `subscriptionDiagnostic`, never `transportError`, so the bar rendered a
// causeless spinner and the reader could not tell it apart from a timeout.
const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
test('every stream drop reason surfaces a cause even without a transport message',()=>{
  for(const [reason,causeKey] of [
    ['eof','flow.streamReasonEof'],
    ['heartbeat_timeout','flow.streamReasonHeartbeat'],
    ['attach_timeout','flow.streamReasonAttach'],
    ['error','flow.streamReasonError'],
  ]){
    const s=state({binding,connected:false,everConnected:true,transportError:'',subscriptionDiagnostic:{reason,code:null,retryAttempt:3}});
    const presentation=connectionPresentation(s);
    assert.equal(presentation.manual,false,reason+': automatic recovery stays automatic');
    assert.equal(presentation.causeKey,causeKey,reason);
    assert.equal(presentation.attempt,3,reason+': the attempt number travels with the cause');
    assert.equal(presentation.detail,'',reason+': no raw message is invented for EOF');
  }
});
test('an unknown stream reason is still surfaced, just without a cause label',()=>{
  const s=state({binding,connected:false,everConnected:true,subscriptionDiagnostic:{reason:'something_new',code:'E_X',retryAttempt:1}});
  const presentation=connectionPresentation(s);
  // Forward-compatible: a reason added later must not hide the disclosure.
  assert.equal(streamDiagnostic(s).reason,'something_new');
  assert.equal(streamDiagnostic(s).causeKey,null);
  assert.equal(streamDiagnostic(s).code,'E_X');
  assert.equal(presentation.causeKey,null);
  assert.equal(presentation.causeCode,'E_X');
  assert.equal(presentation.attempt,1);
});
test('a healthy stream carries no diagnostic',()=>{
  assert.equal(streamDiagnostic(state({binding})),null);
  assert.equal(streamDiagnostic(state({binding,subscriptionDiagnostic:null})),null);
  assert.equal(streamDiagnostic(state({binding,subscriptionDiagnostic:{}})),null);
  // A healthy stream has no bar at all, so the diagnostic can never leak into
  // a presentation the reader would see.
  assert.equal(connectionPresentation(state({binding})),null);
});
test('stream diagnostic maps every reason and tolerates missing fields',()=>{
  assert.deepEqual(streamDiagnostic(state({subscriptionDiagnostic:{reason:'eof'}})),{reason:'eof',causeKey:'flow.streamReasonEof',code:null,attempt:null});
  assert.deepEqual(streamDiagnostic(state({subscriptionDiagnostic:{reason:'error',code:'E_FAIL',retryAttempt:7}})),{reason:'error',causeKey:'flow.streamReasonError',code:'E_FAIL',attempt:7});
  // Non-string codes and non-integer attempts are dropped rather than rendered.
  assert.deepEqual(streamDiagnostic(state({subscriptionDiagnostic:{reason:'error',code:42,retryAttempt:'x'}})),{reason:'error',causeKey:'flow.streamReasonError',code:null,attempt:null});
});

// The SSH transport is the OTHER link, and it was the one actually dropping in
// reported use. Its reconnecting states had no cause at all, so the bar said
// "reconnecting" with nothing to expand. The first version of this fix only
// covered the browser-stream branches and missed these two entirely.
test('an offline SSH transport names its state while reconnecting, with the Host message as detail',()=>{
  for(const [transportState,causeKey,labelKey] of [
    ['connecting','flow.transportReasonConnecting','flow.remoteConnecting'],
    ['reconnecting','flow.transportReasonReconnecting','flow.remoteReconnecting'],
  ]){
    const binding={remoteExecution:{id:'owner'},status:'prompting',transportState,lastTransportError:'ssh: connect to host 10.0.0.1 port 22: Connection refused'};
    const presentation=connectionPresentation(state({binding,connected:true}));
    assert.equal(presentation.labelKey,labelKey,transportState);
    assert.equal(presentation.manual,false,transportState+': automatic SSH recovery stays automatic');
    assert.equal(presentation.causeKey,causeKey,transportState);
    assert.equal(presentation.detail,'ssh: connect to host 10.0.0.1 port 22: Connection refused',transportState+': the Host message is the detail');
    assert.equal(presentation.causeCode,undefined,transportState+': no internal state name leaks as a {code}');
  }
});
test('an offline SSH transport without a Host message still names its state',()=>{
  const binding={remoteExecution:{id:'owner'},status:'prompting',transportState:'reconnecting',lastTransportError:null};
  const presentation=connectionPresentation(state({binding,connected:true}));
  assert.equal(presentation.causeKey,'flow.transportReasonReconnecting');
  assert.equal(presentation.detail,'');
  // A cause label alone must be enough to offer the disclosure.
  assert.equal(transportDiagnostic(state({binding})).raw,null);
});
test('transportDiagnostic maps every non-connected state and ignores a healthy link',()=>{
  assert.equal(transportDiagnostic(state({binding:{transportState:'connected'}})),null);
  assert.equal(transportDiagnostic(state({binding:{}})),null);
  assert.deepEqual(transportDiagnostic(state({binding:{transportState:'disconnected',lastTransportError:'boom'}})),{state:'disconnected',causeKey:'flow.transportReasonDisconnected',raw:'boom'});
  assert.deepEqual(transportDiagnostic(state({binding:{transportState:'detached'}})),{state:'detached',causeKey:'flow.transportReasonDetached',raw:null});
  assert.deepEqual(transportDiagnostic(state({binding:{transportState:'error',lastTransportError:''}})),{state:'error',causeKey:'flow.transportReasonError',raw:null},'empty string is not a message');
  // A state added later is still surfaced, just without a label.
  assert.deepEqual(transportDiagnostic(state({binding:{transportState:'paused'}})),{state:'paused',causeKey:null,raw:null});
});
test('a retryable SSH failure keeps its Retry and now names the transport state',()=>{
  const binding={remoteExecution:{id:'owner'},status:'error',transportState:'disconnected',lastTransportError:'ssh exited 255'};
  const presentation=connectionPresentation(state({binding,connected:true}));
  assert.equal(presentation.manual,true,'a dead transport is still a manual failure');
  assert.equal(presentation.causeKey,'flow.transportReasonDisconnected');
  assert.equal(presentation.detail,'ssh exited 255');
});

// Captured from the real browser: a bar titled "Connection lost, reconnecting"
// whose presentation was {labelKey:'flow.syncConnecting', causeKey:null}. That
// is a FIRST-EVER connection (everConnected=false), never a drop — there is no
// diagnostic because nothing was lost. It was borrowing the reconnect title.
test('a first-ever connection is "Connecting", not "Connection lost"',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
  const first=state({binding,connecting:true,connected:false,everConnected:false,subscriptionDiagnostic:null});
  const p=connectionPresentation(first);
  assert.equal(p.labelKey,'flow.syncConnecting');
  assert.equal(p.titleKey,'flow.connectingTitle','never claims a loss that did not happen');
  assert.equal(p.manual,false);
  assert.equal(p.causeKey,null,'nothing was dropped, so there is no cause to show');
  // The same shape through the syncing branch is already honest ("Syncing…").
  const syncing=state({binding,connected:false,everConnected:false,subscriptionDiagnostic:null});
  assert.equal(connectionPresentation(syncing).titleKey,'flow.syncingTitle');
});
test('a reconnect after a real connection still says "Connection lost"',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
  const again=state({binding,connecting:true,connected:false,everConnected:true});
  assert.equal(connectionPresentation(again).titleKey,'flow.reconnectingTitle');
});
test('both titles exist in both locales',()=>{
  const source=readFileSync(new URL('../src/client/connection-status.js',import.meta.url),'utf8');
  for(const key of ['flow.connectingTitle','flow.reconnectingTitle'])assert.equal(source.split(`'${key}':`).length-1,2,key);
  assert.match(source,/'flow\.connectingTitle':'正在连接远端会话'/);
  assert.match(source,/'flow\.connectingTitle':'Connecting to the remote session'/);
  assert.match(source,/'flow\.transportReasonConnecting':'正在建立会话连接'/,'the bar names the session link, not the host\'s SSH connection');
  assert.match(source,/'flow\.transportReasonReconnecting':'正在重新建立会话连接'/);
  assert.doesNotMatch(source,/'flow\.transportReasonConnecting':'[^']*SSH/,'host metrics can stay live over a separate SSH connection while the session link reconnects');
});

// Switching back to a Session re-attaches its subscription. The transcript is
// already on screen and the owner is reachable, so a bar plus a locked composer
// for a few hundred milliseconds made every switch look like a disconnect.
// Re-attaches now get a grace window of silence; only a stall outlasting it is
// shown. A first-ever connection is silent only over a link the Host already holds (the tests at the end of this
// file); without a stamp for when it began it is shown at once, like any other wait.
test('a re-attach is silent inside the grace window and shown after it',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
  const dropped=state({binding,connected:false,everConnected:true,disconnectedAt:1000,subscriptionDiagnostic:{reason:'eof',code:null,retryAttempt:1}});
  // 100ms after the drop: silent — no bar at all.
  assert.equal(connectionPresentation(dropped,{now:()=>1100}),null,'silent inside the grace window');
  // 1ms past the window: the bar appears, with its cause intact.
  const late=connectionPresentation(dropped,{now:()=>1000+SYNC_GRACE_MS+1});
  assert.equal(late.kind,'syncing');
  assert.equal(late.labelKey,'flow.syncResuming');
  assert.equal(late.causeKey,'flow.streamReasonEof','the cause is still there once the bar is owed');
  assert.equal(late.manual,false);
  // Exactly at the boundary the window has lapsed.
  assert.notEqual(connectionPresentation(dropped,{now:()=>1000+SYNC_GRACE_MS}),null);
});
test('a first-ever connection with no stamp of when it began is shown at once',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
  const first=state({binding,connected:false,everConnected:false,disconnectedAt:1000});
  assert.notEqual(connectionPresentation(first,{now:()=>1001}),null,'1ms in: already shown');
  assert.equal(connectionPresentation(first,{now:()=>1001}).titleKey,'flow.syncingTitle');
});
test('without a drop timestamp the bar is shown immediately (no silent forever)',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
  // A state that predates the stamp, or a snapshot path that lost it, must not
  // be able to hide a stall by leaving disconnectedAt undefined.
  const unstamped=state({binding,connected:false,everConnected:true});
  assert.notEqual(connectionPresentation(unstamped,{now:()=>9e15}),null);
  const notANumber=state({binding,connected:false,everConnected:true,disconnectedAt:'soon'});
  assert.notEqual(connectionPresentation(notANumber,{now:()=>9e15}),null);
});
test('the grace window only silences the browser-stream path, never an SSH outage',()=>{
  const binding={remoteExecution:{id:'owner'},status:'prompting',transportState:'reconnecting',lastTransportError:'ssh: refused'};
  const ssh=state({binding,connected:false,everConnected:true,disconnectedAt:1000});
  // An unreachable owner is a real outage from the first millisecond.
  const p=connectionPresentation(ssh,{now:()=>1001});
  assert.notEqual(p,null);
  assert.equal(p.kind,'reconnecting');assert.equal(p.causeKey,'flow.transportReasonReconnecting');
});
test('a healthy stream is unaffected by the stamp',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'prompting'};
  assert.equal(connectionPresentation(state({binding,connected:true,everConnected:true,disconnectedAt:null}),{now:()=>1}),null);
});

// Measured 2026-12-09 from the plugin's own records: on devbox-krb a cold attach took 1–4.5 s, and one whose link the
// Host already held was a local round trip. The latter was labelled "Connecting" for as long as it took — a flash on
// every opening of such a conversation after the Host had attached it. While the Host's link is up, the first
// connection of a page is silent inside the same grace window a re-attach gets; a first connection over a link that is
// not up is still shown at once.
test('the first connection of a page is silent inside the grace window while the link the Host holds is up, and is named once the window has lapsed',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'ready'};
  const asking=state({binding,connecting:true,connected:false,everConnected:false,connectingAt:1000,subscriptionDiagnostic:null});
  assert.equal(connectionPresentation(asking,{now:()=>1001}),null,'1ms in: nothing is drawn');
  assert.equal(connectionPresentation(asking,{now:()=>2499}),null,'1ms before the end of the window: still nothing');
  const late=connectionPresentation(asking,{now:()=>2500});
  assert.equal(late.titleKey,'flow.connectingTitle','when the window has lapsed the wait is named');
  assert.equal(late.labelKey,'flow.syncConnecting');assert.equal(late.manual,false);assert.equal(late.kind,'reconnecting');
  assert.equal(connectionPresentation(asking,{now:()=>90000}).titleKey,'flow.connectingTitle');
  // The owner has answered and the subscription's first frame is awaited: the same window, and the title that wait has.
  const syncing=state({binding,connecting:false,connected:false,everConnected:false,connectingAt:1000,subscriptionDiagnostic:null});
  assert.equal(connectionPresentation(syncing,{now:()=>1100}),null);
  assert.equal(connectionPresentation(syncing,{now:()=>2500}).titleKey,'flow.syncingTitle');
  // What the page's clock is told: how much silence is left, and none when a notice is owed now.
  assert.equal(connectionGraceRemaining(asking,{now:()=>1100}),SYNC_GRACE_MS-100);
  assert.equal(connectionGraceRemaining(syncing,{now:()=>2400}),100);
  assert.equal(connectionGraceRemaining(asking,{now:()=>2500}),0);
  assert.equal(connectionGraceRemaining(state({binding,connecting:true,connected:false,everConnected:true,connectingAt:1000}),{now:()=>1001}),null,'a page that was connected before is told at once that it is reconnecting');
  assert.equal(connectionGraceRemaining(state({binding,connected:true,everConnected:true,connectingAt:1000}),{now:()=>1001}),null,'nothing is silent about a live stream');
  assert.equal(connectionGraceRemaining(state({binding,connected:false,everConnected:true,disconnectedAt:1000}),{now:()=>1100}),SYNC_GRACE_MS-100,'a re-attach keeps its window');
});

// Measured 2026-12-17 with the real host: attaching again the link of a conversation the Host holds no link for took
// 0.8 s on devbox and 2.4 s on devbox_sg, with the owner awake. Until rc.166 such an opening — every conversation's
// first opening after the Host let go of its link, which it does after half an hour unused and at every start — was
// named "Connecting" from its first moment. The page of history is read beside that resume, so the page has something
// to show: the wait is silent inside the same window, and is named only once the window has lapsed.
test('a first connection of a conversation the Host holds a record of is silent inside the grace window; one it has no record of is shown from its first moment',()=>{
  // What the Host says of a conversation it holds no link for (its owner awake on the host), and of one it is starting.
  for(const binding of [{id:'a',remoteExecution:{id:'owner',taskStatus:'ready'},transportState:'detached',status:'detached'},{id:'a',status:'starting'}]){
    const asking=state({binding,connecting:true,connected:false,everConnected:false,connectingAt:1000,subscriptionDiagnostic:null});
    assert.equal(connectionPresentation(asking,{now:()=>1001}),null,JSON.stringify(binding));
    assert.equal(connectionGraceRemaining(asking,{now:()=>1001}),SYNC_GRACE_MS-1,'the window runs from the moment the connection was asked for');
    assert.equal(connectionPresentation(asking,{now:()=>2500}).titleKey,'flow.connectingTitle','once the window has lapsed the wait is named: on devbox_sg it is still seen');
    // The owner has answered and the Host now holds the link: the subscription's first frame is awaited, in the same window.
    const syncing=state({binding:{...binding,transportState:'connected'},connecting:false,connected:false,everConnected:false,connectingAt:1000,subscriptionDiagnostic:null});
    assert.equal(connectionPresentation(syncing,{now:()=>1001}),null,JSON.stringify(binding));
    assert.equal(connectionPresentation(syncing,{now:()=>2500}).titleKey,'flow.syncingTitle');
    assert.equal(connectionGraceRemaining(syncing,{now:()=>2400}),100);
  }
  // No record to resume: nothing is on the page, so the wait is said at once.
  for(const binding of [{status:'detached',transportState:'detached'},{remoteExecution:{id:'owner'},transportState:'reconnecting',status:'ready'}]){
    const asking=state({binding,connecting:true,connected:false,everConnected:false,connectingAt:1000,subscriptionDiagnostic:null});
    const shown=connectionPresentation(asking,{now:()=>1001});
    assert.notEqual(shown,null,JSON.stringify(binding));
    assert.equal(shown.manual,false);
    assert.equal(connectionGraceRemaining(asking,{now:()=>1001}),null,'no silence is owed to a page with nothing on it');
    const syncing=state({binding,connecting:false,connected:false,everConnected:false,connectingAt:1000,subscriptionDiagnostic:null});
    assert.notEqual(connectionPresentation(syncing,{now:()=>1001}),null,JSON.stringify(binding));
    assert.equal(connectionGraceRemaining(syncing,{now:()=>1001}),null);
  }
});

test('a first connection with no record of when it began is shown at once, never silenced for good',()=>{
  const binding={remoteExecution:{id:'owner'},transportState:'connected',status:'ready'};
  for(const connectingAt of [undefined,null,'soon'])for(const connecting of [true,false]){
    const page=state({binding,connecting,connected:false,everConnected:false,connectingAt,subscriptionDiagnostic:null});
    assert.notEqual(connectionPresentation(page,{now:()=>9e15}),null,'connecting='+connecting+' connectingAt='+connectingAt);
    assert.equal(connectionGraceRemaining(page,{now:()=>9e15}),null);
  }
});
