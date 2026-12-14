import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {initialState,reduceEvent,replay,applySnapshot} from '../src/client/events.js';
import {connectionPresentation,SYNC_GRACE_MS} from '../src/client/stream-view-model.js';
import {runningTailPresentation,formatTurnElapsed,subscribeRunningClock} from '../src/client/running-tail-model.js';
import {tailState} from '../src/client/session-ledger-model.js';
const scope=JSON.stringify(['root','turn']);
const state=(patch={})=>({...initialState(),connected:true,running:true,binding:{sessionId:'root',startedAt:10},turns:{[scope]:{status:'running',startSeq:1,startedAt:1000}},...patch});
const view=(s=state(),now=13000,clock=now)=>runningTailPresentation(s,now,clock);
const event=(seq,patch)=>({seq,generation:'g',sessionId:'root',turnId:'turn',...patch});
// The calls as the four Agents send them, trimmed from the owner's journal: Claude reports a call `pending` and
// completes it with an update; Codex, Pi and TRAE report `in_progress`; TRAE's carry no tool name.
const call=(seq,patch={})=>event(seq,{type:'tool_call',toolCallId:'c1',title:'Read File',status:'pending',...patch});
const update=(seq,patch={})=>event(seq,{type:'tool_call_update',toolCallId:'c1',...patch});
const done=(seq,patch={})=>update(seq,{status:'completed',...patch});
const tool=(seq,patch={})=>({type:'tool',key:`g:${seq}`,seq,tool:{sessionId:'root',turnId:'turn',toolCallId:`c${seq}`,title:'A tool',status:'in_progress',seq,...patch}});
const wordsOf=value=>value===null?'nothing':value.state+(value.tools?`/${value.tools.kind}×${value.tools.count}`:'');

// ---- The states, from the events the Agents send ---------------------------------------------------------------------------------

test('a call each Agent reports running is said by its kind, and stops being said when the Agent reports it done',()=>{
  const agents=[
    ['Claude',call(2,{name:'Read',kind:'read',locations:[]}),done(3,{title:'Read notes.md',locations:[{path:'notes.md',line:1}],diffs:[],terminals:[],output:'1\t{'})],
    ['Codex',call(2,{name:'exec_command',kind:'execute',diffs:[],status:'in_progress'}),done(3,{output:'PyPI version: 0.9.6'})],
    ['Pi',call(2,{name:'read',kind:'read',status:'in_progress',locations:[{path:'src/a.ts',line:null}]}),done(3,{output:'export {}'})],
    ['TRAE',call(2,{kind:'edit',status:'in_progress'}),done(3,{diffs:[],terminals:[]})],
  ];
  for(const [agent,started,finished] of agents){
    let s=reduceEvent(state(),started);
    assert.equal(wordsOf(view(s)),'tools/'+({Claude:'read',Codex:'execute',Pi:'read',TRAE:'edit'}[agent])+'×1',agent);
    s=reduceEvent(s,finished);
    assert.equal(wordsOf(view(s)),'diving',agent+': the call is done');
  }
});
test('the kind is the Agent\'s own, in DSH\'s words; a kind DSH has no sentence for, or none reported, is a tool being called',()=>{
  for(const [kind,expected] of [['execute','execute'],['read','read'],['search','search'],['edit','edit'],['fetch','fetch'],['think','other'],['other','other'],['delete','other'],['', 'other']]){
    const s=state({items:[tool(2,{kind,name:kind?'Tool':'',title:'Whatever the Agent titled it'})]});
    const v=view(s);
    assert.equal(wordsOf(v),'tools/'+expected+'×1',JSON.stringify(kind));
    assert.equal(JSON.stringify(v).includes('Whatever the Agent titled it'),false,'the call\'s title is not the line\'s to say');
  }
});
test('a call an Agent reports only once it is completed was never running as far as the line knows',()=>{
  const s=state({items:[tool(2,{kind:'search',name:'grep',status:'completed'})]});
  assert.equal(wordsOf(view(s)),'diving');
});
test('a call that failed is not running; one still pending or in progress is',()=>{
  for(const status of ['failed','completed'])assert.equal(wordsOf(view(state({items:[tool(2,{kind:'execute',status})]}))),'diving',status);
  for(const status of ['pending','in_progress'])assert.equal(wordsOf(view(state({items:[tool(2,{kind:'execute',status})]}))),'tools/execute×1',status);
  // A call whose exit the Agent reported as failed is over, whatever its status still says.
  assert.equal(wordsOf(view(state({items:[tool(2,{kind:'execute',status:'in_progress',exitStatus:1})]}))),'diving');
});
test('a reply, a thought or a plan arriving while nothing runs leaves the sentence that claims nothing more than an open Turn',()=>{
  for(const item of [
    {type:'assistant',key:'a',sessionId:'root',turnId:'turn',seq:2,text:'A reply being written',lastSeq:2},
    {type:'thought',key:'t',sessionId:'root',turnId:'turn',seq:2,text:'Thinking',streaming:true},
    {type:'plan',key:'p',sessionId:'root',turnId:'turn',seq:2,entries:[{status:'in_progress',content:'Step'}]},
  ])assert.equal(wordsOf(view(state({items:[item]}))),'diving',item.type);
});
test('a subagent the Agent reports ongoing is one of the Turn\'s running calls; one that has ended is not',()=>{
  const subagent=status=>({type:'subagent',key:'s',seq:2,identity:'child',subagent:{sessionId:'root',turnId:'turn',id:'child',title:'Inspect code',status,seq:2}});
  assert.deepEqual(view(state({items:[subagent('running')]})).tools,{kind:'other',count:1});
  assert.equal(wordsOf(view(state({items:[subagent('completed')]}))),'diving');
});

