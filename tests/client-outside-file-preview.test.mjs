import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {filePreviewKind} from '../src/client/file-type-model.js';
import {HIGHLIGHT_LIMIT, languageForFile} from '../src/client/syntax-highlight.js';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';

const filesCss = readFileSync(new URL('../src/client/files.css', import.meta.url), 'utf8');
const previewCss = filesCss.slice(filesCss.indexOf('/* A file named by a path outside the workspace'), filesCss.indexOf('@media (max-width: 640px) { .rssh-external-file-preview'));

const createElement=(type,props,...children)=>({type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})}});
const previews=[];
let markdownText='';
Object.assign(globalThis,{h:createElement,ui:{Modal:'Modal',Button:'Button',MarkdownText:'MarkdownText'},NativeIcon:'NativeIcon',
  filePreviewKind,languageForFile,HIGHLIGHT_LIMIT,formatError:(result,fallback)=>result?.error||fallback,
  SyntaxPreview:props=>{previews.push(props);return createElement('SyntaxPreview',props);},
});
const children=tree=>{const value=tree?.props?.children;return Array.isArray(value)?value:[value];};
const textOf=node=>typeof node==='string'?node:Array.isArray(node)?node.map(textOf).join(''):node?.props?.children!==undefined?textOf(node.props.children):'';
const deferred=()=>{let resolve;const promise=new Promise(value=>{resolve=value;});return{promise,resolve};};
function hookRuntime(){const states=[],refs=[],effects=[];let stateIndex=0,refIndex=0,effectIndex=0,pending=[];const React={Fragment:'Fragment',
  useState(initial){const index=stateIndex++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return[states[index],next=>{states[index]=typeof next==='function'?next(states[index]):next;}];},
  useRef(initial){const index=refIndex++;if(!(index in refs))refs[index]={current:initial};return refs[index];},
  useEffect(effect,deps){const index=effectIndex++,previous=effects[index],changed=!previous||!deps||!previous.deps||deps.length!==previous.deps.length||deps.some((value,i)=>!Object.is(value,previous.deps[i]));if(!changed)return;previous?.cleanup?.();const record={deps,cleanup:null};effects[index]=record;pending.push({record,setup:()=>{record.cleanup=effect()||null;}});},
  };return{render(component,props){globalThis.React=React;stateIndex=0;refIndex=0;effectIndex=0;pending=[];return component(props);},async flush(){for(const item of pending){item.setup();}pending=[];await new Promise(resolve=>setImmediate(resolve));},unmount(){for(const effect of effects)effect?.cleanup?.();}};}
const url=new URL('../src/client/outside-file-preview.js',import.meta.url),source=readFileSync(url,'utf8');
const OutsideFilePreview=runInThisContext(source.replace(/^import .*;$/gm,row=>' '.repeat(row.length)).replace(/^export /gm,'       ')+'\nOutsideFilePreview;',{filename:url.href});
const props={sessionId:'dsh-1',path:'/tmp/out/report.md',line:undefined,t:key=>key,onClose(){}};
const renderedBody=tree=>{const node=children(children(tree)[1])[0];return typeof node?.type==='function'?node.type(node.props):node;};
function setup(api, overrides={}){const calls=[];globalThis.api=async(method,args,signal)=>{calls.push({method,args,signal});return api(method,args,signal);};const runtime=hookRuntime();const all={...props,...overrides};let tree=runtime.render(OutsideFilePreview,all);return{calls,runtime,all,get tree(){return tree;},view(){tree=runtime.render(OutsideFilePreview,all);return tree;}};}

