import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, applySnapshot, reduceEvent, replay, personTurnRunning } from '../src/client/events.js';
import { acpQuestionField, acpQuestionAnswersValid } from '../src/client/presentation.js';
import { sessionStats, usageRollup, usageReading, formatCacheHit } from '../src/client/usage-model.js';
import { t } from './helpers/usage-locale.mjs';
const event = (seq, patch) => ({ generation: 'g1', seq, sessionId: 'root', ...patch });

function scalarReplay(events,snapshot,previous=initialState()) {
  let state={...initialState(),binding:previous.binding,capabilities:previous.capabilities,config:previous.config,
    queuedMessages:previous.queuedMessages||[],queueCursor:previous.queueCursor||{generation:'',seq:0},loading:false};
  for(const value of events.slice().sort((a,b)=>a.seq-b.seq))state=reduceEvent(state,value);
  return applySnapshot(state,snapshot||previous.binding||{});
}


test('a model-emitted think block is drawn as a thought, not raw assistant text', () => {
  const chunks = ['<think', '>继续保持', '这个搜索结果', '说明。我们', '大约', ' ', '30', ' 个来源。</', 'think', '>'];
  let state = initialState();
  for (const [index, text] of chunks.entries()) {
    state = reduceEvent(state, event(index + 1, { type: 'text', text, messageId: 'msg-think', turnId: 't1' }));
  }
  assert.equal(state.items.length, 1, 'the streamed chunks form one item');
  assert.equal(state.items[0].type, 'thought', 'a message that is only think blocks is a thought');
  assert.equal(state.items[0].text, '继续保持这个搜索结果说明。我们大约 30 个来源。', 'the raw tags are removed');
  assert.equal(state.items[0].streaming, false, 'and the complete block is settled');
  // Replay coalesces the same chunks into one text event and must make the same item.
  const replayed = replay(chunks.map((text, index) => event(index + 1, { type: 'text', text, messageId: 'msg-think', turnId: 't1' })), {});
  assert.equal(replayed.items[0].type, 'thought');
  assert.equal(replayed.items[0].text, '继续保持这个搜索结果说明。我们大约 30 个来源。');
  // Normal prose and code examples that mention the tags are left alone.
  state = reduceEvent(state, event(11, { type: 'text', text: 'plain answer', messageId: 'msg-plain', turnId: 't1' }));
  assert.equal(state.items.at(-1).type, 'assistant');
  state = reduceEvent(state, event(12, { type: 'text', text: '\u0060\u0060\u0060html\n<think>x</think>\n\u0060\u0060\u0060', messageId: 'msg-code', turnId: 't1' }));
  assert.equal(state.items.at(-1).type, 'assistant');
  assert.match(state.items.at(-1).text, /<think>x<\/think>/);
  // Several blocks and tag case do not matter; empty blocks are dropped.
  state = reduceEvent(state, event(13, { type: 'text', text: ' \n<THINK>one</THINK>\n<think>two</think>\n<think> </think> ', messageId: 'msg-multi', turnId: 't1' }));
  assert.equal(state.items.at(-1).type, 'thought');
  assert.equal(state.items.at(-1).text, 'one\n\ntwo');
});

test('run-coalesced replay is deeply equivalent across text resets and authoritative boundaries',()=>{
  const values=[
    event(1,{type:'thought',text:'base',turnId:'one'}),
    event(2,{type:'thought',text:'ignored',turnId:'one'}),
    event(3,{type:'thought',text:'reset',append:false,turnId:'one'}),
    event(4,{type:'thought',text:' + tail',turnId:'one'}),
    event(5,{type:'text',text:'reply',turnId:'one'}),
    event(6,{type:'text',text:'!',turnId:'one'}),
    event(7,{type:'thought',text:'other turn',turnId:'two'}),
    event(8,{type:'thought',text:'other message',turnId:'one',messageId:'different'}),
    event(8,{type:'thought',text:'duplicate seq must be skipped',turnId:'one',messageId:'different'}),
    event(9,{type:'thought',text:'next generation',generation:'g2',turnId:'one'}),
    event(10,{type:'thought',text:' continues',generation:'g2',turnId:'one'}),
  ];
  const previous={...initialState(),binding:{id:'binding'},capabilities:{prompt:true},config:{mode:'default'},queuedMessages:[{requestId:'q'}],queueCursor:{generation:'g1',seq:0}};
  const snapshot={id:'binding',busy:false,queuedMessages:[],cursor:{generation:'g2',seq:10}};
  assert.deepEqual(replay(values,snapshot,previous),scalarReplay(values,snapshot,previous));
  const projected=replay(values,snapshot,previous),beforeReplacement=replay(values.slice(0,8),{id:'binding'},previous);
  assert.equal(beforeReplacement.items[0].key,'g1:1');assert.equal(beforeReplacement.items[0].lastSeq,4);assert.equal(beforeReplacement.items[0].text,'reset + tail');
  assert.equal(beforeReplacement.items[1].text,'reply!');assert.equal(projected.cursor.seq,10);assert.equal(projected.cursor.generation,'g2');
});

test('replay tool indexes invalidate on queued movement, generation and replay reset',()=>{
  const values=[
    event(1,{type:'tool_call',toolCallId:'a',title:'A'}),
    event(2,{type:'user_message',requestId:'q',text:'queued',delivery:'queued'}),
    event(3,{type:'tool_call',toolCallId:'b',title:'B'}),
    event(4,{type:'turn_start',requestId:'q',turnId:'turn'}),
    event(5,{type:'tool_call_update',toolCallId:'b',status:'completed'}),
    event(6,{type:'thought',text:'new generation',generation:'g2'}),
    event(7,{type:'tool_call',toolCallId:'b',title:'B2',generation:'g2'}),
    event(8,{type:'replay',reset:true,generation:'g3'}),
    event(9,{type:'tool_call_update',toolCallId:'b',title:'B3',generation:'g3'}),
  ];
  assert.deepEqual(replay(values,{},initialState()),scalarReplay(values,{},initialState()));
  const final=replay(values,{},initialState());assert.equal(final.items.length,1);assert.equal(final.items[0].tool.title,'B3');
});

