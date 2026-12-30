import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transcriptPolicy,processGroupPresentation,processGroupSummary,transcriptEntries} from '../src/client/transcript-model.js';
import {toolFlowModel,toolRowStatus,toolBodyParts,processRowSummary} from '../src/client/tool-model.js';
import {processCategorySummary,processCategoryPresentation,processActivityCounts,processItemActivity,actionLabel} from '../src/client/stream-view-model.js';
import {acpItemId,acpBuildChildMap} from '../src/client/presentation.js';
import {mapToolCall,mapSessionUpdate} from '../lib/acp-events.js';
import {initialState,reduceEvent} from '../src/client/events.js';
const policy=(mode,timing='completion')=>transcriptPolicy({transcriptView:mode,collapseTiming:timing});
const live={settled:false,laterInput:false},ended={settled:true,laterInput:false};
const dictionaries={
  zh:{'flow.processDone.thinking':'已完成分析','flow.processDone.read':'已读取文件','flow.processDone.readImage':'已读取图片','flow.processDone.write':'已写入文件','flow.processDone.search':'已搜索代码','flow.processDone.edit':'修改了文件','flow.processDone.commands':'执行了命令','flow.processDone.webSearch':'已搜索网页','flow.processDone.webFetch':'已访问网页','flow.processDone.subagents':'已协调子智能体','flow.processDone.plan':'更新了计划','flow.processDone.questions':'向用户提出了问题','flow.processDone.tools':'已调用工具',
    'flow.processJoinTwo':'{first}并{second}','flow.processComma':'，','flow.processSharedPrefix':'已','flow.processMore':'{title}等'},
  en:{'flow.processDone.thinking':'Analysis completed','flow.processDone.read':'Read files','flow.processDone.search':'Searched code','flow.processDone.edit':'Edited files','flow.processDone.commands':'Ran commands',
    'flow.processJoinTwo':'{first} and {second}','flow.processComma':', ','flow.processSharedPrefix':'','flow.processMore':'{title}, etc.'},
};
const translateWith=dictionary=>(key,params={})=>Object.entries(params).reduce((text,[name,value])=>text.replaceAll(`{${name}}`,String(value)),dictionary[key]??key);
const translator=language=>translateWith(dictionaries[language]);
const zhT=translator('zh'),enT=translator('en');

