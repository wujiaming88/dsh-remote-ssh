import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {transcriptEntries,transcriptPolicy,processGroupPresentation,completedResponseFinals} from '../src/client/transcript-model.js';
import {acpBuildChildMap,acpItemId,acpRootReply} from '../src/client/presentation.js';
import {settledTurnSummaries,settledTurnPresentation,processFocusProtection,processRunOpen,turnEndText} from '../src/client/turn-summary-model.js';
import {activeRootScope,actionLabel,processTreeSummary,processCategoryPresentation,processActivityCounts,processItemActivity} from '../src/client/stream-view-model.js';
import {thoughtIsStreaming} from '../src/client/thought-model.js';

// Replace only the Host React hook boundary. The evaluated hook body is the
// production source, including its layout-effect commit semantics.
const url=new URL('../src/client/transcript.js',import.meta.url),source=readFileSync(url,'utf8');
const start=source.indexOf('function useTranscriptEntries(items,turns,finalResponses) {');
const end=source.indexOf('\nfunction sameTranscript',start);
assert.ok(start>=0&&end>start);
const executable=source.slice(0,end).replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+'\n[useTranscriptEntries,NestedTranscriptEntries,TranscriptView];';
const [useTranscriptEntries,NestedTranscriptEntries,TranscriptView]=runInThisContext(executable,{filename:url.href});
let active=null;
const React={
  useRef:initial=>active.useRef(initial),
  useMemo:(factory,deps)=>active.useMemo(factory,deps),
  useLayoutEffect:(effect,deps)=>active.useLayoutEffect(effect,deps),
  useEffect:()=>{},
  useState:initial=>active.useState(initial),
  useId:()=>active.useId(),
  useCallback:fn=>active.useCallback(fn),
  Fragment:'Fragment',
};
const h=(type,props,...children)=>({type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}});
const same=(left,right)=>left&&right&&left.length===right.length&&left.every((value,index)=>Object.is(value,right[index]));

function createRenderer(asComponent=false){
  let committed=[];
  return {render(items,turns,finalResponses){
    const pending=[];
    active={
      useRef(initial){
        const previous=committed[pending.length];
        const state=previous?.kind==='ref'?previous:{kind:'ref',value:{current:initial}};
        pending.push(state);return state.value;
      },
      useMemo(factory,deps){
        const previous=committed[pending.length];
        const state=previous?.kind==='memo'&&same(previous.deps,deps)?previous:{kind:'memo',value:factory(),deps};
        pending.push(state);return state.value;
      },
      useLayoutEffect(effect,deps){pending.push({kind:'layout',effect,deps});},
    };
    let entries;
    const previousReact=globalThis.React,previousEntries=globalThis.transcriptEntries,previousH=globalThis.h;
    globalThis.React=React;globalThis.transcriptEntries=transcriptEntries;globalThis.h=h;
    try{
      if(asComponent)entries=NestedTranscriptEntries({children:items,turns,finalResponses,ancestors:[],renderEntry:entry=>entry}).props.children;
      else entries=useTranscriptEntries(items,turns,finalResponses);
    }finally{
      active=null;
      if(previousReact===undefined)delete globalThis.React;else globalThis.React=previousReact;
      if(previousEntries===undefined)delete globalThis.transcriptEntries;else globalThis.transcriptEntries=previousEntries;
      if(previousH===undefined)delete globalThis.h;else globalThis.h=previousH;
    }
    return {entries,commit(){
      const before=committed;committed=pending;
      for(let index=0;index<committed.length;index++){
        const state=committed[index];
        if(state.kind==='layout'&&!same(before[index]?.deps,state.deps))state.effect();
      }
    }};
  }};
}

function renderLiveTranscript(items,turns,read,stateSlots=[],running=true){
  let id=0,stateIndex=0;
  active={
    useRef:initial=>({current:initial}),useMemo:factory=>factory(),useLayoutEffect:()=>{},
    useState:initial=>{const index=stateIndex++;if(!stateSlots[index])stateSlots[index]={value:typeof initial==='function'?initial():initial};return [stateSlots[index].value,next=>{stateSlots[index].value=typeof next==='function'?next(stateSlots[index].value):next;}];},useId:()=>`view-${id++}`,useCallback:fn=>fn,
  };
  const dependencies={React,h,transcriptEntries,transcriptPolicy,processGroupPresentation,completedResponseFinals,
    acpBuildChildMap,acpItemId,acpRootReply,settledTurnSummaries,settledTurnPresentation,processFocusProtection,processRunOpen,turnEndText,
    activeRootScope,actionLabel,processTreeSummary,processCategoryPresentation,processActivityCounts,processItemActivity,thoughtIsStreaming,
    Disclosure:'Disclosure',FlowIcon:'FlowIcon',NativeTurnSummary:'NativeTurnSummary',AcpToolCard:'AcpToolCard',historyAnchorAttributes:()=>({}),
    // No path of the conversation was reported by a tool in these renders, so the text of a reply is given no way to a file (path-mentions.js).
    reportedToolPaths:()=>new Set(),PathMention:'PathMention'};
  const previous=Object.fromEntries(Object.keys(dependencies).map(key=>[key,globalThis[key]]));Object.assign(globalThis,dependencies);
  try{const tree=TranscriptView({items,running,turns,preferences:{transcriptView:'standard'},t:key=>key,labels:{markdown:{}},
    openFile:()=>{},renderFactorySlot:()=>null,rootSessionId:'root',attachmentContext:null});return read(tree);}
  finally{active=null;for(const key of Object.keys(dependencies)){if(previous[key]===undefined)delete globalThis[key];else globalThis[key]=previous[key];}}
}