test('root, child, message and turn identities cannot concatenate', () => {
  let state = initialState();
  for (const value of [event(1,{type:'text',text:'a',turnId:'one'}),event(2,{type:'text',text:'b',turnId:'one'}),event(3,{type:'text',text:'child',sessionId:'child',rootSessionId:'root',turnId:'one'}),event(4,{type:'text',text:'next',turnId:'two'})]) state=reduceEvent(state,value);
  assert.deepEqual(state.items.map(item=>item.text),['ab','child','next']);
  state=reduceEvent(state,event(5,{type:'text',text:'complete',turnId:'two',append:false}));
  assert.equal(state.items.at(-1).text,'complete');
});
test('duplicate delivery and generation replacement have one authoritative cursor', () => {
  const first=reduceEvent(initialState(),event(1,{type:'text',text:'one'}));
  assert.equal(reduceEvent(first,event(1,{type:'text',text:'duplicate'})),first);
  const replaced=reduceEvent(first,{...event(1,{type:'text',text:'new'}),generation:'g2'});
  assert.deepEqual(replaced.items.map(item=>item.text),['new']);assert.equal(replaced.cursor.generation,'g2');
});
test('partial tool updates preserve parent relationships and isolate child tool ids', () => {
  let state=reduceEvent(initialState(),event(1,{type:'tool_call',toolCallId:'call',parentToolCallId:'parent',title:'Read'}));
  state=reduceEvent(state,event(2,{type:'tool_call_update',toolCallId:'call',status:'completed'}));
  assert.equal(state.items[0].tool.parentToolCallId,'parent');assert.equal(state.items[0].tool.title,'Read');
  state=reduceEvent(state,event(3,{type:'tool_call',toolCallId:'call',sessionId:'child',title:'Other'}));assert.equal(state.items.length,2);
});
test('queued user messages update in place on actual turn start', () => {
  let state=reduceEvent(initialState(),event(1,{type:'user_message',requestId:'r',text:'work',delivery:'queued'}));
  state=reduceEvent(state,event(2,{type:'turn_start',requestId:'r',turnId:'t'}));
  assert.equal(state.items.length,1);assert.equal(state.items[0].delivery,'accepted');
  state=reduceEvent(state,event(3,{type:'user_message',requestId:'r',text:'work',delivery:'accepted'}));assert.equal(state.items.length,1);
});
test('an accepted queued message follows the previous turn completion, not precedes it', () => {
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'turn_start',requestId:'one',turnId:'t1'}));
  state=reduceEvent(state,event(2,{type:'user_message',requestId:'one',text:'first',delivery:'accepted'}));
  state=reduceEvent(state,event(3,{type:'text',text:'done one',turnId:'t1'}));
  // User queues a second message while turn one is still running.
  state=reduceEvent(state,event(4,{type:'user_message',requestId:'two',text:'second',delivery:'queued',turnId:'t2'}));
  state=reduceEvent(state,event(5,{type:'stop',stopReason:'end_turn',turnId:'t1',busy:true,pendingTurns:1}));
  // Turn two begins; the queued bubble must move after turn one's completion.
  state=reduceEvent(state,event(6,{type:'turn_start',requestId:'two',turnId:'t2'}));
  assert.deepEqual(state.items.map(item=>item.text),['first','done one','second']);
  assert.equal(state.items.at(-1).delivery,'accepted');
});
test('turn start never reorders or reclassifies a steered message', () => {
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'text',text:'working',turnId:'t1'}));
  state=reduceEvent(state,event(2,{type:'user_message',requestId:'steer',text:'steered',delivery:'steered',turnId:'t1'}));
  const before=state.items;
  state=reduceEvent(state,event(3,{type:'turn_start',requestId:'steer',turnId:'t1'}));
  assert.deepEqual(state.items,before);
  assert.equal(state.items.at(-1).delivery,'steered');
});
test('a child state or a completed queued turn cannot idle the root incorrectly', () => {
  let state={...initialState(),running:true};
  state=reduceEvent(state,event(1,{type:'state',state:'idle',sessionId:'child',rootSessionId:'root'}));assert.equal(state.running,true);
  state=reduceEvent(state,event(2,{type:'stop',stopReason:'end_turn',busy:true,pendingTurns:1}));assert.equal(state.running,true);
  state=reduceEvent(state,event(3,{type:'stop',stopReason:'end_turn',busy:false,pendingTurns:0}));assert.equal(state.running,false);
});
test('an unknown state stops claiming the root is running while unknown future states keep the last report', () => {
  let state={...initialState(),running:true};
  state=reduceEvent(state,event(1,{type:'state',state:'unknown'}));
  assert.equal(state.running,false);
  assert.equal(state.items.at(-1).state,'unknown');
  state=reduceEvent(state,event(2,{type:'state',state:'requires_action'}));
  assert.equal(state.running,true);
  state=reduceEvent(state,event(3,{type:'state',state:'future'}));
  assert.equal(state.running,true);
});
test('approval and form snapshots override stale historical requests', () => {
  const state=replay([event(1,{type:'permission',requestId:'p'}),event(2,{type:'elicitation',requestId:'e'})],{id:'a',busy:true,pendingPermissions:[],pendingElicitations:[]});
  assert.equal(state.running,true);assert.deepEqual(state.permissions,[]);assert.deepEqual(state.elicitations,[]);
});
test('two tasks do not collide through the same decorated root sessionId, and each keeps the moment it was first seen', () => {
  let state=reduceEvent(initialState(),event(1,{type:'subagent',taskId:'a',title:'A',ts:1000}));
  state=reduceEvent(state,event(2,{type:'subagent',taskId:'b',title:'B',ts:1500}));
  state=reduceEvent(state,event(3,{type:'subagent_update',taskId:'a',status:'completed',ts:2000}));
  assert.equal(state.items.length,2);assert.equal(state.items[0].subagent.title,'A');assert.equal(state.items[0].subagent.status,'completed');
  assert.equal(state.items[0].startedAt,1000,'the first report kept as the start');assert.equal(state.items[0].subagent.ts,2000);
  assert.equal(state.items[1].startedAt,1500);
  // A report carrying no time leaves a known start as it was, and one never timed keeps no invented start.
  state=reduceEvent(state,event(4,{type:'subagent_update',taskId:'a',status:'failed'}));
  assert.equal(state.items[0].startedAt,1000);
  state=reduceEvent(state,event(5,{type:'subagent',taskId:'c',title:'C'}));
  assert.equal(state.items[2].startedAt,null);
});
test('a child Session\'s state report updates its sub-agent, while root and unknown child states leave it alone', () => {
  let state=reduceEvent(initialState(),event(1,{type:'subagent_update',sessionId:'root:subagent:c1',rootSessionId:'root',title:'Worker',state:{state:'running'},ts:1000}));
  state=reduceEvent(state,event(2,{type:'state',sessionId:'root:subagent:c1',rootSessionId:'root',state:'idle',background:[],stopReason:'end_turn',ts:2000}));
  let sub=state.items.find(item=>item.type==='subagent');
  assert.equal(sub.subagent.state.state,'idle');assert.deepEqual(sub.subagent.state.background,[]);assert.equal(sub.subagent.state.stopReason,'end_turn');
  assert.equal(sub.subagent.ts,2000,'the child\'s last report time rides with the sub-agent');
  assert.ok(state.items.some(item=>item.type==='state'&&item.sessionId==='root:subagent:c1'),'the child state item is still projected as before');
  state=reduceEvent(state,event(3,{type:'state',sessionId:'root:subagent:c1',rootSessionId:'root',state:'running',background:[{type:'terminal',terminalId:'t1'}],error:{message:'boom'},ts:3000}));
  sub=state.items.find(item=>item.type==='subagent');
  assert.deepEqual(sub.subagent.state,{state:'running',background:[{type:'terminal',terminalId:'t1'}],error:{message:'boom'}});
  state=reduceEvent(state,event(4,{type:'state',sessionId:'root',rootSessionId:'root',state:'idle',ts:4000}));
  assert.equal(state.items.find(item=>item.type==='subagent').subagent.state.state,'running','a root state is not a sub-agent state');
  state=reduceEvent(state,event(5,{type:'state',sessionId:'root:subagent:other',rootSessionId:'root',state:'idle',ts:5000}));
  assert.equal(state.items.find(item=>item.type==='subagent').subagent.state.state,'running','a state of another child is not this child\'s');
});
test('terminal chunks retain command and exit metadata', () => {
  let state=reduceEvent(initialState(),event(1,{type:'terminal',terminalId:'t',command:'echo',output:'a',exitStatus:0}));
  state=reduceEvent(state,event(2,{type:'terminal',terminalId:'t',chunk:true,output:'b'}));
  assert.equal(state.items[0].output,'ab');assert.equal(state.items[0].command,'echo');assert.equal(state.items[0].exitStatus,0);
});
test('a terminal stream that belongs to a tool call is folded into its single tool row', () => {
  let state=reduceEvent(initialState(),event(1,{type:'terminal',terminalId:'call_1',command:'npm test',cwd:'/repo',output:'first',exitStatus:null}));
  state=reduceEvent(state,event(2,{type:'tool_call',toolCallId:'call_1',title:'Run tests',name:'exec_command',kind:'execute',status:'in_progress',
    content:[{type:'terminal',terminalId:'call_1'}],terminals:[{type:'terminal',terminalId:'call_1'}]}));
  assert.deepEqual(state.items.map(item=>item.type),['tool'],'the terminal that arrived first is not a second row');
  state=reduceEvent(state,event(3,{type:'terminal',terminalId:'call_1',chunk:true,output:' + more'}));
  assert.equal(state.items[0].tool.terminals[0].output,'first + more');
  state=reduceEvent(state,event(4,{type:'terminal',terminalId:'call_1',output:'final output',exitStatus:{exitCode:2,signal:null}}));
  // A later update that re-sends only the terminal reference must not erase the folded evidence.
  state=reduceEvent(state,event(5,{type:'tool_call_update',toolCallId:'call_1',status:'completed',
    content:[{type:'terminal',terminalId:'call_1'}],terminals:[{type:'terminal',terminalId:'call_1'}]}));
  const tool=state.items[0].tool, terminal=tool.terminals[0];
  assert.equal(state.items.length,1);
  assert.equal(terminal.terminalId,'call_1');assert.equal(terminal.command,'npm test');assert.equal(terminal.cwd,'/repo');
  assert.equal(terminal.output,'final output');assert.deepEqual(terminal.exitStatus,{exitCode:2,signal:null});
});
test('a tool that references a separately named terminal receives its later chunks without another row', () => {
  let state=reduceEvent(initialState(),event(1,{type:'tool_call',toolCallId:'call_2',title:'List files',kind:'execute',status:'in_progress',
    content:[{type:'terminal',terminalId:'term_2'}],terminals:[{type:'terminal',terminalId:'term_2'}]}));
  state=reduceEvent(state,event(2,{type:'terminal',terminalId:'term_2',command:'ls',cwd:'/repo',output:'a',exitStatus:null}));
  state=reduceEvent(state,event(3,{type:'terminal',terminalId:'term_2',chunk:true,output:'b'}));
  assert.deepEqual(state.items.map(item=>item.type),['tool']);
  assert.deepEqual([state.items[0].tool.terminals[0].command,state.items[0].tool.terminals[0].output],['ls','ab']);
  // A terminal update that reported no output text leaves an explicit empty output.
  let silent=reduceEvent(initialState(),event(1,{type:'tool_call',toolCallId:'call_4',kind:'execute',status:'in_progress',
    content:[{type:'terminal',terminalId:'term_4'}],terminals:[{type:'terminal',terminalId:'term_4'}]}));
  silent=reduceEvent(silent,event(2,{type:'terminal',terminalId:'term_4',command:'true',cwd:'/repo'}));
  assert.equal(silent.items[0].tool.terminals[0].output,'');
});
test('a terminal in another Session or with no owning tool stays a standalone item', () => {
  let state=reduceEvent(initialState(),event(1,{type:'tool_call',toolCallId:'call_3',kind:'execute',status:'in_progress'}));
  state=reduceEvent(state,event(2,{type:'terminal',terminalId:'call_3',sessionId:'other',command:'echo',output:'x'}));
  state=reduceEvent(state,event(3,{type:'terminal',terminalId:'loose',command:'echo',output:'y'}));
  assert.deepEqual(state.items.map(item=>item.type),['tool','terminal_event','terminal_event']);
  assert.equal(state.items[1].sessionId,'other');
});
test('history replay folds terminal rows and keeps later tool updates addressed', () => {
  const state=replay([
    event(1,{type:'terminal',terminalId:'a',command:'echo',output:'x'}),
    event(2,{type:'tool_call',toolCallId:'a',kind:'execute',status:'in_progress',content:[{type:'terminal',terminalId:'a'}]}),
    event(3,{type:'tool_call',toolCallId:'b',kind:'read',status:'in_progress'}),
    event(4,{type:'tool_call_update',toolCallId:'b',status:'completed',title:'Read file'}),
  ],{});
  assert.deepEqual(state.items.map(item=>item.type),['tool','tool']);
  assert.equal(state.items[0].tool.terminals[0].output,'x');
  assert.equal(state.items[1].tool.title,'Read file');
});
test('internal steering, title and lifecycle notices never become transcript rows', () => {
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'steering_result',outcome:'injected'}));
  state=reduceEvent(state,event(2,{type:'title',title:'A title'}));
  state=reduceEvent(state,event(3,{type:'lifecycle',status:'detached'}));
  assert.deepEqual(state.items,[]);
});
test('titled native choice forms support omitted type and multi-select anyOf', () => {
  assert.equal(acpQuestionField({oneOf:[{const:'a',title:'A'}]}).type,'string');
  assert.deepEqual(acpQuestionField({type:'array',items:{anyOf:[{const:'a'},{const:'b'}]}}).items.enum,['a','b']);
});
test('forms validate explicit false, numeric bounds and array limits', () => {
  assert.equal(acpQuestionAnswersValid({properties:{ok:{type:'boolean'}},required:['ok']},{ok:false}),true);
  const schema={properties:{n:{type:'integer',minimum:1,maximum:3}},required:['n']};
  for(const values of [{},{n:0},{n:1.2},{n:Infinity}])assert.equal(acpQuestionAnswersValid(schema,values),false);
  assert.equal(acpQuestionAnswersValid(schema,{n:2}),true);
  const choices={properties:{list:{type:'array',minItems:1,maxItems:2,uniqueItems:true,items:{enum:['a','b']}}}};
  for(const list of [[],['x'],['a','a']])assert.equal(acpQuestionAnswersValid(choices,{list}),false);
});