test('standard and compact groups start collapsed during execution and history',()=>{
  for(const mode of ['standard','compact'])for(const entry of [live,ended,{...ended,interrupted:true}]){
    assert.deepEqual(processGroupPresentation(entry,policy(mode)),{flat:false,open:false,scrollBody:true});
  }
});
test('detailed respects completion and next-input grouping; verbose never adds a process scrollport',()=>{
  assert.deepEqual(processGroupPresentation(live,policy('detailed')),{flat:true,open:true,scrollBody:false});
  assert.deepEqual(processGroupPresentation(ended,policy('detailed')),{flat:false,open:false,scrollBody:true});
  assert.equal(processGroupPresentation(ended,policy('detailed','next-input')).flat,true);
  assert.equal(processGroupPresentation({...ended,laterInput:true},policy('detailed','next-input')).flat,false);
  for(const entry of [live,ended])assert.deepEqual(processGroupPresentation(entry,policy('verbose'),false),{flat:true,open:true,scrollBody:false});
});
test('manual open survives turn completion; explicit close is respected',()=>{
  for(const entry of [live,ended]){
    assert.equal(processGroupPresentation(entry,policy('standard'),{open:true}).open,true);
    assert.equal(processGroupPresentation(entry,policy('standard'),{open:false}).open,false);
  }
});
test('a reader of flat content is not cropped on completion; close and reopen restores the cap',()=>{
  assert.deepEqual(processGroupPresentation(ended,policy('detailed'),{open:true,readingFlat:true}),{flat:false,open:true,scrollBody:false});
  assert.deepEqual(processGroupPresentation(ended,policy('detailed'),{open:false}),{flat:false,open:false,scrollBody:true});
  assert.deepEqual(processGroupPresentation(ended,policy('detailed'),{open:true}),{flat:false,open:true,scrollBody:true});
});
test('every view but the compact one shows a settled thought excerpt, as the app does',()=>{
  assert.equal(policy('compact').showSettledReasoning,false);
  for(const mode of ['standard','detailed','verbose'])assert.equal(policy(mode).showSettledReasoning,true);
});
test('a supplied action title wins and the full command remains in the tool body',()=>{
  const command='git grep -n RoleName origin/main -- src';
  const model=toolFlowModel({kind:'execute',title:'Search RoleName usage',rawInput:{command},status:'completed'});
  assert.equal(model.title,'Search RoleName usage');assert.equal(model.summary,'');
  assert.equal(toolBodyParts(model)[0].command,command);
  assert.equal(toolRowStatus(model,{status:'completed'}),undefined);
});
test('missing action descriptions fall back to a literal command rather than invented intent',()=>{
  const command='custom-program --opaque-argument';
  assert.equal(toolFlowModel({name:'Bash',rawInput:{command}}).title,command);
  assert.equal(toolFlowModel({title:'   ',name:'Bash',rawInput:{command,description:' '}}).title,command);
  assert.equal(toolFlowModel({name:'Bash',rawInput:{command,description:'Supplied description'}}).title,'Supplied description');
  assert.equal(toolFlowModel({title:command,rawInput:{command,description:'Supplied description'}}).title,'Supplied description');
});
test('short supplied targets can supplement the title, but output and long details stay out of rows',()=>{
  assert.equal(toolFlowModel({title:'Read options',locations:[{path:'src/options.ts'}]}).summary,'src/options.ts');
  for(const extra of [{output:'large result'}, {summary:'x'.repeat(97)}, {rawInput:{command:'large command'}}])assert.equal(toolFlowModel({title:'Action',...extra}).summary,'');
  const model=toolFlowModel({title:'Action',description:'Expanded explanation'});
  assert.equal(model.description,'Expanded explanation');assert.equal(model.summary,'');
});
test('success is quiet but running, pending and failures remain explicit',()=>{
  for(const [status,key] of [['completed',undefined],['in_progress','acp.toolRunning'],['pending','acp.toolRunning'],['unknown','acp.toolPending'],['failed','acp.toolFailed']]){
    assert.equal(toolRowStatus(toolFlowModel({status}),{status}),key);
  }
  const failed=toolFlowModel({status:'completed',exitCode:8,output:'real failure'});
  assert.equal(toolRowStatus(failed,{status:'completed'}),'acp.toolFailed');
  assert.equal(processRowSummary('',false,failed.failed,failed.error),'real failure');
});
test('history summaries use supplied categories, never title or shell-command semantics',()=>{
  const items=[{type:'thought'},...Array.from({length:12},()=>({type:'tool',tool:{kind:'execute',name:'Read',title:'Read file',rawInput:'grep RoleName'}}))];
  assert.equal(processCategorySummary({items},zhT),'执行了命令');
  assert.equal(processCategorySummary({items:[{type:'tool',tool:{kind:'constructor',name:'Read'}}]},zhT),'已调用工具');
  assert.equal(processCategorySummary({items:[{type:'tool',tool:{kind:'other',name:'custom',title:'Read file',rawInput:{command:'cat a.js'}}}]},zhT),'已调用工具');
  assert.equal(processCategorySummary({items:[{type:'thought'}]},zhT),'已完成分析');
});
test('the assistant tail supplies live replying activity without promoting inherited or settled prose',()=>{
  const assistant={type:'assistant',key:'reply',text:'Writing',seq:4};
  assert.equal(processGroupSummary({items:[assistant],settled:false}).runningItem,assistant);
  assert.equal(actionLabel(assistant,key=>key),'flow.replying');
  for(const entry of [{items:[assistant],settled:true},{items:[{...assistant,inherited:true}]},
    {items:[{...assistant,streaming:false}]},{items:[assistant,{type:'notice',key:'notice'}]}]){
    assert.equal(processGroupSummary(entry).runningItem,null);
  }
});
test('native category ranking takes three labels, marks more, and never trims ordered records',()=>{
  const items=['read','search','edit','execute','execute','edit','execute'].map((kind,index)=>({type:'tool',key:String(index),tool:{toolCallId:String(index),kind,sessionId:'s',turnId:'t'}}));
  const entries=transcriptEntries(items);assert.equal(entries.length,1);assert.equal(entries[0].items.length,7);
  const result=processCategoryPresentation(entries[0],zhT);
  assert.equal(result.title,'执行了命令，修改了文件，已读取文件等');assert.equal(result.activity,'commands');
  assert.deepEqual(processActivityCounts(entries[0]),[{kind:'commands',count:3},{kind:'edit',count:2},{kind:'read',count:1},{kind:'search',count:1}]);
  const pair=['read','search'].map(kind=>({type:'tool',tool:{kind}}));
  assert.equal(processCategorySummary({items:pair},zhT),'已读取文件并搜索代码');
  assert.equal(processCategorySummary({items:pair},enT),'Read files and searched code');
});