// ---- A person's answer outranks the Agent's work --------------------------------------------------------------------------------

test('a permission request outranks the running call it is about, and ends the moment it is answered',()=>{
  let s=reduceEvent(state(),call(2,{name:'exec_command',kind:'execute',status:'in_progress',diffs:[]}));
  s=reduceEvent(s,event(3,{type:'permission',requestId:'p1',tool:{toolCallId:'c1',kind:'execute',status:'pending'},options:[{optionId:'allow_once',name:'Allow',kind:'allow_once'}]}));
  let v=view(s,31000);
  assert.equal(wordsOf(v),'approval');assert.equal(v.waiting,true);assert.equal(v.seconds,30,'the clock counts the wait');assert.equal(v.ticking,true);
  s=reduceEvent(s,event(4,{type:'permission_resolved',requestId:'p1',outcome:'selected',optionId:'allow_once'}));
  assert.equal(wordsOf(view(s)),'tools/execute×1');
  s=reduceEvent(s,event(5,{type:'permission',requestId:'p2',toolCallId:'c1',tool:{toolCallId:'c1',kind:'execute',status:'pending'}}));
  assert.equal(wordsOf(view(s)),'approval');
  assert.equal(wordsOf(view(reduceEvent(s,event(6,{type:'permission_cancelled',requestId:'p2'})))),'tools/execute×1','a request the Agent cancelled is no longer waited for');
  assert.equal(wordsOf(view(applySnapshot(s,{busy:true,pendingPermissions:[]}))).slice(0,5),'tools','nor one that the Host snapshot no longer holds');
});
test('a question waits for an answer until it is answered, declined or cancelled; a permission outranks it',()=>{
  const question=event(2,{type:'elicitation',requestId:'q1',message:'Which runtime?',requestedSchema:{type:'object',properties:{}},supported:true});
  let s=reduceEvent(state(),question),v=view(s,61000);
  assert.equal(wordsOf(v),'answer');assert.equal(v.waiting,true);assert.equal(v.seconds,60);
  for(const [type,action] of [['elicitation_resolved','accept'],['elicitation_resolved','decline'],['elicitation_cancelled',undefined]]){
    assert.equal(wordsOf(view(reduceEvent(s,event(3,{type,requestId:'q1',action})))),'diving',type+' '+(action||''));
  }
  s=reduceEvent(s,{...question,requestId:'q2',seq:3});
  s=reduceEvent(s,event(4,{type:'permission',requestId:'p1',toolCallId:'c9',tool:{toolCallId:'c9',kind:'execute',status:'pending'}}));
  assert.equal(wordsOf(view(s)),'approval');
  // An Agent that does not support questions leaves nothing to wait for.
  assert.equal(wordsOf(view(reduceEvent(state(),{...question,supported:false}))),'diving');
});
test('a wait outside any running Turn is still said, with no clock: nothing has started',()=>{
  const v=view(state({running:false,permissions:[{}]}),13000);
  assert.equal(wordsOf(v),'approval');assert.equal(v.seconds,null);assert.equal(v.ticking,false);assert.equal(v.holding,false);
});

