import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {transcriptEntries,transcriptPolicy,processGroupPresentation,completedResponseFinals} from '../src/client/transcript-model.js';
import {acpBuildChildMap,acpItemId,acpRootReply} from '../src/client/presentation.js';
import {settledTurnSummaries,settledTurnPresentation,processFocusProtection,processRunOpen} from '../src/client/turn-summary-model.js';
import {activeRootScope,actionLabel,processTreeSummary,processCategoryPresentation,processItemActivity} from '../src/client/stream-view-model.js';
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

function renderLiveTranscript(items,turns,read,stateSlots=[]){
  let id=0,stateIndex=0;
  active={
    useRef:initial=>({current:initial}),useMemo:factory=>factory(),useLayoutEffect:()=>{},
    useState:initial=>{const index=stateIndex++;if(!stateSlots[index])stateSlots[index]={value:typeof initial==='function'?initial():initial};return [stateSlots[index].value,next=>{stateSlots[index].value=typeof next==='function'?next(stateSlots[index].value):next;}];},useId:()=>`view-${id++}`,useCallback:fn=>fn,
  };
  const dependencies={React,h,transcriptEntries,transcriptPolicy,processGroupPresentation,completedResponseFinals,
    acpBuildChildMap,acpItemId,acpRootReply,settledTurnSummaries,settledTurnPresentation,processFocusProtection,processRunOpen,
    activeRootScope,actionLabel,processTreeSummary,processCategoryPresentation,processItemActivity,thoughtIsStreaming,
    Disclosure:'Disclosure',FlowIcon:'FlowIcon',AcpToolCard:'AcpToolCard',historyAnchorAttributes:()=>({}),
    // No path of the conversation was reported by a tool in these renders, so the text of a reply is given no way to a file (path-mentions.js).
    reportedToolPaths:()=>new Set(),PathMention:'PathMention'};
  const previous=Object.fromEntries(Object.keys(dependencies).map(key=>[key,globalThis[key]]));Object.assign(globalThis,dependencies);
  try{const tree=TranscriptView({items,running:true,turns,preferences:{transcriptView:'standard'},t:key=>key,labels:{markdown:{}},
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

test('standard process headers stay visible for completed, tool-running and thinking groups',()=>{
  const turns={['["root","turn"]']:{status:'running',startSeq:1,startedAt:1000}};
  const parent={type:'tool',key:'g:2',sessionId:'root',turnId:'turn',tool:{toolCallId:'parent',sessionId:'root',turnId:'turn',kind:'read',status:'completed',title:'Read',seq:2}};
  const child={type:'thought',key:'g:3',sessionId:'root',turnId:'turn',parentToolCallId:'parent',text:'Reasoning',streaming:false};
  renderLiveTranscript([parent,child],turns,tree=>{
    assert.equal(tree.length,1);const disclosure=tree[0].props.children[1].props.children;
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.open,false);
    assert.equal(disclosure.props.flat,false);assert.equal(disclosure.props.scrollBody,true);
    assert.notEqual(disclosure.props.title,'flow.thinking');
    const [tool]=disclosure.props.children();const nested=tool.props.renderNested([child],[]);
    assert.equal(nested.type,NestedTranscriptEntries);assert.deepEqual(nested.props.children,[child]);
  });
  const active={type:'tool',key:'g:4',sessionId:'root',turnId:'turn',tool:{toolCallId:'active',sessionId:'root',turnId:'turn',kind:'execute',status:'in_progress',title:'Run tests',seq:4}};
  renderLiveTranscript([parent,active,child],turns,tree=>{
    const disclosure=tree[0].props.children[1].props.children;
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.open,true);
    assert.equal(disclosure.props.flat,false);assert.equal(disclosure.props.scrollBody,true);
    assert.equal(disclosure.props.title,'Run tests');assert.equal(disclosure.props.status,'acp.running');
  });
  const thinking={type:'thought',key:'g:5',sessionId:'root',turnId:'turn',text:'Reasoning',streaming:true,seq:5};
  renderLiveTranscript([thinking],turns,tree=>{
    const disclosure=tree[0].props.children[1].props.children;
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.open,true);
    assert.equal(disclosure.props.flat,false);assert.equal(disclosure.props.scrollBody,true);
    assert.equal(disclosure.props.title,'flow.thinking');assert.equal(disclosure.props.status,'acp.running');
  });
});

test('a running process keeps its header but honors explicit collapse and reopen',()=>{
  const turns={['["root","turn"]']:{status:'running',startSeq:1,startedAt:1000}};
  const active={type:'tool',key:'g:4',sessionId:'root',turnId:'turn',tool:{toolCallId:'active',sessionId:'root',turnId:'turn',kind:'execute',status:'in_progress',title:'Run tests',seq:4}};
  const stateSlots=[];let change;
  renderLiveTranscript([active],turns,tree=>{
    const disclosure=tree[0].props.children[1].props.children;
    assert.equal(disclosure.props.open,true);assert.equal(disclosure.props.status,'acp.running');change=disclosure.props.onOpenChange;
  },stateSlots);
  change(false);
  renderLiveTranscript([active],turns,tree=>{
    const disclosure=tree[0].props.children[1].props.children;
    assert.equal(disclosure.props.open,false,'explicit collapse must survive the running rerender');
    assert.equal(disclosure.props.hideTrigger,false);assert.equal(disclosure.props.status,'acp.running');change=disclosure.props.onOpenChange;
  },stateSlots);
  change(true);
  renderLiveTranscript([active],turns,tree=>{
    const disclosure=tree[0].props.children[1].props.children;
    assert.equal(disclosure.props.open,true);assert.equal(disclosure.props.status,'acp.running');
  },stateSlots);
});