test('inherited requests retain display identity without becoming live queued work',()=>{
 const inherited=(seq,patch)=>event(seq,{inherited:true,sessionId:'fork:inherited:root',...patch});
 let state=initialState();
 for(const value of [inherited(1,{type:'user_message',displayRequestId:'a',delivery:'queued',text:'executed'}),inherited(2,{type:'user_message',displayRequestId:'b',delivery:'queued',text:'cancelled'}),inherited(3,{type:'turn_start',displayRequestId:'a'}),inherited(4,{type:'stop',displayRequestId:'b',submitted:false,stopReason:'cancelled',busy:false})])state=reduceEvent(state,value);
 assert.equal(state.items.find(item=>item.text==='executed').delivery,'accepted');
 assert.equal(state.items.find(item=>item.text==='cancelled'&&item.type==='user').delivery,'cancelled');
 assert.equal(state.running,false);
});
test('inherited terminal turns remain display-only and cannot control a live child submission',()=>{
 const inherited=(seq,patch)=>event(seq,{inherited:true,sessionId:'fork:inherited:root',turnId:'old-turn',...patch});
 let state=reduceEvent(initialState(),inherited(1,{type:'turn_start',displayRequestId:'old'}));
 assert.equal(state.running,false,'an inherited execution start must not make the new Session busy');
 state=reduceEvent(state,inherited(2,{type:'error',message:'source model unavailable',code:'model_unavailable',fatal:true}));
 assert.equal(state.running,false);assert.equal(state.error,'');assert.equal(state.binding,null);
 state={...state,running:true,binding:{id:'child',status:'ready'}};
 state=reduceEvent(state,inherited(3,{type:'stop',stopReason:'cancelled',busy:false,pendingTurns:0}));
 assert.equal(state.running,true,'an inherited stop must not finish a newer live turn');assert.equal(state.binding.status,'ready');
 state=reduceEvent(state,inherited(4,{type:'state',state:'idle'}));assert.equal(state.running,true);
 assert.equal(state.turns[JSON.stringify(['fork:inherited:root','old-turn'])].status,'cancelled');
 assert.ok(state.items.some(item=>item.type==='system'&&item.stopReason==='cancelled'),'the historical stopped marker remains visible');
});
test('request matching is scoped and missing IDs cannot match every user message',()=>{
 let state=reduceEvent(initialState(),event(1,{type:'user_message',requestId:'same',text:'root'}));
 state=reduceEvent(state,event(2,{type:'user_message',requestId:'same',sessionId:'child',text:'child'}));assert.equal(state.items.length,2);
 state=reduceEvent(state,event(3,{type:'user_message',text:'anonymous',delivery:'queued'}));
 state=reduceEvent(state,event(4,{type:'turn_start'}));assert.equal(state.items.at(-1).delivery,'queued');
});