// ---- Several calls ---------------------------------------------------------------------------------------------------------------

test('with several calls running the latest one names the kind and the count is said; one call is not a count',()=>{
  const first=tool(10,{kind:'execute',name:'exec_command',title:'npm test'}),second=tool(12,{kind:'read',name:'Read',title:'a.js'});
  assert.deepEqual(view(state({items:[second,first]})).tools,{kind:'read',count:2},'the latest call by sequence, whatever the order of the list');
  // The first reports progress and is the latest again.
  assert.deepEqual(view(state({items:[second,{...first,tool:{...first.tool,seq:13}}]})).tools,{kind:'execute',count:2});
  // One call finishes: one is left, and it is not a count.
  assert.deepEqual(view(state({items:[{...first,tool:{...first.tool,status:'completed'}},second]})).tools,{kind:'read',count:1});
  assert.deepEqual(view(state({items:[tool(10,{kind:'fetch'}),tool(11,{kind:'fetch'})]})).tools,{kind:'fetch',count:2});
});
test('only this Turn\'s calls count: another Turn\'s, and a subagent Session\'s, do not',()=>{
  const mine=tool(10,{kind:'execute'});
  const oldTurn={...mine,key:'old',tool:{...mine.tool,toolCallId:'old',turnId:'old'}};
  const child={...mine,key:'child',rootSessionId:'root',inherited:true,tool:{...mine.tool,toolCallId:'child',sessionId:'root:inherited:child',turnId:'turn:inherited:child'}};
  assert.deepEqual(view(state({items:[mine,oldTurn,child]})).tools,{kind:'execute',count:1});
});

// ---- Ended ----------------------------------------------------------------------------------------------------------------------

test('a Turn that stopped ends the line — completed, cancelled or failed — and so does a Session that says it is idle',()=>{
  for(const stopReason of ['end_turn','cancelled','error'])assert.equal(view(reduceEvent(state(),event(2,{type:'stop',stopReason,busy:false,pendingTurns:0,ts:14000}))),null,stopReason);
  assert.equal(view(applySnapshot(state(),{busy:false})),null,'the Host\'s word that nothing runs closes the Turn in the same step');
  assert.equal(view(state({running:false,turns:{}})),null);
  assert.equal(view(state({binding:{id:'b',sessionId:'root',status:'closed'},running:false})),null,'a Session that ended is read-only history');
});
test('when the Host says the Session is not running before its Turn closes, the row keeps its slot unseen: no clock, no shimmer, nothing to announce',()=>{
  for(const s of [reduceEvent(state(),event(2,{type:'error',fatal:true,message:'The remote agent ended'})),reduceEvent(state(),event(2,{type:'state',state:'idle'}))]){
    assert.equal(s.running,false);assert.equal(s.turns[scope].status,'running','the Turn itself is still open');
    const v=view(s,13000,13000);
    assert.equal(wordsOf(v),'diving');assert.equal(v.holding,true);assert.equal(v.ticking,false);assert.equal(v.seconds,null,'nothing runs, so no time is counted');
  }
});

// ---- The clock ------------------------------------------------------------------------------------------------------------------

