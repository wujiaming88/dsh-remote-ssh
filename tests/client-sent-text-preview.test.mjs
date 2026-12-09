import { sentImagePreview } from '../src/client/sent-attachments-model.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';

const createElement=(type,props,...children)=>({type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}});
Object.assign(globalThis,{h:createElement,ui:{Modal:'Modal',Button:'Button',FileTypeIcon:'FileTypeIcon'},NativeIcon:'NativeIcon',sentImagePreview,Guard:'Guard',formatError:(result,fallback)=>result?.error||fallback});
function component(file,name){const url=new URL('../src/client/'+file,import.meta.url),source=readFileSync(url,'utf8');return runInThisContext(source.replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+`\n${name};`,{filename:url.href});}
const NativeSentFile=component('native-attachment-view.js','NativeSentFile');globalThis.NativeSentFile=NativeSentFile;
const SentTextFile=component('sent-attachments.js','SentTextFile');
const children=tree=>{const value=tree?.props?.children;return Array.isArray(value)?value:[value];};
function deferred(){let resolve;const promise=new Promise(value=>{resolve=value;});return{promise,resolve};}
function hookRuntime(){const states=[],refs=[],effects=[];let stateIndex=0,refIndex=0,effectIndex=0,pending=[];const React={Fragment:'Fragment',
  useState(initial){const index=stateIndex++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return[states[index],next=>{states[index]=typeof next==='function'?next(states[index]):next;}];},
  useRef(initial){const index=refIndex++;if(!(index in refs))refs[index]={current:initial};return refs[index];},
  useEffect(effect,deps){const index=effectIndex++,previous=effects[index],changed=!previous||!deps||!previous.deps||deps.length!==previous.deps.length||deps.some((value,i)=>!Object.is(value,previous.deps[i]));if(!changed)return;previous?.cleanup?.();const record={deps,cleanup:null};effects[index]=record;pending.push({record,setup:()=>{record.cleanup=effect()||null;}});},
 };return{states,render(component,props){globalThis.React=React;stateIndex=0;refIndex=0;effectIndex=0;pending=[];return component(props);},async flush(){for(const item of pending){item.setup();}pending=[];await new Promise(resolve=>setImmediate(resolve));},unmount(){for(const effect of effects)effect?.cleanup?.();}};}
const props={file:{type:'text',name:'session-context-op.txt',remotePath:'/remote/overview.txt',size:15},name:'session-context-op.txt',meta:'1 KB',title:'session-context-op.txt',sessionId:'session-1',t:key=>key};

test('sent file is a button only when an actual preview action exists',()=>{let opened=0;
  assert.equal(NativeSentFile({name:'a.txt',meta:'1 KB'}).type,'span');const tree=NativeSentFile({name:'a.txt',meta:'1 KB',onOpen:()=>opened++});assert.equal(tree.type,'button');tree.props.onClick();assert.equal(opened,1);
});

test('text card loads the session-scoped remote file and closes its native preview',async()=>{const pending=deferred(),calls=[];globalThis.api=async(method,args)=>{calls.push({method,args});return pending.promise;};
  const runtime=hookRuntime();let tree=runtime.render(SentTextFile,props);let card=NativeSentFile(children(tree)[0].props),loading=card.props.onClick();tree=runtime.render(SentTextFile,props);
  assert.deepEqual(calls,[{method:'sessionAttachmentText',args:{sessionId:'session-1',remotePath:'/remote/overview.txt',size:15}}]);assert.equal(children(tree)[1].props.children.props.children,'acp.filePreviewLoading');
  const sourceText=['Read only relevant recent history.','Source Agent: claude\nSource remote Agent Session ID: source-id\nSource remote working directory: /remote','~/.claude/projects'];
  pending.resolve({ok:true,type:'file',content:sourceText.join('\n\n')});await loading;tree=runtime.render(SentTextFile,props);const modal=children(tree)[1];assert.equal(modal.props.title,'acp.sourceContextPreview');assert.match(modal.props.className,/rssh-source-context-modal/);
  const body=modal.props.children.type(modal.props.children.props),blocks=children(body);assert.equal(body.props.className,'rssh-source-context-preview');assert.equal(blocks[0].type,'p');assert.equal(blocks[1].type,'dl');
  const rows=children(blocks[1]);assert.equal(children(rows[0])[0].props.children,'acp.sourceAgent');assert.deepEqual(rows.map(row=>children(row)[1].props.children),['claude','source-id','/remote']);
  modal.props.onClose();tree=runtime.render(SentTextFile,props);assert.equal(children(tree)[1],null);runtime.unmount();
});

test('SentAttachments routes a bounded remote TXT into the interactive preview component',()=>{Object.assign(globalThis,{
  sentAttachmentKey:()=> 'attachment-key',isSentImage:()=>false,sentAttachmentName:file=>file.name,attachmentFileMeta:()=> '1 KB',
});const SentAttachments=component('sent-attachments.js','SentAttachments'),runtime=hookRuntime();
  const item={turnId:'turn',attachments:[{type:'text',name:'session-context-op.txt',remotePath:'/remote/context.txt',size:100}]},tree=runtime.render(SentAttachments,{item,context:{id:'acp',dshSessionId:'native'},phase:'',t:key=>key});
  const row=children(tree)[0],card=children(row)[0];assert.equal(card.type.name,'SentTextFile');assert.equal(card.props.sessionId,'native');assert.equal(card.props.file.remotePath,'/remote/context.txt');runtime.unmount();
});

test('ordinary text files retain their filename and literal preformatted content',async()=>{globalThis.api=async()=>({ok:true,type:'file',content:'  first\nsecond'});
  const runtime=hookRuntime(),ordinary={...props,name:'notes.txt',file:{...props.file,name:'notes.txt'}};let tree=runtime.render(SentTextFile,ordinary);await NativeSentFile(children(tree)[0].props).props.onClick();tree=runtime.render(SentTextFile,ordinary);const modal=children(tree)[1];
  assert.equal(modal.props.title,'notes.txt');assert.equal(modal.props.children.type,'pre');assert.equal(modal.props.children.props.children,'  first\nsecond');runtime.unmount();
});

test('preview failure has a working retry and close invalidates late responses',async()=>{let calls=0;const pending=deferred();globalThis.api=async()=>++calls===1?{ok:false,error:'denied'}:pending.promise;
  const runtime=hookRuntime();let tree=runtime.render(SentTextFile,props);await NativeSentFile(children(tree)[0].props).props.onClick();tree=runtime.render(SentTextFile,props);let body=children(tree)[1].props.children;assert.equal(children(body)[0].props.children,'denied');
  const retry=children(body)[1].props.onClick();tree=runtime.render(SentTextFile,props);children(tree)[1].props.onClose();const before=runtime.states.slice();pending.resolve({ok:true,type:'file',content:'late'});await retry;assert.deepEqual(runtime.states,before);tree=runtime.render(SentTextFile,props);assert.equal(children(tree)[1],null);runtime.unmount();
});
