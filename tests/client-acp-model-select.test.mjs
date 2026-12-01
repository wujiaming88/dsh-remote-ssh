import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {menuInitialFocus} from '../src/client/ui-pure.js';

const h=(type,props,...children)=>({type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}});
Object.assign(globalThis,{h,NativeIcon:'NativeIcon',ui:{Button:'Button',Menu:'Menu',IconChevronDownOutlineRegular:'ChevronDown'}});
const url=new URL('../src/client/acp-model-select.js',import.meta.url),source=readFileSync(url,'utf8');
const executable=source.replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+'\nAcpModelSelect;';
const AcpModelSelect=runInThisContext(executable,{filename:url.href});
function harness(props){
  const states=[];let index=0;
  const React={Fragment:'Fragment',useState(initial){const at=index++;if(!(at in states))states[at]=initial;return [states[at],next=>{states[at]=typeof next==='function'?next(states[at]):next;}];}};
  const document={activeElement:null};
  return {document,render(){globalThis.React=React;index=0;return AcpModelSelect(props);},focus(tree){
    const options=tree.props.items.map(item=>({id:item.id,getAttribute(name){
      if(name==='data-menu-item-id')return String(item.id);
      if(name==='aria-checked')return item.id===tree.props.selectedId?'true':null;
      return null;
    },focus(){document.activeElement=this;}}));
    menuInitialFocus(options,tree.props.focusItemId)?.focus({preventScroll:true});
  }};
}
const props=()=>({label:'模型',configId:'model',value:'m1',options:[{id:'m1',label:'kimi-k3.1-pro (Volcano Engine)'},{id:'m2',label:'gpt-5.2'}],
  reasoning:{label:'推理强度',configId:'reasoning',value:'high',disabled:false,options:[{id:'high',label:'High'},{id:'xhigh',label:'Xhigh'}]},onChange:()=>{}});
const event=()=>({defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;}});

test('ACP model and effort share one trigger and drill into independent protocol choices',()=>{
  const calls=[],h=harness({...props(),onChange:(...args)=>calls.push(args)});let tree=h.render();
  assert.equal(tree.type,'Menu');assert.equal(tree.props.open,false);assert.equal(tree.props.items.length,2);
  const trigger=tree.props.anchor;
  assert.equal(trigger.props.title,'kimi-k3.1-pro (Volcano Engine) · High');
  assert.match(trigger.props['aria-label'],/模型 \/ 推理强度/);assert.equal(trigger.props['aria-haspopup'],'menu');
  assert.equal(trigger.props.children[1].props.children,'kimi-k3.1-pro (Volcano Engine)');
  assert.equal(trigger.props.children[2].props.children,'High');
  trigger.props.onClick();tree=h.render();assert.equal(tree.props.open,true);assert.equal(tree.props.focusKey,'root');
  assert.equal(tree.props.items[0].label,'模型');assert.equal(tree.props.items[1].label,'推理强度');
  let intent=event();tree.props.items[0].onClick(intent);assert.equal(intent.defaultPrevented,true);tree=h.render();
  assert.equal(tree.props.focusKey,'models');assert.equal(tree.props.selectedId,'m1');assert.equal(tree.props.items.length,2);
  tree.props.onSelect('m2');tree=h.render();assert.deepEqual(calls,[['model','m2']]);assert.equal(tree.props.open,false);assert.equal(tree.props.focusKey,'root');
  tree.props.anchor.props.onClick();tree=h.render();intent=event();tree.props.items[1].onClick(intent);tree=h.render();
  assert.equal(tree.props.focusKey,'reasoning');assert.equal(tree.props.selectedId,'high');
  tree.props.onSelect('xhigh');tree=h.render();assert.deepEqual(calls,[['model','m2'],['reasoning','xhigh']]);assert.equal(tree.props.open,false);
});

test('drilled Escape and Shift+Tab restore the actual reasoning root-cell focus',()=>{
  const calls=[],h=harness({...props(),onChange:(...args)=>calls.push(args)});let tree=h.render();
  tree.props.anchor.props.onClick();tree=h.render();h.focus(tree);assert.equal(h.document.activeElement.id,'__models');
  tree.props.items[1].onClick(event());tree=h.render();h.focus(tree);assert.equal(h.document.activeElement.id,'high');
  let intent={...event(),key:'Escape'};tree.props.onKeyDown(intent);tree=h.render();h.focus(tree);
  assert.equal(intent.defaultPrevented,true);assert.equal(intent.stopped,true);assert.equal(tree.props.open,true);assert.equal(tree.props.focusKey,'root');
  assert.equal(h.document.activeElement.id,'__reasoning');
  tree.props.items[1].onClick(event());tree=h.render();h.focus(tree);assert.equal(tree.props.focusKey,'reasoning');
  intent={...event(),key:'Tab',shiftKey:true};tree.props.onKeyDown(intent);tree=h.render();h.focus(tree);
  assert.equal(tree.props.focusKey,'root');assert.equal(tree.props.open,true);assert.equal(h.document.activeElement.id,'__reasoning');
  tree.props.items[h.document.activeElement.id==='__reasoning'?1:0].onClick(event());tree=h.render();
  assert.equal(tree.props.focusKey,'reasoning');assert.deepEqual(calls,[]);
  tree.props.onClose();tree=h.render();assert.equal(tree.props.open,false);assert.equal(tree.props.focusKey,'root');
});

test('model-only agents retain one menu row and locked controls stay disabled',()=>{
  const base=props();delete base.reasoning;
  const h=harness({...base,disabled:true});const tree=h.render();
  assert.equal(tree.props.items.length,1);assert.equal(tree.props.anchor.props.disabled,true);
  assert.equal(tree.props.anchor.props.children[2],null);assert.equal(tree.props.anchor.props['aria-expanded'],false);
});