test('Claude Code, Codex and Pi share exact structured-name fallbacks when ACP kind is other',()=>{
  const cases=[
    ['Claude Code',{name:'Read'},'已读取文件'],['Claude Code',{name:'TodoWrite'},'更新了计划'],
    ['Claude Code metadata',{nativeMeta:{claudeCode:{toolName:'MultiEdit'}}},'修改了文件'],
    ['Codex',{name:'exec_command'},'执行了命令'],['Codex',{name:'apply_patch'},'修改了文件'],['Codex',{name:'grep'},'已搜索代码'],
    ['Pi',{name:'read'},'已读取文件'],['Pi',{name:'write'},'已写入文件'],['Pi',{name:'bash'},'执行了命令'],
    ['Native structured image name',{name:'read_image'},'已读取图片'],
  ];
  for(const [agent,tool,expected] of cases)assert.equal(processCategorySummary({items:[{type:'tool',tool:{kind:'other',...tool}}]},zhT),expected,agent);
});
test('exact structured names refine broader ACP kinds into native DSH activities', () => {
  const cases = [
    [{kind: 'edit', name: 'Write'}, '已写入文件'],
    [{kind: 'edit', name: 'write'}, '已写入文件'],
    [{kind: 'read', name: 'view_image'}, '已读取图片'],
    [{kind: 'read', name: 'read_image'}, '已读取图片'],
    [{kind: 'fetch', name: 'WebSearch'}, '已搜索网页'],
    [{kind: 'other', name: 'Agent'}, '已协调子智能体'],
    [{kind: 'think', name: 'Agent'}, '已协调子智能体'],
    [{kind: 'other', name: 'AskUserQuestion'}, '向用户提出了问题'],
    [{kind: 'switch_mode'}, '已调用工具'],
  ];
  for (const [tool, expected] of cases) {
    assert.equal(processCategorySummary({items: [{type: 'tool', tool}]}, zhT), expected, JSON.stringify(tool));
  }
});

test('a terminal folded into its tool row is one command in the process summary', () => {
  let state = reduceEvent(initialState(), {type: 'terminal', terminalId: 'c1', sessionId: 'root', generation: 'g', seq: 1,
    command: 'pnpm test', output: 'x'});
  state = reduceEvent(state, {type: 'tool_call', toolCallId: 'c1', sessionId: 'root', generation: 'g', seq: 2, kind: 'execute',
    status: 'completed', title: 'Run tests', name: 'exec_command', content: [{type: 'terminal', terminalId: 'c1'}]});
  const entries = transcriptEntries(state.items);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].items.map(item => item.type), ['tool']);
  assert.deepEqual(processActivityCounts(entries[0]), [{kind: 'commands', count: 1}]);
  assert.equal(processCategorySummary(entries[0], zhT), '执行了命令');
});


