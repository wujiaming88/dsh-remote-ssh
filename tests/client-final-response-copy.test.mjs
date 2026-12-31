import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {completedResponseCopyKeys,responseCopyParts} from '../src/client/stream-view-model.js';
import {initialState,reduceEvent,replay} from '../src/client/events.js';
import {transcriptScope,transcriptEntries,visibleTranscriptItem,completedResponseCopyKeys as modelCopyKeys} from '../src/client/transcript-model.js';
const scope=(session='s',turn='one')=>JSON.stringify([session,turn]);
const event=(seq,type,extra={})=>({generation:'g',seq,type,sessionId:'s',turnId:'one',...extra});
const events=[event(1,'turn_start'),event(2,'text',{text:'Let me check.'}),event(3,'tool_call',{toolCallId:'tool',kind:'read',status:'completed'}),event(4,'text',{text:'Final '}),event(5,'text',{text:'answer.'}),event(6,'stop',{stopReason:'end_turn'})];
const keys=state=>[...completedResponseCopyKeys(state.items,state.turns)];
const message=(key,seq,extra={})=>({type:'assistant',key,seq,lastSeq:seq,sessionId:'s',turnId:'one',text:key,...extra});

test('no intermediate or streaming message has copy; completion enables only the final response',()=>{
  let state=initialState();
  for(const value of events.slice(0,-1)){state=reduceEvent(state,value);assert.deepEqual(keys(state),[]);}
  state=reduceEvent(state,events.at(-1));
  assert.deepEqual(keys(state),['g:4']);
  assert.equal(state.items.find(item=>item.key==='g:4').text,'Final answer.');
  assert.equal(state.items.find(item=>item.key==='g:2').text,'Let me check.');
});

test('each completed turn keeps its own final copy while the next turn runs, including history replay',()=>{
  const next=[...events,event(7,'turn_start',{turnId:'two'}),event(8,'text',{turnId:'two',text:'Working...'})];
  const live=next.reduce(reduceEvent,initialState()),history=replay(next);
  assert.deepEqual(keys(live),['g:4']);assert.deepEqual(keys(history),keys(live));
  const finished=reduceEvent(live,event(9,'stop',{turnId:'two',stopReason:'completed'}));
  assert.deepEqual(keys(finished),['g:4','g:8']);
  assert.deepEqual(keys(replay([...next,event(9,'stop',{turnId:'two',stopReason:'completed'})])),keys(finished));
});

test('cancelled, failed, interrupted, disconnected or unknown outcomes never masquerade as completion',()=>{
  const item=message('reply',3);
  for(const status of ['running','cancelled','failed','interrupted','detached','unknown',undefined]){
    assert.deepEqual([...completedResponseCopyKeys([item],{[scope()]:{status,endSeq:4}})],[]);
  }
  assert.deepEqual([...completedResponseCopyKeys([item],{})],[]);
  assert.deepEqual([...completedResponseCopyKeys([item],{[scope()]:{status:'completed'}})],[]);
  const state=events.slice(0,-1).reduce(reduceEvent,initialState());
  assert.deepEqual(keys({...state,connected:false,running:false}),[]);
});

test('selection is global per session/turn, not per nested disclosure, and respects confirmed end sequence',()=>{
  const items=[message('first',2),message('nested',4,{parentToolCallId:'a'}),message('final',5,{parentToolCallId:'b'}),
    message('child-final',7,{sessionId:'child'}),message('late-invalid',10),message('blank',5,{text:' \n'})];
  const turns={[scope()]:{status:'completed',endSeq:6},[scope('child')]:{status:'completed',endSeq:8}};
  assert.deepEqual([...completedResponseCopyKeys(items,turns)],['final','child-final']);
  assert.deepEqual([...completedResponseCopyKeys(items.toReversed(),turns)].sort(),['child-final','final']);
});

test('all visible assistant prose keeps its canonical row while final copy uses the authoritative selector',()=>{
  assert.equal(modelCopyKeys,completedResponseCopyKeys);
  const processTypes=new Set(['thought','tool','plan','subagent','terminal_event']);
  for(let count=1;count<=events.length;count++){
    const prefix=events.slice(0,count),live=prefix.reduce(reduceEvent,initialState()),history=replay(prefix);
    for(const state of [live,history]){
      const entries=transcriptEntries(state.items,{turns:state.turns});
      assert.deepEqual(entries.filter(entry=>entry.kind==='item'&&entry.item?.type==='assistant').map(entry=>entry.key),
        state.items.filter(item=>item.type==='assistant'&&visibleTranscriptItem(item)).map(item=>item.key));
      assert.deepEqual(keys(state),count===events.length?['g:4']:[]);
      assert.deepEqual(entries.flatMap(entry=>entry.items||[entry.item]),state.items.filter(visibleTranscriptItem));
      for(const entry of entries.filter(entry=>entry.kind==='process')){
        assert.ok(entry.items.length>0);
        assert.ok(entry.items.every(item=>processTypes.has(item.type)));
        assert.deepEqual([...new Set(entry.items.map(transcriptScope))],[entry.scope]);
      }
    }
    assert.deepEqual(transcriptEntries(live.items,{turns:live.turns}),transcriptEntries(history.items,{turns:history.turns}));
  }
});

test('completion changes final-copy metadata without moving assistant or process rows',()=>{
  const running=events.slice(0,-1).reduce(reduceEvent,initialState()),completed=reduceEvent(running,events.at(-1));
  const layout=state=>transcriptEntries(state.items,{turns:state.turns}).map(entry=>({
    kind:entry.kind,key:entry.key,itemKeys:(entry.items||[entry.item]).map(item=>item.key)}));
  assert.deepEqual(keys(running),[]);
  assert.deepEqual(layout(completed),layout(running));
  assert.deepEqual(keys(completed),['g:4']);
  assert.deepEqual(layout(completed).filter(entry=>entry.kind==='item').map(entry=>entry.key),['g:2','g:4']);
});

