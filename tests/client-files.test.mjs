import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {ROOT,beingRead,folderRead,folderReading,revealed,toggled,treeRows} from '../src/client/files-tree-model.js';
import {gitFileChanges,withReason} from '../src/client/workspace-views-model.js';
import {formatFileSize,formatFileSizeOver,fileEntryPath,fileViewState} from '../src/client/files-model.js';
import {foldersOf} from '../src/client/files-tree-model.js';
import {formatError} from '../src/client/api.js';
import {filePreviewKind} from '../src/client/file-type-model.js';
import {HIGHLIGHT_LIMIT,languageForFile} from '../src/client/syntax-highlight.js';
import {emptyWorkspaceViews,statusRead,statusReloaded,unsavedFiles,withShown,withoutKept} from '../src/client/workspace-views-store.js';
import {PATH_MENU_TARGET,pathMenuTarget,pathMenuPage,publishPathMenuPage,absolutePath,pathReference,pathMenuActions} from '../src/client/workspace-path-menu.js';
import {gitChangeFacts} from '../src/client/workspace-views-model.js';
import {showComposer,composerState,insertIntoDraft,draftWithText} from '../src/client/draft-bridge.js';

const source=readFileSync(new URL('../src/client/files.js',import.meta.url),'utf8');
const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
// The two other views of the page stand in as themselves: what is looked at here is what the page hands them and keeps for them.
// What Git says of a file in a row stands in as itself too, by its kind: what is looked at is what it is handed for each file.
function WorkspaceSearch(){}
function WorkspaceGit(){}
function GitMarks(){}
// Execute the actual component/controller with deterministic hook scheduling.
// This checks state and rendered props, not browser layout or native DOM behavior.
const body=ast.body.filter(n=>n.type!=='ImportDeclaration').map(n=>{
  const declaration=n.type==='ExportNamedDeclaration'?n.declaration:n;
  return source.slice(declaration.start,declaration.end);
}).join('\n');
const create=new Function('React','h','ui','api','useT','formatError','FileGlyph','NativeIcon','formatFileSize','fileEntryPath','fileViewState','ROOT','beingRead','folderRead','folderReading','revealed','toggled','treeRows','filePreviewKind','HIGHLIGHT_LIMIT','languageForFile','SyntaxPreview','HTTP_BASE','window','fetch','transferFile','writeDownload','WorkspaceSearch','WorkspaceGit','GitMarks','gitFileChanges','withReason','emptyWorkspaceViews','statusRead','statusReloaded','unsavedFiles','withShown','withoutKept','pathMenuTarget','publishPathMenuPage',body+';return {RemoteFilesSidebar,assertFileCloseAllowed,messages};');
const flat=node=>!node||typeof node!=='object'?[]:[node,...node.children.flatMap(flat)];
const text=node=>typeof node==='string'?node:node?.children?.map(text).join('')||'';
function fixture(t,path,extra,storage){
  const hooks=[],effects=[],requests=[],events=new Map();let cursor=0,changed=false,tree;
  const effect=(fn,deps)=>{const i=cursor++,old=hooks[i];if(!old||deps.some((v,j)=>v!==old.deps[j])){hooks[i]={deps,cleanup:old?.cleanup};effects.push(()=>{hooks[i].cleanup?.();hooks[i].cleanup=fn();});}};
  const React={Fragment:'Fragment',useState(initial){const i=cursor++;hooks[i]??={value:initial};return[hooks[i].value,value=>{hooks[i].value=typeof value==='function'?value(hooks[i].value):value;changed=true;}];},useRef(value){const i=cursor++;hooks[i]??={current:value};return hooks[i];},useEffect:effect,useLayoutEffect:effect};
  const h=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity).filter(c=>c!==null&&c!==undefined&&c!==false)});
  const api=(method,args)=>new Promise(resolve=>requests.push({method,args,resolve}));
  const stored=new Map();
  const window={addEventListener:(type,fn)=>events.set(type,fn),removeEventListener:type=>events.delete(type),
    ...(storage===null?{}:{localStorage:storage||{getItem:key=>stored.has(key)?stored.get(key):null,setItem:(key,value)=>{stored.set(key,String(value));}}})};
  const {RemoteFilesSidebar,assertFileCloseAllowed,messages}=create(React,h,{Button:'Button',Modal:'Modal',StateDot:'StateDot'},api,()=> (key,args)=>key+(args?':'+args.count:''),formatError,'Glyph','NativeIcon',formatFileSize,fileEntryPath,fileViewState,ROOT,beingRead,folderRead,folderReading,revealed,toggled,treeRows,filePreviewKind,HIGHLIGHT_LIMIT,languageForFile,'SyntaxPreview','/remote',window,()=>{throw Error('Unexpected request')},()=>{throw Error('Unexpected upload or download')},()=>{throw Error('Unexpected download into a chosen file')},WorkspaceSearch,WorkspaceGit,GitMarks,gitFileChanges,withReason,emptyWorkspaceViews,statusRead,statusReloaded,unsavedFiles,withShown,withoutKept,pathMenuTarget,publishPathMenuPage);
  // The app's context-menu service, as the page gets it: each row's trigger props carry the target the gesture would hand the service.
  const useContextMenu=()=>({getTriggerProps:(target,handlers)=>({...handlers,menu:target})});
  let navigation={revision:1,params:path?{path}:{}};const props={sessionId:'s1',useTabInfo:()=>({tab:{id:'files',navigation}}),useContextMenu,...extra};
  // The app navigates the tab to a path — with a line, as a tool of the conversation names one — or moves it to another conversation, as it does from outside the page.
  const navigate=(next,sessionId,line)=>{navigation={revision:navigation.revision+1,params:next?{path:next,...(line?{line}:{})}:{}};if(sessionId)props.sessionId=sessionId;render();};
  function render(){let limit=20;do{changed=false;cursor=0;tree=RemoteFilesSidebar(props);while(effects.length)effects.shift()();assert.ok(--limit>0,'hook render converges');}while(changed);return tree;}
  t.after(()=>{for(const hook of hooks)hook?.cleanup?.();});
  render();
  // The tree of the page: looked for by any of its classes, as a browser would find it.
  const listed=()=>flat(tree).find(n=>typeof n.props.className==='string'&&n.props.className.split(' ').includes('rssh-files-list'));
  return {requests,events,messages,window,render,navigate,get tree(){return tree;},all:()=>flat(tree),byClass:name=>flat(tree).find(n=>n.props.className===name),listed,button:label=>flat(tree).find(n=>n.type==='Button'&&(n.props['aria-label']===label||text(n)===label)),close:()=>assertFileCloseAllowed('s1',{id:'files'}),async reply(value,index=requests.length-1){requests[index].resolve(value);await Promise.resolve();render();}};
}

