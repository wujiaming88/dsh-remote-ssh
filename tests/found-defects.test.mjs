// Defects found while error capture and coverage were being worked on, each fixed where it was and checked by what
// the person is shown. The real modules are driven through the stand-ins of tests/helpers/client-standins.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mount,newHooks,unmountAll,nodes,text,page,rejections,settle} from './helpers/client-standins.mjs';

const standins=globalThis.__ecStandins;
page();
// What `api()` answers, by method — as the real request function does, it answers a failure; it does not throw.
const transport=answer=>{standins.api=async(method,args)=>answer(method,args);};
const byRole=(tree,role)=>nodes(tree,node=>node.props?.role===role);
const searchBox=tree=>nodes(tree,node=>typeof node.props?.onChange==='function'&&node.props['aria-label']==='search.title')[0];

test('search results that were found are drawn, each on its own row with its path — none could be drawn before',async t=>{
  // Before: the glyph before each result was used without being imported, so drawing any result threw
  // "FileGlyph is not defined" and the list stayed empty.
  const {WorkspaceSearch}=await import('../src/client/files-search.js');
  // What the search keeps is kept by the page's own store (useWorkspaceViews, src/client/files.js): the view is drawn with it above it, as the page holds it.
  const {useWorkspaceViews}=await import('../src/client/files.js');
  const {react:React}=globalThis.__ecStandins;
  // Drawn in one hook context: the store's hooks, then the view's, as a page and its view keep theirs for as long as the page is shown.
  const SearchPage=props=>{const store=useWorkspaceViews('s1');const handle=React.useRef(null);return WorkspaceSearch({contextMenu:()=>({}),...props,view:store.views.search,onView:store.search,scroll:store.searchScroll,handle});};
  transport(method=>method!=='workspaceSearch'?{ok:true}:{ok:true,results:[{path:'src/a.js',line:3,text:'needle here'},{path:'src/deep/b.js',line:7,text:'a needle too'}]});
  t.after(unmountAll);const none=rejections(t);const hooks=newHooks();
  // The pause before a search is the request to search: it is not waited for here.
  const realsetTimeout=globalThis.setTimeout,pause=()=>new Promise(resolve=>realsetTimeout(resolve,30));
  globalThis.setTimeout=(fn,ms,...rest)=>realsetTimeout(fn,0,...rest);t.after(()=>{globalThis.setTimeout=realsetTimeout;});
  let tree=mount(SearchPage,{sessionId:'s1'},hooks);
  searchBox(tree).props.onChange({target:{value:'needle'}});tree=mount(SearchPage,{sessionId:'s1'},hooks);
  await pause();tree=mount(SearchPage,{sessionId:'s1'},hooks);
  const rows=nodes(tree,node=>node.props?.className==='rssh-files-row');
  assert.equal(rows.length,2,'one row for each result');
  assert.deepEqual(rows.map(row=>text(nodes(row,node=>node.props?.className==='rssh-files-name')[0])),['src/a.js','src/deep/b.js'],'each row names the file it was found in');
  assert.doesNotMatch(text(tree),/search\.(failed|none)/,'nothing of a failed or empty search is said');
  await none();
});

test('a list of port forwards that could not be read is said with why — it was shown as a panel with nothing in it before',async t=>{
  const {ForwardsPanel}=await import('../src/client/forwards.js');
  // As in the page: the request function never throws; a list that could not be read comes back as an answer that failed.
  transport(method=>method==='listForwards'?{ok:false,code:'ssh_failed',error:'offline'}:{ok:true});
  t.after(unmountAll);const none=rejections(t);const hooks=newHooks();
  const props={profiles:[{id:'p1',name:'box'}]};
  mount(ForwardsPanel,props,hooks);await settle();const tree=mount(ForwardsPanel,props,hooks);
  const said=byRole(tree,'alert');
  assert.equal(said.length,1);assert.match(text(said[0]),/fw\.listFailed — offline/);
  assert.doesNotMatch(text(tree),/fw\.none/,'an unread list is not passed off for a list without forwards');
  await none();
});