test('process identity commits at layout time and nested lists own independent refs',()=>{
  const first={type:'thought',key:'first',sessionId:'root',turnId:'turn',text:'first'};
  const second={type:'thought',key:'second',sessionId:'root',turnId:'turn',text:'second'};
  const third={type:'thought',key:'third',sessionId:'root',turnId:'turn',text:'third'};
  const input={type:'user',key:'input',sessionId:'root',turnId:'turn',text:'steer'};
  const top=createRenderer(),nested=createRenderer(true);
  const tail=top.render([second],{});tail.commit();
  const tailKey=tail.entries[0].key;
  const nestedTail=nested.render([second],{});nestedTail.commit();
  assert.equal(nestedTail.entries[0].key,tailKey);

  top.render([first,second],{}); // aborted: no layout commit
  const extended=top.render([second,third],{});
  assert.equal(extended.entries[0].key,tailKey);extended.commit();

  const split=top.render([second,input,third],{});
  assert.equal(split.entries.filter(entry=>entry.kind==='process').length,2);
  assert.ok(split.entries.filter(entry=>entry.kind==='process').every(entry=>entry.key!==tailKey));
  split.commit();

  const nestedExtended=nested.render([second,third],{});
  assert.equal(nestedExtended.entries.length,1);
  assert.equal(nestedExtended.entries[0].key,tailKey);
});

test('standard process headers stay visible for completed, tool-running and thinking groups, and none opens by itself',()=>{
  const turns={['["root","turn"]']:{status:'running',startSeq:1,startedAt:1000}};
  const parent={type:'tool',key:'g:2',sessionId:'root',turnId:'turn',tool:{toolCallId:'parent',sessionId:'root',turnId:'turn',kind:'read',status:'completed',title:'Read',seq:2}};
  const child={type:'thought',key:'g:3',sessionId:'root',turnId:'turn',parentToolCallId:'parent',text:'Reasoning',streaming:false};
  const groupOf=tree=>tree[0].props.children[1].props.children;
  renderLiveTranscript([parent,child],turns,tree=>{
    assert.equal(tree.length,1);const disclosure=groupOf(tree);
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.open,false);
    assert.equal(disclosure.props.flat,false);assert.equal(disclosure.props.scrollBody,true);
    assert.notEqual(disclosure.props.title,'flow.thinking');
    const [tool]=disclosure.props.children();const nested=tool.props.renderNested([child],[]);
    assert.equal(nested.type,NestedTranscriptEntries);assert.deepEqual(nested.props.children,[child]);
    assert.equal(disclosure.props.running,true,'the turn is still live between steps');assert.equal(disclosure.props.shimmer,true,'so its live summary keeps shimmering');
    assert.equal(disclosure.props.status,undefined);
  });
  const active={type:'tool',key:'g:4',sessionId:'root',turnId:'turn',tool:{toolCallId:'active',sessionId:'root',turnId:'turn',kind:'execute',status:'in_progress',title:'Run tests',seq:4}};
  renderLiveTranscript([parent,active,child],turns,tree=>{
    const disclosure=groupOf(tree);
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.open,false,'a step that runs does not open its group by itself, as in the app');
    assert.equal(disclosure.props.flat,false);assert.equal(disclosure.props.scrollBody,true);
    assert.equal(disclosure.props.title,'flow.stepProcess.commands','the heading names the running activity');
    assert.equal(disclosure.props.status,undefined,'the heading of a running step carries no state word');
    assert.equal(disclosure.props.running,true);assert.equal(disclosure.props.shimmer,true,'its live title is the activity, and shimmers');
  });
  const thinking={type:'thought',key:'g:5',sessionId:'root',turnId:'turn',text:'Reasoning',streaming:true,seq:5};
  renderLiveTranscript([thinking],turns,tree=>{
    const disclosure=groupOf(tree);
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.open,false,'a thought being written does not open its group by itself');
    assert.equal(disclosure.props.flat,false);assert.equal(disclosure.props.scrollBody,true);
    assert.equal(disclosure.props.title,'flow.stepProcess.thinking');assert.equal(disclosure.props.status,undefined);
    assert.equal(disclosure.props.running,true);assert.equal(disclosure.props.shimmer,true);
  });
  // A step that failed earlier is not counted beside the live title; the count returns to the heading once no step runs.
  const failed={type:'tool',key:'g:6',sessionId:'root',turnId:'turn',tool:{toolCallId:'failed',sessionId:'root',turnId:'turn',kind:'read',status:'failed',title:'Read config',seq:6}};
  const finished={...active,tool:{...active.tool,status:'completed'}};
  renderLiveTranscript([failed,active],turns,tree=>{
    assert.equal(groupOf(tree).props.title,'flow.stepProcess.commands');assert.equal(groupOf(tree).props.summary,'','while a step runs the heading is the live title alone');
  });
  renderLiveTranscript([failed,finished],turns,tree=>{
    assert.equal(groupOf(tree).props.title,'flow.stepProcess.thinkingNext');assert.equal(groupOf(tree).props.summary,'flow.hadFailures 1','with no step running, the heading tells of the failure as before');
    assert.equal(groupOf(tree).props.shimmer,true,'the group is still running, so the thinking title shimmers');
  });
});

