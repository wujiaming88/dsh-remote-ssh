import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {transcriptEntries} from '../src/client/transcript-model.js';

// Replace only the Host React hook boundary. The evaluated hook body is the
// production source, including its layout-effect commit semantics.
const url=new URL('../src/client/transcript.js',import.meta.url),source=readFileSync(url,'utf8');
const start=source.indexOf('function useTranscriptEntries(items,turns,finalResponses) {');
const end=source.indexOf('\nfunction TranscriptView',start);
assert.ok(start>=0&&end>start);
const executable=source.slice(0,end).replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+'\n[useTranscriptEntries,NestedTranscriptEntries];';
const [useTranscriptEntries,NestedTranscriptEntries]=runInThisContext(executable,{filename:url.href});
let active=null;
const React={
  useRef:initial=>active.useRef(initial),
  useMemo:(factory,deps)=>active.useMemo(factory,deps),
  useLayoutEffect:(effect,deps)=>active.useLayoutEffect(effect,deps),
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