test('an output that could not be opened is said under its tool, with why, and the tool opens for it — the click did nothing, without a word, before',async t=>{
  const {AcpToolCard}=await import('../src/client/cards.js');
  t.after(unmountAll);const none=rejections(t);const hooks=newHooks();
  const base={tool:{kind:'read',locations:[{path:'/remote/out.txt'}]},toolProof:{},t:key=>key,labels:{terminal:{},read:{},diff:{},markdown:{}}};
  const details=tree=>nodes(tree,node=>node.props?.nativeTool)[0];
  const openOutput=tree=>details(tree).props.nativeTool.onOpenOutput('/remote/out.txt');
  // Opening can fail in both ways: by throwing, or by answering with a failure.
  for(const [why,failed] of [['no such file on the remote host',{...base,onOpenOutput:()=>{throw new Error('no such file on the remote host');}}],
    ['the remote host is away',{...base,onOpenOutput:()=>Promise.reject(new Error('the remote host is away'))}]]){
    // Each way gets a tool of its own, as it would be on the page.
    const own=newHooks();unmountAll();
    mount(AcpToolCard,failed,own);let tree=mount(AcpToolCard,failed,own);
    assert.equal(details(tree).props.open,undefined,'the details are left as they were until there is something to say');
    openOutput(tree);await settle();tree=mount(AcpToolCard,failed,own);
    assert.equal(details(tree).props.open,true,'the tool opens its details for what it has to say');
    const said=nodes(details(tree).props.children(),node=>node.props?.role==='alert');
    assert.equal(said.length,1);assert.match(text(said[0]),new RegExp('acp\\.openOutputFailed[\\s\\S]*'+why.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),'the failure, and why, are said where the tool is');
    // Closing the details puts the notice away, and leaves the tool as it was.
    // One click on the header closes the details and puts the notice away — also when they were already open before.
    details(tree).props.onOpenChange(false);tree=mount(AcpToolCard,failed,own);
    assert.equal(details(tree).props.open,false,'the details are closed by that click');assert.equal(nodes(details(tree).props.children(),node=>node.props?.role==='alert').length,0);
  }
  // An output outside the workspace keeps its own, more precise word.
  const outside={...base,onOpenOutput:()=> 'outside'};
  mount(AcpToolCard,outside,hooks);let tree=mount(AcpToolCard,outside,hooks);
  openOutput(tree);await settle();tree=mount(AcpToolCard,outside,hooks);
  assert.equal(details(tree).props.open,true);const body=details(tree).props.children();
  assert.equal(nodes(body,node=>node.props?.role==='alert').length,0);assert.match(text(nodes(body,node=>node.props?.role==='status')[0]),/acp\.pathOutsideWorkspace[\s\S]*\/remote\/out\.txt/);
  await none();
});

test('a remote session that cannot be started is named for what went wrong — every failure was named only in general terms before',async t=>{
  // The specific titles were written, in both languages, and never shown: the page titled every failure
  // "Could not start the remote session" and printed a code.
  const {ConversationStatus}=await import('../src/client/status.js');
  t.after(unmountAll);const none=rejections(t);const hooks=newHooks();
  const title=code=>text(nodes(mount(ConversationStatus,{kind:'error',code},hooks),node=>node.props?.className==='rssh-status-title')[0]);
  for(const [code,named] of [['ssh_authentication_failed','status.connectionFailed'],['ssh_connection_failed','status.connectionFailed'],['ssh_timeout','status.connectionFailed'],
    ['remote_prepare_required','status.prepareRequired'],['remote_node_missing','status.nodeMissing'],['remote_runtime_missing','status.nodeMissing'],
    ['session_not_found','status.sessionMissing'],['backend_binding_missing','status.sessionMissing'],['acp_not_found','status.sessionMissing']]){
    assert.equal(title(code),named,code);
  }
  assert.equal(title('something_else'),'status.failed','a failure nothing specific is known about is named in general terms');
  // A title given by the caller is kept: a load that failed is said to be that.
  assert.equal(text(nodes(mount(ConversationStatus,{kind:'error',code:'ssh_timeout',title:'session.setup.loadFailed'},hooks),node=>node.props?.className==='rssh-status-title')[0]),'session.setup.loadFailed');
  await none();
});