test('process groups contain only contiguous process items from one scope',()=>{
  const thought=(key,seq,sessionId='s',turnId='one')=>({type:'thought',key,seq,sessionId,turnId,text:key});
  const tool=(key,seq,sessionId='s',turnId='one')=>({type:'tool',key,seq,tool:{sessionId,turnId}});
  const agent={type:'subagent',key:'agent',seq:5,sessionId:'s',turnId:'one',subagent:{sessionId:'s',turnId:'one'}};
  const items=[thought('thought-a',2),tool('tool-a',3),message('intermediate',4),agent,
    thought('thought-b',6,'s','two'),tool('tool-b',7,'s','two'),message('final',8,{turnId:'two'})];
  const entries=transcriptEntries(items,{turns:{}});
  assert.deepEqual(entries.map(entry=>entry.kind==='process'?entry.items.map(item=>item.key):entry.key),
    [['thought-a','tool-a'],'intermediate',['agent'],['thought-b','tool-b'],'final']);
  assert.deepEqual(entries.flatMap(entry=>entry.items||[entry.item]),items);
  assert.ok(entries.filter(entry=>entry.kind==='process').every(entry=>entry.items.every(item=>item.type!=='assistant')));
});

test('invalid end and assistant sequences affect copy eligibility, not visible row placement',()=>{
  const final=message('final',5),items=[final,message('at-end',6),message('after-end',7),message('blank',5,{text:' \n'}),
    ...[undefined,null,0,-1,1.5,'4',NaN,Infinity].map((seq,index)=>message('invalid-'+index,seq))];
  const turns={[scope()]:{status:'completed',endSeq:6}};
  assert.deepEqual([...modelCopyKeys(items,turns)],['final']);
  const entries=transcriptEntries(items,{turns});
  assert.deepEqual(entries.filter(entry=>entry.kind==='item'&&entry.item?.type==='assistant').map(entry=>entry.key),
    items.filter(item=>visibleTranscriptItem(item)).map(item=>item.key));
  assert.ok(entries.every(entry=>entry.kind==='item'));
  for(const endSeq of [undefined,null,0,-1,1.5,'6',NaN,Infinity]){
    const invalidTurns={[scope()]:{status:'completed',endSeq}};
    assert.deepEqual([...modelCopyKeys([final],invalidTurns)],[]);
    assert.equal(transcriptEntries([final],{turns:invalidTurns})[0].kind,'item');
  }
});

test('assistant renderer omits intermediate action containers and copies only final message text',()=>{
  const source=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  assert.match(source,/finalResponses=React\.useMemo\(\(\)=>completedResponseFinals\(items,turns\),\[items,turns\]\)/);
  assert.match(source,/copyableResponses=React\.useMemo\(\(\)=>new Set\(\[\.\.\.finalResponses\.values\(\)\]/);
  const assistant=source.split("case 'assistant': {")[1].split("case 'thought':")[0].replace(/}\s*$/,'');
  const h=(type,props,...children)=>({type,props:{...props,...(children.length?{children}:{})}});
  const state=events.reduce(reduceEvent,initialState()),copyableResponses=completedResponseCopyKeys(state.items,state.turns);
  const projected=transcriptEntries(state.items,{turns:state.turns}),entries=new Map(projected.filter(entry=>entry.kind==='item').map(entry=>[entry.key,entry]));
  const dependencies={h,turns:state.turns,running:false,activeScope:null,copyableResponses,copyLabels:{},labels:{markdown:{}},fallback:null,id:'id',t:key=>key,
    ancestors:[],rootSessionId:undefined,attachmentContext:null,latestReply:'g:4',
    turnMessageMeta: turn => ({tokens:'46.9M',time:'17:10',dateTime:'2026-11-26T09:10:00.000Z'}),
    // No path of this conversation was reported by a tool, so the text of a reply is not given the way to a file (path-mentions.js).
    // The text of a reply is drawn by the body (src/client/native-body.js), which decides between the app's own Markdown and the plugin's.
    MarkdownBody:'MarkdownBody',openFile:async()=> 'opened',reported:new Set(),
    transcriptScope,responseCopyParts,NativeAssistantMessage:'Assistant',NativeMessageActions:'Actions',NativeMessageCopy:'Copy',NativeMessageUsage:'Usage',NativeMessageTime:'Time'};
  const render=new Function('item','entry',...Object.keys(dependencies),assistant);
  const draw=item=>render(item,entries.get(item.key),...Object.values(dependencies));
  const intermediate=draw(state.items.find(item=>item.key==='g:2'));
  assert.equal(intermediate.props.actions,null);
  assert.equal(intermediate.props.latest,false,'an earlier reply does not close the last Turn: its actions wait for hover or focus');
  const final=draw(state.items.find(item=>item.key==='g:4'));
  assert.equal(final.props.actions.type,'Actions');
  assert.equal(final.props.latest,true,'the reply that closes the last Turn keeps its actions in reach (TurnTailNodeView.tsx:62)');
  assert.deepEqual(final.props.actions.props.children.map(child=>child.type),['Copy','Usage','Time']);
  assert.equal(final.props.actions.props.children[0].props.text,'Final answer.');
  assert.doesNotMatch(final.props.actions.props.children[0].props.text,/Let me check/);
  const user=source.split("case 'user':")[1].split("case 'assistant':")[0];
  assert.match(user,/h\(NativeMessageCopy,\{text:item.text/);
});