test('ACP normalization preserves Claude, Codex and Pi activity evidence through to the title',()=>{
  const cases=[
    [{toolCallId:'claude',kind:'other',title:'Read',_meta:{claudeCode:{toolName:'Read'}}},'已读取文件'],
    [{toolCallId:'codex',kind:'execute',name:'shell',title:'Free-form command title'},'执行了命令'],
    [{toolCallId:'pi',kind:'other',name:'write',title:'write'},'已写入文件'],
    [{toolCallId:'pi-web',kind:'fetch',name:'web_search',title:'Search the web'},'已搜索网页'],
  ];
  for(const [raw,expected] of cases){
    const tool=mapToolCall(raw,'tool_call');
    assert.equal(processCategorySummary({items:[{type:'tool',tool}]},zhT),expected);
  }
});

test('a Claude Task and its task-notification count once through the real event projection',()=>{
  const updates=[
    {sessionUpdate:'tool_call',turnId:'turn',toolCallId:'read-1',kind:'read',status:'completed'},
    {sessionUpdate:'tool_call',turnId:'turn',toolCallId:'tool-use-1',kind:'other',name:'Task',title:'Task',status:'completed',rawInput:{description:'Inspect',prompt:'Inspect'}},
    {sessionUpdate:'user_message_chunk',turnId:'turn',content:{type:'text',text:'<task-notification><task-id>task-1</task-id><tool-use-id>tool-use-1</tool-use-id><status>completed</status><summary>Done</summary></task-notification>'}},
  ];
  let state=initialState();
  for(const [index,update] of updates.entries()){
    const event=mapSessionUpdate(update,{sessionId:'root'});
    state=reduceEvent(state,{...event,generation:'g',seq:index+1,sessionId:'root',turnId:'turn'});
  }
  const built=acpBuildChildMap(state.items),top=state.items.filter(item=>!built.parents[acpItemId(item)]);
  assert.deepEqual(state.items.map(item=>item.type),['tool','tool','subagent']);
  assert.deepEqual(processActivityCounts({items:top},built.map),[{kind:'read',count:1},{kind:'subagents',count:1}]);
  assert.equal(processCategorySummary({items:top},zhT,built.map),'已读取文件并协调子智能体');
});

test('deep and cyclic child maps use bounded call-stack traversal without losing activities',()=>{
  const childMap={},items=[];
  for(let index=0;index<5000;index++)items.push({type:'tool',tool:{toolCallId:`call-${index}`,kind:'read',sessionId:'root'}});
  for(let index=0;index<items.length-1;index++)childMap[acpItemId(items[index])]=[items[index+1]];
  childMap[acpItemId(items.at(-1))]=[items[0]];
  assert.deepEqual(processActivityCounts({items:[items[0]]},childMap),[{kind:'read',count:5000}]);
});

test('nested and repeated references count each logical activity once in canonical tie order',()=>{
  const parent={type:'subagent',key:'parent',sessionId:'s',turnId:'t',subagent:{sessionId:'s',turnId:'t',taskId:'task'}};
  const child={type:'tool',key:'first-event',tool:{toolCallId:'call',kind:'read',sessionId:'s'}};
  const duplicate={...child,key:'later-event'},childMap={[acpItemId(parent)]:[child]};
  const entry={items:[parent,child,duplicate]};
  assert.deepEqual(processActivityCounts(entry,childMap),[{kind:'subagents',count:1},{kind:'read',count:1}]);
  assert.equal(processCategorySummary(entry,zhT,childMap),'已协调子智能体并读取文件');
});
test('production locale dictionaries compose the same three-activity titles as native DSH',()=>{
  const source=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  const literal=source.match(/export const messages=(\{[\s\S]*?\n\});/)?.[1];assert.ok(literal);
  const messages=new Function(`return ${literal};`)();
  const items=['read','search','edit'].map(kind=>({type:'tool',tool:{kind}}));
  assert.equal(processCategorySummary({items},translateWith(messages.zh)),'已读取文件，已搜索代码，修改了文件');
  assert.equal(processCategorySummary({items},translateWith(messages.en)),'Read files, searched code, edited files');
});