test('an outside file loads as read-only text in a dialog: path, Markdown body, and a close that aborts the read',async()=>{
  const pending=deferred();const t=setup(()=>pending.promise);
  assert.equal(t.tree.type,'Modal'); assert.equal(t.tree.props.title,'report.md');
  assert.equal(children(t.tree)[0].props.children,'/tmp/out/report.md');
  assert.equal(textOf(children(children(t.tree)[1])[0]),'acp.filePreviewLoading');
  await t.runtime.flush();
  assert.deepEqual(t.calls.map(call=>[call.method,call.args]),[['sessionFileText',{sessionId:'dsh-1',path:'/tmp/out/report.md'}]],'the exact read-only operation for this conversation');
  pending.resolve({ok:true,binary:false,content:'# 报告\n\n正文'}); await new Promise(resolve=>setImmediate(resolve));
  t.view();
  const body=renderedBody(t.tree);
  assert.equal(body.type,'div'); assert.equal(body.props.className,'rssh-files-markdown');
  const md=children(body)[0]; assert.equal(md.type,'MarkdownText'); assert.equal(md.props.text,'# 报告\n\n正文'); assert.deepEqual(md.props.labels,{});
  assert.equal(t.calls.length,1,'re-render does not ask again');
  t.runtime.unmount(); assert.equal(t.calls[0].signal.aborted,true,'unmont aborts the in-flight-capable request signal');
});

test('JSON and source files use the syntax preview; plain text keeps its whitespace in a pre',async()=>{
  previews.length=0;
  let t=setup(async()=>({ok:true,binary:false,content:'{"a":1}'}),{path:'/tmp/out/data.json'});
  await t.runtime.flush(); t.view(); const jsonBody=renderedBody(t.tree); jsonBody.type(jsonBody.props);
  assert.equal(previews.at(-1).language,'json'); assert.equal(previews.at(-1).text,'{\n  "a": 1\n}');
  t.runtime.unmount();
  t=setup(async()=>({ok:true,binary:false,content:'print(1)\n'}),{path:'/tmp/out/app.py'});
  await t.runtime.flush(); t.view(); const codeBody=renderedBody(t.tree); codeBody.type(codeBody.props);
  assert.equal(previews.at(-1).language,'python'); assert.equal(previews.at(-1).text,'print(1)\n');
  assert.equal(previews.at(-1).label,'/tmp/out/app.py'); t.runtime.unmount();
  t=setup(async()=>({ok:true,binary:false,content:'  first\nsecond'}),{path:'/tmp/out/notes.txt'});
  await t.runtime.flush(); t.view();
  const plain=renderedBody(t.tree);
  assert.equal(plain.type,'pre'); assert.equal(plain.props.className,'rssh-sent-text-preview'); assert.equal(textOf(plain),'  first\nsecond');
  t.runtime.unmount();
});



test('a GIF outside the workspace is read as image media and previewed',async()=>{
  const data='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const t=setup(async method=>method==='sessionFileMedia'?{ok:true,media:true,data,mimeType:'image/gif'}:{ok:false,error:'wrong method'},{path:'/tmp/out/anim.gif'});
  await t.runtime.flush(); t.view();
  assert.deepEqual(t.calls.map(call=>call.method),['sessionFileMedia'],'raster images use the media read, not the text read');
  const body=renderedBody(t.tree);
  assert.equal(body.type,'div'); assert.equal(body.props.className,'rssh-files-image-view');
  const img=children(body)[0];
  assert.equal(img.type,'img'); assert.equal(img.props.className,'rssh-files-image'); assert.equal(img.props.alt,'/tmp/out/anim.gif');
  assert.equal(img.props.src,'data:image/gif;base64,'+data);
  t.runtime.unmount();
});

test('an SVG outside the workspace is drawn as an image from the text that was read',async()=>{
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>';
  const t=setup(async()=>({ok:true,binary:false,content:svg}),{path:'/tmp/out/diagram.svg'});
  await t.runtime.flush(); t.view();
  const body=renderedBody(t.tree);
  assert.equal(body.type,'div'); assert.equal(body.props.className,'rssh-files-image-view');
  const img=children(body)[0];
  assert.equal(img.type,'img'); assert.equal(img.props.className,'rssh-files-image'); assert.equal(img.props.alt,'/tmp/out/diagram.svg');
  assert.match(img.props.src,/^data:image\/svg\+xml;charset=utf-8,/);
  assert.equal(decodeURIComponent(img.props.src.slice(img.props.src.indexOf(',')+1)),svg,'the image carries the file\u2019s own SVG text');
  t.runtime.unmount();
});

