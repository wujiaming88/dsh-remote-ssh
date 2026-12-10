import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {formatFileSize,formatFileSizeOver,fileEntryPath,fileDirectory,fileViewState} from '../src/client/files-model.js';
import {fileParentTarget} from '../src/client/ui-pure.js';
import {formatError} from '../src/client/api.js';
import {filePreviewKind} from '../src/client/file-type-model.js';
import {HIGHLIGHT_LIMIT,languageForFile} from '../src/client/syntax-highlight.js';
import {emptyWorkspaceViews,unsavedFiles,withShown,withoutKept} from '../src/client/workspace-views-store.js';

const source=readFileSync(new URL('../src/client/files.js',import.meta.url),'utf8');
const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
// The two other views of the page stand in as themselves: what is looked at here is what the page hands them and keeps for them.
function WorkspaceSearch(){}
function WorkspaceGit(){}
// Execute the actual component/controller with deterministic hook scheduling.
// This checks state and rendered props, not browser layout or native DOM behavior.
const body=ast.body.filter(n=>n.type!=='ImportDeclaration').map(n=>{
  const declaration=n.type==='ExportNamedDeclaration'?n.declaration:n;
  return source.slice(declaration.start,declaration.end);
}).join('\n');
const create=new Function('React','h','ui','api','useT','formatError','FileGlyph','fileParentTarget','formatFileSize','fileEntryPath','fileDirectory','fileViewState','filePreviewKind','HIGHLIGHT_LIMIT','languageForFile','SyntaxPreview','HTTP_BASE','window','fetch','transferFile','writeDownload','WorkspaceSearch','WorkspaceGit','emptyWorkspaceViews','unsavedFiles','withShown','withoutKept',body+';return {RemoteFilesSidebar,assertFileCloseAllowed,messages};');
const flat=node=>!node||typeof node!=='object'?[]:[node,...node.children.flatMap(flat)];
const text=node=>typeof node==='string'?node:node?.children?.map(text).join('')||'';
function fixture(t,path){
  const hooks=[],effects=[],requests=[],events=new Map();let cursor=0,changed=false,tree;
  const effect=(fn,deps)=>{const i=cursor++,old=hooks[i];if(!old||deps.some((v,j)=>v!==old.deps[j])){hooks[i]={deps,cleanup:old?.cleanup};effects.push(()=>{hooks[i].cleanup?.();hooks[i].cleanup=fn();});}};
  const React={Fragment:'Fragment',useState(initial){const i=cursor++;hooks[i]??={value:initial};return[hooks[i].value,value=>{hooks[i].value=typeof value==='function'?value(hooks[i].value):value;changed=true;}];},useRef(value){const i=cursor++;hooks[i]??={current:value};return hooks[i];},useEffect:effect,useLayoutEffect:effect};
  const h=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity).filter(c=>c!==null&&c!==undefined&&c!==false)});
  const api=(method,args)=>new Promise(resolve=>requests.push({method,args,resolve}));
  const window={addEventListener:(type,fn)=>events.set(type,fn),removeEventListener:type=>events.delete(type)};
  const {RemoteFilesSidebar,assertFileCloseAllowed,messages}=create(React,h,{Button:'Button',Modal:'Modal',StateDot:'StateDot'},api,()=> (key,args)=>key+(args?':'+args.count:''),formatError,'Glyph',fileParentTarget,formatFileSize,fileEntryPath,fileDirectory,fileViewState,filePreviewKind,HIGHLIGHT_LIMIT,languageForFile,'SyntaxPreview','/remote',window,()=>{throw Error('Unexpected request')},()=>{throw Error('Unexpected upload or download')},()=>{throw Error('Unexpected download into a chosen file')},WorkspaceSearch,WorkspaceGit,emptyWorkspaceViews,unsavedFiles,withShown,withoutKept);
  let navigation={revision:1,params:path?{path}:{}};const props={sessionId:'s1',useTabInfo:()=>({tab:{id:'files',navigation}})};
  // The app navigates the tab to a path, or moves it to another conversation, as it does from outside the page.
  const navigate=(next,sessionId)=>{navigation={revision:navigation.revision+1,params:next?{path:next}:{}};if(sessionId)props.sessionId=sessionId;render();};
  function render(){let limit=20;do{changed=false;cursor=0;tree=RemoteFilesSidebar(props);while(effects.length)effects.shift()();assert.ok(--limit>0,'hook render converges');}while(changed);return tree;}
  t.after(()=>{for(const hook of hooks)hook?.cleanup?.();});
  render();
  return {requests,events,messages,render,navigate,get tree(){return tree;},all:()=>flat(tree),byClass:name=>flat(tree).find(n=>n.props.className===name),button:label=>flat(tree).find(n=>n.type==='Button'&&(n.props['aria-label']===label||text(n)===label)),close:()=>assertFileCloseAllowed('s1',{id:'files'}),async reply(value,index=requests.length-1){requests[index].resolve(value);await Promise.resolve();render();}};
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
test('navigation preserves relative and absolute paths and root-level preview return',()=>{
  assert.equal(fileEntryPath('.','a.txt'),'a.txt');assert.equal(fileEntryPath('/work/','a.txt'),'/work/a.txt');
  assert.equal(fileDirectory('a.txt'),'.');assert.equal(fileDirectory('/a.txt'),'/');
  assert.equal(fileParentTarget('.','a.txt'),'.');assert.equal(fileParentTarget('.'),null);
  assert.equal(fileParentTarget('/workspace/nested'),'/workspace');assert.equal(fileParentTarget('nested/child'),'nested');
});
test('empty, loading, failed and stale results remain distinct',()=>{
  const state={busy:false,loaded:false,preview:null,entries:[],error:''};
  assert.equal(fileViewState(state),'list');assert.equal(fileViewState({...state,busy:true}),'loading');
  assert.equal(fileViewState({...state,error:'bad'}),'error');assert.equal(fileViewState({...state,loaded:true}),'empty');
  assert.equal(fileViewState({...state,loaded:true,error:'bad'}),'error');
  assert.equal(fileViewState({...state,loaded:true,error:'bad',entries:[{}]}),'list');
  assert.equal(fileViewState({...state,preview:{}}),'preview');
});
test('initial load, empty directory and localized count render without fabricated rows',async t=>{
  const f=fixture(t);assert.equal(f.requests[0].args.path,'.');assert.match(text(f.tree),/agents.loading/);assert.doesNotMatch(text(f.tree),/files.empty/);
  await f.reply({ok:true,entries:[]});assert.match(text(f.tree),/files.empty/);assert.match(text(f.tree),/files.items:0/);
  assert.equal(f.button('agents.parent').props.disabled,true);assert.equal(f.button('files.root').props.disabled,true);
  assert.deepEqual(Object.keys(f.messages.zh).sort(),Object.keys(f.messages.en).sort());
});
test('rows occupy the file body with full-name titles and only known file sizes',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'folder',type:'directory',size:4096},{name:'very-long-name.txt',type:'file',size:1536},{name:'link',type:'symlink'}]});
  const rows=f.all().filter(n=>n.props.className==='rssh-files-row');assert.equal(rows.length,3);
  assert.equal(rows[1].props.title,'very-long-name.txt');assert.match(text(rows[1]),/1.5 KiB/);assert.doesNotMatch(text(rows[0]),/KiB/);
  rows[1].props.onClick();f.render();assert.equal(f.requests.at(-1).args.action,'read');assert.equal(f.requests.at(-1).args.path,'very-long-name.txt');
});
test('refresh retains existing rows and offers explicit retry after a read failure',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[{name:'a',type:'directory'}]});
  f.button('agents.refresh').props.onClick();f.render();assert.ok(f.byClass('rssh-files-list'));assert.equal(f.byClass('rssh-files-row').props.disabled,true);
  await f.reply({ok:false,error:'Offline'});assert.ok(f.byClass('rssh-files-list'));assert.match(text(f.tree),/Offline/);
  f.button('files.retry').props.onClick();f.render();assert.equal(f.requests.at(-1).args.path,'.');
});
test('initial failure is not shown as an empty directory and retries its actual path',async t=>{
  const f=fixture(t,'nested/a.txt');await f.reply({ok:false,error:'No connection'});
  assert.match(text(f.tree),/files.failed/);assert.doesNotMatch(text(f.tree),/files.empty/);
  f.button('files.retry').props.onClick();f.render();assert.equal(f.requests.at(-1).args.path,'nested/a.txt');assert.equal(f.requests.at(-1).args.action,'read');
});
test('editor locks during reads and writes; an unsaved edit keeps the tab open and its file from being read again, but no longer holds the tree or the other views',async t=>{
  const f=fixture(t,'a.txt');await f.reply({ok:true,content:'original',binary:false,version:'v1',size:8});
  f.byClass('rssh-file-editor').props.onChange({target:{value:'edited'}});f.render();
  // The tree stays open to the person while the edit waits: the way up, the way to the root and the other views are not held by it.
  assert.equal(f.button('agents.parent').props.disabled,false);assert.equal(f.button('files.root').props.disabled,false);
  for(const label of ['files.view.search','files.view.git'])assert.equal(f.button(label).props.disabled,false,label);
  assert.ok(f.events.has('beforeunload'));assert.throws(f.close,/Save or discard/);
  // Its own file is not read again while it has the edit: what was typed would be replaced. A transfer waits for the edit too.
  assert.equal(f.button('agents.refresh').props.disabled,true);assert.equal(f.button('agents.upload').props.disabled,true);
  const asked=f.requests.length;
  f.navigate('a.txt');assert.equal(f.requests.length,asked,'nothing is asked of the Host for the file on the page');assert.match(text(f.tree),/acp.unsavedFile/);assert.equal(f.byClass('rssh-file-editor').props.value,'edited');
  f.button('acp.saveFile').props.onClick();f.render();assert.equal(f.requests.at(-1).args.content,'edited');assert.equal(f.requests.at(-1).args.expectedVersion,'v1');
  assert.equal(f.byClass('rssh-file-editor').props.readOnly,true);assert.equal(f.button('acp.discardFile').props.disabled,true);
  await f.reply({ok:true,version:'v2'});assert.equal(f.byClass('rssh-file-editor').props.readOnly,false);assert.equal(f.button('agents.parent').props.disabled,false);assert.doesNotThrow(f.close);
  f.button('agents.refresh').props.onClick();f.render();assert.equal(f.byClass('rssh-file-editor').props.readOnly,true);
});
test('an unsaved edit belongs to its file: leaving the file for the tree keeps the edit, the file says so where it is listed, and it opens again with the edit without being read',async t=>{
  const f=fixture(t);const entries=[{name:'a.txt',type:'file',size:8},{name:'b.txt',type:'file',size:8}];
  await f.reply({ok:true,entries,remotePath:'/home/me/proj'});
  const row=name=>f.all().find(n=>n.type==='Button'&&n.props.title===name);
  const up=async()=>{f.button('agents.parent').props.onClick();f.render();await f.reply({ok:true,entries,remotePath:'/home/me/proj'});};
  assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-dirty'),[],'no file has unsaved edits: none is marked');
  row('a.txt').props.onClick();f.render();await f.reply({ok:true,content:'original',binary:false,version:'v1',size:8,remotePath:'/home/me/proj/a.txt'});
  f.byClass('rssh-file-editor').props.onChange({target:{value:'edited'}});f.render();
  await up();
  // The edit has left the page with its file, not gone: the tab still cannot be closed over it, and the file says it is modified in the tree.
  assert.throws(f.close,/Save or discard/);assert.ok(f.events.has('beforeunload'));assert.equal(f.byClass('rssh-file-editor'),undefined,'the edit is not kept by drawing the file');
  const marked=f.all().filter(n=>n.props.className==='rssh-files-dirty');
  assert.deepEqual(marked.map(text),['files.modified']);assert.ok(marked.every(mark=>flat(row('a.txt')).includes(mark)),'said on the row of the file that has the edit, and nowhere else');
  assert.doesNotMatch(text(row('b.txt')),/files.modified/);
  // Another file opens in the meantime; the first keeps its edit.
  row('b.txt').props.onClick();f.render();await f.reply({ok:true,content:'other',binary:false,version:'v1',size:5,remotePath:'/home/me/proj/b.txt'});
  assert.equal(f.byClass('rssh-file-editor').props.value,'other');assert.throws(f.close,'the edit of the file left behind is what keeps the tab open');
  await up();
  const asked=f.requests.length;
  row('a.txt').props.onClick();f.render();
  assert.equal(f.requests.length,asked,'the file is not read again: it is shown as it was left, edit and all');
  assert.equal(f.byClass('rssh-file-editor').props.value,'edited');assert.equal(f.button('acp.saveFile').props.disabled,false);
  assert.equal(f.byClass('rssh-files-path').props.title,'/home/me/proj/a.txt','where the Host said this file is');
  assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-dirty').map(text),['files.modified'],'the document bar says so; the file is no longer listed');
  // Leaving it again with the edit still there, and coming back through the way up: the same.
  await up();assert.equal(f.all().filter(n=>n.props.className==='rssh-files-dirty').length,1);
  row('a.txt').props.onClick();f.render();f.button('acp.discardFile').props.onClick();f.render();
  assert.equal(f.byClass('rssh-file-editor').props.value,'original');assert.doesNotThrow(f.close,'nothing is unsaved any more');
  await up();assert.deepEqual(f.all().filter(n=>n.props.className==='rssh-files-dirty'),[]);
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
  tab('files.view.git').props.onClick();f.render();view(WorkspaceGit).props.onView(kept=>({...kept,list:'staged',selected:'a.js'}));f.render();
  tab('files.view.search').props.onClick();f.render();assert.equal(view(WorkspaceGit),undefined);
  tab('files.view.git').props.onClick();f.render();
  assert.deepEqual([view(WorkspaceGit).props.view.list,view(WorkspaceGit).props.view.selected],['staged','a.js'],'and so is what Git reported');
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
test('oversized preview provides one explanation and returns to its correct directory',async t=>{
  const f=fixture(t,'nested/large.dat');await f.reply({ok:false,code:'file_too_large'});
  assert.match(text(f.tree),/acp.previewTooLarge/);assert.doesNotMatch(text(f.tree),/agents.binary/);assert.ok(f.button('agents.download'),'a way to download it');
  f.button('agents.parent').props.onClick();f.render();assert.equal(f.requests.at(-1).args.path,'nested');assert.equal(f.requests.at(-1).args.action,'list');
});
test('image retry remounts a failed image rather than merely clearing feedback',async t=>{
  const f=fixture(t,'a.png');await f.reply({ok:true,binary:true});const image=f.byClass('rssh-files-image');
  image.props.onError();f.render();f.button('files.retry').props.onClick();f.render();await f.reply({ok:true,binary:true});
  assert.notEqual(f.byClass('rssh-files-image').props.key,image.props.key);
});
test('code/config previews default to type-aware mode with an explicit source toggle',async t=>{
  const f=fixture(t,'/repo/src/App.tsx');await f.reply({ok:true,content:'const x = 1;',binary:false,version:'v1',size:12});
  const preview=f.all().find(n=>n.type==='SyntaxPreview');assert.ok(preview);assert.equal(preview.props.language,'typescript');assert.equal(preview.props.text,'const x = 1;');
  f.button('files.edit').props.onClick();f.render();assert.equal(f.byClass('rssh-file-editor').props.value,'const x = 1;');
  f.button('files.preview').props.onClick();f.render();assert.ok(f.all().find(n=>n.type==='SyntaxPreview'));
  f.button('files.edit').props.onClick();f.render();f.byClass('rssh-file-editor').props.onChange({target:{value:'const x = 2;'}});f.render();
  assert.equal(f.button('files.preview').props.disabled,true);assert.equal(f.button('acp.saveFile').props.disabled,false);
});
test('truncated directories are disclosed instead of displaying an exact total',async t=>{
  const f=fixture(t);await f.reply({ok:true,entries:[],truncated:true});assert.match(text(f.tree),/files.truncated/);assert.doesNotMatch(text(f.tree),/files.items/);
});
test('full-height CSS has no legacy caps and bundle wires stylesheet and translations',()=>{
  const css=readFileSync(new URL('../src/client/files.css',import.meta.url),'utf8'),legacy=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8'),index=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8');
  const rule=name=>css.match(new RegExp('\\.'+name+' \\{([^}]+)\\}'))?.[1]||'';
  for(const name of ['rssh-session-files','rssh-files-list','rssh-file-document','rssh-file-editor','rssh-files-image-view'])assert.match(rule(name),/min-height: 0/);
  assert.match(rule('rssh-session-files'),/overflow: hidden/);assert.match(rule('rssh-files-list'),/flex: 1 1 0/);
  assert.match(rule('rssh-file-editor'),/resize: none/);assert.match(rule('rssh-files-toolbar'),/min-height: 38px/);
  assert.doesNotMatch(css,/max-height: (220|320)px|min-height: (240|360)px/);assert.doesNotMatch(legacy,/\.ra-file-list|\.rssh-file-editor/);
  assert.match(css,/@container rssh-files/);
  assert.match(rule('rssh-files-document-bar'),/flex-wrap: wrap/);
  assert.match(css,/\.rssh-files-code-content[^}]*white-space: pre-wrap[^}]*overflow-wrap: anywhere/);
  assert.match(css,/\.rssh-files-code-number[^}]*position: sticky[^}]*left: 0/);
  assert.match(css,/\.rssh-files-code-preview[^}]*overflow: auto/);assert.match(index,/import filesCss from '\.\/files.css'/);assert.match(index,/\+ filesCss/);assert.match(index,/\.\.\.fileMessages.zh/);assert.match(index,/\.\.\.fileMessages.en/);
});
