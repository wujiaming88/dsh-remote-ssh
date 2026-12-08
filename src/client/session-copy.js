import {guarded} from './guard.js';
import React from 'react';
import {api,h,ui,useT,formatError,NAMESPACE} from './shared.js';
import {ensureRemoteSessionListed} from './session-list-refresh.js';

export const messages={
  zh:{
    'session.copyToNew':'复制到新会话','session.copyTitle':'复制历史到新会话','session.copyCreate':'创建新会话','session.copyCreating':'正在创建新会话…',
    'session.copyDescription':'创建同工作区、同 Agent、同权限的新会话。Host 不会预先读取或复制历史；首次普通提问会附带源会话定位说明，供新 Agent 按需读取。',
    'session.copyFailed':'复制到新会话失败','session.copyCreated':'新会话已创建；源会话定位说明正在后台准备，首次提问自动附带','session.copyCreatedListPending':'新会话已创建，但会话列表尚未更新；点击打开会重试同步','session.copyListUnavailable':'会话列表尚未包含新会话，请重试','session.copyOpen':'打开新会话','session.copyOpenFailed':'新会话已创建，但打开失败',
    'session.copyClose':'关闭','session.copyRetry':'使用同一操作重试','session.copyViewRetry':'查看并重试','session.copyBackground':'正在创建新会话并同步会话列表；关闭弹窗不会取消，完成后会通知你。','session.copyElapsed':'已等待 {seconds} 秒；无需停留在本页。',
    'session.copySource':'源会话：{title}','session.copyUntitled':'未命名会话',
  },
  en:{
    'session.copyToNew':'Copy to new session','session.copyTitle':'Copy history to a new session','session.copyCreate':'Create session','session.copyCreating':'Creating the session…',
    'session.copyDescription':'Create a new session in the same workspace with the same Agent and permission. The Host does not pre-read or copy history; the first ordinary prompt attaches a source-location note for the new Agent to read on demand.',
    'session.copyFailed':'Could not copy to a new session','session.copyCreated':'New session created; the source-location note is prepared in the background and attached to the first prompt','session.copyCreatedListPending':'The new session exists, but the session list has not updated yet; Open retries synchronization','session.copyListUnavailable':'The new session is not in the session list yet; retry','session.copyOpen':'Open new session','session.copyOpenFailed':'The new session was created but could not be opened',
    'session.copyClose':'Close','session.copyRetry':'Retry the same operation','session.copyViewRetry':'View and retry','session.copyBackground':'Creating the session and updating the session list. Closing this dialog does not cancel the task; you will be notified when it finishes.','session.copyElapsed':'Waiting: {seconds}s. You do not need to stay on this page.',
    'session.copySource':'Source: {title}','session.copyUntitled':'Untitled session',
  },
};
function CopyDialog({useCopyDialog,dismissCopy,submitCopy}) {
  const t=useT(),dialog=useCopyDialog(value=>value);if(!dialog)return null;
  return h(ui.Modal,{open:true,title:t('session.copyTitle'),closeLabel:t('session.copyClose'),onClose:dismissCopy,
    footer:h(React.Fragment,null,h(ui.Button,{variant:'outline',onClick:dismissCopy},t('session.copyClose')),
      h(ui.Button,{variant:'primary',disabled:dialog.busy||!dialog.metadata.canCopy,loading:dialog.busy,onClick:submitCopy},t(dialog.busy?'session.copyCreating':dialog.error?'session.copyRetry':'session.copyCreate')))},
    h('div',{className:'rssh-session-action-dialog'},h('strong',null,t('session.copySource',{title:dialog.title})),h('p',null,t('session.copyDescription')),
      dialog.busy?h(React.Fragment,null,h('p',{role:'status'},t('session.copyBackground')),h('p',{'aria-live':'off',className:'rssh-session-copy-elapsed'},t('session.copyElapsed',{seconds:dialog.elapsedSeconds||0}))):null,
      dialog.error?h('p',{className:'ra-acp-error',role:'alert'},dialog.error):null));
}

