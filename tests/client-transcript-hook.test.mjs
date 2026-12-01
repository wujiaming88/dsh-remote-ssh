import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {transcriptEntries,completedResponseFinals} from '../src/client/transcript-model.js';
import {visibleThoughtItems} from '../src/client/thought-model.js';
import {acpBuildChildMap,acpItemId,acpRootReply} from '../src/client/presentation.js';

// Replace only the Host React hook boundary. The evaluated hook body is the
// production source, including its layout-effect commit semantics.
const url=new URL('../src/client/transcript.js',import.meta.url),source=readFileSync(url,'utf8');
const start=source.indexOf('function useTranscriptEntries(items,turns,finalResponses) {');
const end=source.indexOf('\nfunction TranscriptView',start);
assert.ok(start>=0&&end>start);
const executable=source.slice(0,end).replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+'\n[useTranscriptEntries,NestedTranscriptEntries,useTranscriptRoots];';
const [useTranscriptEntries,NestedTranscriptEntries,useTranscriptRoots]=runInThisContext(executable,{filename:url.href});
let active=null;
const React={
  useRef:initial=>active.useRef(initial),
  useMemo:(factory,deps)=>active.useMemo(factory,deps),
  useLayoutEffect:(effect,deps)=>active.useLayoutEffect(effect,deps),
};
const h=(type,props,...children)=>({type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}});
const same=(left,right)=>left&&right&&left.length===right.length&&left.every((value,index)=>Object.is(value,right[index]));

function createRenderer(asComponent=false,asRoots=false){
  let committed=[];
  return {render(items,turns,finalResponses,running=false){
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
    let entries,projection;
    const dependencies={React,transcriptEntries,h,visibleThoughtItems,acpBuildChildMap,acpItemId,acpRootReply,completedResponseFinals};
    const previous=Object.fromEntries(Object.keys(dependencies).map(key=>[key,globalThis[key]]));Object.assign(globalThis,dependencies);
    try{
      if(asComponent)entries=NestedTranscriptEntries({children:items,turns,finalResponses,ancestors:[],renderEntry:entry=>entry}).props.children;
      else if(asRoots){projection=useTranscriptRoots(items,running,turns);entries=projection.entries;}
      else entries=useTranscriptEntries(items,turns,finalResponses);
    }finally{
      active=null;
      for(const key of Object.keys(dependencies)){if(previous[key]===undefined)delete globalThis[key];else globalThis[key]=previous[key];}
    }
    return {entries,projection,commit(){
      const before=committed;committed=pending;
      for(let index=0;index<committed.length;index++){
        const state=committed[index];
        if(state.kind==='layout'&&!same(before[index]?.deps,state.deps))state.effect();
      }
    }};
  }};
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

test('root projection filters the duplicate live tail and shares authoritative final metadata',()=>{
  const scope=JSON.stringify(['root','turn']);
  const working={type:'assistant',key:'g:2',sessionId:'root',turnId:'turn',text:'Working',seq:2,lastSeq:2};
  const tail={type:'thought',key:'g:3',sessionId:'root',turnId:'turn',text:'正在构思',streaming:true,seq:3};
  const renderer=createRenderer(false,true);
  const live=renderer.render([working,tail],{[scope]:{status:'running'}},undefined,true);
  assert.equal(live.entries.length,1);assert.equal(live.entries[0].item,working);
  assert.equal(live.projection.built.known[tail.key],undefined);assert.equal(live.projection.copyableResponses.size,0);live.commit();
  const final={type:'assistant',key:'g:4',sessionId:'root',turnId:'turn',text:'Done',seq:4,lastSeq:4};
  const settled=renderer.render([working,final],{[scope]:{status:'completed',endSeq:5}},undefined,false);
  assert.equal(settled.projection.finalResponses.get(scope).key,'g:4');assert.equal(settled.projection.copyableResponses.has('g:4'),true);
  assert.equal(settled.entries.at(-1).finalResponse,true);settled.commit();
});
