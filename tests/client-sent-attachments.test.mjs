import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
import {sentAttachmentKey,sentImageURL,sentImagePresentation,sentAttachmentName,sentImagePreview,shouldLoadSentAttachments} from '../src/client/sent-attachments-model.js';
import {safeImagePreviewURL} from '../src/client/attachments-model.js';
const context={id:'acp:1',dshSessionId:'session-1'},turn='turn-1';
const file={type:'image',name:'attachment',mimeType:'image/png'};
const available={ok:true,status:'available',attachments:[{type:'image',index:0,mimeType:'image/png',status:'available',url:'https://untrusted.invalid/track'}]};

test('sent image identity requires the native session, ACP session and exact turn',()=>{
  assert.equal(sentAttachmentKey(context,turn),'["acp:1","session-1","turn-1"]');
  assert.equal(sentAttachmentKey(context,turn,'req-1'),'["acp:1","session-1","turn-1","req-1"]');
  for(const [value,id] of [[null,turn],[{id:'a'},turn],[context,null]])assert.equal(sentAttachmentKey(value,id),null);
  assert.equal(sentImageURL(context,turn,-1),null);assert.equal(sentImageURL(context,turn,16),null);
});
test('sent image URLs are constructed from scoped identities, never borrowed from event URLs',()=>{
  const result=sentImagePresentation(file,0,available,context,turn);
  assert.equal(result.status,'available');
  const url=new URL(result.src,'http://localhost');
  assert.equal(url.origin,'http://localhost');assert.equal(url.pathname,'/remote-ssh/v3/message-image');
  assert.equal(url.searchParams.get('id'),'acp:1');assert.equal(url.searchParams.get('dshSessionId'),'session-1');
  assert.equal(url.searchParams.get('turnId'),turn);assert.equal(url.searchParams.get('index'),'0');
  const steered=sentImagePresentation(file,0,available,context,turn,'req-1');
  assert.equal(new URL(steered.src,'http://localhost').searchParams.get('steerRequestId'),'req-1');
  assert.equal(sentImagePresentation(file,0,available,context,turn).src,sentImageURL(context,turn,0));
  const escaped=sentImageURL({...context,id:'../?id=other&x=1'},'turn&index=9',1);
  assert.equal(new URL(escaped,'http://localhost').searchParams.get('id'),'../?id=other&x=1');
});
test('the preview URL accepts only the optional, bounded steered request identity',()=>{
  const base='http://localhost/remote-ssh/v3/message-image?id=acp%3A1&dshSessionId=session-1&turnId=turn-1&index=0';
  const origin='http://localhost/';
  assert.equal(typeof safeImagePreviewURL(base,origin),'string');
  assert.equal(typeof safeImagePreviewURL(base+'&steerRequestId=req-1',origin),'string');
  assert.equal(safeImagePreviewURL(base+'&steerRequestId=',origin),null);
  assert.equal(safeImagePreviewURL(base+'&steerRequestId=req-1&steerRequestId=req-2',origin),null);
  assert.equal(safeImagePreviewURL(base+'&steerRequestId='+'x'.repeat(201),origin),null);
  assert.equal(safeImagePreviewURL(base+'&steerRequestId=req-1&extra=1',origin),null);
  assert.equal(safeImagePreviewURL(base+'&steerRequestId=req-1&index=1',origin),null);
});
test('pending, missing, denied and invalid resources are explicit, never rendered as fabricated images',()=>{
  assert.equal(sentImagePresentation(file,0,null,context,turn).status,'loading');
  assert.equal(sentImagePresentation(file,0,{ok:true,status:'pending'},context,turn).status,'pending');
  for(const result of [{ok:false,code:'remote_access_denied'},{ok:true,status:'unavailable'},{...available,attachments:[]},{...available,attachments:[{...available.attachments[0],mimeType:'image/svg+xml'}]}]){
    assert.deepEqual(sentImagePresentation(file,0,result,context,turn),{status:'unavailable'});
  }
  assert.deepEqual(sentImagePresentation(file,0,available,null,turn),{status:'unavailable'});
});
test('mixed file/image metadata resolves by attachment index, not image-array position',()=>{
  const result={...available,attachments:[{...available.attachments[0],index:1}]};
  assert.equal(sentImagePresentation(file,0,result,context,turn).status,'unavailable');
  assert.match(sentImagePresentation(file,1,result,context,turn).src,/index=1$/);
});
test('generic historical labels become a localized image label without inventing a lost filename',()=>{
  const t=key=>key==='acp.imageAttachment'?'图片':'文件';
  assert.equal(sentAttachmentName(file,0,t),'图片 1');
  assert.equal(sentAttachmentName({...file,name:'screen.png'},0,t),'screen.png');
  assert.equal(sentAttachmentName({name:'notes.txt'},1,t),'notes.txt');
});
test('available images remain mounted through turn lifecycle changes; pending and manual retry can reload',()=>{
  const key=sentAttachmentKey(context,turn),loaded={key,response:available};
  assert.equal(shouldLoadSentAttachments(key,loaded,0,0),false);
  assert.equal(shouldLoadSentAttachments(key,loaded,0,1),true);
  assert.equal(shouldLoadSentAttachments(key,{key,response:{ok:true,status:'pending'}},0,0),true);
  assert.equal(shouldLoadSentAttachments('another',loaded,0,0),true);
  assert.equal(shouldLoadSentAttachments(null,loaded,0,0),false);
});
test('SessionClient owns the native-style image loader and Chat passes that exact scope',()=>{
  const session=readFileSync(new URL('../src/client/session.js',import.meta.url),'utf8');
  const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
  assert.match(session,/this\.imageLoader = dependencies\.imageLoader \|\| createSentImageLoader\(\)/);
  assert.match(session,/dispose\(\) \{\s*this\.disposed = true;\s*this\.imageLoader\.dispose\(\)/);
  assert.match(chat,/loadImage:client\.imageLoader/);
  assert.doesNotMatch(chat,/IntersectionObserver|createSentImageLoader/);
});

test('sent renderer aborts old requests, ignores token deltas and provides readonly preview with retry',async()=>{
  const source=readFileSync(new URL('../src/client/sent-attachments.js',import.meta.url),'utf8');
  const transcript=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../src/client/native-attachment-view.css',import.meta.url),'utf8');
  const view=readFileSync(new URL('../src/client/native-attachment-view.js',import.meta.url),'utf8');
  parse(source,{ecmaVersion:'latest',sourceType:'module'});
  parse(transcript,{ecmaVersion:'latest',sourceType:'module'});
  assert.match(source,/live=false;controller.abort\(\)/);
  assert.match(source,/if\(live\)setLoaded\(\{key,response\}\)/);
  assert.match(source,/\[key,hasImages,phase,attempt,steerRequestId\]/);
  assert.match(source,/item\.delivery==='steered'/);
  assert.match(source,/api\('messageAttachments',\{[^\n]*steerRequestId/);
  assert.match(source,/sentImagePresentation\(file,index,response,context,item\.turnId,steerRequestId\)/);
  assert.match(source,/loaded\?\.key===key\?loaded.response:null/);
  assert.match(source,/h\(ImagePreviewModal/);assert.match(view,/loading:'lazy'/);
  // Pending always has an explicit recovery path; no session-wide polling.
  assert.ok(source.includes("['unavailable','pending'].includes(response.status)"));
  // A failed modal must not disable the opener to which native focus returns.
  assert.ok(view.includes("if(failed)return h('button'"));
  assert.ok(source.includes('onOpen:()=>setOpen(true),onRetry:retry'));
  assert.ok(view.includes('onClick:onRetry'));
  assert.doesNotMatch(view,/failed.*disabled:true/);
  assert.doesNotMatch(source,/setAttachments|removeAttachment|setInterval|setTimeout|localStorage|sessionStorage/);
  assert.match(transcript,/h\(SentAttachments/);assert.match(transcript,/!ancestors.length&&\(!item.rootSessionId\|\|item.rootSessionId===item.sessionId\)/);
  assert.match(transcript,/String\(item.text\|\|''\)\.trim\(\)/);
  assert.match(source,/variant:files.length>1\?'tile':'single'/);
  assert.match(source,/singleImageFit\(dimensions\)/);
  assert.match(source,/className:'rssh-native-sent-attachmentRow'/);
  assert.match(source,/h\(NativeSentFile/);assert.doesNotMatch(source,/figcaption|rssh-message-attachment/);
  assert.match(css,/\.rssh-native-image-frame img \{[^}]*object-fit: cover/s);
  assert.match(css,/\.rssh-native-sent-attachmentRow \{[^}]*flex-wrap: wrap/s);
  const adapterCss=readFileSync(new URL('../src/client/sent-attachments.css',import.meta.url),'utf8');
  assert.match(adapterCss,/\.rssh-native-image-gallery, \.rssh-native-sent-attachmentRow \{ min-width: 0; max-width: 100%/);
  assert.match(adapterCss,/flex-basis: min\(240px, 100%\)/);
  assert.match(view,/width:fit.width,aspectRatio:/);assert.doesNotMatch(view,/height:fit.height/);
  assert.match(adapterCss,/max-width: 100%; height: auto/);
  assert.equal((await transform(css,{loader:'css'})).warnings.length,0);
});

test('an image that has no address to load is not drawn and does not throw',()=>{
  const load=()=>Promise.resolve('blob:one');
  // Measured on 2026-12-08 in the owner's window: a sent image without an address threw
  // "Cannot read properties of null (reading 'attempt')" while drawing, the app dropped the plugin's page for that
  // conversation and drew its own in its place.
  assert.equal(sentImagePreview(null,undefined,0,undefined),null,'nothing loaded, nothing to ask for');
  assert.equal(sentImagePreview(null,'attachment:1',0,load),null,'nothing loaded yet');
  assert.equal(sentImagePreview({src:'attachment:1',attempt:0,load,url:'blob:one'},'attachment:1',0,load),'blob:one','what was loaded, for what was asked');
  assert.equal(sentImagePreview({src:'attachment:1',attempt:0,load,url:'blob:one'},'attachment:2',0,load),null,'a different image');
  assert.equal(sentImagePreview({src:'attachment:1',attempt:0,load,url:'blob:one'},'attachment:1',1,load),null,'an earlier attempt');
  const source=readFileSync(new URL('../src/client/sent-attachments.js',import.meta.url),'utf8');
  assert.match(source,/const previewSource=sentImagePreview\(resource,src,attempt,load\);/);
  // One attachment that cannot be drawn does not take the conversation with it.
  assert.match(source,/import \{Guard\} from '\.\/guard\.js';/);
  assert.match(source,/h\(Guard,null,h\(SentImage,/);
});