test('notice events keep title/description and compaction aggregates summary chunks',()=>{
  let state=initialState();
  state=reduceEvent(state,{type:'notice',generation:'g',seq:1,sessionId:'root',severity:'warning',title:'Warning',description:'disk low'});
  assert.equal(state.items[0].type,'notice');assert.equal(state.items[0].title,'Warning');assert.equal(state.items[0].description,'disk low');
  state=reduceEvent(state,{type:'compaction',generation:'g',seq:2,sessionId:'root',compactionId:'c1',status:'running'});
  state=reduceEvent(state,{type:'compaction_chunk',generation:'g',seq:3,sessionId:'root',compactionId:'c1',content:{type:'text',text:'summarized '}});
  state=reduceEvent(state,{type:'compaction_chunk',generation:'g',seq:4,sessionId:'root',compactionId:'c1',content:{type:'text',text:'history'}});
  state=reduceEvent(state,{type:'compaction',generation:'g',seq:5,sessionId:'root',compactionId:'c1',status:'completed'});
  const compaction=state.items.filter(item=>item.type==='compaction');
  assert.equal(compaction.length,1);assert.equal(compaction[0].summaryText,'summarized history');assert.equal(compaction[0].status,'completed');
});

test('snapshot restores command roster so a resumed session keeps its slash commands',()=>{
  const base=applySnapshot(initialState(),{id:'acp',commands:[{name:'/help',description:'help'},{name:'/skills',description:'skills'}]});
  assert.equal(base.commands.length,2);assert.equal(base.commands[0].name,'/help');
  const empty=applySnapshot(initialState(),{id:'acp'});assert.deepEqual(empty.commands,[]);
  const replayed=applySnapshot({...initialState(),commands:[{name:'/kept'}]},{id:'acp'});assert.equal(replayed.commands.length,1);
  const emptyList=applySnapshot({...initialState(),commands:[{name:'/kept'}]},{id:'acp',commands:[]});assert.equal(emptyList.commands.length,1);
});