test('the clock is the Turn\'s time from its own start, never the Session\'s age or the mount, and shows at least one second as DSH does',()=>{
  const s=state(),v=view(s);
  assert.equal(v.startedAt,1000);assert.equal(v.seconds,12);assert.equal(v.scope,scope);assert.equal(v.ticking,true);
  assert.equal(view(s,1999).seconds,1);assert.equal(view(s,1000).seconds,1);assert.equal(view(s,13999).seconds,12);assert.equal(view(s,14000).seconds,13);
});
test('missing, invalid and future starts never make a time',()=>{
  for(const startedAt of [null,undefined,NaN,Infinity,0,-1,'1000']){
    const v=view(state({turns:{[scope]:{status:'running',startSeq:1,startedAt}}}));
    assert.equal(wordsOf(v),'diving',String(startedAt));assert.equal(v.startedAt,null,String(startedAt));assert.equal(v.seconds,null);assert.equal(v.ticking,false);
  }
  // A start ahead of this clock says the two clocks disagree, not that the Turn has run for no time.
  const ahead=view(state({turns:{[scope]:{status:'running',startSeq:1,startedAt:14000}}}));
  assert.equal(ahead.startedAt,14000);assert.equal(ahead.seconds,null);
  assert.equal(ahead.ticking,true,'no time yet, but the clock is read: the second this clock reaches that start is the clock\'s own to report, not the next repaint\'s');
  assert.equal(view(state({turns:{[scope]:{status:'running',startSeq:1,startedAt:14000}}}),14000).seconds,1,'once the clock reaches it, one second, as DSH shows');
});
test('while the Session can be observed the time is read at every rendering from that instant, never from a reading kept from before the Turn began; a kept reading is only what the line stands at while it cannot',()=>{
  // The page kept its last reading at 5 s. The Turn began at 12 s, and it is now 13 s.
  const began={status:'running',startSeq:1,startedAt:12000},kept=5000;
  const seen=view(state({turns:{[scope]:began}}),13000,kept);
  assert.equal(seen.unobservable,false);assert.equal(seen.seconds,1,'one second — DSH shows at least one — from this rendering\'s own instant');assert.equal(seen.ticking,true,'and the clock is read for it');
  // The same kept reading while the status bar says why the Session cannot be observed: it predates the Turn.
  const lost=state({turns:{[scope]:began},connected:false,everConnected:true,disconnectedAt:13000});
  assert.equal(connectionPresentation(lost,{now:()=>99000}).kind,'syncing','the bar is showing');
  assert.equal(view(lost,99000,kept).seconds,null,'a reading from before the Turn began says nothing of it, however long the clock has run since');
  // A kept reading from while the Turn ran is what the line stands at, whatever the clock is now.
  assert.equal(view(lost,99000,12500).seconds,1);assert.equal(view(lost,99000,19000).seconds,7);
  // Observable again, the time is the rendering\'s own: nothing is carried over from the gap.
  assert.equal(view({...lost,connected:true,disconnectedAt:null},99000,19000).seconds,87);
});
test('queued input is not a running Turn and never starts an invented stopwatch',()=>{
  let s=state({running:false,turns:{}});
  s=reduceEvent(s,event(1,{type:'user_message',requestId:'r',delivery:'queued',ts:1000,text:'Work'}));
  // The prompt is sent but no Turn has begun: the Session is said to run, and no clock has anything to count from.
  let v=view(s);
  assert.equal(wordsOf(v),'diving');assert.equal(v.seconds,null);assert.equal(v.startedAt,null);assert.equal(v.ticking,false);
  s=reduceEvent(s,event(2,{type:'turn_start',requestId:'r',ts:12000}));
  v=view(s);
  assert.equal(v.seconds,1);assert.equal(v.startedAt,12000);assert.equal(wordsOf(v),'diving');
});
test('a later Turn gets its own clock; between two Turns only the Host\'s word that the Session runs is known',()=>{
  let s=reduceEvent(state(),event(2,{type:'stop',stopReason:'end_turn',pendingTurns:1,busy:true,ts:18000}));
  let v=view(s,19000);
  assert.equal(s.running,true,'a queued Turn keeps the Session running');
  assert.equal(wordsOf(v),'diving');assert.equal(v.scope,null);assert.equal(v.seconds,null,'no Turn is open: no time is invented for the gap');
  s=reduceEvent(s,event(3,{type:'turn_start',turnId:'next',ts:20000}));
  assert.equal(view(s,22000).seconds,2);assert.equal(view(s,22000).scope,'["root","next"]');
});
test('a history that no longer holds the Turn\'s start shows the sentence with no time, and no kind, rather than a guessed one',()=>{
  const s=state({turns:{},items:[{type:'assistant',key:'a',sessionId:'root',turnId:'turn',text:'Live answer',seq:500},tool(501,{kind:'execute'})]});
  const v=view(s);
  assert.equal(wordsOf(v),'diving');assert.equal(v.seconds,null);assert.equal(v.scope,null);
});
test('a Turn the newest page no longer reaches is timed from the start the Host recorded — once the page is given the Host\'s record of turns — under the clock\'s own rules',()=>{
  // The page was opened on the newest page of a long Session: it holds the Turn's records and its usage readings, and not its start.
  const ledger={status:'ready',lastSeq:5000,turns:{[scope]:{status:'running',startSeq:10,startedAt:1000}}};
  const page=state({hasEarlier:true,turns:{[scope]:{usage:{used:5}}},items:[tool(4999,{kind:'execute'})]});
  assert.deepEqual([wordsOf(view(page)),view(page).scope,view(page).seconds],['diving',null,null],'the page alone: the app\'s sentence — no time, and not the kind of the call that runs');
  const merged=tailState(page,ledger),seen=view(merged);
  assert.deepEqual([wordsOf(seen),seen.scope,seen.startedAt,seen.seconds,seen.ticking],['tools/execute×1',scope,1000,12,true],'given the record: the Turn\'s own clock, from the start the Host stamped on it');
  assert.equal(view(merged,1999).seconds,1);assert.equal(view(merged,1000).seconds,1,'at least one second, as DSH shows');
  // The page was opened with the Session already out of reach: the reading is the instant the client recorded for the loss.
  const lost=tailState({...page,connected:false,everConnected:true,disconnectedAt:9000},ledger);
  const still=view(lost,13000,9000);
  assert.deepEqual([still.unobservable,still.seconds,still.ticking],[true,8,false],'the clock stands at its last reading; the two seconds since are not counted');
  // Observable again: read at once from the same start, nothing carried over from the gap.
  assert.equal(view({...lost,connected:true,disconnectedAt:null},33000,19000).seconds,32);
  // The record could not be read: the page keeps what it knows itself — no time, and no kind.
  assert.equal(tailState(page,{status:'failed'}),page);assert.deepEqual([wordsOf(view(page)),view(page).seconds],['diving',null]);
  // The words: the owner's case, 5,422 seconds after the start.
  const zh=key=>({'flow.hour':'小时','flow.minute':'分','flow.second':'秒'})[key];
  assert.equal(formatTurnElapsed(5422,zh),'1 小时 30 分 22 秒');
});
test('newer children and old Turns cannot change the active root clock; without the root\'s identity a child\'s start is not borrowed',()=>{
  const s=state();s.turns['["child","child-turn"]']={status:'running',startSeq:900,startedAt:12000};s.turns['["root","old"]']={status:'completed',startSeq:1000,startedAt:12000};
  assert.equal(view(s).scope,scope);assert.equal(view(s).seconds,12);
  const v=view(state({binding:{id:'native-session'},turns:{'["child","child-turn"]':{status:'running',startSeq:900,startedAt:1000}}}));
  assert.equal(v.scope,null);assert.equal(v.seconds,null);
});
test('history replay and a duplicate delivery keep the original event timestamp',()=>{
  const start=event(1,{type:'turn_start',ts:1000});
  const loaded=replay([start],{sessionId:'root',busy:true});loaded.connected=true;
  assert.equal(view(loaded).seconds,12);
  assert.equal(view(reduceEvent(loaded,{...start,ts:12000})).seconds,12);
});

