import React from 'react';
import {Guard} from './guard.js';
import {h,ui,api,formatError} from './shared.js';
import {ImagePreviewModal} from './attachments.js';
import {NativeMessageImage,NativeSentFile} from './native-attachment-view.js';
import {singleImageFit,attachmentFileMeta} from './native-attachment-model.js';
import {isSentImage,sentAttachmentKey,sentImagePresentation,sentAttachmentName,sentImagePreview,shouldLoadSentAttachments} from './sent-attachments-model.js';

// Mirror native MessageImage: the Session loader owns the durable URL and its
// lifetime. This component owns only view state; thumbnail and Lightbox share
// the exact same loaded src, and unmounting one view never revokes shared bytes.
function SentImage({name,presentation,variant,t,load}) {
  const src=presentation.src;
  const [open,setOpen]=React.useState(false),[failed,setFailed]=React.useState(false),[ready,setReady]=React.useState(false),[attempt,setAttempt]=React.useState(0);
  const [dimensions,setDimensions]=React.useState(null),[resource,setResource]=React.useState(()=>{
    const url=src&&load?.peek?.(src);return url?{src,attempt:0,load,url}:null;
  });
  React.useEffect(()=>{
    let live=true;const cached=src?load?.peek?.(src):null;
    setResource(cached?{src,attempt,load,url:cached}:null);setFailed(false);setReady(false);
    if(src&&load)load(src).then(url=>{if(live)setResource({src,attempt,load,url});}).catch(()=>{if(live)setFailed(true);});
    return ()=>{live=false;};
  },[src,attempt,load]);
  const previewSource=sentImagePreview(resource,src,attempt,load);
  const status=failed?'unavailable':presentation.status;
  const label=failed?t('acp.retryImagePreview'):status==='pending'?t('acp.sentImagePending'):status==='unavailable'?t('acp.sentImageUnavailable'):ready?t('acp.previewImage'):t('acp.imagePreviewLoading');
  const retry=()=>{if(src)load?.invalidate(src);setResource(null);setFailed(false);setReady(false);setAttempt(value=>value+1);};
  return h(React.Fragment,null,
    h(NativeMessageImage,{key:attempt,src:previewSource,name,variant,fit:variant==='single'?singleImageFit(dimensions):undefined,failed,ready,label,
      onOpen:()=>setOpen(true),onRetry:retry,onError:()=>setFailed(true),
      onLoad:event=>{setReady(true);setDimensions({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight});}}),
    open&&previewSource?h(ImagePreviewModal,{src:previewSource,name,t,onClose:()=>setOpen(false),onError:()=>setFailed(true)}):null);
}
function SourceContextBody({text,t,name}) {
  const labels={'Source Agent':'acp.sourceAgent','Source remote Agent Session ID':'acp.sourceSessionId','Source remote working directory':'acp.sourceWorkingDirectory'};
  return h('div',{className:'rssh-source-context-preview','aria-label':name},text.split(/\n\n+/).map((block,index)=>{
    if(block.startsWith('Source Agent:'))return h('dl',{key:index,className:'rssh-source-context-meta'},block.split('\n').map((line,lineIndex)=>{
      const split=line.indexOf(': '),label=split<0?line:line.slice(0,split),value=split<0?'':line.slice(split+2);
      return h('div',{key:lineIndex,className:'rssh-source-context-metaRow'},h('dt',null,t(labels[label]||label)),h('dd',null,value));
    }));
    return h('p',{key:index,className:'rssh-source-context-paragraph'},block);
  }));
}
export function SentTextFile({file,name,meta,title,sessionId,t}) {
  const [open,setOpen]=React.useState(false),[view,setView]=React.useState({status:'idle',text:'',error:''}),generation=React.useRef(0),sourceContext=/^session-context-.+\.txt$/.test(name);
  React.useEffect(()=>()=>{generation.current++;},[]);
  async function load() {
    if(open&&view.status==='loading')return;
    const request=++generation.current;setOpen(true);setView({status:'loading',text:'',error:''});
    const result=await api('sessionAttachmentText',{sessionId,remotePath:file.remotePath,size:file.size});if(request!==generation.current)return;
    if(result?.ok&&result.type==='file'&&typeof result.content==='string')setView({status:'ready',text:result.content,error:''});
    else setView({status:'error',text:'',error:formatError(result,t('acp.filePreviewFailed'))});
  }
  function close(){generation.current++;setOpen(false);}
  return h(React.Fragment,null,
    h(NativeSentFile,{name,meta,title,label:`${t('acp.previewFile')}: ${name}`,onOpen:load}),
    open?h(ui.Modal,{open:true,className:'rssh-sent-text-modal'+(sourceContext?' rssh-source-context-modal':''),title:sourceContext?t('acp.sourceContextPreview'):name,closeLabel:t('acp.close'),onClose:close},
      view.status==='loading'?h('p',{role:'status'},t('acp.filePreviewLoading')):
        view.status==='error'?h(React.Fragment,null,h('p',{className:'ra-acp-error',role:'alert'},view.error),h(ui.Button,{variant:'outline',onClick:load},t('acp.retryFilePreview'))):
          sourceContext?h(SourceContextBody,{text:view.text,t,name}):h('pre',{className:'rssh-sent-text-preview','aria-label':name},view.text)):null);
}
export function SentAttachments({item,context,phase,t}) {
  const steerRequestId=item.delivery==='steered'&&typeof item.requestId==='string'&&item.requestId?item.requestId:null;
  const files=Array.isArray(item.attachments)?item.attachments:[],hasImages=files.some(isSentImage),key=sentAttachmentKey(context,item.turnId,steerRequestId);
  const [loaded,setLoaded]=React.useState(null),[attempt,setAttempt]=React.useState(0);
  const previousAttempt=React.useRef(0);
  React.useEffect(()=>{
    if(!hasImages||!shouldLoadSentAttachments(key,loaded,previousAttempt.current,attempt))return;
    previousAttempt.current=attempt;
    let live=true;const controller=new AbortController();
    api('messageAttachments',{id:context.id,dshSessionId:context.dshSessionId,turnId:item.turnId,...(steerRequestId?{steerRequestId}:{})},controller.signal).then(response=>{
      if(live)setLoaded({key,response});
    });
    return ()=>{live=false;controller.abort();};
    // Lifecycle changes retry pending admission; token deltas never poll metadata.
    // Once available, keep the same images/modal mounted through completion.
  },[key,hasImages,phase,attempt,steerRequestId]);
  if(!files.length)return null;
  const response=loaded?.key===key?loaded.response:null;
  const retryable=hasImages&&key&&response&&(response.ok!==true||['unavailable','pending'].includes(response.status));
  // COPY: UserContent.tsx:24–45 attachmentRow, including compactness by ALL
  // attachments, not just image count. No sent filename captions outside cards.
  return h('div',{className:'rssh-sent-attachments','aria-label':t('acp.sentAttachments')},
    h('div',{className:'rssh-native-sent-attachmentRow','data-message-attachments':''},files.map((file,index)=>{
      const name=sentAttachmentName(file,index,t),previewable=file?.type==='text'&&typeof file.remotePath==='string'&&file.remotePath.startsWith('/')&&Number.isSafeInteger(file.size)&&file.size>=0&&file.size<=64*1024&&!!context?.dshSessionId;
      return isSentImage(file)?h('div',{key:JSON.stringify([key,index]),className:'rssh-native-image-gallery','data-align':'end'},
        h(Guard,null,h(SentImage,{name,t,load:context?.loadImage,variant:files.length>1?'tile':'single',presentation:sentImagePresentation(file,index,response,context,item.turnId,steerRequestId)}))):
        previewable?h(SentTextFile,{key:JSON.stringify([file.remotePath,index]),file,name,meta:attachmentFileMeta(name,file.size??file.bytes),sessionId:context.dshSessionId,t,
          title:`${name}\n${file.remotePath}`}):
        h(NativeSentFile,{key:index,name,meta:attachmentFileMeta(name,file.size??file.bytes),
          title:typeof file.remotePath==='string'?`${name}\n${file.remotePath}`:name});
    })),
    retryable?h(ui.Button,{variant:'ghost',size:'sm',onClick:()=>setAttempt(value=>value+1)},t('acp.retryImagePreview')):null);
}