test('a line named with a source file is scrolled to and highlighted once it is read',async()=>{
  let t=setup(async()=>({ok:true,binary:false,content:'a\nb\nc\n'}),{path:'/tmp/out/app.py',line:2});
  await t.runtime.flush(); t.view();
  const bodyNode=children(t.tree)[1];
  const added=[],removed=[],queries=[];let scrolled=0;
  const target={scrollIntoView:options=>{scrolled++;assert.deepEqual(options,{block:'center'});},classList:{add:name=>added.push(name),remove:name=>removed.push(name)}};
  bodyNode.props.ref.current={querySelector:selector=>{queries.push(selector);return selector==='[data-line="2"]'?target:null;}};
  await t.runtime.flush();
  assert.deepEqual(queries,['[data-line="2"]'],'the line is looked up in this dialog body');
  assert.equal(scrolled,1); assert.deepEqual(added,['rssh-files-line-target']);
  t.runtime.unmount(); assert.deepEqual(removed,['rssh-files-line-target'],'and the mark is taken away on unmount');
});

test('binary, too-large, irregular and failed reads each say their own state; a failure can be retried',async()=>{
  for(const [result,key] of [[{ok:true,binary:true,content:''},'acp.filePreviewBinary'],[{ok:false,code:'file_too_large'},'acp.filePreviewTooLarge'],[{ok:false,code:'not_regular_file'},'acp.filePreviewNotRegular']]){
    const t=setup(async()=>result); await t.runtime.flush(); t.view();
    assert.equal(textOf(children(children(t.tree)[1])[0]),key,JSON.stringify(result)); t.runtime.unmount();
  }
  let calls=0;const t=setup(async()=>++calls===1?{ok:false,code:'file_io_error',error:'denied'}:{ok:true,binary:false,content:'retried'},{path:'/tmp/out/notes.txt'});
  await t.runtime.flush(); t.view();
  const fragment=children(children(t.tree)[1])[0];
  assert.equal(fragment.type,'Fragment'); const failed=children(fragment);
  assert.equal(failed[0].props.role,'alert'); assert.equal(textOf(failed[0]),'denied');
  failed[1].props.onClick(); t.view(); await t.runtime.flush(); t.view();
  assert.equal(calls,2,'retry asks the Host again'); const ok=renderedBody(t.tree);
  assert.equal(ok.type,'pre'); assert.equal(textOf(ok),'retried');
  t.runtime.unmount();
});

test('the external preview has one scrollport: the dialog body owns the wheel, not a nested contained preview',()=>{
  const body=previewCss.match(/\.rssh-external-file-preview-body \{([^}]*)\}/)?.[1]??'';
  assert.match(body,/overflow: auto/); assert.match(body,/overscroll-behavior: contain/);
  const rich=previewCss.match(/\.rssh-external-file-preview-body > \.rssh-files-code-preview,\s*\.rssh-external-file-preview-body > \.rssh-files-markdown,\s*\.rssh-external-file-preview-body > \.rssh-files-image-view \{([^}]*)\}/)?.[1]??'';
  assert.match(rich,/flex: none/); assert.match(rich,/min-height: auto/); assert.match(rich,/overflow: visible/); assert.match(rich,/overscroll-behavior: auto/);
  const plain=previewCss.match(/\.rssh-external-file-preview-body > \.rssh-sent-text-preview \{([^}]*)\}/)?.[1]??'';
  assert.match(plain,/max-height: none/); assert.match(plain,/overflow: visible/);
});

test('the shared loading copy says it is reading, not previewing a preview',()=>{
  assert.equal(zh['acp.filePreviewLoading'],'正在读取…'); assert.equal(en['acp.filePreviewLoading'],'Reading…');
});
