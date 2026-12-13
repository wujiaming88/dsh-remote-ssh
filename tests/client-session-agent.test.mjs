import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const effects=[];
const react={
  useRef:initial=>({current:initial}),
  useEffect:fn=>{effects.push(fn);},
};
const h=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)});
globalThis.__dshClientAgentTest={react,shared:{h,NAMESPACE:'namespace'}};
registerHooks({resolve(specifier,context,next){
  if(specifier==='react')return{url:'dsh-test:agent-react',shortCircuit:true};
  if(specifier==='./shared.js'&&context.parentURL?.includes('/src/client/session-agent.js'))return{url:'dsh-test:agent-shared',shortCircuit:true};
  return next(specifier,context);
},load(url,context,next){
  if(url==='dsh-test:agent-react')return{format:'module',source:'export default globalThis.__dshClientAgentTest.react;',shortCircuit:true};
  if(url==='dsh-test:agent-shared')return{format:'module',source:"export const h=globalThis.__dshClientAgentTest.shared.h,NAMESPACE=globalThis.__dshClientAgentTest.shared.NAMESPACE;",shortCircuit:true};
  return next(url,context);
}});
const {RemoteSessionAgentMark,installSessionAgentMark,reconcileBlankSessionAgentMarks}=await import('../src/client/session-agent.js?icon-tests');

class FakeNode {
  constructor(){this.children=[];this.parentNode=null;this.dataset={};this.style={};this.attributes={};this.className='';}
  get firstChild(){return this.children[0]||null;}
  get previousSibling(){if(!this.parentNode)return null;const index=this.parentNode.children.indexOf(this);return index>0?this.parentNode.children[index-1]:null;}
  insertBefore(node,before){
    node.remove();const index=before?this.children.indexOf(before):-1;
    if(index<0)this.children.push(node);else this.children.splice(index,0,node);
    node.parentNode=this;return node;
  }
  remove(){if(!this.parentNode)return;const siblings=this.parentNode.children,index=siblings.indexOf(this);if(index>=0)siblings.splice(index,1);this.parentNode=null;}
  setAttribute(name,value){this.attributes[name]=value;}
}
// The mark of a row, where the plugin paints it: directly before the title, in the row. Nothing when no mark is there.
const markBefore=title=>title.previousSibling?.className==='rssh-agent-title-icon'?title.previousSibling:null;
// The app's title of a row, as the installed release names it (a class such as `JoiKIa_title`, which does not contain the letters the page searches for — there the page falls back on the row's second part).
const appTitle=()=>{const node=new FakeNode();node.className='row_title';return node;};
// The row's search, as the page's is: by the letters of a class, and never the plugin's own mark, whose name carries the same letters.
const searchRow=row=>selector=>selector.startsWith('[class*="_title_"]')?row.children.find(node=>node.className.includes('_title_')&&!node.className.includes('rssh-agent-title-icon'))||null:null;
function fixture(t,{withTitle=true,agent='claude'}={}){
  const previousDocument=globalThis.document,PreviousObserver=globalThis.MutationObserver;
  const observers=[],cleanups=[];
  // A row of the session list as the app draws it: a leading cell, then the title — which, for a row the app has not titled yet, is not there.
  const row=new FakeNode(),leading=new FakeNode();let title=null;
  row.children=[leading];leading.parentNode=row;row.querySelector=searchRow(row);
  if(withTitle){title=appTitle();row.children.push(title);title.parentNode=row;}
  const marker=new FakeNode();marker.closest=selector=>selector==='[role="treeitem"]'?row:null;
  globalThis.document={createElement:()=>new FakeNode()};
  globalThis.MutationObserver=class{
    constructor(callback){this.callback=callback;this.disconnected=false;observers.push(this);}
    observe(target,options){this.target=target;this.options=options;}
    disconnect(){this.disconnected=true;}
    trigger(){if(!this.disconnected)this.callback([],this);}
  };
  const tree=RemoteSessionAgentMark({sessionId:'session-real',useRemoteSessionStatuses:read=>read({byId:{'session-real':{agent}}})});
  tree.props.ref.current=marker;
  for(const effect of effects.splice(0)){const cleanup=effect();if(typeof cleanup==='function')cleanups.push(cleanup);}
  t.after(()=>{
    for(const cleanup of cleanups.reverse())cleanup();
    globalThis.document=previousDocument;globalThis.MutationObserver=PreviousObserver;
  });
  // The app replaces the row's title, or takes it away: the rest of the row, the plugin's mark among it, stays where it is.
  return{row,marker,observers,cleanups,getTitle:()=>title,setTitle(value){
    const at=row.children.indexOf(title);
    if(value){value.parentNode=row;if(at<0)row.children.push(value);else row.children[at]=value;}
    else if(at>=0)row.children.splice(at,1);
    title=value;
  }};
}