// ---- The Session cannot be observed --------------------------------------------------------------------------------------------

test('while the status bar says why the Session cannot be observed, the row keeps its words, its clock stops where the client recorded the loss, and it moves again from the original start',()=>{
  const s=state({connected:false,everConnected:true,disconnectedAt:9000});
  assert.equal(connectionPresentation(s,{now:()=>13000}).kind,'syncing','the bar is showing');
  const v=view(s,13000,9000);
  assert.equal(v.unobservable,true);assert.equal(wordsOf(v),'diving');assert.equal(v.seconds,8,'as of the loss, not of the clock now');assert.equal(v.ticking,false);
  assert.equal(view(state({...s,items:[tool(2,{kind:'execute'})]}),13000,9000).unobservable,true,'a running call is kept as it was last said');
  // Inside the bar's silent grace window nothing is wrong yet, and the clock runs on.
  const grace=state({connected:false,everConnected:true,disconnectedAt:13000-SYNC_GRACE_MS+500});
  assert.equal(view(grace,13000,13000).unobservable,false);assert.equal(view(grace,13000,13000).ticking,true);
  // Observable again: the same start, and no time carried over from the gap.
  assert.equal(view({...s,connected:true,disconnectedAt:null},33000).seconds,32);
});
test('a lost SSH link is a bar\'s to explain too, though the browser stream is up and no instant was recorded',()=>{
  const s=state({binding:{sessionId:'root',startedAt:10,status:'ready',transportState:'reconnecting',remoteExecution:{id:'owner'}}});
  assert.equal(s.connected,true);
  const v=view(s,13000,null);
  assert.equal(v.unobservable,true);assert.equal(wordsOf(v),'diving');assert.equal(v.seconds,null,'with no reading and no recorded loss, no time is shown');assert.equal(v.ticking,false);
});

