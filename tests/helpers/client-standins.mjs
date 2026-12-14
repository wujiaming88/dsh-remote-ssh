// Stand-ins through which the real client components are driven in a test, as tests/client-files.test.mjs and
// tests/client-session-actions.test.mjs drive theirs: a React whose hooks are scheduled by hand, and a transport
// that stands in for the client's own `api()` — the one place a request is made — so that a request can be made to
// fail outright, which the real `api()` never does (it answers a failure as data).
// A stand-in that throws is therefore not a failure the app can meet: what it can meet is an answer, well-formed or not,
// and is given to the real `api()` through `globalThis.fetch`.
//
// Import this module before the client modules are imported: it registers the hooks they are loaded through.
import {registerHooks,createRequire} from 'node:module';
import assert from 'node:assert/strict';

// The app's interface primitives, which the page asks for by name at run time (src/client/ui-primitives.js) and the real
// package of which needs a window: under plain node the specifier — the app's table answers the bare package name with the same
// exports — is given the stand-in of ui-primitives-standin.mjs. Two switches say how the asking goes, read while the test runs:
// `missing`, set before the page asks, makes the request throw as the app's table does when it has no such module;
// `renderError` is what every component of the stand-in throws when drawn.
export const UI_PRIMITIVES='@deepseek-ai/dsh-client-ui-primitives/client';
const UI_PRIMITIVES_URL=new URL('./ui-primitives-standin.mjs',import.meta.url).href;

const contexts=[],drawn=[];let active=null;
const newContext=()=>{const context={slots:[],effects:[],cursor:0,changed:false};drawn.push(context);return context;};
const changedDeps=(before,after)=>before===undefined||after===undefined||before.length!==after.length||before.some((value,index)=>value!==after[index]);
const element=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity).filter(child=>child!==null&&child!==undefined&&child!==false)});
export const React={
  Fragment:'Fragment',createElement:element,
  // Enough of a class component for a module that declares one. A class is drawn as React draws one (mount): the instance of a
  // context is kept across its passes, so its state stays. What React does when a child throws — asking the nearest boundary for
  // the state its error gives, then drawing the boundary again — is done by a test on that instance (tests/client-native-body.test.mjs).
  Component:class Component{constructor(props){this.props=props;}},
  isValidElement:value=>!!value&&typeof value==='object'&&'type' in value,
  forwardRef:render=>({render}),memo:component=>component,cloneElement:(node,props)=>element(node.type,{...node.props,...props},...(node.children||[])),
  useState(initial){const i=active.cursor++,context=active;context.slots[i]??={value:typeof initial==='function'?initial():initial};return[context.slots[i].value,value=>{context.slots[i].value=typeof value==='function'?value(context.slots[i].value):value;context.changed=true;}];},
  useRef(initial){const i=active.cursor++;active.slots[i]??={current:initial};return active.slots[i];},
  useMemo(factory,deps){const i=active.cursor++;const old=active.slots[i];if(!old||changedDeps(old.deps,deps))active.slots[i]={deps,value:factory()};return active.slots[i].value;},
  useCallback(callback,deps){return React.useMemo(()=>callback,deps);},
  useId(){const i=active.cursor++;active.slots[i]??={value:'r'+i};return active.slots[i].value;},
  // A context reads as its default value: the stand-in draws no provider tree, and a tooltip drawn under this React has no ancestor to suppress.
  createContext:defaultValue=>({defaultValue,Provider:'Provider',Consumer:'Consumer'}),useContext:context=>context?.defaultValue,
  useSyncExternalStore(subscribe,getSnapshot){const i=active.cursor++,context=active;context.slots[i]??={off:null};if(!context.slots[i].off)context.slots[i].off=subscribe(()=>{context.changed=true;});return getSnapshot();},
};
for(const name of ['useEffect','useLayoutEffect'])React[name]=(fn,deps)=>{const i=active.cursor++;const old=active.slots[i];
  if(!old||changedDeps(old.deps,deps)){const context=active;context.slots[i]={deps,cleanup:old?.cleanup};context.effects.push(()=>{context.slots[i].cleanup?.();context.slots[i].cleanup=fn();});}};

