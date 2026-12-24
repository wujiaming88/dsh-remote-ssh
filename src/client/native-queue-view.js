// COPY/ADAPT: DSH 0.3.0-rc.1 dsh-client-ui-conversation/src/client/queue/QueueDock.tsx
// and QueueDock.module.css, with dsh-client-ui-primitives/src/client/InlineEditor.tsx
// and InlineEditor.module.css for the row's editor (MIT). Props-only remote snapshot;
// atomic edit/remove/promote. Image thumbnails use .thumb's 24×24 rule; the URL is
// the Host-authorized message-image route for the queued turn, not a metadata URL.
// Not copied: local pending rows (.pendingRow — the plugin queues only what the Host reports).
// Re-read in 3.0.0-rc.151 (lifecycle batch 3): the header's count is the app's own words (QueueDock.tsx:204, `queue.count`:
// 「{n} 条排队消息」), and each action of a row is explained by the app's Tooltip — a bubble after 500 ms of hover or a keyboard focus
// (QueueDock.tsx:263-344), the plugin's copy of it in native-overlays.js — in place of a `title`. As in the app, a hint for a button that
// cannot be used stays a `title`: a disabled button fires no hover events (QueueDock.tsx:217).
import React from 'react';
import {h,NativeIcon,ui} from './shared.js';
import {queueRows,queuePresentation,queueAttachment,queueSendNowFailureKey,queueSendNowShortKey} from './native-queue-model.js';
import {sentImageURL} from './sent-attachments-model.js';

// InlineEditor.tsx: an autofocused textarea that grows with its text up to six lines, then
// scrolls. Enter saves, Shift+Enter breaks the line, Enter during IME composition does
// nothing, and Escape cancels. The plugin keeps the field disabled while a row is busy.
function InlineEditor({value,label,onChange,onSave,onCancel,disabled,className}) {
  const ref=React.useRef(null);
  React.useLayoutEffect(()=>{
    const node=ref.current;
    // The textarea mounts before layout effects run.
    const fit=()=>{node.style.height='auto';node.style.height=`${node.scrollHeight+node.offsetHeight-node.clientHeight}px`;};
    fit();
    // A width change rewraps the text; the refit height leaves the width unchanged.
    const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(fit);
    observer?.observe(node);
    return ()=>observer?.disconnect();
  },[value]);
  return h('textarea',{ref,autoFocus:true,rows:1,className,'aria-label':label,value,disabled,
    onChange:event=>onChange(event.currentTarget.value),
    onKeyDown:event=>{
      if(event.key==='Escape'){if(!disabled)onCancel();return;}
      // keyCode 229 is the legacy IME-composition signal engines emit without isComposing.
      const composing=event.nativeEvent.isComposing||Reflect.get(event.nativeEvent,'keyCode')===229;
      if(event.key!=='Enter'||event.shiftKey||composing)return;
      event.preventDefault();onSave();
    }});
}