// ---- What only some Agents report ----------------------------------------------------------------------------------------------

test('a compaction the Agent reports in progress is said while it runs — not before, not after, and not another Session\'s',()=>{
  let s=reduceEvent(state(),event(2,{type:'compaction',compactionId:'k1',status:'in_progress',error:''}));
  assert.equal(wordsOf(view(s)),'compaction');assert.equal(view(s).seconds,12,'its time is the Turn\'s');
  for(const status of ['completed','failed','cancelled'])assert.equal(wordsOf(view(reduceEvent(s,event(3,{type:'compaction',compactionId:'k1',status,error:''})))),'diving',status);
  for(const status of ['','pending','unknown'])assert.equal(wordsOf(view(reduceEvent(state(),event(2,{type:'compaction',compactionId:'k2',status,error:''})))),'diving',status||'none');
  const foreign=event(2,{type:'compaction',compactionId:'k3',status:'in_progress',error:'',inherited:true,sessionId:'root:inherited:child',turnId:'turn:inherited:child'});
  assert.equal(wordsOf(view(reduceEvent(state(),foreign))),'diving','a subagent\'s compaction is not this Turn\'s');
  assert.equal(wordsOf(view(reduceEvent(state(),{...foreign,inherited:undefined,sessionId:'root',turnId:'old'}))),'diving','nor an older Turn\'s that never reported its end');
});
test('a running call outranks a compaction, and a compaction outranks a retried model request',()=>{
  const compaction={type:'compaction',key:'k',sessionId:'root',turnId:'turn',compactionId:'k1',status:'in_progress',seq:2};
  assert.equal(wordsOf(view(state({items:[compaction,tool(3,{kind:'read'})]}))),'tools/read×1');
  const retry=event(3,{type:'error',code:'agent_error',message:'Reconnecting... 1/5',retryable:true});
  assert.equal(wordsOf(view(reduceEvent(state({items:[compaction]}),retry))),'compaction');
  // The other way round in time — the retry reported first, then the compaction — reads the same.
  assert.equal(wordsOf(view(reduceEvent(reduceEvent(state(),{...retry,seq:2}),event(3,{...compaction,seq:3})))),'compaction');
});
test('Codex saying it will retry is said until the model answers again; an error without that word, or another Session\'s, is not a retry',()=>{
  let s=reduceEvent(state(),event(2,{type:'error',code:'agent_error',message:'Reconnecting... 1/5',retryable:true,sessionUpdate:'session_info_update'}));
  assert.equal(wordsOf(view(s)),'retry');assert.equal(view(s).seconds,12);
  s=reduceEvent(s,event(3,{type:'notice',severity:'info',title:'Context',description:''}));
  assert.equal(wordsOf(view(s)),'retry','a notice is not the model answering');
  s=reduceEvent(s,event(4,{type:'thought',text:'Once more',messageId:'m2'}));
  assert.equal(wordsOf(view(s)),'diving','a thought is');
  for(const error of [{fatal:false,message:'Internal error: API Error 429'},{fatal:false,message:'x',retryable:false},{message:'x',retryable:'true'}])
    assert.equal(wordsOf(view(reduceEvent(state(),event(2,{type:'error',...error})))),'diving',JSON.stringify(error));
  const foreign=event(2,{type:'error',message:'Reconnecting... 1/5',retryable:true,inherited:true,sessionId:'root:inherited:child',turnId:'turn:inherited:child'});
  assert.equal(wordsOf(view(reduceEvent(state(),foreign))),'diving','a subagent\'s retry is not this Turn\'s');
});