const isClass=component=>typeof component==='function'&&!!component.prototype&&typeof component.prototype.render==='function';
// Draws a component until its state settles: each pass runs what the effects queued, as a browser would commit them.
// A component drawn inside another gets a context of its own, so the two never share a hook slot. A class component is drawn
// through an instance kept for that context; its setState asks for another pass.
export function mount(component,props,context=newContext()){
  let tree,limit=80;
  contexts.push(context);
  try{do{context.changed=false;context.cursor=0;active=context;tree=isClass(component)?drawClass(component,props,context):component(props);for(const run of context.effects.splice(0))run();}while(context.changed&&--limit>0);}
  finally{contexts.pop();active=contexts.at(-1)||null;}
  if(limit<=0)throw new Error('the component did not settle');
  return tree;
}
function drawClass(component,props,context){
  context.classes??=new Map();
  let instance=context.classes.get(component);
  if(!instance){instance=new component(props);context.classes.set(component,instance);}else instance.props=props;
  instance.setState=(update,callback)=>{Object.assign(instance.state,typeof update==='function'?update(instance.state,instance.props):update);context.changed=true;callback?.();};
  return instance.render();
}
export {isClass};
export const newHooks=()=>newContext();
export const unmountAll=()=>{for(const context of drawn.splice(0))for(const slot of context.slots)try{slot.off?.();slot.cleanup?.();}catch{}};
export const inside=node=>typeof node?.type==='function'?mount(node.type,node.props):node;
export const nodes=(node,predicate,found=[])=>{
  if(!node||typeof node!=='object')return found;
  if(predicate(node))found.push(node);
  for(const child of node.children||[])nodes(child,predicate,found);
  for(const value of Object.values(node.props||{}))if(value&&typeof value==='object')nodes(value,predicate,found);
  return found;
};
export const text=node=>typeof node==='string'||typeof node==='number'?String(node):(node?.children||[]).map(text).join('');

globalThis.__ecStandins={react:React,api:null,primitives:{missing:false,renderError:null,delegate:{}}};
registerHooks({
  resolve(specifier,context,next){return specifier==='react'?{url:'dsh-test:react',shortCircuit:true}
    :specifier===UI_PRIMITIVES||specifier===UI_PRIMITIVES.slice(0,-'/client'.length)?{url:UI_PRIMITIVES_URL,shortCircuit:true}:next(specifier,context);},
  load(url,context,next){
    if(url==='dsh-test:react')return{format:'module',shortCircuit:true,source:'const R=globalThis.__ecStandins.react;export default R;export const Fragment=R.Fragment,createElement=R.createElement,isValidElement=R.isValidElement,forwardRef=R.forwardRef,memo=R.memo,cloneElement=R.cloneElement,useState=R.useState,useRef=R.useRef,useMemo=R.useMemo,useCallback=R.useCallback,useId=R.useId,useSyncExternalStore=R.useSyncExternalStore,useEffect=R.useEffect,useLayoutEffect=R.useLayoutEffect;'};
    if(url.endsWith('/src/client/api.js')){
      // The transport is replaced through this one assignment: every module of the client calls this same `api`.
      const loaded=next(url,context),source=typeof loaded.source==='string'?loaded.source:Buffer.from(loaded.source).toString('utf8');
      return{...loaded,source:source+'\nconst answered=api;api=(...args)=>globalThis.__ecStandins.api?globalThis.__ecStandins.api(...args):answered(...args);\n'};
    }
    // A style sheet has nothing to give a test.
    if(url.endsWith('.css'))return{format:'module',source:'export default "";',shortCircuit:true};
    return next(url,context);
  },
});

// The page asks for the primitives with a bare `require(...)`, which in the bundle is the module table's. Under plain node a bare
// `require` is whatever globalThis.require is, so the tests are given one that answers that name through the hooks above — or, with
// `missing` set, refuses it as the app's table does — and leaves any other name to node's own require.
const fromHere=createRequire(import.meta.url);
globalThis.require??=(name)=>{
  if(name===UI_PRIMITIVES&&globalThis.__ecStandins.primitives.missing)throw new Error(`require("${name}") missed the module table — not a materialized module, and no registered package factory`);
  return fromHere(name);
};

// What a page gives the client: enough of `document` and `window` for what registers listeners and looks for elements.
export function page(){
  const listeners=new Map(),frames=[];
  const document={visibilityState:'visible',head:{appendChild(){}},querySelector:()=>null,createElement:()=>({set textContent(value){},remove(){}}),
    addEventListener(type,fn){listeners.set(type,[...(listeners.get(type)||[]),fn]);},removeEventListener(type,fn){listeners.set(type,(listeners.get(type)||[]).filter(value=>value!==fn));}};
  const window={addEventListener(){},removeEventListener(){},getSelection:()=>null,innerWidth:1200};
  const globals={document,window,requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame:()=>{}};
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
  // The frames a browser would paint are run when a test asks for them.
  return{document,window,frames,flushFrames(){for(const fn of frames.splice(0))fn();}};
}
// Every rejection nobody handles, from the moment this is called until the test ends.
export function rejections(t){
  const seen=[],listener=reason=>seen.push(reason);
  process.on('unhandledRejection',listener);t.after(()=>process.off('unhandledRejection',listener));
  // A rejection nobody handles is reported once the microtasks of the turn have run.
  return async()=>{await new Promise(resolve=>setImmediate(resolve));assertNone(seen);};
}
function assertNone(seen){assert.deepEqual(seen.map(reason=>String(reason?.message||reason)),[],'no rejection is left unhandled');}
export const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
