import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';

const url=new URL('../src/client/transcript.js',import.meta.url),source=readFileSync(url,'utf8');
const start=source.indexOf('function SearchableHidden('),end=source.indexOf('\nfunction TranscriptView',start);
assert.ok(start>=0&&end>start);
const h=(type,props,...children)=>({type,props:{...props,...(children.length?{children}:{})}});
const executable=source.slice(0,end).replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+'\nSearchableHidden;';
const SearchableHidden=runInThisContext(executable,{filename:url.href});
function evaluate(hidden,options){
  const reveals=[],layouts=[],effects=[],refs=[];
  const React={useRef(initial){const value={current:initial};refs.push(value);return value;},useCallback:fn=>fn,
    useLayoutEffect:fn=>layouts.push(fn),useEffect:fn=>effects.push(fn)};
  const inside={},listeners=new Map(),attributes=new Map(),ownerDocument={activeElement:options.focused?inside:null};
  const element={ownerDocument,attributes,listeners,contains:node=>node===inside,
    setAttribute(name,value){attributes.set(name,value);},removeAttribute(name){attributes.delete(name);},
    addEventListener(name,fn){listeners.set(name,fn);},removeEventListener(name,fn){if(listeners.get(name)===fn)listeners.delete(name);}};
  const previousReact=globalThis.React,previousH=globalThis.h;globalThis.React=React;globalThis.h=h;
  try{SearchableHidden({hidden,onReveal:()=>reveals.push('reveal')});}finally{
    if(previousReact===undefined)delete globalThis.React;else globalThis.React=previousReact;
    if(previousH===undefined)delete globalThis.h;else globalThis.h=previousH;
  }
  refs[0].current=element;
  for(const effect of layouts)effect();const cleanups=effects.map(effect=>effect());
  return {reveals,element,cleanups};
}

test('searchable hiding retains a beforematch reveal path and cleans up its listener',()=>{
  const mounted=evaluate(true,{});
  assert.equal(mounted.element.attributes.get('hidden'),'until-found');assert.equal(mounted.reveals.length,0);
  mounted.element.listeners.get('beforematch')();assert.deepEqual(mounted.reveals,['reveal']);
  for(const cleanup of mounted.cleanups)cleanup();assert.equal(mounted.element.listeners.has('beforematch'),false);
});

test('completion cannot hide the subtree that currently owns keyboard focus',()=>{
  const mounted=evaluate(true,{focused:true});
  assert.deepEqual(mounted.reveals,['reveal']);assert.equal(mounted.element.attributes.has('hidden'),false);
});

test('expanding removes searchable hidden without emitting a spurious reveal',()=>{
  const mounted=evaluate(false,{});
  assert.equal(mounted.element.attributes.has('hidden'),false);assert.deepEqual(mounted.reveals,[]);
});