export function installSessionCopy(ctx) {
  let current=null,disposed=false,progressTimer=null;const tasks=new Map(),listeners=new Set();
  const translate=ctx.locale.bind(NAMESPACE),t=(key,params)=>translate(key,params),source={getSnapshot:()=>current,subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);}};
  const clearProgress=()=>{if(progressTimer!==null){clearInterval(progressTimer);progressTimer=null;}};
  const publish=value=>{if(disposed)return;current=value;for(const listener of listeners)listener();clearProgress();
    if(current?.busy)progressTimer=setInterval(()=>{if(!current?.busy){clearProgress();return;}const seconds=Math.max(0,Math.floor((Date.now()-(current.startedAt||Date.now()))/1000));if(seconds!==current.elapsedSeconds){current={...current,elapsedSeconds:seconds};for(const listener of listeners)listener();}},1000);
  };
  const selected=()=>ctx.uiSession.adapter.current.getSnapshot().key;
  const openSession=async id=>{
    if(!await ensureRemoteSessionListed(ctx,id))throw Error(t('session.copyListUnavailable'));
    return ctx.uiWorkspace.openSession(id);
  };
  async function metadata(target,signal){const result=await api('sessionActions',{sessionId:target.sessionId},signal);if(!result.ok)throw new Error(formatError(result));return{...result,sessionId:target.sessionId,displayTitle:target.displayTitle};}
  function show(task){publish({...task,metadata:task.metadata,error:task.error||'',busy:!!task.busy,elapsedSeconds:task.startedAt?Math.max(0,Math.floor((Date.now()-task.startedAt)/1000)):0});}
  function open(info) {
    let task=tasks.get(info.sessionId);
    if(!task){task={key:crypto.randomUUID(),kind:'copy',sessionId:info.sessionId,operationId:crypto.randomUUID(),title:info.title||info.displayTitle||t('session.copyUntitled'),metadata:info,busy:false,error:''};tasks.set(info.sessionId,task);}
    task.metadata=info;show(task);
  }
  async function start() {
    const dialog=current;if(!dialog||dialog.busy||!dialog.metadata.canCopy)return;
    const task=tasks.get(dialog.sessionId);if(!task||task.key!==dialog.key)return;
    task.busy=true;task.error='';task.startedAt=Date.now();show(task);
    const result=await api('sessionCopyToNew',{sessionId:task.sessionId,operationId:task.operationId});
    if(disposed||tasks.get(task.sessionId)!==task)return;
    task.busy=false;
    if(!result?.ok||typeof result.sessionId!=='string'||!result.sessionId){
      task.error=t('session.copyFailed')+': '+formatError(result);
      if(current?.key===task.key)show(task);
      else ctx.contextMenus.notify(task.error,false,{label:t('session.copyViewRetry'),run:()=>{if(!disposed)show(task);}});return;
    }
    tasks.delete(task.sessionId);const child=result.sessionId;
    // openSession retains by catalog identity and rejects an unknown id. Wait
    // for bounded admission before navigation; one sequential retry covers a
    // refresh that joined an older pre-copy in-flight baseline.
    const catalogReady=await ensureRemoteSessionListed(ctx,child);if(disposed)return;
    const visible=current?.key===task.key,createdMessage=t('session.copyCreated');
    if(visible)publish(null);
    const action={label:t('session.copyOpen'),failureLabel:t('session.copyOpenFailed'),run:()=>openSession(child)};
    if(!catalogReady){ctx.contextMenus.notify(t('session.copyCreatedListPending'),true,action);return;}
    if(visible&&selected()===task.sessionId&&ctx.layout.panelInfo.getSnapshot().activePanelId===null){
      try{await openSession(child);ctx.contextMenus.notify(createdMessage,true);return;}
      catch(error){if(disposed)return;ctx.contextMenus.notify(t('session.copyOpenFailed')+': '+String(error?.message||error),false,action);return;}
    }
    ctx.contextMenus.notify(createdMessage,true,action);
  }
  ctx.effect(()=>ctx.contextMenus.register({id:'remote-session.copy-to-new',target:'session',order:400,
    observe:()=>[ctx.sessions.list,ctx.workspaces.list,ctx.locale],
    resolve:async(target,signal)=>{if(target.kind&&target.kind!=='session')return[];const info=await metadata(target,signal);return info.remote&&info.canCopy===true?[{id:'copy-to-new-session',label:t('session.copyToNew'),icon:{key:'workspace.copy'},run:()=>open(info),failureLabel:t('session.copyFailed')}]:[];}}));
  ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:'remote-session.copy-to-new',locale:NAMESPACE,
    inject:()=>({hooks:{copyDialog:source},dismissCopy:()=>{if(!disposed)publish(null);},submitCopy:start})},guarded(CopyDialog)));
  ctx.effect(()=>()=>{disposed=true;clearProgress();current=null;tasks.clear();listeners.clear();});
}