test('process headers use native activity titles and icons; a running step has no state word and no count, a completed one keeps its quiet status',()=>{
  const source=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8'),t=key=>key;
  const titleExpression=source.split('return entries.map(entry=>{')[1].match(/const title=([\s\S]*?);\n    const summary/)?.[1];assert.ok(titleExpression);
  const title=new Function('policy','groupLive','activeKind','nextTitle','activity','t',`return ${titleExpression};`);
  const renderTitle=(groupLive,activeKind,nextTitle,activity={title:'Activity summary'},showProcessSummary=true)=>title({showProcessSummary},groupLive,activeKind,nextTitle,activity,key=>key);
  assert.equal(renderTitle(false,null,'Next'),'Activity summary');
  assert.equal(renderTitle(true,'commands','Next'),'flow.stepProcess.commands');
  assert.equal(renderTitle(true,null,'Next'),'Next');
  assert.equal(renderTitle(false,null,'Next',undefined,false),'flow.process');
  const summaryExpression=source.split('return entries.map(entry=>{')[1].match(/const summary=([\s\S]*?);\n    const iconActivity/)?.[1];assert.ok(summaryExpression);
  const summary=new Function('facts','t','live',`return ${summaryExpression};`);
  assert.equal(summary({failedCount:0},t,false),'');assert.equal(summary({failedCount:2},t,false),'flow.hadFailures 2');
  // As the app's ProcessGroupHeader: while a step of the group runs the heading is the live title alone.
  assert.equal(summary({failedCount:0},t,true),'');assert.equal(summary({failedCount:2},t,true),'');
  const iconExpression=source.match(/const iconActivity=([^;]+);/)?.[1];assert.ok(iconExpression);
  const iconActivity=new Function('live','current','activity','processItemActivity',`return ${iconExpression};`);
  assert.equal(iconActivity(true,{type:'tool',tool:{kind:'execute'}},{activity:'read'},processItemActivity),'commands');
  assert.equal(iconActivity(true,{type:'thought'},{activity:'read'},processItemActivity),'thinking');
  assert.equal(iconActivity(false,null,{activity:'read'},processItemActivity),'read');
  const statusExpression=source.match(/running:groupLive,status:([^,]+),/)?.[1];assert.ok(statusExpression);
  const status=new Function('entry','live','t',`return ${statusExpression};`);
  assert.equal(status({settled:true,interrupted:false},false,t),undefined);
  assert.equal(status({settled:true,interrupted:true},false,t),'flow.interrupted');
  // The state word is gone from the heading of a running step: its live title is the activity (it shimmers).
  assert.equal(status({settled:false},true,t),undefined);
  assert.doesNotMatch(source,/acp\.running/,'no heading of a group says it is running');
  assert.match(source,/running:groupLive,status:[^\n]+\n[^\n]*\n\s*shimmer:groupLive,/,'the live title alone carries the activity: it shimmers');
  assert.match(source,/className:'rssh-process-disclosure',title,summary/);
  assert.match(source,/PROCESS_ACTIVITY_ICONS\[iconActivity\]\|\|'tool'/);
  assert.match(source,/children:\(\)=>entry.items.map\(item=>render\(item,entry.responses.get\(item.key\)\)\)/);
});

test('rendering connects mode policy, quiet status, full command details and reading exceptions',()=>{
  const source=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
  const transcript=source('transcript.js'),cards=source('cards.js');
  assert.match(transcript,/transcriptPolicy\(preferences,'standard'\)/);
  assert.match(transcript,/processGroupPresentation\(entry,policy,readingManual\[entry.key\]\)/);
  assert.match(transcript,/\.\.\.presentation/);assert.match(transcript,/readingFlat/);
  assert.doesNotMatch(transcript,/runningItem\|\|entry.items.at\(-1\)/);
  assert.match(transcript,/processCategoryPresentation\(entry,t,built.map\)/);
  assert.doesNotMatch(transcript,/policy\.showProcessSummary&&live\?actionLabel\(current,t\):null/);
  assert.match(cards,/toolRowStatus\(model,tool\)/);
  assert.match(cards,/className:'rssh-flow-command'/);
  assert.match(cards,/text:model.command,labels:/);
});