// A Session runs one turn at a time. A real journal had turn_start x11 against
// stop x10: the stream dropped and one stop never reached the reader. Without
// the rules below that turn reads "Running" forever on a Session that is idle.
const turnScope=id=>JSON.stringify(['root',id]);
function twoTurnState(){
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'turn_start',turnId:'root:1:a'}));
  state=reduceEvent(state,event(2,{type:'stop',turnId:'root:1:a',stopReason:'end_turn',busy:false,pendingTurns:0}));
  state=reduceEvent(state,event(3,{type:'turn_start',turnId:'root:2:b'}));
  return state;
}
test('an idle owner retires a turn whose stop was lost; a busy one does not',()=>{
  const state=twoTurnState();
  assert.equal(state.turns[turnScope('root:2:b')].status,'running');
  // The owner says it is idle: the orphan is interrupted, and it is not a cancel.
  const idle=applySnapshot(state,{id:'acp',busy:false});
  assert.equal(idle.turns[turnScope('root:2:b')].status,'interrupted');
  assert.equal(idle.turns[turnScope('root:2:b')].stopReason,'lost');
  assert.equal(sessionStats(idle).running,0,'no Running on an idle Session');
  assert.equal(sessionStats(idle).interrupted,1);assert.equal(sessionStats(idle).cancelled,0);
  assert.equal(sessionStats(idle).completed,1);
  // A settled turn is never rewritten by a snapshot.
  assert.equal(idle.turns[turnScope('root:1:a')].status,'completed');
  // The owner says it is busy: the running turn is left exactly as it was.
  const busy=applySnapshot(state,{id:'acp',busy:true});
  assert.equal(busy.turns[turnScope('root:2:b')].status,'running');
  assert.equal(sessionStats(busy).running,1);
  // A snapshot with no opinion (no busy field) must not touch the turns.
  const silent=applySnapshot(state,{id:'acp'});
  assert.equal(silent.turns[turnScope('root:2:b')].status,'running');
  assert.equal(silent.turns,state.turns,'and the same object, not a rebuilt copy');
});
test('a new turn start retires the previous turn of the same Session only',()=>{
  // Session "roo" is a prefix of "root": it must not be touched by root's turn.
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'turn_start',turnId:'root:1:a'}));
  state=reduceEvent(state,event(2,{type:'turn_start',sessionId:'roo',turnId:'roo:1:z'}));
  state=reduceEvent(state,event(3,{type:'turn_start',turnId:'root:2:b'}));
  assert.equal(state.turns[turnScope('root:1:a')].status,'interrupted','root\x27s lost stop is retired');
  assert.equal(state.turns[JSON.stringify(['roo','roo:1:z'])].status,'running','another Session keeps its running turn');
  assert.equal(sessionStats(state).running,2);
  // A turn that already stopped is not retired again.
  const done=reduceEvent(state,event(4,{type:'stop',turnId:'root:2:b',stopReason:'end_turn',busy:false,pendingTurns:0}));
  const next=reduceEvent(done,event(5,{type:'turn_start',turnId:'root:3:c'}));
  assert.equal(next.turns[turnScope('root:2:b')].status,'completed');
});
test('running follows the owner: idle beats a stale local turn, busy covers the gap before turn_start',()=>{
  // A user message starts a turn before its turn_start arrives.
  const sent=reduceEvent(initialState(),event(1,{type:'user_message',text:'go',requestId:'r1'}));
  assert.equal(sessionStats(sent).running,1,'the owner is busy although no turn is recorded yet');
  // The stop event carries the owner\x27s own busy and pendingTurns.
  const queued=reduceEvent(twoTurnState(),event(4,{type:'stop',turnId:'root:2:b',stopReason:'end_turn',busy:true,pendingTurns:1}));
  assert.equal(sessionStats(queued).running,1,'a queued turn keeps the Session running');
});
test('cancelled turns are counted apart from completed ones',()=>{
  // Real journal: end_turn x4, cancelled x2.
  let state=initialState(),seq=0;
  for(const [id,reason] of [['1','end_turn'],['2','cancelled'],['3','end_turn'],['4','end_turn'],['5','cancelled'],['6','end_turn']]){
    state=reduceEvent(state,event(++seq,{type:'turn_start',turnId:`root:${id}:t`}));
    state=reduceEvent(state,event(++seq,{type:'stop',turnId:`root:${id}:t`,stopReason:reason,busy:false,pendingTurns:0}));
  }
  const stats=sessionStats(state);
  assert.equal(stats.completed,4);assert.equal(stats.cancelled,2);assert.equal(stats.running,0);
});
// Per-turn token detail is summed; cache hit is recomputed from the sums, so a
// 30M-token turn outweighs a 20K one instead of being averaged with it.
test('usage is summed over the turns that reported it, and is absent when none did',()=>{
  const tokens=(input,cacheRead,output)=>({tokens:{input,cacheRead,cacheWrite:0,output,total:input+cacheRead+output}});
  let state=initialState(),seq=0;
  const add=t=>{state=reduceEvent(state,event(++seq,{type:'turn_start',turnId:`root:${seq}:t`}));
    state=reduceEvent(state,event(++seq,{type:'stop',turnId:`root:${seq-1}:t`,stopReason:'end_turn',busy:false,pendingTurns:0,response:{usage:{inputTokens:t.input,cachedReadTokens:t.cacheRead,outputTokens:t.output}}}));};
  // codex journal, turn 4 and turn 5: 3.7M then 31.6M, 92-98% cache read.
  add({input:89399,cacheRead:3698560,output:29324});add({input:556541,cacheRead:30868480,output:157924});
  const rollup=usageRollup(state);
  assert.equal(rollup.input,89399+556541);assert.equal(rollup.cacheRead,3698560+30868480);
  assert.equal(rollup.output,29324+157924);assert.equal(rollup.total,3817283+31582945);
  assert.equal(rollup.reportedTurns,2);
  const expectedHit=(3698560+30868480)/(89399+3698560+556541+30868480)*100;
  assert.ok(Math.abs(rollup.cacheHit-expectedHit)<1e-9);
  assert.ok(rollup.cacheHit>98,'dominated by the larger turn, not the mean of two');
  assert.deepEqual(usageReading(rollup,t),['35.4M tok','缓存命中 98%']);
  // No stop carried token detail: nothing to show and no pill. This follows the
  // data, not the agent — an older pi Session had two bare stops and would show
  // no pill, a newer one reports fully (next test).
  assert.deepEqual(usageRollup({turns:{a:{status:'completed'},b:{status:'completed'}}}),{input:null,cacheRead:null,cacheWrite:null,output:null,total:null,cacheHit:null,reportedTurns:0,compactions:0});
  // A turn without tokens is simply not part of the sums.
  const partial=usageRollup({turns:{a:tokens(100,900,50),b:{status:'completed'},c:{tokens:{output:7}}}});
  assert.equal(partial.input,100,'only turn a reported input');assert.equal(partial.output,57,'a and c reported output');
  assert.equal(partial.reportedTurns,2,'b reported no tokens at all');
  // No cache read billed: no hit rate, rather than a made-up 0% or 100%.
  assert.equal(usageRollup({turns:{a:tokens(100,0,50)}}).cacheHit,0);
  assert.equal(usageRollup({turns:{a:{tokens:{output:7}}}}).cacheHit,null);
});
// ACP v2 reports usage as `token_usage` notifications for each model call, and
// its prompt response carries only messageId/stopReason. The turn footer and the
// Session pill therefore read those calls at stop, without inventing a total.
test('ACP v2 token_usage calls are summed into the turn when the stop response carries no usage',()=>{
  const scope=JSON.stringify(['root','v2-turn']);
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'config',config:{models:{currentValue:'provider/model'}}}));
  state=reduceEvent(state,event(2,{type:'turn_start',turnId:'v2-turn'}));
  state=reduceEvent(state,event(3,{type:'token_usage',turnId:'v2-turn',model:'reported/model',usage:{totalTokens:23056,inputTokens:22805,outputTokens:251,cachedReadTokens:0,cachedWriteTokens:0}}));
  assert.equal(state.turns[scope].tokens,undefined,'a running turn has no footer yet');
  // A child session's call carries the parent's turnId and belongs to this turn.
  state=reduceEvent(state,event(4,{type:'token_usage',sessionId:'child',rootSessionId:'root',turnId:'v2-turn',model:'reported/model',usage:{totalTokens:24109,inputTokens:24022,outputTokens:87,cachedReadTokens:23040,cachedWriteTokens:0}}));
  state=reduceEvent(state,event(5,{type:'stop',turnId:'v2-turn',stopReason:'end_turn',busy:false,pendingTurns:0,response:{messageId:'m',stopReason:'end_turn'}}));
  assert.deepEqual(state.turns[scope].tokens,
    {total:47165,input:23787,cacheRead:23040,cacheWrite:0,output:338,cacheHit:23040/(23787+23040)*100,model:'provider/model'});
  const rollup=usageRollup(state);
  assert.equal(rollup.total,47165);assert.equal(rollup.input,23787);assert.equal(rollup.cacheRead,23040);
  assert.equal(rollup.reportedTurns,1);
  assert.deepEqual(usageReading(rollup,t),['47.2K tok','缓存命中 49%']);
});
test('a stop response usage stays authoritative and late token_usage fills only an unreported turn',()=>{
  const v1Scope=JSON.stringify(['root','v1-turn']),v2Scope=JSON.stringify(['root','v2-turn']);
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'turn_start',turnId:'v1-turn'}));
  state=reduceEvent(state,event(2,{type:'token_usage',turnId:'v1-turn',model:'m',usage:{totalTokens:999,inputTokens:900,outputTokens:99,cachedReadTokens:0,cachedWriteTokens:0}}));
  state=reduceEvent(state,event(3,{type:'stop',turnId:'v1-turn',stopReason:'end_turn',busy:false,pendingTurns:0,response:{usage:{inputTokens:10,cachedReadTokens:90,cachedWriteTokens:0,outputTokens:5,totalTokens:105}}}));
  state=reduceEvent(state,event(4,{type:'token_usage',turnId:'v1-turn',model:'m',usage:{totalTokens:999,inputTokens:900,outputTokens:99,cachedReadTokens:0,cachedWriteTokens:0}}));
  assert.deepEqual(state.turns[v1Scope].tokens,{total:105,input:10,cacheRead:90,cacheWrite:0,output:5,cacheHit:90,model:null});
  assert.equal(usageRollup(state).total,105,'the late event is not added to the response usage');
  state=reduceEvent(state,event(5,{type:'turn_start',turnId:'v2-turn'}));
  state=reduceEvent(state,event(6,{type:'stop',turnId:'v2-turn',stopReason:'end_turn',busy:false,pendingTurns:0,response:{messageId:'m',stopReason:'end_turn'}}));
  assert.equal(state.turns[v2Scope].tokens,null);
  state=reduceEvent(state,event(7,{type:'token_usage',turnId:'v2-turn',model:'m',usage:{totalTokens:105,inputTokens:100,outputTokens:5,cachedReadTokens:10,cachedWriteTokens:0}}));
  assert.deepEqual(state.turns[v2Scope].tokens,{total:105,input:90,cacheRead:10,cacheWrite:0,output:5,cacheHit:10,model:'m'});
  assert.equal(usageRollup(state).total,210);
  // Malformed or unattributed updates cannot add a partial number to a turn.
  state=reduceEvent(state,event(8,{type:'token_usage',usage:{totalTokens:5}}));
  assert.equal(usageRollup(state).total,210);
  state=reduceEvent(state,event(9,{type:'token_usage',turnId:'v2-turn',usage:{inputTokens:4}}));
  assert.equal(state.turns[v2Scope].tokens,null);
  assert.equal(usageRollup(state).total,105);
});
// A real pi Session (2026-12-04), stop.response verbatim: snake_case detail under
// _meta.quota.token_count and no `usage` object at all. An earlier Session of the
// same agent had reported nothing, and the dock was wrongly described as "pi
// never reports". The reading is the same as for the camelCase agents.
test('snake_case token detail under _meta.quota is read like camelCase usage',()=>{
  const response={stopReason:'end_turn',_meta:{quota:{token_count:{input_tokens:4999,output_tokens:103,cached_read_input_tokens:1024,cache_creation_input_tokens:0,total_tokens:6126}}}};
  let state=reduceEvent(initialState(),event(1,{type:'turn_start',turnId:'root:1:pi'}));
  state=reduceEvent(state,event(2,{type:'stop',turnId:'root:1:pi',stopReason:'end_turn',busy:false,pendingTurns:0,response}));
  const rollup=usageRollup(state);
  assert.equal(rollup.input,4999);assert.equal(rollup.cacheRead,1024);assert.equal(rollup.cacheWrite,0);
  assert.equal(rollup.output,103);assert.equal(rollup.total,6126);assert.equal(rollup.reportedTurns,1);
  assert.ok(Math.abs(rollup.cacheHit-1024/(4999+1024)*100)<1e-9,'about 17%');
  assert.deepEqual(usageReading(rollup,t),['6.1K tok','缓存命中 17%']);
  // The per-message widget reads the same turn and must agree with the dock.
  assert.deepEqual(sessionStats(state).completed,1);
});
test('formatCacheHit prints an integer, and a decimal only when rounding would fake a full hit',()=>{
  assert.equal(formatCacheHit(98),'98');assert.equal(formatCacheHit(0),'0');assert.equal(formatCacheHit(99.4),'99');
  assert.equal(formatCacheHit(99.96),'100.0','99.96 is not a full hit and must not read as 100%');
  assert.equal(formatCacheHit(100),'100');assert.equal(formatCacheHit(null),'—');
});
// Real journal: agents emit `completed` twice for one compaction, and context
// fell from 22% to 3% right after. The count is per compaction id.
test('completed compactions are counted once per id',()=>{
  let state=initialState();
  state=reduceEvent(state,event(1,{type:'compaction',compactionId:'c1',status:'in_progress'}));
  assert.equal(Object.keys(state.compactions).length,0,'in progress is not yet a completed compaction');
  state=reduceEvent(state,event(2,{type:'compaction',compactionId:'c1',status:'completed',ts:1000}));
  state=reduceEvent(state,event(3,{type:'compaction',compactionId:'c1',status:'completed'}));
  assert.equal(Object.keys(state.compactions).length,1,'the duplicate completed event does not count twice');
  assert.deepEqual(state.compactions,{'root|c1':1000});
  state=reduceEvent(state,event(4,{type:'compaction',compactionId:'c2',status:'completed',ts:2000}));
  assert.equal(usageRollup(state).compactions,2);
  // A compaction in another Session is a different id.
  state=reduceEvent(state,event(5,{type:'compaction',sessionId:'other',compactionId:'c1',status:'completed',ts:3000}));
  assert.equal(usageRollup(state).compactions,3);
  // A failed compaction is not counted as done.
  state=reduceEvent(state,event(6,{type:'compaction',compactionId:'c3',status:'error',error:'full'}));
  assert.equal(usageRollup(state).compactions,3);
  // State without the field (an older snapshot) still reads as zero.
  assert.equal(usageRollup({}).compactions,0);
});