function QueueThumb({context,turnId,index,label}) {
  const load=context?.loadImage,src=context&&turnId?sentImageURL(context,turnId,index):null;
  const [url,setUrl]=React.useState(()=>src?load?.peek?.(src)||null:null);
  React.useEffect(()=>{
    let live=true;
    if(!src||!load){setUrl(null);return;}
    const cached=load.peek?.(src);setUrl(cached||null);
    if(cached)return;
    load(src).then(value=>{if(live)setUrl(value);},()=>{if(live)setUrl(null);});
    return ()=>{live=false;};
  },[src,load]);
  return url?h('img',{className:'rssh-native-queue-thumb',src:url,alt:label,decoding:'async',onError:()=>setUrl(null)}):h('span',{className:'rssh-native-queue-thumb','aria-hidden':true});
}
function QueueAttachment({file,t,context,turnId,index}) {
  const view=queueAttachment(file),name=view.name||t(view.image?'acp.imageAttachment':'acp.fileAttachment');
  if(view.image)return h(QueueThumb,{context,turnId,index,label:name});
  return h('span',{className:'rssh-native-queue-file',title:name},
    h('span',{className:'rssh-native-queue-fileIcon','aria-hidden':true},h(NativeIcon,{name:'file',size:16})),
    h('span',{className:'rssh-native-queue-fileName'},name),
    view.size?h('span',{className:'rssh-native-queue-fileSize'},view.size):null);
}
export function NativeQueueView({items=[],disabled=false,canSendNow=false,sendNowReason='',onRemove,onEdit,onSendNow,t,notify,imageContext=null}) {
  const rows=queueRows(items),[collapsed,setCollapsed]=React.useState(true),[busy,setBusy]=React.useState(null);
  const [busyKind,setBusyKind]=React.useState(null),[error,setError]=React.useState(null);
  const [editing,setEditing]=React.useState(null);
  const listId=React.useId(),active=React.useRef(false),inFlight=React.useRef(false);
  React.useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  React.useEffect(()=>{if(!rows.length){setCollapsed(true);setError(null);setEditing(null);}},[rows.length]);
  React.useEffect(()=>{if(editing&&!rows.some(row=>row.requestId===editing.requestId))setEditing(null);},[editing,rows]);
  const view=queuePresentation(rows.length,collapsed,busy);
  async function run(requestId,kind,work,failureKey) {
    if(disabled||inFlight.current)return false;
    inFlight.current=true;setBusy(requestId);setBusyKind(kind);setError(null);
    try {await work();return true;}
    // QueueDock.tsx:166-168: a refused action is said briefly by the notice (`notify`, the app's own). Where none is given, the panel's own row says it.
    catch (error) {
      const key=failureKey || queueSendNowFailureKey(error);
      if(active.current){if(notify)notify(t(queueSendNowShortKey(key)));else setError(key);}
      return false;
    }
    finally {inFlight.current=false;if(active.current){setBusy(null);setBusyKind(null);}}
  }
  function remove(requestId) { return run(requestId,'remove',()=>onRemove(requestId),'acp.queueRemoveFailed'); }
  function promote(requestId) { return run(requestId,'promote',()=>onSendNow(requestId),null); }
  async function save() {
    if(!editing||!editing.text.trim())return;
    const requestId=editing.requestId,text=editing.text;
    if(await run(requestId,'edit',()=>onEdit(requestId,text),'acp.queueEditFailed')&&active.current)setEditing(null);
  }
  if(!view.visible)return null;
  return h('div',{className:'rssh-native-queue-dock','data-queue-dock':''},
    h('div',{className:'rssh-native-queue-panel'},
      view.header?h('button',{type:'button',className:'rssh-native-queue-header','aria-controls':listId,'aria-expanded':view.expanded,disabled:!!busy,onClick:()=>setCollapsed(value=>!value)},
        h('span',{className:'rssh-native-queue-lead'},h(NativeIcon,{name:'queue',size:14})),
        h('span',{className:'rssh-native-queue-count'},t('acp.queueCount',{n:rows.length})),
        h('span',{className:'rssh-native-queue-chevron','aria-hidden':true},h(NativeIcon,{name:view.expanded?'chevron-down':'chevron-up',size:14}))):null,
      h('ul',{id:listId,className:'rssh-native-queue-list',hidden:!view.listVisible,'aria-label':t('acp.queueMessages')},view.listVisible?rows.map(row=>{
        const rowEditing=editing?.requestId===row.requestId;
        return h('li',{key:row.requestId,className:'rssh-native-queue-row','data-editing':rowEditing?'':undefined,'aria-busy':busy===row.requestId},
          rows.length===1?h('span',{className:'rssh-native-queue-lead'},h(NativeIcon,{name:'queue',size:14})):null,
          Array.isArray(row.attachments)&&row.attachments.length?h('span',{className:'rssh-native-queue-attachments'},row.attachments.map((file,index)=>h(QueueAttachment,{key:index,file,t,context:imageContext,turnId:row.turnId,index}))):null,
          rowEditing?h('div',{className:'rssh-native-queue-editor'},
            h(InlineEditor,{className:'rssh-native-queue-editor-input',value:editing.text,label:t('acp.queueEdit'),disabled:disabled||!!busy,
              onChange:text=>setEditing(current=>current&&current.requestId===row.requestId?{...current,text}:current),
              onSave:()=>void save(),onCancel:()=>setEditing(null)}),
            h('div',{className:'rssh-native-queue-actions'},
              h(ui.Tooltip,{label:t(busyKind==='edit'?'acp.queueSaving':'acp.queueSave'),side:'bottom',delayMs:500},
                h('button',{type:'button',className:'rssh-native-queue-action rssh-native-queue-save',disabled:disabled||!!busy||!editing.text.trim(),
                  'aria-label':t(busyKind==='edit'?'acp.queueSaving':'acp.queueSave'),onClick:()=>void save()},h(NativeIcon,{name:'check',size:14}))),
              h(ui.Tooltip,{label:t('acp.queueCancelEdit'),side:'bottom',delayMs:500},
                h('button',{type:'button',className:'rssh-native-queue-action',disabled:!!busy,'aria-label':t('acp.queueCancelEdit'),onClick:()=>setEditing(null)},h(NativeIcon,{name:'close',size:14}))))):
          h('span',{className:'rssh-native-queue-preview',title:row.textTruncated?t('acp.queueTruncated'):undefined},String(row.text||'').replace(/\s+/g,' ').trim()),
          !rowEditing&&row.textTruncated?h('span',{className:'rssh-native-queue-status',title:t('acp.queueTruncated'),'aria-label':t('acp.queueTruncated')},'…'):null,
          rowEditing?null:h('div',{className:'rssh-native-queue-actions'},
            onEdit?h(ui.Tooltip,{label:t('acp.queueEdit'),side:'bottom',delayMs:500,disabled:row.textTruncated},
              h('button',{type:'button',className:'rssh-native-queue-action',disabled:disabled||!!busy||row.textTruncated,
                // QueueDock.tsx:217,293-306: the bubble is not raised for a button that cannot be used, and its reason is the button's `title`.
                title:row.textTruncated?t('acp.queueEditTruncatedUnsupported'):undefined,'aria-label':t('acp.queueEdit'),
                onClick:()=>{if(row.textTruncated)return;setError(null);setEditing({requestId:row.requestId,text:String(row.text||'')});}},h(NativeIcon,{name:'edit',size:14}))):null,
            h(ui.Tooltip,{label:t(busy===row.requestId&&busyKind==='remove'?'acp.queueRemoving':'acp.queueRemove'),side:'bottom',delayMs:500},
              h('button',{type:'button',className:'rssh-native-queue-action',disabled:disabled||!!busy,'aria-label':t(busy===row.requestId&&busyKind==='remove'?'acp.queueRemoving':'acp.queueRemove'),
                onClick:()=>void remove(row.requestId)},h(NativeIcon,{name:'trash',size:14}))),
            onSendNow?h(ui.Tooltip,{label:t(canSendNow?(busy===row.requestId&&busyKind==='promote'?'acp.queueSendingNow':'acp.queueSendNow'):queueSendNowShortKey(sendNowReason||'acp.queueSendNowUnsupported')),
              side:'bottom',delayMs:500,disabled:!canSendNow},
              h('button',{type:'button',className:'rssh-native-queue-action',disabled:disabled||!!busy||!canSendNow,
                // A 「立即发送」 that cannot be used says in one sentence what will become of the message and why (queueSendNowShortKey); the full
                // sentence is the hover text of the failure row once an attempt was made. As the app's steer button, it is a `title`: the bubble
                // is not raised over a disabled button.
                title:canSendNow?undefined:t(queueSendNowShortKey(sendNowReason||'acp.queueSendNowUnsupported')),
                'aria-label':t(canSendNow?'acp.queueSendNow':queueSendNowShortKey(sendNowReason||'acp.queueSendNowUnsupported')),
                onClick:()=>void promote(row.requestId)},h(NativeIcon,{name:'upload',size:14}))):null));
      }):null),
      error?h('div',{className:'rssh-native-queue-error',role:'alert',title:queueSendNowShortKey(error)!==error?t(error):undefined},t(queueSendNowShortKey(error))):null));
}