test('file sizes omit unknown values and use honest binary units',()=>{
  for(const value of [undefined,null,NaN,-1,Infinity,'1024'])assert.equal(formatFileSize(value),'');
  assert.equal(formatFileSize(0),'0 B');assert.equal(formatFileSize(1024),'1 KiB');assert.equal(formatFileSize(1536),'1.5 KiB');assert.equal(formatFileSize(4*1024**2),'4 MiB');
});
test('a size over a limit never reads as the limit itself',()=>{
  const MiB=1024**2;
  // one byte past rounds to the limit's own label, so it says its bytes
  assert.match(formatFileSizeOver(MiB+1,MiB),/^1,?048,?577 B$/);
  assert.match(formatFileSizeOver(64*MiB+1,64*MiB),/^67,?108,?865 B$/);
  // anything that rounds to a label of its own is said as that
  assert.equal(formatFileSizeOver(20_000_000,MiB),'19 MiB');assert.equal(formatFileSizeOver(1_500_000,MiB),'1.4 MiB');
  // at or under the limit there is nothing to explain away
  assert.equal(formatFileSizeOver(MiB,MiB),'1 MiB');assert.equal(formatFileSizeOver(1536,MiB),'1.5 KiB');
});
test('a path names its folders from the root of the workspace; one given from outside, absolute, lies in it only under where the Host said the workspace is',()=>{
  assert.equal(fileEntryPath('.','a.txt'),'a.txt');assert.equal(fileEntryPath('/work/','a.txt'),'/work/a.txt');
  assert.deepEqual(foldersOf('a.txt'),[]);assert.deepEqual(foldersOf('src/app/a.txt'),['src','src/app']);
  assert.deepEqual(foldersOf('/workspace/nested/a.txt','/workspace'),['nested']);
  assert.deepEqual(foldersOf('/elsewhere/a.txt','/workspace'),[],'a path outside the workspace opens nothing of the tree');
  assert.deepEqual(foldersOf('/workspace-tail/a.txt','/workspace'),[],'a folder whose name only begins like the workspace is not inside it');
  assert.deepEqual(foldersOf('/workspace/a.txt'),[],'an absolute path with no root known opens nothing either');
});
test('empty, loading, failed and stale results remain distinct',()=>{
  const state={busy:false,loaded:false,preview:null,entries:[],error:''};
  assert.equal(fileViewState(state),'list');assert.equal(fileViewState({...state,busy:true}),'loading');
  assert.equal(fileViewState({...state,error:'bad'}),'error');assert.equal(fileViewState({...state,loaded:true}),'empty');
  assert.equal(fileViewState({...state,loaded:true,error:'bad'}),'error');
  assert.equal(fileViewState({...state,loaded:true,error:'bad',entries:[{}]}),'list');
  assert.equal(fileViewState({...state,preview:{}}),'preview');
});
test('the workspace is asked for at its root and nothing is drawn as an entry until the Host has answered; an empty workspace says so, counts nothing, and has no way up or back to a root that is always shown',async t=>{
  const f=fixture(t);assert.equal(f.requests[0].args.path,'.');assert.match(text(f.tree),/agents.loading/);assert.doesNotMatch(text(f.tree),/files.empty/);
  await f.reply({ok:true,entries:[]});assert.match(text(f.tree),/files.empty/);assert.doesNotMatch(text(f.tree),/files.items/);
  assert.equal(text(f.byClass('rssh-files-footer')),'','the footer counts nothing: the tree shows what there is');
  assert.deepEqual(['agents.parent','files.root'].map(label=>f.button(label)),[undefined,undefined],'with a tree there is nowhere to go up to, and nowhere to go back to');
  assert.equal(f.messages.zh['files.empty'],'空目录');assert.equal(f.messages.zh['files.treeTruncated'],'条目太多，只显示了一部分。');
  assert.deepEqual(Object.keys(f.messages.zh).sort(),Object.keys(f.messages.en).sort());
});
test('each entry is a row naming itself by its path, with the mark of its kind and no size, folders first and in natural order wherever in the list the Host put them; where the Host said the workspace is heads the page',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'very-long-name.txt',type:'file',size:1536},{name:'folder10',type:'directory',size:4096},{name:'link',type:'symlink'},{name:'folder2',type:'directory'},{name:'a.txt',type:'file',size:8}],remotePath:'/home/me/proj'});
  const rows=f.all().filter(n=>n.props.className==='rssh-files-row');
  assert.deepEqual(rows.map(row=>row.props.title),['folder2','folder10','a.txt','link','very-long-name.txt']);
  assert.deepEqual(rows.map(row=>row.props.style['--rssh-files-depth']),[0,0,0,0,0]);
  assert.ok(rows.every(row=>flat(row).some(node=>node.type==='Glyph')),'each has the mark of its kind');
  assert.doesNotMatch(text(f.tree),/KiB|\d B/,'no size is shown in the tree');
  assert.deepEqual(rows.slice(0,2).map(row=>row.props['aria-expanded']),[false,false],'a folder says whether it is open');
  assert.equal(f.byClass('rssh-files-path').props.title,'/home/me/proj');assert.equal(text(f.byClass('rssh-files-path')),'/home/me/proj');
  assert.equal(text(f.byClass('rssh-files-path-leaf')),'proj','the last part of the path set apart');
  rows[4].props.onClick();f.render();assert.equal(f.requests.at(-1).args.action,'read');assert.equal(f.requests.at(-1).args.path,'very-long-name.txt');
});
test('refresh keeps the rows while the workspace is read again, and a read that fails again is said over them, with the way to try again',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'a',type:'directory'}]});
  f.button('agents.refresh').props.onClick();f.render();assert.ok(f.listed());assert.equal(f.byClass('rssh-files-row').props.disabled,true);
  await f.reply({ok:false,error:'Offline'});assert.ok(f.listed());assert.match(text(f.tree),/files.failed： Offline/);
  assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-note').map(n=>[n.props['data-note'],n.props.role]),[['failed','alert']],'said in a line of the tree');
  f.all().find(n=>n.props.className==='rssh-files-retry').props.onClick();f.render();assert.equal(f.requests.at(-1).args.path,'.');
});
test('a workspace that could not be read is said with the Host\u2019s words and the way to try again, and is never passed off for an empty one',async t=>{
  const f=fixture(t);await f.reply({ok:false,error:'No connection'});
  assert.equal(text(f.byClass('rssh-files-feedback').children[0]),'files.failed： No connection');assert.doesNotMatch(text(f.tree),/files.empty/);assert.equal(f.listed(),undefined);
  f.button('files.retry').props.onClick();f.render();assert.equal(f.requests.at(-1).args.path,'.');assert.equal(f.requests.at(-1).args.action,'list');
  // With no words from the Host, the page names it itself, once.
  await f.reply({ok:false});assert.equal(text(f.byClass('rssh-files-feedback').children[0]),'files.failed');
});
test('a file the tab is asked to show is read for itself with the workspace listed beside it for the tree, and its folders on the way opened; one that cannot be read is retried by its own path',async t=>{
  const f=fixture(t,'nested/a.txt');
  assert.deepEqual(f.requests.map(request=>[request.args.action,request.args.path]),[['list','.'],['read','nested/a.txt'],['list','nested']],'the tree needs the root of the workspace, the file is read, and the folder on its way is opened and listed');
  assert.deepEqual(f.requests.at(-1).args,{sessionId:'s1',action:'list',path:'nested'});
  await f.reply({ok:true,entries:[{name:'nested',type:'directory'}]},0);
  await f.reply({ok:false,error:'No connection'},1);
  assert.match(text(f.tree),/No connection/);assert.doesNotMatch(text(f.tree),/files.empty/);assert.ok(f.listed(),'the tree stays on the page');
  f.button('files.retry').props.onClick();f.render();assert.equal(f.requests.at(-1).args.path,'nested/a.txt');assert.equal(f.requests.at(-1).args.action,'read');
});
test('editor locks during reads and writes; an unsaved edit keeps the tab open and its file from being read again, but no longer holds the tree or the other views',async t=>{
  const f=fixture(t,'a.txt');await f.reply({ok:true,content:'original',binary:false,version:'v1',size:8});
  f.byClass('rssh-file-editor').props.onChange({target:{value:'edited'}});f.render();
  // The tree stays open to the person while the edit waits: its rows and the other views are not held by it.
  assert.deepEqual(['agents.parent','files.root'].map(label=>f.button(label)),[undefined,undefined]);
  assert.equal(f.button('files.closeFile').props.disabled,false,'the file can be left for the tree with its edit');
  for(const label of ['files.view.search','files.view.git'])assert.equal(f.button(label).props.disabled,false,label);
  assert.ok(f.events.has('beforeunload'));assert.throws(f.close,/Save or discard/);
  // Its own file is not read again while it has the edit: what was typed would be replaced. A transfer waits for the edit too.
  assert.equal(f.button('agents.refresh').props.disabled,true);assert.equal(f.button('agents.upload').props.disabled,true);
  const asked=f.requests.length;
  f.navigate('a.txt');assert.equal(f.requests.length,asked,'nothing is asked of the Host for the file on the page');assert.match(text(f.tree),/acp.unsavedFile/);assert.equal(f.byClass('rssh-file-editor').props.value,'edited');
  f.button('acp.saveFile').props.onClick();f.render();assert.equal(f.requests.at(-1).args.content,'edited');assert.equal(f.requests.at(-1).args.expectedVersion,'v1');
  assert.equal(f.byClass('rssh-file-editor').props.readOnly,true);assert.equal(f.button('acp.discardFile').props.disabled,true);
  await f.reply({ok:true,version:'v2'});assert.equal(f.byClass('rssh-file-editor').props.readOnly,false);assert.doesNotThrow(f.close);
  f.button('agents.refresh').props.onClick();f.render();assert.equal(f.byClass('rssh-file-editor').props.readOnly,true);
});
test('an unsaved edit belongs to its file: leaving the file for the tree keeps the edit, the file says so on its row, and it opens again with the edit without being read',async t=>{
  const f=fixture(t);const entries=[{name:'a.txt',type:'file',size:8},{name:'b.txt',type:'file',size:8}];
  await f.reply({ok:true,entries,remotePath:'/home/me/proj'});
  const row=name=>f.all().find(n=>n.type==='Button'&&n.props.title===name);
  const leave=()=>{f.button('files.closeFile').props.onClick();f.render();};
  assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-dirty'),[],'no file has unsaved edits: none is marked');
  row('a.txt').props.onClick();f.render();await f.reply({ok:true,content:'original',binary:false,version:'v1',size:8,remotePath:'/home/me/proj/a.txt'});
  f.byClass('rssh-file-editor').props.onChange({target:{value:'edited'}});f.render();
  leave();
  // The edit has left the page with its file, not gone: the tab still cannot be closed over it, and the file says it is modified in the tree.
  assert.throws(f.close,/Save or discard/);assert.ok(f.events.has('beforeunload'));assert.equal(f.byClass('rssh-file-editor'),undefined,'the edit is not kept by drawing the file');
  const marked=f.all().filter(n=>n.props.className==='rssh-files-dirty');
  assert.deepEqual(marked.map(text),['files.modified']);assert.ok(marked.every(mark=>flat(row('a.txt')).includes(mark)),'said on the row of the file that has the edit, and nowhere else');
  assert.doesNotMatch(text(row('b.txt')),/files.modified/);
  // Another file opens in the meantime; the first keeps its edit.
  row('b.txt').props.onClick();f.render();await f.reply({ok:true,content:'other',binary:false,version:'v1',size:5,remotePath:'/home/me/proj/b.txt'});
  assert.equal(f.byClass('rssh-file-editor').props.value,'other');assert.throws(f.close,'the edit of the file left behind is what keeps the tab open');
  leave();
  const asked=f.requests.length;
  row('a.txt').props.onClick();f.render();
  assert.equal(f.requests.length,asked,'the file is not read again: it is shown as it was left, edit and all');
  assert.equal(f.byClass('rssh-file-editor').props.value,'edited');assert.equal(f.button('acp.saveFile').props.disabled,false);
  // The document says which file it is, and where the Host said it is; the page heads with where the workspace is.
  assert.equal(text(f.byClass('rssh-files-document-path')),'a.txt');assert.equal(f.byClass('rssh-files-document-path').props.title,'/home/me/proj/a.txt');
  assert.equal(f.byClass('rssh-files-path').props.title,'/home/me/proj');
  assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-dirty').map(text),['files.modified','files.modified'],'the tree says so on the row of the file, and the document bar says so');
  // Leaving it again with the edit still there: the tree goes on saying so on its row, and nothing else does.
  leave();assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-dirty').map(text),['files.modified']);
  row('a.txt').props.onClick();f.render();f.button('acp.discardFile').props.onClick();f.render();
  assert.equal(f.byClass('rssh-file-editor').props.value,'original');assert.doesNotThrow(f.close,'nothing is unsaved any more');
  leave();assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-dirty'),[]);
});
test('a file with unsaved edits on the page does not hold another file back; a change of conversation leaves none of it behind',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'a.txt',type:'file',size:8},{name:'b.txt',type:'file',size:8}]});
  const row=name=>f.all().find(n=>n.type==='Button'&&n.props.title===name);
  row('a.txt').props.onClick();f.render();await f.reply({ok:true,content:'original',binary:false,version:'v1',size:8});
  f.byClass('rssh-file-editor').props.onChange({target:{value:'edited'}});f.render();
  // The app navigates the tab to another file: it is followed, and the edit waits with its own file.
  f.navigate('b.txt');assert.deepEqual([f.requests.at(-1).args.path,f.requests.at(-1).args.action],['b.txt','read']);
  await f.reply({ok:true,content:'other',binary:false,version:'v1',size:5});
  assert.equal(f.byClass('rssh-file-editor').props.value,'other');assert.doesNotMatch(text(f.tree),/acp.unsavedFile/);assert.throws(f.close);
  // The tab moves to another conversation: the edit is not kept for it, and nothing holds the new conversation back.
  f.navigate('a.txt','s2');assert.deepEqual([f.requests.at(-1).args.sessionId,f.requests.at(-1).args.path],['s2','a.txt']);
  await f.reply({ok:true,content:'of s2',binary:false,version:'v1',size:5});assert.equal(f.byClass('rssh-file-editor').props.value,'of s2');assert.doesNotThrow(f.close);assert.equal(f.events.has('beforeunload'),false);
});
test('what the search and the Git view keep stays with the page while the person is in the file view, one view at a time, and nothing of it outlives the conversation',t=>{
  const f=fixture(t);
  const tab=label=>f.all().find(n=>n.type==='Button'&&n.props.role==='tab'&&text(n)===label);
  const view=Component=>f.all().find(n=>n.type===Component);
  tab('files.view.search').props.onClick();f.render();
  assert.equal(view(WorkspaceSearch).props.sessionId,'s1');assert.equal(view(WorkspaceGit),undefined,'only the view asked for is drawn');
  view(WorkspaceSearch).props.onView(kept=>({...kept,query:'needle',selected:2}));f.render();
  assert.equal(view(WorkspaceSearch).props.view.query,'needle','what the view keeps is handed back to it from the page');
  tab('files.view.files').props.onClick();f.render();assert.equal(view(WorkspaceSearch),undefined);
  tab('files.view.search').props.onClick();f.render();
  assert.deepEqual([view(WorkspaceSearch).props.view.query,view(WorkspaceSearch).props.view.selected],['needle',2],'coming back, the search is as it was left');
  tab('files.view.git').props.onClick();f.render();
  assert.equal(typeof view(WorkspaceGit).props.onRead,'function','the view is handed the page\u2019s own way to read the Git status');
  view(WorkspaceGit).props.onView(kept=>({...kept,filter:'staged',selected:'a.js'}));f.render();
  tab('files.view.search').props.onClick();f.render();assert.equal(view(WorkspaceGit),undefined);
  tab('files.view.git').props.onClick();f.render();
  assert.deepEqual([view(WorkspaceGit).props.view.filter,view(WorkspaceGit).props.view.selected],['staged','a.js'],'and so is what Git reported');
  f.navigate(undefined,'s2');
  assert.deepEqual(view(WorkspaceGit).props.view,emptyWorkspaceViews().git,'a change of conversation clears what was kept');
  tab('files.view.search').props.onClick();f.render();assert.deepEqual(view(WorkspaceSearch).props.view,emptyWorkspaceViews().search);
});
test('discard restores loaded content and failed save retains edited content',async t=>{
  const f=fixture(t,'a.txt');await f.reply({ok:true,content:'original',binary:false});
  f.byClass('rssh-file-editor').props.onChange({target:{value:'edited'}});f.render();f.button('acp.saveFile').props.onClick();f.render();
  await f.reply({ok:false,error:'Conflict'});assert.equal(f.byClass('rssh-file-editor').props.value,'edited');assert.throws(f.close);
  f.button('acp.discardFile').props.onClick();f.render();assert.equal(f.byClass('rssh-file-editor').props.value,'original');assert.doesNotThrow(f.close);
});
test('an oversized preview gives one explanation and still offers the download; the file then leaves the page by its own control, and nothing is asked of the Host for the tree',async t=>{
  const f=fixture(t,'nested/large.dat');await f.reply({ok:false,code:'file_too_large'},1);
  assert.match(text(f.tree),/acp.previewTooLarge/);assert.doesNotMatch(text(f.tree),/agents.binary/);assert.ok(f.button('agents.download'),'a way to download it');
  const asked=f.requests.length;f.button('files.closeFile').props.onClick();f.render();
  assert.equal(f.requests.length,asked);assert.equal(f.byClass('rssh-file-document'),undefined,'the tree has the page to itself');
});
test('image retry remounts a failed image rather than merely clearing feedback',async t=>{
  const f=fixture(t,'a.png');await f.reply({ok:true,binary:true});const image=f.byClass('rssh-files-image');
  image.props.onError();f.render();f.button('files.retry').props.onClick();f.render();await f.reply({ok:true,binary:true});
  assert.notEqual(f.byClass('rssh-files-image').props.key,image.props.key);
});
test('the tree and the open file share the body by a draggable ratio, adjustable from the keyboard, resettable by double-click and kept for later visits',async t=>{
  const f=fixture(t,'a.txt');
  assert.equal(f.byClass('rssh-files-splitter'),undefined,'no file is open, so there is no bar to drag');
  assert.equal(f.byClass('rssh-files-body').props.style,undefined,'the tree has the body to itself');
  await f.reply({ok:true,content:'one',binary:false});
  const bar=()=>f.byClass('rssh-files-splitter'), body=()=>f.byClass('rssh-files-body');
  const style=()=>body().props.style;
  let handle=bar();
  assert.deepEqual([handle.props.role,handle.props.tabIndex,handle.props['aria-orientation'],handle.props['aria-label'],handle.props['aria-valuemin'],handle.props['aria-valuemax'],handle.props['aria-valuenow'],handle.props.title,handle.props['data-dragging']],
    ['separator',0,'horizontal','files.splitLabel',20,80,40,'files.splitHint',undefined]);
  assert.deepEqual(style(),{'--rssh-files-list-grow':'0.4','--rssh-files-document-grow':'0.6'});
  let rect={top:100,height:400},captured=null,released=null;
  const target={parentElement:{getBoundingClientRect:()=>rect},setPointerCapture:id=>{captured=id;},releasePointerCapture:id=>{released=id;}};
  const event=patch=>({button:0,pointerId:1,clientY:300,currentTarget:target,preventDefault(){this.prevented=true;},...patch});
  const down=patch=>{bar().props.onPointerDown(event(patch));f.render();};
  const move=patch=>{bar().props.onPointerMove(event(patch));f.render();};
  const up=patch=>{bar().props.onPointerUp(event(patch));f.render();};
  down({button:2});
  assert.equal(bar().props['data-dragging'],undefined,'another button does not start a drag');
  assert.equal(captured,null);
  const started=event();bar().props.onPointerDown(started);f.render();
  assert.equal(started.prevented,true);
  assert.equal(bar().props['data-dragging'],'true');assert.equal(captured,1);
  move({pointerId:2,clientY:200});
  assert.deepEqual(style(),{'--rssh-files-list-grow':'0.4','--rssh-files-document-grow':'0.6'},'a pointer that is not the one dragging does not move the bar');
  move({clientY:300});
  assert.deepEqual(style(),{'--rssh-files-list-grow':'0.5','--rssh-files-document-grow':'0.5'});assert.equal(bar().props['aria-valuenow'],50);
  move({clientY:1000});
  assert.deepEqual(style(),{'--rssh-files-list-grow':'0.8','--rssh-files-document-grow':'0.2'},'the tree cannot take the whole body');
  move({clientY:0});
  assert.deepEqual(style(),{'--rssh-files-list-grow':'0.2','--rssh-files-document-grow':'0.8'},'nor can the open file');
  move({clientY:300});
  up({pointerId:2});
  assert.equal(bar().props['data-dragging'],'true','another pointer does not end the drag');
  assert.equal(f.window.localStorage.getItem('remote-acp.filesSplit.v1'),null,'nothing is kept until the drag ends');
  up();
  assert.equal(bar().props['data-dragging'],undefined);assert.equal(released,1);
  assert.equal(f.window.localStorage.getItem('remote-acp.filesSplit.v1'),'0.5');
  move({clientY:500});
  assert.equal(bar().props['aria-valuenow'],50,'a drag that has ended changes nothing');
  rect={top:100,height:0};
  down({pointerId:3});move({pointerId:3,clientY:300});up({pointerId:3});
  assert.equal(bar().props['aria-valuenow'],50,'a body with no height cannot place the bar');
  rect={top:100,height:400};
  const press=key=>{let prevented=false;bar().props.onKeyDown({key,preventDefault(){prevented=true;}});f.render();return prevented;};
  assert.equal(press('Enter'),false);assert.equal(bar().props['aria-valuenow'],50);
  assert.equal(press('ArrowDown'),true);assert.equal(bar().props['aria-valuenow'],55);assert.equal(f.window.localStorage.getItem('remote-acp.filesSplit.v1'),'0.55');
  press('ArrowUp');assert.equal(bar().props['aria-valuenow'],50);
  press('Home');assert.equal(bar().props['aria-valuenow'],20);
  press('End');assert.equal(bar().props['aria-valuenow'],80);assert.equal(f.window.localStorage.getItem('remote-acp.filesSplit.v1'),'0.8');
  bar().props.onDoubleClick();f.render();
  assert.equal(bar().props['aria-valuenow'],40);assert.equal(f.window.localStorage.getItem('remote-acp.filesSplit.v1'),'0.4');
  f.button('files.closeFile').props.onClick();f.render();
  assert.equal(f.byClass('rssh-files-splitter'),undefined,'closing the file takes the bar away');
  assert.equal(f.byClass('rssh-files-body').props.style,undefined,'and gives the tree the body again');
  const withStored=async value=>{
    const page=fixture(t,'a.txt',{},{getItem:key=>key==='remote-acp.filesSplit.v1'?value:null,setItem(){}});
    await page.reply({ok:true,content:'one',binary:false});
    return page;
  };
  const saved=await withStored('0.65');
  assert.equal(saved.byClass('rssh-files-splitter').props['aria-valuenow'],65,'the share chosen before is used again');
  assert.deepEqual(saved.byClass('rssh-files-body').props.style,{'--rssh-files-list-grow':'0.65','--rssh-files-document-grow':'0.35'});
  assert.equal((await withStored('0.95')).byClass('rssh-files-splitter').props['aria-valuenow'],80,'a stored share beyond the bounds is held to them');
  assert.equal((await withStored('not a number')).byClass('rssh-files-splitter').props['aria-valuenow'],40,'a stored share that is not a number is ignored');
  const blocked=fixture(t,'a.txt',{},{getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}});
  await blocked.reply({ok:true,content:'one',binary:false});
  assert.equal(blocked.byClass('rssh-files-splitter').props['aria-valuenow'],40);
  blocked.byClass('rssh-files-splitter').props.onKeyDown({key:'ArrowDown',preventDefault(){}});blocked.render();
  assert.equal(blocked.byClass('rssh-files-splitter').props['aria-valuenow'],45,'a browser that refuses storage still lets the bar move');
  const bare=fixture(t,'a.txt',{},null);
  await bare.reply({ok:true,content:'one',binary:false});
  bare.byClass('rssh-files-splitter').props.onKeyDown({key:'ArrowDown',preventDefault(){}});bare.render();
  assert.equal(bare.byClass('rssh-files-splitter').props['aria-valuenow'],45,'without storage the bar still moves');
});
test('code/config previews default to type-aware mode with an explicit source toggle',async t=>{
  const f=fixture(t,'/repo/src/App.tsx');await f.reply({ok:true,content:'const x = 1;',binary:false,version:'v1',size:12});
  const preview=f.all().find(n=>n.type==='SyntaxPreview');assert.ok(preview);assert.equal(preview.props.language,'typescript');assert.equal(preview.props.text,'const x = 1;');
  f.button('files.edit').props.onClick();f.render();assert.equal(f.byClass('rssh-file-editor').props.value,'const x = 1;');
  f.button('files.preview').props.onClick();f.render();assert.ok(f.all().find(n=>n.type==='SyntaxPreview'));
  f.button('files.edit').props.onClick();f.render();f.byClass('rssh-file-editor').props.onChange({target:{value:'const x = 2;'}});f.render();
  assert.equal(f.button('files.preview').props.disabled,true);assert.equal(f.button('acp.saveFile').props.disabled,false);
});
test('a listing the Host cut short says so where it ends, with no number made up and no count given',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'a',type:'file'}],truncated:true});
  const notes=f.all().filter(n=>n.props.className==='rssh-files-note');
  assert.deepEqual(notes.map(note=>[note.props['data-note'],note.props.style['--rssh-files-depth']]),[['truncated',0]],'the last line of the tree');
  assert.equal(text(notes[0]),'files.treeTruncated');assert.doesNotMatch(text(f.tree),/files\.items/);
});
// ---- The tree --------------------------------------------------------------------------------------------------------------
// The rows of the tree, and the lines under a folder saying how it stands.
const treeRowsOf=f=>f.all().filter(n=>n.type==='Button'&&n.props.className==='rssh-files-row');
const treeRow=(f,path)=>treeRowsOf(f).find(n=>n.props.title===path);
const treeNotes=f=>f.all().filter(n=>n.props.className==='rssh-files-note');
test('a folder opens and closes in place and its entries are read once; which folders are open is kept across a switch of view and dropped with the conversation',async t=>{
  const root={ok:true,entries:[{name:'a.txt',type:'file'},{name:'src',type:'directory'}],remotePath:'/home/me/proj'};
  const f=fixture(t);await f.reply(root);
  const titles=()=>treeRowsOf(f).map(n=>n.props.title);
  const mark=path=>flat(treeRow(f,path)).find(n=>n.type==='Glyph');
  assert.equal(treeRow(f,'src').props['aria-expanded'],false);assert.equal(mark('src').props.open,false,'a folder that is closed is drawn as a closed one');
  treeRow(f,'src').props.onClick();f.render();
  assert.deepEqual([f.requests.at(-1).args.action,f.requests.at(-1).args.path],['list','src'],'its entries are asked for when it is first opened');
  assert.deepEqual(titles(),['src','a.txt'],'and the rows already drawn stay while they are read');
  await f.reply({ok:true,entries:[{name:'b.txt',type:'file'},{name:'app',type:'directory'},{name:'a.txt',type:'file'}]});
  assert.deepEqual(titles(),['src','src/app','src/a.txt','src/b.txt','a.txt'],'its entries are drawn under it, folders first and in natural order');
  assert.deepEqual(treeRowsOf(f).map(n=>n.props.style['--rssh-files-depth']),[0,1,1,1,0],'each at the depth of its folder');
  assert.equal(treeRow(f,'src').props['aria-expanded'],true);assert.equal(mark('src').props.open,true,'an open folder is drawn as an open one');
  assert.equal(f.byClass('rssh-files-path').props.title,'/home/me/proj','where the Host said the workspace is heads the page, wherever in it the person looks');
  const listed=f.requests.length;
  treeRow(f,'src').props.onClick();f.render();assert.deepEqual(titles(),['src','a.txt'],'it closes in place');
  treeRow(f,'src').props.onClick();f.render();assert.equal(titles().length,5,'and opens again in place');
  assert.equal(f.requests.length,listed,'with its entries as they were read: nothing is asked of the Host again');
  f.button('files.view.search').props.onClick();f.render();assert.deepEqual(titles(),[],'the search is shown in place of the tree');
  f.button('files.view.files').props.onClick();f.render();assert.equal(titles().length,5,'coming back to the files, the folder is as open as it was left');
  assert.equal(f.requests.length,listed,'and nothing is asked of the Host for that either');
  f.navigate(undefined,'s2');
  await f.reply(root);
  assert.deepEqual(f.requests.slice(-1).map(request=>[request.args.sessionId,request.args.action,request.args.path]),[['s2','list','.']]);
  assert.deepEqual(titles(),['src','a.txt'],'with another conversation, no folder of the one before is open');
});
test('a folder says how it stands in a line under it — that it is being read; why it could not be read, with a way to try again; that it is empty; or, where its entries end, that the Host cut the listing short — and the rows already drawn stay while it is read again',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'src',type:'directory'}]});
  const lines=()=>treeNotes(f).map(n=>[n.props['data-note'],n.props.role,n.props.style['--rssh-files-depth']]);
  treeRow(f,'src').props.onClick();f.render();
  assert.deepEqual(lines(),[['loading','status',1]],'being read: one line under the folder says so, at its depth');
  assert.equal(treeNotes(f)[0].children[0].type,'StateDot');assert.equal(text(treeNotes(f)[0].children[1]),'agents.loading');
  await f.reply({ok:false,error:'Permission denied'});
  assert.deepEqual(lines(),[['failed','alert',1]]);assert.equal(text(treeNotes(f)[0].children[0]),'files.failed： Permission denied','the plugin\u2019s words and the Host\u2019s reason');
  assert.equal(treeRow(f,'src').props['aria-expanded'],true,'the folder stays open');
  const retry=f.all().find(n=>n.props.className==='rssh-files-retry');assert.equal(text(retry),'files.folderRetry');
  retry.props.onClick();f.render();
  assert.deepEqual([f.requests.at(-1).args.action,f.requests.at(-1).args.path],['list','src'],'the way to try again reads the folder again');
  assert.deepEqual(lines(),[['loading','status',1]],'and the failure gives way to its being read');
  await f.reply({ok:true,entries:[]});
  assert.deepEqual(lines(),[['empty','status',1]]);assert.equal(text(treeNotes(f)[0]),'files.empty','a folder with nothing in it says so');
  // Read again: the rows already drawn stay, each folder says that it is being read, and a cut listing says so where it ends.
  f.button('agents.refresh').props.onClick();f.render();
  assert.deepEqual(f.requests.slice(-2).map(request=>[request.args.action,request.args.path]),[['list','.'],['list','src']],'the root of the workspace and the folder that is open');
  assert.deepEqual(lines(),[['loading','status',1],['empty','status',1]],'the folder that is open says that it is being read again, over the line that was already drawn; the root is the page\u2019s own request, which the footer speaks for');
  assert.match(text(f.byClass('rssh-files-footer')),/agents.loading/);
  assert.deepEqual(treeRowsOf(f).map(n=>n.props.title),['src'],'and the rows already drawn stay');
  await f.reply({ok:true,entries:[{name:'src',type:'directory'}]},f.requests.length-2);
  await f.reply({ok:true,entries:[{name:'two',type:'file'},{name:'one',type:'file'}],truncated:true});
  assert.deepEqual(treeRowsOf(f).map(n=>n.props.title),['src','src/one','src/two']);
  assert.deepEqual(lines(),[['truncated','status',1]],'a listing the Host cut short says so where it ends');
  // With no words from the Host, the line names the plugin\u2019s own words, once.
  f.button('agents.refresh').props.onClick();f.render();
  await f.reply({ok:true,entries:[{name:'src',type:'directory'}]},f.requests.length-2);await f.reply({ok:false});
  assert.equal(text(treeNotes(f)[0].children[0]),'files.failed');
});
test('the file open in the view is marked in the tree, which stays on the page with it; a file opened from elsewhere — a search result, a change, a link — has the folders on its way opened and listed',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'a.txt',type:'file'},{name:'src',type:'directory'}],remotePath:'/home/me/proj'});
  const titles=()=>treeRowsOf(f).map(n=>n.props.title);
  treeRow(f,'a.txt').props.onClick();f.render();await f.reply({ok:true,content:'x',binary:false,version:'v1',size:1,remotePath:'/home/me/proj/a.txt'});
  assert.equal(treeRow(f,'a.txt').props['aria-current'],'page','the file open in the view is the current row of the tree');
  assert.equal(treeRow(f,'src').props['aria-current'],undefined,'and no other row is');
  assert.deepEqual(titles(),['src','a.txt'],'the tree stays on the page with the file');
  assert.equal(text(f.byClass('rssh-files-document-path')),'a.txt');assert.equal(f.byClass('rssh-files-document-path').props.title,'/home/me/proj/a.txt','the document names the file, and where the Host said it is');
  // Opened from elsewhere: read, and its folders opened and listed.
  const from=f.requests.length;
  f.navigate('src/deep/b.txt');f.render();
  assert.deepEqual(f.requests.slice(from).map(request=>[request.args.action,request.args.path]),[['read','src/deep/b.txt'],['list','src'],['list','src/deep']]);
  await f.reply({ok:true,entries:[{name:'deep',type:'directory'}]},from+1);
  await f.reply({ok:true,entries:[{name:'b.txt',type:'file'}]},from+2);
  await f.reply({ok:true,content:'deep',binary:false,version:'v1',size:4},from);
  assert.deepEqual(titles(),['src','src/deep','src/deep/b.txt','a.txt'],'the file is shown where it is, under folders that are now open');
  assert.deepEqual([treeRow(f,'src').props['aria-expanded'],treeRow(f,'src/deep').props['aria-expanded']],[true,true]);
  assert.deepEqual([treeRow(f,'src/deep/b.txt').props['aria-current'],treeRow(f,'a.txt').props['aria-current']],['page',undefined],'the file opened last is the current one');
  // A path from outside may be absolute: it lies in the workspace only under where the Host said the workspace is.
  f.navigate('/home/me/proj/src/c.txt');f.render();
  assert.deepEqual(f.requests.slice(-1).map(request=>[request.args.action,request.args.path]),[['read','/home/me/proj/src/c.txt']],'the file is read by the path given; its folder is open already');
  f.navigate('/elsewhere/x.txt');f.render();
  assert.deepEqual(f.requests.slice(-1).map(request=>[request.args.action,request.args.path]),[['read','/elsewhere/x.txt']],'a file outside the workspace is read, and no folder is opened for it');
  assert.deepEqual(f.all().find(n=>n.type===WorkspaceSearch)||{},{});assert.equal(titles().length,4);
});
test('a file with unsaved edits says so on its row; what Git reported of a file is said beside its name once a report has been read — what happened to it and, where Git counted, how much — and nothing is said of a file Git did not report',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'a.txt',type:'file'},{name:'b.txt',type:'file'},{name:'new.txt',type:'file'},{name:'plain.txt',type:'file'}]});
  const marks=path=>flat(treeRow(f,path)).find(n=>n.type===GitMarks).props.changes;
  assert.deepEqual([marks('a.txt'),marks('new.txt')],[[],[]],'while no report has been read, nothing of Git is said');
  f.button('files.view.git').props.onClick();f.render();
  f.all().find(n=>n.type===WorkspaceGit).props.onView(view=>({...view,read:statusRead({ok:true,unstaged:[{path:'a.txt',status:'modified',additions:3,deletions:1},{path:'new.txt',status:'untracked'}],staged:[{path:'b.txt',status:'added',additions:12,deletions:0}]},1)}));f.render();
  f.button('files.view.files').props.onClick();f.render();
  const said=changes=>changes.map(change=>[change.list,change.label,change.additions,change.deletions]);
  assert.deepEqual(said(marks('a.txt')),[['unstaged','git.status.modified',3,1]],'what Git says happened to the file, and how much of it where Git counted');
  assert.deepEqual(said(marks('b.txt')),[['staged','git.status.added',12,0]]);
  assert.deepEqual(said(marks('new.txt')),[['unstaged','git.status.untracked',undefined,undefined]],'a file Git has not seen has nothing to count, and nothing is made up');
  assert.deepEqual(marks('plain.txt'),[],'a file Git did not report: nothing is said of it');
  treeRow(f,'b.txt').props.onClick();f.render();await f.reply({ok:true,content:'x',binary:false,version:'v1',size:1});
  assert.deepEqual(flat(treeRow(f,'b.txt')).filter(n=>n.props.className==='rssh-files-dirty'),[],'a file as the Host read it says nothing of an edit');
  f.byClass('rssh-file-editor').props.onChange({target:{value:'xy'}});f.render();
  const dirty=path=>flat(treeRow(f,path)).filter(n=>n.props.className==='rssh-files-dirty').map(text);
  assert.deepEqual(dirty('b.txt'),['files.modified'],'a file with unsaved edits says so on its row');assert.deepEqual(dirty('a.txt'),[]);
});
test('refresh reads again what the page shows — the file that is open, the root and every folder that is open, and Git\u2019s report when one is drawn beside the files — and nothing else',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'src',type:'directory'}]});
  treeRow(f,'src').props.onClick();f.render();await f.reply({ok:true,entries:[{name:'a.txt',type:'file'},{name:'shut',type:'directory'}]});
  treeRow(f,'src/a.txt').props.onClick();f.render();await f.reply({ok:true,content:'x',binary:false,version:'v1',size:1});
  const asked=from=>f.requests.slice(from).map(request=>[request.method,request.args.action,request.args.path]);
  let from=f.requests.length;
  f.button('agents.refresh').props.onClick();f.render();
  assert.deepEqual(asked(from),[['sessionFiles','read','src/a.txt'],['sessionFiles','list','.'],['sessionFiles','list','src']],'the open file, the root and the folder that is open; a folder that is shut is not read, and with no report of Git\u2019s on hand none is asked for');
  await f.reply({ok:true,content:'x',binary:false,version:'v1',size:1},from);await f.reply({ok:true,entries:[{name:'src',type:'directory'}]},from+1);await f.reply({ok:true,entries:[{name:'a.txt',type:'file'},{name:'shut',type:'directory'}]},from+2);
  assert.equal(f.byClass('rssh-file-editor').props.value,'x','the file open in the view stays open, read again');
  f.button('files.view.git').props.onClick();f.render();
  f.all().find(n=>n.type===WorkspaceGit).props.onView(view=>({...view,read:statusRead({ok:true,unstaged:[{path:'src/a.txt',status:'modified'}],staged:[]},1)}));f.render();
  f.button('files.view.files').props.onClick();f.render();
  from=f.requests.length;f.button('files.closeFile').props.onClick();f.render();f.button('agents.refresh').props.onClick();f.render();
  assert.deepEqual(asked(from),[['sessionFiles','list','.'],['sessionFiles','list','src'],['gitStatus',undefined,undefined]],'with the file closed the root is the page\u2019s own request; Git\u2019s report, drawn beside the files, is read again too');
  await f.reply({ok:true,entries:[{name:'src',type:'directory'}]},from);await f.reply({ok:true,entries:[{name:'a.txt',type:'file'},{name:'shut',type:'directory'}]},from+1);
  await f.reply({ok:true,unstaged:[{path:'src/a.txt',status:'modified'}],staged:[]});
  assert.equal(f.byClass('rssh-file-document'),undefined);assert.deepEqual(flat(treeRow(f,'src/a.txt')).find(n=>n.type===GitMarks).props.changes.map(change=>change.label),['git.status.modified']);
});
test('full-height CSS has no legacy caps and bundle wires stylesheet and translations',()=>{
  const css=readFileSync(new URL('../src/client/files.css',import.meta.url),'utf8'),legacy=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8'),index=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8');
  const rule=name=>css.match(new RegExp('\\.'+name+' \\{([^}]+)\\}'))?.[1]||'';
  for(const name of ['rssh-session-files','rssh-files-body','rssh-files-list','rssh-file-document','rssh-file-editor','rssh-files-image-view'])assert.match(rule(name),/min-height: 0/);
  assert.match(rule('rssh-session-files'),/overflow: hidden/);assert.match(rule('rssh-files-list'),/flex: 1 1 0/);
  // The tree and the file open in the view share the body: each scrolls by itself, and their ratio follows the bar between them.
  assert.match(rule('rssh-files-body'),/flex-direction: column/);assert.match(rule('rssh-files-list'),/overflow: auto/);assert.match(rule('rssh-file-document'),/flex: var\(--rssh-files-document-grow, 3\) 1 0/);assert.match(rule('rssh-file-document'),/overflow: hidden/);
  assert.match(css,/\.rssh-files-body\[data-document\] > \.rssh-files-list \{ flex: var\(--rssh-files-list-grow, 2\) 1 0; \}/);
  assert.match(rule('rssh-files-splitter'),/flex: none/);assert.match(rule('rssh-files-splitter'),/height: 9px/);assert.match(rule('rssh-files-splitter'),/cursor: row-resize/);assert.match(rule('rssh-files-splitter'),/touch-action: none/);
  assert.match(css,/\.rssh-files-splitter::before \{[^}]*background: var\(--dsw-alias-border-l3\)/);
  assert.match(css,/\.rssh-files-splitter\[data-dragging\]::before[^}]*background: var\(--dsw-alias-state-business-primary\)/);
  assert.match(css,/\.rssh-files-splitter:focus-visible \{ outline: 2px solid var\(--dsw-alias-state-business-primary\)/);
  assert.doesNotMatch(rule('rssh-file-document'),/border-top/,'the bar draws the line between the tree and the file');
  assert.match(rule('rssh-files-row'),/padding: 5px 10px 5px calc\(10px \+ var\(--rssh-files-depth, 0\) \* 16px\)/,'a row is indented by its depth in the tree');
  assert.doesNotMatch(css,/rssh-files-size/,'no size is drawn in the tree');
  assert.match(rule('rssh-file-editor'),/resize: none/);assert.match(rule('rssh-files-toolbar'),/min-height: 38px/);
  assert.doesNotMatch(css,/max-height: (220|320)px|min-height: (240|360)px/);assert.doesNotMatch(legacy,/\.ra-file-list|\.rssh-file-editor/);
  assert.match(css,/@container rssh-files/);
  assert.match(rule('rssh-files-document-bar'),/flex-wrap: wrap/);
  assert.match(css,/\.rssh-files-code-content[^}]*white-space: pre-wrap[^}]*overflow-wrap: anywhere/);
  assert.match(css,/\.rssh-files-code-number[^}]*position: sticky[^}]*left: 0/);
  assert.match(css,/\.rssh-files-code-preview[^}]*overflow: auto/);assert.match(index,/import filesCss from '\.\/files.css'/);assert.match(index,/\+ filesCss/);assert.match(index,/\.\.\.fileMessages.zh/);assert.match(index,/\.\.\.fileMessages.en/);
});
test('when a turn of the conversation ends Git\u2019s report is read again: once for each turn, by the plugin\u2019s own notice of the turn and never by a clock, only while a report is drawn — never at the first sight of a conversation, not twice for one turn, and not while the search is shown', async t => {
  const first='c'.repeat(64),second='d'.repeat(64),third='e'.repeat(64);
  // The plugin's own notice of the conversation, as the app hands it to the page: a Hook over the store, asked for the entry of the conversation.
  const notice=state=>{const store={state:{byId:{s1:{sessionId:'s1',...state}}}};store.hook=selector=>selector(store.state);return store;};
  // A turn of the conversation, as the notice reports it: the page is drawn again, as the app draws it when the notice changes.
  const turn=(page,store,status,completionId)=>{store.state={byId:{s1:{sessionId:'s1',status,...(completionId?{completionId}:{})}}};page.render();};
  const running=notice({status:'running'});
  const f=fixture(t,undefined,{useRemoteSessionStatuses:running.hook});
  const reads=()=>f.requests.filter(request=>request.method==='gitStatus').length;
  assert.equal(reads(),0,'nothing of Git is read while no report is drawn');
  turn(f,running,'completed',first);
  assert.equal(reads(),0,'and a turn that ends then begins nothing');
  // A report on hand, as the view leaves it once it has read one (the view itself stands in here).
  const git=()=>f.all().find(n=>n.type===WorkspaceGit);
  const reported=page=>{git().props.onView(view=>({...view,read:statusRead({ok:true,unstaged:[],staged:[]},1)}));page.render();};
  f.button('files.view.git').props.onClick();f.render();reported(f);
  assert.equal(reads(),0,'nothing is read again until a turn ends');
  turn(f,running,'running');
  assert.equal(reads(),0,'a turn that begins is no reason to read');
  turn(f,running,'completed',second);
  assert.equal(reads(),1,'the turn that has ended is read for');
  assert.deepEqual([git().props.view.read.status,git().props.view.reading],['ready',true],'while it is read again the report on hand stays, and the view says that it is being read');
  turn(f,running,'completed',second);
  assert.equal(reads(),1,'and once for that turn');
  await f.reply({ok:true,unstaged:[],staged:[]});
  assert.equal(git().props.view.reading,false);
  turn(f,running,'completed',second);
  assert.equal(reads(),1,'a notice that says the same again reads nothing more');
  f.button('files.view.search').props.onClick();f.render();
  turn(f,running,'running');turn(f,running,'completed',third);
  assert.equal(reads(),1,'the search is not interrupted by a read');
  f.button('files.view.files').props.onClick();f.render();
  assert.equal(reads(),1,'nor is it read for on coming back: the read belongs to the turn\u2019s ending, and that passed while the search was shown');
  turn(f,running,'running');turn(f,running,'completed',first);
  assert.equal(reads(),2,'but a turn that ends beside the tree, which draws Git\u2019s marks, reads the report again');
  // A conversation first seen with a turn that has already ended: that is no turn that has just ended.
  const done=notice({status:'completed',completionId:first});
  const g=fixture(t,undefined,{useRemoteSessionStatuses:done.hook});
  g.button('files.view.git').props.onClick();g.render();
  g.all().find(n=>n.type===WorkspaceGit).props.onView(view=>({...view,read:statusRead({ok:true,unstaged:[],staged:[]},1)}));g.render();
  turn(g,done,'completed',first);turn(g,done,'completed',second);
  assert.equal(g.requests.filter(request=>request.method==='gitStatus').length,1,'only the turn that ended after it was seen is read for');
  // Without the notice nothing is read again: the capability is not made up.
  const h=fixture(t);
  h.button('files.view.git').props.onClick();h.render();
  h.all().find(n=>n.type===WorkspaceGit).props.onView(view=>({...view,read:statusRead({ok:true,unstaged:[],staged:[]},1)}));h.render();
  assert.equal(h.requests.filter(request=>request.method==='gitStatus').length,0);
});
test('an image past the text limit is previewed from the download stream, with no limit said; the stream, not a read, is what shows it',async t=>{
  const f=fixture(t,'diagrams/map.png');await f.reply({ok:false,code:'file_too_large'},1);f.render();
  assert.doesNotMatch(text(f.tree),/acp.previewTooLarge/,'no limit is said of an image');
  const image=f.byClass('rssh-files-image');
  assert.ok(image,'the image is on the page');assert.equal(image.type,'img');assert.match(image.props.src,/session-download\?/);assert.match(image.props.src,/inline=1/);assert.match(image.props.src,/diagrams%2Fmap\.png/);
  assert.ok(f.button('agents.download'),'and it can still be downloaded');
});
test('a folder being read shows a state dot of its own size before the words: only the words take the row',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'src',type:'directory'}]});
  treeRow(f,'src').props.onClick();f.render();
  const [note]=treeNotes(f);assert.equal(note.props['data-note'],'loading');
  const [dot,words]=note.children;
  assert.equal(dot?.props?.state,'ongoing','the dot comes first');assert.ok(!dot.props.className,'and nothing asks it to take the width of the row');
  assert.equal(words?.type,'span');assert.equal(words.props.className,'rssh-files-note-text','the words alone do');
});