test('a state update moves to its current position and takes the new event key',()=>{
  let state=reduceEvent(initialState(),event(1,{type:'state',state:'running',turnId:'t1'}));
  state=reduceEvent(state,event(2,{type:'user_message',text:'one',turnId:'t1'}));
  state=reduceEvent(state,event(3,{type:'state',state:'idle',stopReason:'end_turn',turnId:'t1'}));
  assert.deepEqual(state.items.map(item=>item.type),['user','state']);
  assert.equal(state.items.at(-1).key,'g1:3','the state uses the event position that just arrived');
  state=reduceEvent(state,event(4,{type:'user_message',text:'two',turnId:'t2'}));
  state=reduceEvent(state,event(5,{type:'state',state:'running',turnId:'t2'}));
  const states=state.items.filter(item=>item.type==='state');
  assert.equal(states.length,1,'one latest status per Session');
  assert.equal(states[0].turnId,'t2');
  assert.equal(states[0].key,'g1:5');
  assert.equal(state.items.at(-1),states[0]);
});

test('a Session that runs because the Agent began a turn is running, but no turn of the person’s is: how such a turn ends is drawn in words',()=>{
  const agent={status:'running',startSeq:1,startedAt:1,initiator:'agent'},scope=JSON.stringify(['root','agent']);
  assert.equal(personTurnRunning({running:false,turns:{[scope]:agent}}),false,'nothing runs');
  assert.equal(personTurnRunning({running:true,turns:{[scope]:agent}}),false,'only the Agent’s turn runs');
  assert.equal(personTurnRunning({running:true,turns:{[scope]:agent,[JSON.stringify(['root','earlier'])]:{status:'completed'}}}),false,'an ended turn of the person’s beside it changes nothing');
  assert.equal(personTurnRunning({running:true,turns:{}}),true,'with no open turn known, the Host’s word that the Session runs is all there is');
  assert.equal(personTurnRunning({running:true,turns:{[scope]:{status:'running'}}}),true,'a turn the person began');
  // The Agent’s own report that its work is idle ends its turn with the reason it gave; none of these is a row
  // carrying the reason word, and none is a completion unless the Agent said so.
  let state={...initialState(),cursor:{generation:'g1',seq:1},turns:{[scope]:agent}};
  for(const [seq,stopReason] of [[2,'idle_unreported'],[3,'superseded'],[4,'cancelled'],[5,'error'],[6,'lost'],[7,'end_turn']]){
    state={...state,turns:{[scope]:agent},items:[]};
    state=reduceEvent(state,event(seq,{type:'stop',turnId:'agent',initiator:'agent',stopReason,submitted:false,busy:false,pendingTurns:0}));
    assert.equal(state.items.some(item=>item.type==='system'&&item.text===stopReason),false,stopReason+': no row for the reason word');
    assert.equal(state.turns[JSON.stringify(['root','agent'])].stopReason,stopReason,stopReason+': the reason is kept');
    assert.equal(state.turns[JSON.stringify(['root','agent'])].initiator,'agent',stopReason+': and so is how the turn began');
    assert.equal(state.turns[JSON.stringify(['root','agent'])].status===('completed'),stopReason==='end_turn',stopReason+': completed only when the Agent reported that');
  }
});