test('agent icon appears when the native title mounts after the trailing marker',t=>{
  const f=fixture(t,{withTitle:false});
  assert.equal(f.observers.length,1);assert.equal(f.observers[0].target,f.row);assert.deepEqual(f.observers[0].options,{childList:true,subtree:true});
  const title=appTitle();f.setTitle(title);f.observers[0].trigger();
  assert.equal(title.children.length,0,'the title itself is left as the app drew it');assert.equal(title.previousSibling.className,'rssh-agent-title-icon');assert.equal(title.previousSibling.parentNode,f.row,'the mark stands in the row, directly before the title');assert.equal(title.dataset.rsshAgent,'claude');assert.match(title.previousSibling.style.maskImage,/^url\(/);
});

test('native title replacement reattaches the same icon without duplicating it',t=>{
  const f=fixture(t),original=f.getTitle(),icon=original.previousSibling;assert.ok(icon);
  const replacement=appTitle();f.setTitle(replacement);f.observers[0].trigger();
  assert.equal(replacement.previousSibling,icon);assert.equal(replacement.children.length,0);assert.equal(original.dataset.rsshAgent,undefined);
  assert.equal(f.row.children.filter(node=>node===icon).length,1,'the mark stands in the row once');assert.equal(replacement.parentNode,f.row);
  f.observers[0].trigger();assert.equal(replacement.children.length,0);assert.equal(f.row.children.filter(node=>node===icon).length,1);
});

test('native text updates that remove the icon are repaired and disposal stays final',t=>{
  const f=fixture(t),title=f.getTitle(),icon=title.previousSibling;assert.ok(icon);
  // A change in the row that takes the mark out of it.
  f.row.children=f.row.children.filter(node=>node!==icon);icon.parentNode=null;f.observers[0].trigger();assert.equal(title.previousSibling,icon);
  for(const cleanup of f.cleanups.reverse())cleanup();
  assert.equal(icon.parentNode,null);assert.equal(title.dataset.rsshAgent,undefined);assert.equal(f.observers[0].disconnected,true);
  f.observers[0].trigger();assert.equal(title.children.length,0);assert.equal(markBefore(title),null);assert.equal(f.row.children.length,2,'the row is as the app drew it');
});

test('blank bound rows receive their agent icon before any prompt and relinquish it to the native slot',t=>{
  const previousDocument=globalThis.document;globalThis.document={createElement:()=>new FakeNode()};t.after(()=>{globalThis.document=previousDocument;});
  const title=appTitle(),row=new FakeNode();row.children=[new FakeNode(),title];row.children.forEach(node=>{node.parentNode=row;});row.querySelector=searchRow(row);
  const root={querySelector:selector=>selector==='[data-row-key="session:fresh"]'?row:null};
  const sessions={fresh:{blank:true}},entries={fresh:{agent:'codex',status:'idle'}},owned=new Map();
  reconcileBlankSessionAgentMarks({root,sessions,entries,owned});
  // The mark stands in the row before the title; the title keeps only what the app put in it.
  assert.equal(title.previousSibling.className,'rssh-agent-title-icon');assert.equal(title.dataset.rsshAgent,'codex');assert.match(title.previousSibling.style.maskImage,/^url\(/);assert.equal(owned.size,1);
  assert.equal(row.children.length,3,'the leading cell, the mark, the title');assert.equal(row.children[1].parentNode,row);assert.equal(title.children.length,0);
  reconcileBlankSessionAgentMarks({root,sessions,entries,owned});assert.equal(row.children.length,3);assert.equal(title.children.length,0);
  const codexMask=title.previousSibling.style.maskImage;entries.fresh={agent:'claude',status:'idle'};reconcileBlankSessionAgentMarks({root,sessions,entries,owned});
  assert.equal(title.dataset.rsshAgent,'claude');assert.notEqual(title.previousSibling.style.maskImage,codexMask);assert.equal(row.children.length,3);assert.equal(title.children.length,0);
  // A change in the row that takes the mark out of it: it is painted again, before the title.
  const removed=title.previousSibling;row.children=row.children.filter(node=>node!==removed);removed.parentNode=null;reconcileBlankSessionAgentMarks({root,sessions,entries,owned});
  assert.equal(title.previousSibling.className,'rssh-agent-title-icon');assert.equal(title.dataset.rsshAgent,'claude');assert.equal(row.children.length,3);
  sessions.fresh.blank=false;reconcileBlankSessionAgentMarks({root,sessions,entries,owned});assert.equal(owned.size,0);assert.equal(title.previousSibling.className,'rssh-agent-title-icon');
  sessions.fresh.blank=true;reconcileBlankSessionAgentMarks({root,sessions,entries,owned});assert.equal(owned.size,1);
  reconcileBlankSessionAgentMarks({root,sessions,entries:{},owned});assert.equal(markBefore(title),null,'the mark is taken away');assert.equal(title.dataset.rsshAgent,undefined);assert.equal(row.children.length,2,'and the row is as the app drew it');
});

test('agent mark remains a trailing slot and never registers a leading cell',()=>{
  const calls=[],registrations=[];
  const dispose=installSessionAgentMark({slots:{inject(name,fn){calls.push(name);return fn();},register(options,component){registrations.push({options,component});return()=>{};}}},{});
  assert.deepEqual(calls,['sidebar.session.row.trailing']);assert.equal(registrations[0].options.id,'remote-ssh.agent');assert.equal(registrations[0].options.order,-100);const entry=registrations[0].component({});const drawn=typeof entry.type?.prototype?.render==='function'?new entry.type(entry.props).render():entry;assert.equal(drawn.type,RemoteSessionAgentMark,'the entry registered is the agent mark, drawn through the guard');assert.equal(typeof dispose,'function');
});

test('an agent whose mark is the official picture has it drawn by the stylesheet, in its own colours and with no mask over it; one whose mark is a mask has that and nothing else',t=>{
  const hers=fixture(t,{agent:'hermes'}),picture=hers.getTitle().previousSibling;
  assert.equal(hers.getTitle().dataset.rsshAgent,'hermes');
  assert.equal(picture.className,'rssh-agent-title-icon');assert.equal(picture.style.display,'','the mark is shown');
  assert.equal(picture.dataset.rsshMark,'image','and the stylesheet is told to draw the picture');
  assert.equal(picture.style.maskImage,'');assert.equal(picture.style.webkitMaskImage,'','with no mask over it');
  const his=fixture(t,{agent:'claude'}),mask=his.getTitle().previousSibling;
  assert.equal(mask.dataset.rsshMark,undefined,'a one-colour mark carries no picture');
  assert.match(mask.style.maskImage,/^url\("data:image\/svg\+xml,/);assert.equal(mask.style.display,'');
});
