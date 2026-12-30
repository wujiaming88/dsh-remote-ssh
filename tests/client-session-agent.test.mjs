import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';

// The Agent's mark of a Session's row, as the plugin decides it (src/client/session-status.js): which Agent's mark a row
// shows, and what the row's component hands to React for it. React and the plugin's own element factory are stood in, so
// what is looked at is the tree the component builds — never a DOM, for the plugin no longer searches or watches the
// app's rows: the mark is drawn in the leading cell the Sidebar gives the row, through the seat it registers.
const h=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity).filter(child=>child!==null&&child!==undefined&&child!==false)});
const StateDot='StateDot';
globalThis.__dshClientAgentTest={h,ui:{StateDot},NAMESPACE:'namespace'};
registerHooks({resolve(specifier,context,next){
  if(specifier==='react')return{url:'dsh-test:agent-react',shortCircuit:true};
  if(specifier==='./shared.js'&&(context.parentURL||'').includes('/src/client/'))return{url:'dsh-test:agent-shared',shortCircuit:true};
  return next(specifier,context);
},load(url,context,next){
  if(url==='dsh-test:agent-react')return{format:'module',source:'export default {};',shortCircuit:true};
  if(url==='dsh-test:agent-shared')return{format:'module',source:"const s=globalThis.__dshClientAgentTest;export const h=s.h,ui=s.ui,NAMESPACE=s.NAMESPACE;",shortCircuit:true};
  return next(url,context);
}});
const {RemoteSessionStatus,RemoteSessionHoverStatus,installSessionStatus,sessionAgentPresentation}=await import('../src/client/session-status.js?agent-tests');
const source=readFileSync(new URL('../src/client/session-status.js',import.meta.url),'utf8');

// The row's component as the Sidebar's seat hands it the row: the row's Session, a Hook reading the plugin's one overview, and the plugin's words.
// The tree a component hands to React, with every component of the plugin's own drawn — as React draws it — so that what is looked at is what reaches the DOM.
const drawn=tree=>{if(!tree||typeof tree!=='object')return tree;if(typeof tree.type==='function')return drawn(tree.type(tree.props));return {...tree,children:(tree.children||[]).map(drawn)};};
const row=(entry,sessionId='s')=>drawn(RemoteSessionStatus({sessionId,useRemoteSessionStatuses:read=>read({byId:{[sessionId]:entry}}),t:key=>key}));
const entry=(status,agent,sessionId='s')=>({sessionId,status,...(agent?{agent}:{})});
const marks=tree=>tree.children.filter(child=>child.type==='span'&&child.props.className==='rssh-agent-mark');
const dots=tree=>tree.children.filter(child=>child.type===StateDot);

test('an Agent\u2019s mark is shown for a row only when the Host\u2019s entry for that very Session names an Agent whose mark is known',()=>{
  for(const agent of ['claude','codex','pi','traecli','hermes'])assert.deepEqual(sessionAgentPresentation(entry('idle',agent),'s'),{agent},agent);
  // The Host has said nothing of this Session, or what it said was of another.
  for(const none of [undefined,null,false,{},entry('idle','claude','other'),{status:'running'}])assert.equal(sessionAgentPresentation(none,'s'),null);
  assert.equal(sessionAgentPresentation(entry('idle','claude'),''),null,'no Session named');
  // An Agent without a mark shows none — and nothing in its place.
  for(const agent of ['not-an-agent','',undefined,null])assert.equal(sessionAgentPresentation(entry('idle',agent),'s'),null,String(agent));
});

