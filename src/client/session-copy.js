import React from 'react';
import {api,h,ui,useT,formatError,NAMESPACE} from './shared.js';

export const messages={
  zh:{
    'session.copyToNew':'复制到新会话','session.copyTitle':'复制历史到新会话','session.copyCreate':'创建新会话','session.copyCreating':'正在复制历史并创建新会话…',
    'session.copyDescription':'冻结源会话已经持久化的历史，创建同工作区、同 Agent、同权限的独立会话。源会话无需在线或空闲，其运行、报错、关闭和归档状态都不会阻断复制。首次普通提问会附带只读历史归档和索引，供新 Agent 按需检索、读取；不保证它实际读取或理解全部历史。不会恢复旧 Agent 或其模型上下文、重放消息或继承队列和审批。',
    'session.copyFailed':'复制到新会话失败','session.copyCreated':'已创建带冻结历史归档的新会话；首次普通提问将附带该归档','session.copyOpen':'打开新会话','session.copyOpenFailed':'新会话已创建，但打开失败',
    'session.copyClose':'关闭','session.copyRetry':'使用同一操作重试','session.copyViewRetry':'查看并重试','session.copyBackground':'关闭此对话框不会取消创建；完成或失败后会通知你，可从源会话的「复制到新会话」重新打开进度。',
    'session.copySource':'源会话：{title}','session.copyUntitled':'未命名会话',
  },
  en:{
    'session.copyToNew':'Copy to new session','session.copyTitle':'Copy history to a new session','session.copyCreate':'Create session','session.copyCreating':'Copying history and creating a new session…',
    'session.copyDescription':'Freeze the source conversation’s persisted history and create an independent session in the same workspace with the same Agent and permission. The source does not need to be online or idle; running, error, closed, and archived states do not block copying. The first ordinary prompt attaches a read-only history archive and index for the new Agent to search and read on demand; actual reading or comprehension is not guaranteed. It does not restore the old Agent or its model context, replay messages, or inherit queues and approvals.',
    'session.copyFailed':'Could not copy to a new session','session.copyCreated':'Created a new session with a frozen history archive; the first ordinary prompt will attach it','session.copyOpen':'Open new session','session.copyOpenFailed':'The new session was created but could not be opened',
    'session.copyClose':'Close','session.copyRetry':'Retry the same operation','session.copyViewRetry':'View and retry','session.copyBackground':'Closing this dialog does not cancel creation. You will be notified of completion or failure and can reopen progress through Copy to new session on the source.',
    'session.copySource':'Source: {title}','session.copyUntitled':'Untitled session',
  },
};
function CopyDialog({useCopyDialog,dismissCopy,submitCopy}) {
  const t=useT(),dialog=useCopyDialog(value=>value);if(!dialog)return null;
  return h(ui.Modal,{open:true,title:t('session.copyTitle'),closeLabel:t('session.copyClose'),onClose:dismissCopy,
    footer:h(React.Fragment,null,h(ui.Button,{variant:'outline',onClick:dismissCopy},t('session.copyClose')),
      h(ui.Button,{variant:'primary',disabled:dialog.busy||!dialog.metadata.canCopy,loading:dialog.busy,onClick:submitCopy},t(dialog.busy?'session.copyCreating':dialog.error?'session.copyRetry':'session.copyCreate')))},
    h('div',{className:'rssh-session-action-dialog'},h('strong',null,t('session.copySource',{title:dialog.title})),h('p',null,t('session.copyDescription')),
      dialog.busy?h('p',{role:'status'},t('session.copyBackground')):null,
      dialog.error?h('p',{className:'ra-acp-error',role:'alert'},dialog.error):null));
}

export function installSessionCopy(ctx) {
  let current=null,disposed=false;const tasks=new Map(),listeners=new Set();
  const translate=ctx.locale.bind(NAMESPACE),t=(key,params)=>translate(key,params),source={getSnapshot:()=>current,subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);}};
  const publish=value=>{if(disposed)return;current=value;for(const listener of listeners)listener();};
  const selected=()=>ctx.uiSession.adapter.current.getSnapshot().key;
  const openSession=id=>ctx.uiWorkspace.openSession(id);
  async function metadata(target,signal){const result=await api('sessionActions',{sessionId:target.sessionId},signal);if(!result.ok)throw new Error(formatError(result));return{...result,sessionId:target.sessionId,displayTitle:target.displayTitle};}
  function show(task){publish({...task,metadata:task.metadata,error:task.error||'',busy:!!task.busy});}
  function open(info) {
    let task=tasks.get(info.sessionId);
    if(!task){task={key:crypto.randomUUID(),kind:'copy',sessionId:info.sessionId,operationId:crypto.randomUUID(),title:info.title||info.displayTitle||t('session.copyUntitled'),metadata:info,busy:false,error:''};tasks.set(info.sessionId,task);}
    task.metadata=info;show(task);
  }
  async function start() {
    const dialog=current;if(!dialog||dialog.busy||!dialog.metadata.canCopy)return;
    const task=tasks.get(dialog.sessionId);if(!task||task.key!==dialog.key)return;
    task.busy=true;task.error='';show(task);
    const result=await api('sessionCopyToNew',{sessionId:task.sessionId,operationId:task.operationId});
    if(disposed||tasks.get(task.sessionId)!==task)return;
    task.busy=false;
    if(!result?.ok||typeof result.sessionId!=='string'||!result.sessionId){
      task.error=t('session.copyFailed')+': '+formatError(result);
      if(current?.key===task.key)show(task);
      else ctx.contextMenus.notify(task.error,false,{label:t('session.copyViewRetry'),run:()=>{if(!disposed)show(task);}});return;
    }
    tasks.delete(task.sessionId);const child=result.sessionId,visible=current?.key===task.key;
    if(visible)publish(null);
    const action={label:t('session.copyOpen'),failureLabel:t('session.copyOpenFailed'),run:()=>openSession(child)};
    if(visible&&selected()===task.sessionId&&ctx.layout.panelInfo.getSnapshot().activePanelId===null){
      try{await openSession(child);ctx.contextMenus.notify(t('session.copyCreated'),true);return;}
      catch(error){if(disposed)return;ctx.contextMenus.notify(t('session.copyOpenFailed')+': '+String(error?.message||error),false,action);return;}
    }
    ctx.contextMenus.notify(t('session.copyCreated'),true,action);
  }
  ctx.effect(()=>ctx.contextMenus.register({id:'remote-session.copy-to-new',target:'session',order:400,
    observe:()=>[ctx.sessions.list,ctx.workspaces.list,ctx.locale],
    resolve:async(target,signal)=>{if(target.kind&&target.kind!=='session')return[];const info=await metadata(target,signal);return info.remote&&info.canCopy===true?[{id:'copy-to-new-session',label:t('session.copyToNew'),icon:{key:'workspace.copy'},run:()=>open(info),failureLabel:t('session.copyFailed')}]:[];}}));
  ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:'remote-session.copy-to-new',locale:NAMESPACE,
    inject:()=>({hooks:{copyDialog:source},dismissCopy:()=>{if(!disposed)publish(null);},submitCopy:start})},CopyDialog));
  ctx.effect(()=>()=>{disposed=true;current=null;tasks.clear();listeners.clear();});
}