test('two transport reports for one dropped connection become one transcript cause', () => {
  let state = { ...initialState(), binding: { id: 'a', status: 'ready' } };
  state = reduceEvent(state, event(1, { type: 'error', code: 'acp_error', message: 'ACP connection closed', fatal: true }));
  assert.equal(state.items.filter(item => item.type === 'error').length, 1);
  assert.equal(state.binding.status, 'error');
  const detailed = 'ACP adapter 退出（code=255, signal=null） | stderr: Read from remote host 10.0.0.1: Broken pipe';
  state = reduceEvent(state, event(2, { type: 'error', code: 'adapter_exit', message: detailed, fatal: true }));
  let errors = state.items.filter(item => item.type === 'error');
  assert.equal(errors.length, 1, 'one cause, not two');
  assert.equal(errors[0].text, detailed, 'the fuller report is kept');
  assert.equal(state.error, detailed, 'and it is the state error');
  // A generic close arriving after the detailed report does not replace it.
  state = reduceEvent(state, event(3, { type: 'error', code: 'acp_error', message: 'ACP connection closed', fatal: true }));
  errors = state.items.filter(item => item.type === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].text, detailed);
  // A different, ordinary Agent error is still its own row.
  state = reduceEvent(state, event(4, { type: 'error', code: 'prompt_failed', message: 'Internal error', fatal: false }));
  assert.equal(state.items.filter(item => item.type === 'error').length, 2);
  assert.equal(state.items.at(-1).text, 'Internal error');
});