// ---- The words and the picture --------------------------------------------------------------------------------------------------

test('elapsed time is spelled in whole units, largest first, and is absent when there is no whole number of seconds',()=>{
  const zh=key=>({'flow.hour':'小时','flow.minute':'分','flow.second':'秒'})[key];
  assert.equal(formatTurnElapsed(0,zh),'0 秒');assert.equal(formatTurnElapsed(12,zh),'12 秒');
  assert.equal(formatTurnElapsed(59,zh),'59 秒');assert.equal(formatTurnElapsed(60,zh),'1 分 0 秒');assert.equal(formatTurnElapsed(3662,zh),'1 小时 1 分 2 秒');
  for(const v of [null,undefined,-1,NaN,Infinity,1.5])assert.equal(formatTurnElapsed(v,zh),null);
});
test('the line keeps the app\'s own rule for its picture, its colour tokens with the theme\'s formula as the fallback, and no border or primary blue',()=>{
  const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');
  const block=css.slice(css.indexOf('.rssh-running-tail {'),css.indexOf('.rssh-jump-latest {'));
  assert.match(block,/@supports \(mask-mode: alpha\) and \(mask-image: url\(''\)\) \{\s*@media \(prefers-reduced-motion: no-preference\) and \(forced-colors: none\) \{/,'the app\'s own conditions for the animation');
  assert.match(block,/mask: url\('\.\/assets\/running-whale@2x\.png'\) center \/ 100% 100% no-repeat;\s*mask-mode: alpha;/,'the app\'s picture, by the same reference the build inlines');
  assert.match(block,/\.rssh-running-tail:not\(\[data-still\]\) \.rssh-running-whale-still \{ display: none; \}/,'still — the Session out of reach — keeps the tail at rest');
  assert.match(css,/\.rssh-transcript-column > \.rssh-transcript-item:has\(\+ \.rssh-running-tail\) \{ margin-bottom: 0; \}/,'the line is 12px from the row above it, whichever margin that row otherwise keeps');
  assert.match(block,/color: var\(--dsw-alias-label-deep-diving, color-mix\(in srgb, rgb\(65 118 230\) 70%, rgb\(23 37 84\)\)\);/,'the label token; without it what the theme computes for it');
  assert.match(block,/color: var\(--dsw-alias-label-deep-diving-shimmer, color-mix\(in srgb, rgb\(65 118 230\) 30%, rgb\(23 37 84\)\)\);/,'the sweep token, likewise');
  assert.match(block,/min-height: calc\(28px \+ var\(--dsh-content-font-delta, 0px\)\)/);assert.match(block,/font-size: calc\(var\(--dsh-content-font-size, 14px\) - 2px\)/);
  assert.match(block,/\.rssh-running-piece \{ flex: none; white-space: nowrap; \}/,'a number never breaks');assert.match(block,/\.rssh-running-icon \{[^}]*flex: none;/,'the icon does not shrink');
  assert.match(block,/@media \(prefers-reduced-motion: reduce\) \{\s*\.rssh-running-text-decoration \{ display: none; \}/);
  assert.doesNotMatch(block,/(?:^|[;{\s])(?:border(?:-top|-bottom|-left|-right)?|outline)\s*:|state-business-primary|#[\da-f]{3,8}\b|rgb\(\d+,\s*\d+,\s*\d+\)|position: fixed/,'no border drawn on the row, no primary blue, no colour of this plugin\'s own');
});
test('the line carries the app\'s hairline above it, shown when the row above is not a person\'s message and drawn without moving the row',()=>{
  const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');
  const transcript=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  // DSH 0.3.0-rc.1, ChatView.module.css .runningDivider and RunningStatus.tsx: an empty, hidden span before the row's content, 4px above the row.
  assert.match(transcript,/h\('span',\{className:'rssh-running-divider','aria-hidden':true\}\),\s*h\('span',\{className:'rssh-running-row'\}/);
  assert.match(css,/\.rssh-running-divider \{\s*position: absolute;\s*top: -4px;\s*left: 0;\s*right: 0;\s*height: \.5px;\s*background: color-mix\(in srgb, var\(--dsw-alias-border-l1\) 75%, var\(--dsw-alias-border-l2\)\);\s*opacity: 0;\s*pointer-events: none;/);
  assert.match(css,/@media \(prefers-reduced-motion: no-preference\) \{\s*\.rssh-running-divider \{ transition: opacity 160ms ease; \}/);
  assert.match(css,/\.rssh-transcript-column > :nth-last-child\(2 of :not\(\[hidden\]\)\):not\(\[data-flow-kind=user\]\) ~ \.rssh-running-tail \.rssh-running-divider \{ opacity: 1; \}/,'the hairline shows when the last visible row before the line is anything but a person\'s message');
  // The row is the hairline's reference box, and — as the app's row — is not selectable by dragging.
  const tail=css.match(/\.rssh-running-tail \{([^}]*)\}/)[1];
  assert.match(tail,/position: relative;/);assert.match(tail,/-webkit-user-select: none;\s*user-select: none;/);
  assert.match(css,/\.rssh-running-tail\[data-holding\] \{ visibility: hidden; opacity: 0; \}/);
});
test('the built bundle carries the app\'s picture byte for byte',()=>{
  const picture=readFileSync(new URL('../src/client/assets/running-whale@2x.png',import.meta.url));
  assert.equal(createHash('sha256').update(picture).digest('hex'),'0fd990d118113d19af7af4480f2b55d610b103451a08be6f7bf5a146823f8bd3','the picture as the app ships it');
  const bundle=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8');
  const inlined=bundle.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/);
  assert.ok(inlined,'the build puts the picture\'s bytes where the stylesheet refers to it');
  assert.equal(createHash('sha256').update(Buffer.from(inlined[1],'base64')).digest('hex'),createHash('sha256').update(picture).digest('hex'));
  assert.equal(bundle.includes('assets/running-whale@2x.png'),false,'no path is left that the published package could not serve');
});

// ---- The clock's subscription --------------------------------------------------------------------------------------------------

function clockFixture(initialVisible=true){
  let visible=initialVisible,ticks=0,id=0;const timers=new Map(),listeners=new Set();
  const cleanup=subscribeRunningClock(()=>ticks++,{visible:()=>visible,subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);},schedule:(fn,ms)=>{assert.equal(ms,1000);const key=id++;timers.set(key,fn);return key;},clear:key=>timers.delete(key)});
  return {cleanup,timers,listeners,get ticks(){return ticks;},visibility(value){visible=value;for(const fn of listeners)fn();}};
}
test('one tail clock pauses in hidden tabs and immediately catches up on return',()=>{
  const f=clockFixture();assert.equal(f.timers.size,1);assert.equal(f.ticks,1);
  [...f.timers.values()][0]();assert.equal(f.ticks,2);
  f.visibility(false);assert.equal(f.timers.size,0);assert.equal(f.ticks,2);
  f.visibility(true);assert.equal(f.timers.size,1);assert.equal(f.ticks,3);
  f.visibility(true);assert.equal(f.timers.size,1);f.cleanup();assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
});
test('hidden mount does not tick and cleanup makes queued old callbacks harmless',()=>{
  const f=clockFixture(false);assert.equal(f.ticks,0);assert.equal(f.timers.size,0);
  f.visibility(true);const late=[...f.timers.values()][0],visibility=[...f.listeners][0],ticks=f.ticks;
  f.cleanup();late();visibility();f.visibility(true);assert.equal(f.ticks,ticks);assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
});
