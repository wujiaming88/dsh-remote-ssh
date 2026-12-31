import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import {initialState,reduceEvent} from '../src/client/events.js';
import {acpBuildChildMap,acpItemId,acpRootReply} from '../src/client/presentation.js';
import {transcriptScope,transcriptPolicy,transcriptEntries,visibleTranscriptItem,
  processGroupOpen,responseEntry,responseHidden,completedResponseFinals,followsTranscriptTail,anchoredScrollTop,mayRestoreTranscriptAnchor} from '../src/client/transcript-model.js';
const item=(type,key,patch={})=>({type,key,sessionId:'root',turnId:'turn',...patch});
const scope=transcriptScope(item('assistant','a'));
const closed={ [scope]:{status:'completed',startSeq:1,endSeq:10,startedAt:100,endedAt:200} };
const entryShape=entries=>entries.map(entry=>entry.kind==='process'?`process:[${entry.items.map(item=>item.key).join(',')}]`:entry.kind==='plans'?`plans:[${entry.items.map(item=>item.key).join(',')}]`:entry.key);
const flattened=entries=>entries.flatMap(entry=>entry.kind==='process'||entry.kind==='plans'?entry.items:[entry.item]);

test('empty text and transient idle state do not create visible message shells',()=>{
  assert.equal(visibleTranscriptItem(item('assistant','a',{text:' \n'})),false);
  assert.equal(visibleTranscriptItem(item('thought','a',{text:''})),false);
  assert.equal(visibleTranscriptItem(item('state','a',{state:'idle'})),false);
  assert.equal(visibleTranscriptItem(item('state','a',{state:'idle',stopReason:'end_turn'})),false,'a normal completion is the Turn summary, not another row');
  assert.equal(visibleTranscriptItem(item('state','a',{state:'idle',stopReason:'completed'})),false);
  assert.equal(visibleTranscriptItem(item('state','a',{state:'idle',stopReason:'cancelled'})),true);
  assert.equal(visibleTranscriptItem(item('state','a',{state:'idle',stopReason:'error'})),true);
  assert.equal(visibleTranscriptItem(item('state','a',{state:'error',error:'failed'})),true);
  assert.equal(visibleTranscriptItem(item('native_event','a',{event:{type:'update',detail:{unknown:true}}})),true);
});
test('one process item still receives the completed-turn fold policy',()=>{
  for(const type of ['thought','tool']){
    const process=type==='tool'?item('tool','tool',{tool:{sessionId:'root',turnId:'turn',toolCallId:'call'}}):item('thought','thought',{text:'reasoning'});
    const entries=transcriptEntries([process,item('assistant','after',{text:'After',seq:9})],{turns:closed});
    const group=entries.find(entry=>entry.kind==='process');assert.equal(group.items.length,1);assert.equal(group.settled,true);
    assert.equal(processGroupOpen(group,transcriptPolicy({transcriptView:'standard'})),false);
    assert.equal(processGroupOpen(group,transcriptPolicy({transcriptView:'verbose'})),true);
    assert.equal(processGroupOpen(group,transcriptPolicy({transcriptView:'standard'}),true),true);
  }
});
test('a plan is a Turn-level entry that does not split the process run around it',()=>{
  const items=[item('user','u',{text:'Do it'}),item('tool','read',{tool:{sessionId:'root',turnId:'turn',toolCallId:'call'}}),
    item('plan','p',{planId:'p',planType:'items',entries:[{status:'in_progress',content:'Work'}]}),
    item('tool','run',{tool:{sessionId:'root',turnId:'turn',toolCallId:'call2'}}),item('assistant','after',{text:'After',seq:9})];
  const entries=transcriptEntries(items,{turns:closed});
  assert.deepEqual(entryShape(entries),['u','plans:[p]','process:[read,run]','after']);
});
test('a compaction joins the process run around it instead of standing as a row of its own',()=>{
  const items=[item('tool','read',{tool:{sessionId:'root',turnId:'turn',toolCallId:'call'}}),
    item('compaction','compact',{compactionId:'c',status:'completed'}),
    item('tool','run',{tool:{sessionId:'root',turnId:'turn',toolCallId:'call2'}}),item('assistant','after',{text:'After',seq:9})];
  const entries=transcriptEntries(items,{turns:closed});
  assert.deepEqual(entryShape(entries),['process:[read,compact,run]','after']);
});
test('accepted native presentation preferences cover all modes without old aliases',()=>{
  assert.equal(transcriptPolicy({transcriptView:'compact'}).showProcessSummary,false);
  assert.equal(transcriptPolicy({transcriptView:'compact'}).showSettledReasoning,false);
  assert.equal(transcriptPolicy({transcriptView:'standard'}).showProcessSummary,true);
  assert.equal(transcriptPolicy({transcriptView:'verbose'}).foldCompleted,false);
  assert.equal(transcriptPolicy({transcriptView:'unknown'}).mode,'detailed');
});
test('next-input collapse recognizes queued input execution by real start/end sequence',()=>{
  const laterScope=transcriptScope(item('user','queued',{turnId:'next'}));
  const items=[item('user','user',{text:'initial'}),item('user','queued',{turnId:'next',delivery:'accepted',text:'next'}),
    item('thought','thought',{text:'thinking'}),item('assistant','after',{text:'Answer'})];
  const policy=transcriptPolicy({transcriptView:'detailed',collapseTiming:'next-input'});
  const before=transcriptEntries(items,{turns:closed}).find(entry=>entry.kind==='process');
  assert.equal(processGroupOpen(before,policy),true);
  const after=transcriptEntries(items,{turns:{...closed,[laterScope]:{status:'running',startSeq:11}}}).find(entry=>entry.kind==='process');
  assert.equal(after.laterInput,true);assert.equal(processGroupOpen(after,policy),false);
});
test('interrupted process retains its interruption fact without forcing compact history open',()=>{
  const entries=transcriptEntries([item('thought','thought',{text:'thinking'})],{turns:{[scope]:{status:'cancelled',endSeq:3}}});
  assert.equal(entries[0].interrupted,true);assert.equal(processGroupOpen(entries[0],transcriptPolicy({transcriptView:'compact'})),false);
});
test('authoritative final-only preference folds intermediate replies and restores every row on expansion',()=>{
  const items=[item('assistant','before',{text:'First response',seq:2}),item('thought','thought',{text:'reasoning'}),
    item('assistant','progress',{text:'Still working',seq:4}),item('tool','tool',{tool:{sessionId:'root',turnId:'turn',seq:5}}),item('assistant','after',{text:'Final response',seq:9})];
  const entries=transcriptEntries(items,{turns:closed}),policy=transcriptPolicy({transcriptView:'standard',foldedReplies:'final'});
  const folds=new Set(entries.filter(entry=>entry.kind==='process'&&!processGroupOpen(entry,policy)).map(entry=>entry.scope));
  assert.equal(entries[0].hasFinalResponse,true);assert.equal(entries[0].finalResponse,false);assert.equal(entries.at(-1).finalResponse,true);
  assert.equal(responseHidden(entries[0],policy,folds),true);assert.equal(responseHidden(entries[2],policy,folds),true);assert.equal(responseHidden(entries.at(-1),policy,folds),false);
  assert.equal(responseHidden(entries[0],policy,new Set()),false);assert.equal(responseHidden(entries[2],policy,new Set()),false);
  const keepAll=transcriptPolicy({transcriptView:'standard',foldedReplies:'all'});
  assert.equal(responseHidden(entries[0],keepAll,folds),false);assert.equal(responseHidden(entries[2],keepAll,folds),false);
  assert.equal(entries.at(-1).responseText,'First response\n\nStill working\n\nFinal response');
  const uncertainTurns={[scope]:{...closed[scope],endSeq:null}},uncertain=transcriptEntries(items,{turns:uncertainTurns});
  assert.equal(uncertain[0].hasFinalResponse,false);assert.equal(responseHidden(uncertain[0],policy,folds),false);assert.equal(responseHidden(uncertain[2],policy,folds),false);
  const source=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  assert.match(source,/const hidden=responseHidden\(entry,policy,foldedScopes\)/);
  assert.match(source,/h\(SearchableHidden/);assert.match(source,/hidden:hidden&&!turnSummary/);
  assert.match(source,/setAttribute\('hidden','until-found'\)/);
  assert.match(source,/text:copy\.part/);assert.match(source,/copyTurn/);
});
test('root copying and order never absorb child replies or same-name tool calls',()=>{
  const items=[item('tool','parent',{tool:{toolCallId:'call',sessionId:'root',turnId:'turn'}}),
    item('assistant','root',{text:'Root'}),item('assistant','child',{sessionId:'child',rootSessionId:'root',parentToolCallId:'call',text:'Child'})];
  const tree=acpBuildChildMap(items),top=items.filter(value=>!tree.parents[acpItemId(value)]||acpRootReply(value));
  assert.equal(acpRootReply(items[2]),false);
  assert.deepEqual(top.map(value=>value.key),['parent','root']);
  const entries=transcriptEntries(top),group=entries[0],root=entries[1];
  assert.equal(root.responseText,'Root');assert.equal(tree.map[acpItemId(items[0])][0],items[2]);
  assert.deepEqual(responseEntry(items[1],{},items),root);
  assert.deepEqual(group.items,[top[0]]);assert.equal(root.item,top[1]);
});
test('root and nested projections share the full-transcript final identity across tool boundaries',()=>{
  const working=item('assistant','g:2',{text:'Working',seq:2,lastSeq:2});
  const tool=item('tool','g:3',{tool:{sessionId:'root',turnId:'turn',toolCallId:'call',seq:3,status:'completed'}});
  const actual=item('assistant','g:9',{text:'Actual final',seq:9,lastSeq:9,parentToolCallId:'call'});
  const items=[working,tool,actual],tree=acpBuildChildMap(items),top=items.filter(value=>!tree.parents[acpItemId(value)]||acpRootReply(value));
  assert.equal(tree.parents[acpItemId(actual)],acpItemId(tool));assert.deepEqual(top.map(value=>value.key),['g:2','g:3','g:9']);
  assert.equal((tree.map[acpItemId(tool)]||[]).filter(value=>!acpRootReply(value)).includes(actual),false);
  const finalResponses=completedResponseFinals(items,closed);assert.equal(finalResponses.get(scope).key,'g:9');
  const rootEntries=transcriptEntries(top,{turns:closed,finalResponses});
  const policy=transcriptPolicy({transcriptView:'standard',foldedReplies:'final'}),folds=new Set([scope]);
  assert.equal(rootEntries[0].hasFinalResponse,true);assert.equal(rootEntries[0].finalResponse,false);assert.equal(responseHidden(rootEntries[0],policy,folds),true);
  assert.equal(rootEntries.at(-1).item,actual);assert.equal(rootEntries.at(-1).finalResponse,true);assert.equal(responseHidden(rootEntries.at(-1),policy,folds),false);
});

test('process identity stays stable as real streaming content updates',()=>{
  const before=transcriptEntries([item('thought','g:1',{text:'a'})]);
  const after=transcriptEntries([item('thought','g:1',{text:'a b'}),item('tool','g:3',{tool:{toolCallId:'t',sessionId:'root',turnId:'turn'}})]);
  assert.equal(before[0].key,after[0].key);
});
test('visible replies retain canonical positions and split process runs without absorbing notices',()=>{
  const items=[item('user','input',{text:'Please work'}),item('assistant','intro',{text:'Checking',seq:2}),
    item('thought','thought',{text:'Reasoning'}),item('notice','notice',{text:'Notice'}),
    item('tool','tool',{tool:{sessionId:'root',turnId:'turn'}}),item('assistant','progress',{text:'Still checking',seq:4}),
    item('system','system',{text:'System'}),item('plan','plan',{entries:[{status:'pending',content:'Plan'}]}),item('error','error',{text:'Error'}),
    item('subagent','agent',{subagent:{sessionId:'root',turnId:'turn'}}),item('terminal_event','terminal'),
    item('user','next',{turnId:'next',text:'Next input'}),item('assistant','final',{text:'Done',seq:9})];
  const entries=transcriptEntries(items,{turns:closed});
  assert.deepEqual(entryShape(entries),['input','plans:[plan]','intro','process:[thought]','notice','process:[tool]','progress','system','error','process:[agent,terminal]','next','final']);
  assert.equal(entries[3].laterInput,true);
  assert.deepEqual(flattened(entries).filter(item=>item.type!=='plan'),items.filter(item=>visibleTranscriptItem(item)&&item.type!=='plan'));
  assert.equal(flattened(entries).filter(item=>item.type==='plan').length,1,'the plan appears once, moved to its Turn top');
  const reply=entries.find(entry=>entry.key==='progress');
  assert.equal(reply.responseTail,false);
  assert.equal(reply.responseText,'Checking\n\nStill checking\n\nDone');
});
test('steered input splits execution into canonical runs in both running and completed turns',()=>{
 const initial=item('user','input',{text:'Start'}),first=item('thought','first',{text:'Thinking'}),
   appended=item('user','appended',{text:'Also do this',delivery:'steered'}),later=item('tool','later',{tool:{sessionId:'root',turnId:'turn'}}),reply=item('assistant','reply',{text:'Done',seq:9});
 const source=[initial,first,appended,later,reply];
 for(const turns of [{[scope]:{status:'running'}},closed]){
   const entries=transcriptEntries(source,{turns});
   assert.deepEqual(entryShape(entries),['input','process:[first]','appended','process:[later]','reply']);
   assert.deepEqual(flattened(entries),source);
 }
 const next=item('user','next',{turnId:'next',text:'Next turn'});
 assert.deepEqual(entryShape(transcriptEntries([initial,first,next],{turns:closed})),['input','process:[first]','next']);
});
test('steering, completion and history prepends preserve canonical rows and retained run identity',()=>{
  const event=(seq,patch)=>({generation:'g',seq,sessionId:'root',turnId:'turn',...patch});
  const events=[
    event(1,{type:'turn_start',requestId:'initial'}),
    event(2,{type:'user_message',requestId:'initial',delivery:'accepted',text:'Start'}),
    event(3,{type:'thought',text:'Thinking'}),
    event(4,{type:'text',text:'Done'}),
    event(5,{type:'user_message',requestId:'steer',delivery:'steered',text:'Also do this'}),
    event(6,{type:'tool_call',toolCallId:'call',title:'Read'}),
    event(7,{type:'stop',stopReason:'end_turn',busy:false,pendingTurns:0}),
  ];
  let state=initialState();
  for(const value of events.slice(0,-1))state=reduceEvent(state,value);
  const running=transcriptEntries(state.items,{turns:state.turns});
  assert.deepEqual(entryShape(running),['g:2','process:[g:3]','g:4','g:5','process:[g:6]']);
  state=reduceEvent(state,events.at(-1));
  const entries=transcriptEntries(state.items,{turns:state.turns,previousEntries:running});
  assert.deepEqual(entryShape(entries),entryShape(running));
  assert.deepEqual(flattened(entries),state.items);
  const tail=transcriptEntries(state.items.filter(value=>['g:4','g:5','g:6'].includes(value.key)),{turns:state.turns});
  const thought=state.items.find(value=>value.key==='g:3'),notice=item('system','notice',{text:'Notice'});
  const base=state.items.filter(value=>['g:4','g:5','g:6'].includes(value.key)),noticed=[base[0],base[1],notice,base[2]];
  for(const page of [base,[thought,...base],noticed,[thought,...noticed]]){
    const paged=transcriptEntries(page,{turns:state.turns});
    assert.deepEqual(flattened(paged),page);
    assert.deepEqual(entryShape(paged),page.map(value=>['g:3','g:6'].includes(value.key)?`process:[${value.key}]`:value.key));
  }
  const expanded=transcriptEntries([thought,...base],{turns:state.turns,previousEntries:tail});
  assert.equal(expanded.at(-1).key,tail.at(-1).key);
});
test('steered completion keeps cross-scope notice order when an earlier process is prepended',()=>{
  const event=(seq,patch)=>({generation:'g',seq,sessionId:'root',turnId:'turn',...patch});
  let state=initialState();
  for(const value of [
    event(1,{type:'turn_start',requestId:'initial'}),event(2,{type:'user_message',requestId:'initial',delivery:'accepted',text:'Start'}),
    event(3,{type:'thought',text:'Thinking'}),event(4,{type:'text',text:'Done'}),
    event(5,{type:'user_message',requestId:'steer',delivery:'steered',text:'Also do this'}),
    event(6,{type:'notice',sessionId:'child',turnId:'child',text:'Other Agent'}),
    event(7,{type:'tool_call',toolCallId:'call',title:'Read'}),event(8,{type:'stop',stopReason:'end_turn',busy:false,pendingTurns:0}),
  ])state=reduceEvent(state,value);
  const byKey=new Map(state.items.map(value=>[value.key,value]));
  const tail=['g:4','g:5','g:6','g:7'].map(key=>byKey.get(key));
  for(const page of [tail,[byKey.get('g:3'),...tail],[byKey.get('g:2'),byKey.get('g:3'),...tail]]){
    const entries=transcriptEntries(page,{turns:state.turns});
    assert.deepEqual(flattened(entries),page);
    assert.deepEqual(entryShape(entries),page.map(value=>['g:3','g:7'].includes(value.key)?`process:[${value.key}]`:value.key));
  }
});
test('ordinary turn pagination keeps the same reply, process and notice order without a loaded input',()=>{
  const event=(seq,patch)=>({generation:'g',seq,sessionId:'root',turnId:'turn',...patch});
  let state=initialState();
  for(const value of [
    event(1,{type:'turn_start',requestId:'initial'}),event(2,{type:'user_message',requestId:'initial',delivery:'accepted',text:'Start'}),
    event(3,{type:'text',text:'Done'}),event(4,{type:'tool_call',toolCallId:'call',title:'Read'}),
    event(5,{type:'stop',stopReason:'end_turn',busy:false,pendingTurns:0}),
  ])state=reduceEvent(state,value);
  const input=state.items.find(value=>value.key==='g:2'),reply=state.items.find(value=>value.key==='g:3'),tool=state.items.find(value=>value.key==='g:4');
  const notice=item('system','notice',{text:'Notice'});
  for(const [page,expected] of [
    [[reply,tool],['g:3','process:[g:4]']],[[input,reply,tool],['g:2','g:3','process:[g:4]']],
    [[reply,notice,tool],['g:3','notice','process:[g:4]']],[[input,reply,notice,tool],['g:2','g:3','notice','process:[g:4]']],
    [[notice,tool],['notice','process:[g:4]']],[[input,notice,tool],['g:2','notice','process:[g:4]']],
  ]){
    const entries=transcriptEntries(page,{turns:state.turns});assert.deepEqual(entryShape(entries),expected);
    assert.deepEqual(flattened(entries),page);
  }
});
test('ordinary pagination never moves a process across another scope notice',()=>{
  const event=(seq,patch)=>({generation:'g',seq,sessionId:'root',turnId:'turn',...patch});
  let state=initialState();
  for(const value of [
    event(1,{type:'turn_start',requestId:'initial'}),event(2,{type:'user_message',requestId:'initial',delivery:'accepted',text:'Start'}),
    event(3,{type:'notice',sessionId:'child',turnId:'child',text:'Other Agent'}),event(4,{type:'tool_call',toolCallId:'call',title:'Read'}),
    event(5,{type:'stop',stopReason:'end_turn',busy:false,pendingTurns:0}),
  ])state=reduceEvent(state,value);
  const input=state.items.find(value=>value.key==='g:2'),notice=state.items.find(value=>value.key==='g:3'),tool=state.items.find(value=>value.key==='g:4');
  for(const page of [[notice,tool],[input,notice,tool]]){
    const entries=transcriptEntries(page,{turns:state.turns});
    assert.deepEqual(entryShape(entries),[...(page.includes(input)?['g:2']:[]),'g:3','process:[g:4]']);
    const visible=entries.flatMap(entry=>entry.items||[entry.item]);assert.equal(new Set(visible).size,page.length);assert.equal(visible.length,page.length);
  }
});
test('queued and cancelled inputs stay excluded while accepted user input remains standalone',()=>{
  const accepted=item('user','accepted',{delivery:'accepted',text:'Accepted'}),reply=item('assistant','reply',{text:'Working'});
  const items=[item('user','queued',{delivery:'queued',text:'Queued'}),item('user','cancelled',{delivery:'cancelled',text:'Cancelled'}),
    item('system','cancelled-notice',{submitted:false,stopReason:'cancelled'}),accepted,reply];
  const entries=transcriptEntries(items);
  assert.deepEqual(entries.map(entry=>entry.kind),['item','item']);
  assert.equal(entries[0].item,accepted);assert.equal(entries[1].item,reply);
});
test('assistant-only turns keep one standalone reply throughout their lifecycle',()=>{
  const reply=item('assistant','reply',{text:'Answer',seq:9});
  for(const turns of [{[scope]:{status:'running'}},closed]){
    const entries=transcriptEntries([reply],{turns});
    assert.equal(entries.length,1);assert.equal(entries[0].kind,'item');assert.equal(entries[0].item,reply);
    assert.equal(entries[0].responseTail,true);
  }
});
test('response-only running and completed pages keep input, notice and reply in canonical order',()=>{
  const event=(seq,patch)=>({generation:'g',seq,sessionId:'root',turnId:'turn',...patch});
  let state=initialState();
  for(const value of [
    event(1,{type:'turn_start',requestId:'initial'}),event(2,{type:'user_message',requestId:'initial',delivery:'accepted',text:'Start'}),
    event(3,{type:'notice',text:'Notice'}),event(4,{type:'text',text:'Done'}),
  ])state=reduceEvent(state,value);
  const byKey=new Map(state.items.map(value=>[value.key,value])),input=byKey.get('g:2'),notice=byKey.get('g:3'),reply=byKey.get('g:4');
  const runningPages=[];
  for(const page of [[notice,reply],[input,notice,reply]]){
    const running=transcriptEntries(page,{turns:state.turns});runningPages.push(running);
    assert.deepEqual(entryShape(running),page.map(value=>value.key));
    assert.deepEqual(flattened(running),page);
  }
  state=reduceEvent(state,event(5,{type:'stop',stopReason:'end_turn',busy:false,pendingTurns:0}));
  for(const [index,page] of [[0,[notice,reply]],[1,[input,notice,reply]]]){
    const completed=transcriptEntries(page,{turns:state.turns,previousEntries:runningPages[index]});
    assert.deepEqual(entryShape(completed),entryShape(runningPages[index]));
    assert.deepEqual(flattened(completed),page);
  }
});
test('thought, notice and reply never invert when an earlier thought is prepended',()=>{
  const thought=item('thought','g:3',{text:'Think',seq:3}),notice=item('notice','g:4',{text:'Notice',seq:4}),reply=item('assistant','g:5',{text:'Done',seq:5});
  const tail=transcriptEntries([notice,reply],{turns:closed});
  const full=transcriptEntries([thought,notice,reply],{turns:closed,previousEntries:tail});
  assert.deepEqual(entryShape(tail),['g:4','g:5']);
  assert.deepEqual(entryShape(full),['process:[g:3]','g:4','g:5']);
  assert.deepEqual(flattened(full).slice(1),flattened(tail));
});
test('an input between two process records creates two runs and never moves earlier work',()=>{
  const first=item('thought','p1',{text:'First'}),input=item('user','u',{text:'Steer',delivery:'steered'}),second=item('tool','p2',{tool:{sessionId:'root',turnId:'turn'}});
  const entries=transcriptEntries([first,input,second],{turns:closed});
  assert.deepEqual(entryShape(entries),['process:[p1]','u','process:[p2]']);
});
test('run identity survives contiguous extension but a newly loaded boundary cannot reuse one key twice',()=>{
  const first=item('thought','p1',{text:'First'}),input=item('user','u',{text:'Steer'}),second=item('thought','p2',{text:'Second'}),third=item('thought','p3',{text:'Third'});
  const old=transcriptEntries([first,second],{turns:closed});
  const split=transcriptEntries([first,input,second],{turns:closed,previousEntries:old});
  const processes=split.filter(entry=>entry.kind==='process');
  assert.equal(processes.length,2);assert.equal(new Set(processes.map(entry=>entry.key)).size,2);
  assert.ok(processes.every(entry=>entry.key!==old[0].key));
  const extended=transcriptEntries([first,second,third],{turns:closed,previousEntries:old});
  assert.deepEqual(extended[0].items.map(value=>value.key),['p1','p2','p3']);
  assert.equal(extended[0].key,old[0].key);
  const prepended=transcriptEntries([third,first,second],{turns:closed,previousEntries:old});
  assert.equal(prepended[0].key,old[0].key);
});
test('failed, cancelled, disconnected and incomplete turns preserve prose positions without inventing a final',()=>{
  const items=[item('assistant','before',{text:'Before',seq:2}),item('thought','thought',{text:'Reasoning'}),item('assistant','after',{text:'Partial',seq:3})];
  for(const status of ['running','failed','cancelled','interrupted','disconnected',undefined]){
    const turns={[scope]:{status,endSeq:4}},entries=transcriptEntries(items,{turns});
    assert.deepEqual(entryShape(entries),['before','process:[thought]','after']);
    assert.deepEqual(flattened(entries),items);
    assert.equal(entries[2].responseTail,true);
    assert.equal(entries[2].turn,turns[scope]);
  }
});
test('scope identity separates sessions, turns and unscoped records and survives earlier history prepends',()=>{
  const original=item('assistant','late',{text:'Later',seq:4}),earlier=item('thought','early',{text:'Earlier',seq:2});
  const before=transcriptEntries([original]),after=transcriptEntries([earlier,original]);
  assert.deepEqual(entryShape(before),['late']);assert.deepEqual(entryShape(after),['process:[early]','late']);
  const inputs=[original,item('thought','other-session',{sessionId:'child',text:'Child'}),item('thought','other-turn',{turnId:'next',text:'Next'}),
    item('assistant','unknown-one',{turnId:undefined,text:'Unknown'}),item('thought','unknown-two',{turnId:undefined,text:'Unknown'}),
    {type:'assistant',text:'No identity'}, {type:'assistant',text:'Also no identity'}];
  const entries=transcriptEntries(inputs);
  assert.equal(entries.length,inputs.length);assert.equal(new Set(entries.map(entry=>entry.key)).size,inputs.length);
  assert.deepEqual(flattened(entries),inputs);
});
test('loaded assistant rows never absorb a nested sibling reply',()=>{
  const first=item('assistant','first',{text:'Progress',seq:2}),last=item('assistant','last',{text:'Nested final',seq:9,parentToolCallId:'call'});
  assert.equal(transcriptEntries([first],{turns:closed})[0].item,first);
  assert.equal(transcriptEntries([last],{turns:closed})[0].item,last);
});
test('actual turn lifecycle captures seq and supplied timestamps, scoped child stops preserve root busy',()=>{
  let state=initialState();
  state=reduceEvent(state,{type:'turn_start',generation:'g',seq:1,sessionId:'root',turnId:'t',ts:100});
  state=reduceEvent(state,{type:'stop',generation:'g',seq:2,sessionId:'child',rootSessionId:'root',turnId:'child-t',stopReason:'cancelled',busy:false});
  assert.equal(state.running,true);assert.equal(state.items[0].sessionId,'child');assert.equal(state.items[0].turnId,'child-t');
  const child=state.turns[JSON.stringify(['child','child-t'])];assert.equal(child.endedAt,null);assert.equal(child.status,'cancelled');
  state=reduceEvent(state,{type:'stop',generation:'g',seq:3,sessionId:'root',turnId:'t',ts:150,stopReason:'end_turn',busy:false});
  const root=state.turns[JSON.stringify(['root','t'])];assert.equal(root.startedAt,100);assert.equal(root.endedAt,150);assert.equal(root.startSeq,1);assert.equal(root.endSeq,3);
});
test('tail following and prepend restore are driven by the viewport and stable anchor, not new tail height',()=>{
  assert.equal(followsTranscriptTail({scrollHeight:1000,scrollTop:200,clientHeight:400}),false);
  assert.equal(followsTranscriptTail({scrollHeight:1000,scrollTop:590,clientHeight:400}),true);
  assert.equal(anchoredScrollTop({currentTop:200,previousOffset:-10,nextOffset:190}),400);
  const before={startedAtGeneration:4,currentGeneration:4,sameViewport:true,live:true};assert.equal(mayRestoreTranscriptAnchor(before),true);
  for(const patch of [{currentGeneration:5},{sameViewport:false},{live:false}])assert.equal(mayRestoreTranscriptAnchor({...before,...patch}),false);
  const source=readFileSync(new URL('../src/client/transcript-scroll.js',import.meta.url),'utf8');
  assert.match(source,/if\(pendingPrepend.current\)return pendingPrepend.current/);assert.match(source,/data-transcript-anchor/);
  assert.doesNotMatch(source,/scrollIntoView|nextHeight|previousHeight|document\.querySelector/);
});
test('the stream inherits native fonts and column width, with one scrollport and public reasoning reuse',async()=>{
  const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');
  const uiCss=readFileSync(new URL('../src/client/native-text-controls.css',import.meta.url),'utf8');
  const toolCss=readFileSync(new URL('../src/client/tool-stream.css',import.meta.url),'utf8');
  const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
  const index=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8');
  assert.doesNotMatch(css,/46vh|42vh|\.ra-acp-msg\s*\{|\.ra-acp-tool\s*\{|860px/);
  assert.match(css,/var\(--dsh-chat-content-width, 748px\)/);assert.match(uiCss,/var\(--dsh-content-font-size, 14px\)/);
  assert.match(toolCss,/var\(--dsh-content-font-size-secondary,\s*13px\)/);
  assert.match(index,/chatPreferences:ctx.configForms.get\('ui-chat'\)/);
  assert.match(chat,/!hasVisibleContent&&!state.running&&!waiting&&state.connected/);
  assert.equal((chat.match(/ref:scroll.viewportRef/g)||[]).length,1);
  for(const sheet of [css,uiCss,toolCss])assert.equal((await transform(sheet,{loader:'css'})).warnings.length,0);
});