test('a running group keeps only what the person chose: opened it stays open, closed it stays closed',()=>{
  const turns={['["root","turn"]']:{status:'running',startSeq:1,startedAt:1000}};
  const active={type:'tool',key:'g:4',sessionId:'root',turnId:'turn',tool:{toolCallId:'active',sessionId:'root',turnId:'turn',kind:'execute',status:'in_progress',title:'Run tests',seq:4}};
  const next={...active,key:'g:5',tool:{...active.tool,toolCallId:'next',status:'in_progress',title:'Run lint',seq:5}};
  const groupOf=tree=>tree[0].props.children[1].props.children;
  const stateSlots=[];let change;
  renderLiveTranscript([active],turns,tree=>{
    const disclosure=groupOf(tree);
    assert.equal(disclosure.props.open,false,'to begin with the group is closed, as in the app');change=disclosure.props.onOpenChange;
  },stateSlots);
  change(true);
  renderLiveTranscript([active],turns,tree=>{
    const disclosure=groupOf(tree);
    assert.equal(disclosure.props.open,true,'the person opened it: it stays open while the step runs');
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.status,undefined);change=disclosure.props.onOpenChange;
  },stateSlots);
  const done={...active,tool:{...active.tool,status:'completed'}};
  renderLiveTranscript([done],turns,tree=>{
    const disclosure=groupOf(tree);
    assert.equal(disclosure.props.open,true,'the step ended and none runs: the group stays as the person left it');change=disclosure.props.onOpenChange;
  },stateSlots);
  renderLiveTranscript([done,next],turns,tree=>{
    const disclosure=groupOf(tree);
    assert.equal(disclosure.props.open,true,'the next step began: still open');assert.equal(disclosure.props.title,'flow.stepProcess.commands','and the heading names the running activity');change=disclosure.props.onOpenChange;
  },stateSlots);
  change(false);
  renderLiveTranscript([done,next],turns,tree=>{
    const disclosure=groupOf(tree);
    assert.equal(disclosure.props.open,false,'the person closed it: it stays closed while the step runs');
    assert.equal(disclosure.props.hideTrigger,false,'its heading is still there to open it again');assert.equal(disclosure.props.title,'flow.stepProcess.commands');
  },stateSlots);
});

test('a turn that was stopped, interrupted or failed keeps its groups as the person left them, and its row is not a fold control',()=>{
  const done={type:'tool',key:'g:2',sessionId:'root',turnId:'turn',tool:{toolCallId:'done',sessionId:'root',turnId:'turn',kind:'execute',status:'completed',title:'Run tests',seq:2}};
  const thought={type:'thought',key:'g:3',sessionId:'root',turnId:'turn',text:'Reasoning',streaming:false};
  const groupOf=tree=>tree[0].props.children[1].props.children;
  for(const status of ['cancelled','interrupted','failed','error']){
    const turns={['["root","turn"]']:{status,startSeq:1,endSeq:4}};
    const stateSlots=[];let change;
    renderLiveTranscript([done,thought],turns,tree=>{
      const [summary,part]=tree[0].props.children;
      assert.equal(summary.props.collapsible,false,status+': the row is not a control');assert.equal(summary.props.open,true);assert.equal(summary.props.summary.status,status);
      assert.equal(tree[0].props.hidden,false);assert.equal(part.props.hidden,false,'the turn\u2019s groups stay in view');
      assert.equal(groupOf(tree).props.hideTrigger,false,'each group keeps its own heading');assert.equal(groupOf(tree).props.open,false,'as the person left it: closed');
      change=groupOf(tree).props.onOpenChange;
    },stateSlots,false);
    change(true);
    renderLiveTranscript([done,thought],turns,tree=>{
      assert.equal(groupOf(tree).props.open,true,status+': a group the person opened stays open');assert.equal(tree[0].props.children[1].props.hidden,false);
    },stateSlots,false);
  }
  // A completed turn alone folds at its end, under its row.
  const turns={['["root","turn"]']:{status:'completed',startSeq:1,endSeq:4,startedAt:1000,endedAt:2000}};
  renderLiveTranscript([done,thought],turns,tree=>{
    const [summary,part]=tree[0].props.children;
    assert.equal(summary.props.collapsible,true);assert.equal(summary.props.open,false,'a completed turn is folded under its row');
    assert.equal(tree[0].props.hidden,false);assert.equal(part.props.hidden,true);
  },[],false);
});