test('with an Agent and no state, a row draws the Agent\u2019s mark alone, in its box, and says nothing to what reads the page',()=>{
  const tree=row(entry('idle','codex'));
  assert.equal(tree.type,'span');assert.equal(tree.props.className,'rssh-session-agent','the mark\u2019s box, which the leading cell holds');
  for(const said of ['role','title','aria-label'])assert.equal(tree.props[said],undefined,'the mark alone is not named: '+said);
  assert.equal(dots(tree).length,0,'no status, and no empty place for one');
  const [mark]=marks(tree);assert.equal(mark.type,'span');assert.equal(mark.props.className,'rssh-agent-mark');assert.equal(mark.props['aria-hidden'],'true');
  assert.equal(mark.props['data-rssh-mark'],'mask');assert.match(mark.props.style.maskImage,/^url\("data:image\/svg\+xml,/,'a one-colour mask in the colour of the cell');
  const claude=marks(row(entry('idle','claude')))[0];
  assert.equal(claude.props['data-rssh-mark'],'image','Claude\u2019s mark is the official App icon picture');assert.equal(claude.props['data-rssh-agent'],'claude','drawn by the rule of its own Agent');assert.equal(claude.props.style,undefined,'with no mask over it');
  const picture=marks(row(entry('unknown','hermes')))[0];
  assert.equal(picture.props['data-rssh-mark'],'image','Hermes\u2019 mark is the official picture');assert.equal(picture.props['data-rssh-agent'],'hermes');assert.equal(picture.props.style,undefined,'with no mask over it');
});

test('with an Agent and a state, a row draws both: the mark, and the status at its corner; the whole is named for the state',()=>{
  const tree=row(entry('running','claude'));
  assert.equal(tree.type,'span');assert.equal(tree.props.className,'rssh-session-agent');
  assert.equal(tree.props.role,'img');assert.equal(tree.props.title,'sessionStatus.running');assert.equal(tree.props['aria-label'],'sessionStatus.running');
  const [mark,dot]=tree.children;
  assert.equal(mark.props.className,'rssh-agent-mark','the same mark as without a state');assert.equal(mark.props['aria-hidden'],'true','and it is not what is named');
  assert.equal(dot.type,StateDot);assert.deepEqual({state:dot.props.state,size:dot.props.size,className:dot.props.className},{state:'ongoing',size:10,className:'rssh-session-agent-dot'},'the app\u2019s own mark for the state, small, at the corner');
  // Each state the plugin has words for is drawn with the app's own mark for it, beside the mark of each Agent.
  const states=[['waiting',{waitingFor:'permission'},'warning','sessionStatus.permission'],['completed',{completionUnread:true},'done','sessionStatus.completed'],['error',{},'error','sessionStatus.error']];
  for(const [status,extra,state,label] of states){
    const both=row({sessionId:'s',status,agent:'hermes',...extra});
    assert.equal(both.props['aria-label'],label,status);assert.equal(dots(both)[0].props.state,state,status);assert.equal(marks(both)[0].props['data-rssh-mark'],'image');
  }
});

test('a state without a known mark draws the status alone, as it always did: the app\u2019s own mark at its own size, named',()=>{
  const tree=row(entry('running','not-an-agent'));
  assert.equal(tree.type,'span');assert.equal(tree.props.role,'img');assert.equal(tree.props.title,'sessionStatus.running');assert.equal(tree.props['aria-label'],'sessionStatus.running');
  assert.equal(tree.props.className,undefined,'no box of a mark');
  assert.deepEqual(tree.children,[{type:StateDot,props:{state:'ongoing',className:'rssh-session-status-dot'},children:[]}]);
  // An unknown state is named and draws the warning mark; quiet states draw nothing at all.
  const unknown=row(entry('unknown','claude'));assert.equal(unknown.props.role,'img');assert.equal(unknown.props['aria-label'],'sessionStatus.unknown');
  assert.equal(unknown.children[1].props.state,'warning');
  for(const status of ['idle','stopped','disconnected'])assert.equal(row(entry(status,'claude')).props.role,undefined,status);
});

test('the hover card of a row gets one line for the remote Session\u2019s state — the app\u2019s dot and the words the row\u2019s own mark stands for — and none while the remote Session is at rest',()=>{
  const line=(entry,sessionId='s')=>drawn(RemoteSessionHoverStatus({sessionId,useRemoteSessionStatuses:read=>read({byId:{[sessionId]:entry}}),t:key=>key}));
  // The app's own card says 「空闲」 over a remote Session whose turn runs (its statuses know no remote Session); this line says what the Host says.
  const tree=line(entry('running'));
  assert.equal(tree.type,'div');assert.equal(tree.props.className,'rssh-hover-status','a line of the card, in the app\u2019s own style for its status lines');assert.equal(tree.props['data-remote-status'],'ongoing');
  assert.deepEqual(tree.children,[{type:StateDot,props:{state:'ongoing'},children:[]},{type:'span',props:{},children:['sessionStatus.running']}]);
  for(const [status,extra,state,label] of [['waiting',{waitingFor:'permission'},'warning','sessionStatus.permission'],['waiting',{waitingFor:'elicitation'},'warning','sessionStatus.elicitation'],
    ['waiting',{},'warning','sessionStatus.waiting'],['completed',{completionUnread:true},'done','sessionStatus.completed'],['error',{},'error','sessionStatus.error']]){
    const drawnLine=line({sessionId:'s',status,...extra});
    assert.deepEqual([drawnLine.children[0].props.state,drawnLine.children[1].children],[state,[label]],status);
  }
  // An unknown state is stated in the card too.
  const unknownLine=line({sessionId:'s',status:'unknown'});
  assert.deepEqual([unknownLine.children[0].props.state,unknownLine.children[1].children],['warning',['sessionStatus.unknown']]);
  // At rest, as at the head of the row: nothing — no line, no dot, no word. Nor for a Session the Host has not confirmed.
  for(const status of ['idle','stopped','disconnected'])assert.equal(line(entry(status)),null,status);
  assert.equal(line({sessionId:'s',status:'completed'}),null,'a completion that was seen');
  assert.equal(line(entry('running','claude','other')),null,'an entry of another Session');
  assert.equal(line(undefined),null,'no entry');
  assert.equal(line(entry('running'),''),null,'no Session named');
});

test('nothing is drawn for a row the Host has not confirmed: no entry, or an entry of another Session',()=>{
  for(const none of [undefined,null,false,{},entry('running','claude','other')])assert.equal(row(none),null);
  assert.equal(row(entry('running','claude'), ''),null,'no Session named');
});

test('the row\u2019s mark is offered to the app in the Sidebar\u2019s leading cell only, once, under the plugin\u2019s own name, with the one overview it reads',()=>{
  const calls=[],registrations=[];const store={getSnapshot:()=>({byId:{}}),subscribe:()=>()=>{}};
  const disposed=installSessionStatus({slots:{inject(name,fn){calls.push(name);return fn();},register(options,component){registrations.push({options,component});return()=>{};}}},store);
  assert.deepEqual(calls,['sidebar.session.row.leading','sidebar.session.row.hover']);assert.equal(registrations.length,2,'one registration for every row and one for its hover card: none per row');
  assert.equal(disposed.length,2,'each declaration gives back its own disposal');
  const [registered]=registrations;
  assert.equal(registered.options.name,'sidebar.session.row.leading');assert.equal(registered.options.id,'remote-ssh.status');assert.equal(registered.options.order,0);
  assert.equal(registered.options.locale,'namespace');assert.equal(registered.options.inject().hooks.remoteSessionStatuses,store);
  const offered=registered.component({});assert.equal(offered.type,RemoteSessionStatus,'what is registered is the row\u2019s component itself, through the guard');assert.deepEqual(offered.props,{});
  assert.equal(registrations[1].options.name,'sidebar.session.row.hover');assert.equal(registrations[1].options.id,'remote-ssh.hover-status');
  assert.equal(registrations[1].options.inject().hooks.remoteSessionStatuses,store,'the hover card reads the same overview');
  assert.equal(registrations[1].component({}).type,RemoteSessionHoverStatus);
  // Nothing is registered beside the row's time any more for the mark, and nothing in the page looks for the app's rows.
  assert.doesNotMatch(source,/sidebar\.session\.row\.trailing|MutationObserver|querySelector|closest\(|data-row-key|_title_|insertBefore|previousSibling/);
  assert.equal(readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8').includes('session-agent'),false,'no module of the mark\u2019s own is loaded any more');
});
