import React from 'react';
import { ACP_AGENTS } from '../../lib/acp-agents.js';
import {h,ui,useT,NativeIcon} from './shared.js';

export const messages = {
  zh: {
    'status.starting':'正在启动远端 Agent','status.startingHint':'正在建立 SSH 连接并启动会话，请稍候。',
    'status.failed':'无法启动远端会话','status.unreadable':'无法加载这段会话的历史','status.prepareRequired':'远端运行环境尚未就绪',
    'status.nodeMissing':'远端缺少 Node.js','status.connectionFailed':'连接或认证失败',
    'status.sessionMissing':'未找到对应的远端会话',
    'status.prepareHint':'需要安装固定版本依赖后才能启动。','status.nodeHint':'请在远端登录 shell 中启用 Node.js 22+，或准备运行环境。',
    'status.retry':'重试','status.retrying':'正在重试…','status.prepare':'准备运行环境',
    'status.recreate':'重建远端执行','status.recreateConfirm':'确认放弃旧的远端状态并重建',
    'status.recreateHint':'原来的远端进程已不在，重试无法接管它。可以放弃它未知的状态并重建远端执行。',
    'status.close':'取消','status.confirm':'确认安装依赖',
    'status.packages':'将安装的依赖','status.runtimeDir':'安装目录','status.nodeRequirement':'Node.js 要求',
    'status.safety':'不使用 sudo、不修改 shell 配置，Agent 凭据保留在远端。',
    // Said while a Session of an Agent whose catalog entry gives a long start (`startTimeoutMs`) is being created.
    'status.slowStart':'Hermes 在一台主机上第一次启动可能需要几分钟。',
  },
  en: {
    'status.starting':'Starting remote agent','status.startingHint':'Opening the SSH connection and starting the session…',
    'status.failed':'Could not start the remote session','status.unreadable':'The history of this conversation could not be loaded','status.prepareRequired':'Remote runtime is not ready',
    'status.nodeMissing':'Remote Node.js is missing','status.connectionFailed':'Connection or authentication failed',
    'status.sessionMissing':'The remote session was not found',
    'status.prepareHint':'Fixed-version dependencies must be installed first.','status.nodeHint':'Enable Node.js 22+ in the remote login shell, or prepare the runtime.',
    'status.retry':'Retry','status.retrying':'Retrying…','status.prepare':'Prepare runtime',
    'status.recreate':'Rebuild the remote execution','status.recreateConfirm':'Confirm: discard the lost remote state and rebuild',
    'status.recreateHint':'The original remote process is gone, so retrying cannot reattach to it. Its unknown state can be discarded and the remote execution rebuilt.',
    'status.close':'Cancel','status.confirm':'Install dependencies',
    'status.packages':'Packages to install','status.runtimeDir':'Install directory','status.nodeRequirement':'Node.js requirement',
    'status.safety':'No sudo, no shell changes; agent credentials stay on the remote host.',
    'status.slowStart':"Hermes' first start on a host can take a few minutes.",
  },
};

function WarningIcon(){return h(NativeIcon,{name:'warning',size:32,className:'rssh-status-icon'});}
function statusTitle(code,t) {
  switch (code) {
    case 'remote_prepare_required': return t('status.prepareRequired');
    case 'remote_node_missing': case 'remote_runtime_missing': return t('status.nodeMissing');
    case 'ssh_authentication_failed': case 'ssh_connection_failed': case 'ssh_timeout': return t('status.connectionFailed');
    case 'session_not_found': case 'backend_binding_missing': case 'acp_not_found': return t('status.sessionMissing');
    // The application itself could not read the stored history: the Host's message carries its reason. Nothing can be retried.
    case 'native_session_unreadable': return t('status.unreadable');
    default: return t('status.failed');
  }
}

// One plain sentence for an Agent whose start the catalog says may be long (`startTimeoutMs`); nothing for any other Agent.
export function slowStartNote(agent,t) { return ACP_AGENTS[agent]?.startTimeoutMs > 0 ? t('status.slowStart') : ''; }

// `note` is one plain sentence shown under the description of a session that is still being created, and of no failure.
export function ConversationStatus({kind,title,description,code,nodeMissing,needsPrepare,meta,note,onRetry,onPrepare,onRecreate,busy}) {
  const t=useT();
  const error=kind==='error';
  // The original remote owner can be gone without a record of how it ended
  // (the host restarted, the process was killed). Retrying cannot reattach to
  // it; the way forward is to rebuild, which discards that unknown state, so
  // it is a separate action and asks for a second click.
  const [armed,setArmed]=React.useState(false);
  const rebuild=error&&code==='remote_broker_lost'&&!!onRecreate;
  const unreadable=error&&code==='native_session_unreadable';
  return h('section',{className:'rssh-status','data-kind':kind,role:error?'alert':'status'},
    error?h(WarningIcon):h('span',{className:'rssh-status-spinner',role:'img','aria-label':title||t('status.starting')},
      h(ui.StateDot,{state:'ongoing',size:28})),
    // A failure is named for what went wrong — connection, missing runtime, missing session — not always in general terms.
    // The code is not drawn under the title since 3.0.0-rc.151 (notes/session-lifecycle-inventory.md 8.2: the app itself prints an error
    // code on the conversation page only when history fails to load); it stays with the title as the title's own `title`.
    h('h2',{className:'rssh-status-title',title:error&&code?code:undefined},title||(error?statusTitle(code,t):t('status.starting'))),
    error?h('p',{className:'rssh-status-description'},description||t('status.failed')):null,
    rebuild?h('p',{className:'rssh-status-note'},t('status.recreateHint')):null,
    error&&needsPrepare?h('p',{className:'rssh-status-note'},t(nodeMissing?'status.nodeHint':'status.prepareHint')):null,
    !error?h('p',{className:'rssh-status-description'},meta||t('status.startingHint')):null,
    !error&&note?h('p',{className:'rssh-status-note'},note):null,
    error?h('div',{className:'rssh-status-actions'},
      needsPrepare&&onPrepare?h(ui.Button,{variant:'primary',disabled:!!busy,onClick:onPrepare},t('status.prepare')):null,
      onRetry&&!unreadable?h(ui.Button,{variant:needsPrepare||rebuild?'ghost':'primary',disabled:!!busy,onClick:onRetry},busy?t('status.retrying'):t('status.retry')):null,
      rebuild?h(ui.Button,{variant:'primary',disabled:!!busy,onClick:()=>{if(!armed){setArmed(true);return;}onRecreate();}},t(armed?'status.recreateConfirm':'status.recreate')):null):null);
}

export function PrepareRuntimeDialog({plan,onConfirm,onClose,busy}) {
  const t=useT();
  const packages=Array.isArray(plan&&plan.packages)?plan.packages:[];
  return h(ui.Modal,{open:true,className:'rssh-prepare-dialog',title:t('status.prepare'),closeLabel:t('status.close'),
    onClose:()=>{if(!busy)onClose();},footer:h(React.Fragment,null,
      h(ui.Button,{variant:'ghost',disabled:!!busy,onClick:onClose},t('status.close')),
      h(ui.Button,{variant:'primary',disabled:!!busy,onClick:onConfirm},busy?t('status.retrying'):t('status.confirm')))},
    h('div',{className:'rssh-prepare-body'},
      h('p',{className:'rssh-status-description'},String(plan&&plan.description||'')),
      plan&&plan.runtimeDir?h('div',{className:'rssh-prepare-row'},h('span',{className:'rssh-prepare-label'},t('status.runtimeDir')),
        h('code',{className:'rssh-status-code'},String(plan.runtimeDir))):null,
      plan&&plan.nodeRequirement?h('div',{className:'rssh-prepare-row'},h('span',{className:'rssh-prepare-label'},t('status.nodeRequirement')),
        h('code',{className:'rssh-status-code'},String(plan.nodeRequirement))):null,
      packages.length?h('div',{className:'rssh-prepare-packages'},
        h('span',{className:'rssh-prepare-label'},t('status.packages')),
        h('ul',{className:'rssh-prepare-list'},packages.map(pkg=>{const at=String(pkg).lastIndexOf('@');
          return h('li',{key:String(pkg)},h('span',{className:'rssh-prepare-name'},String(pkg).slice(0,at)),h('span',{className:'rssh-prepare-version'},String(pkg).slice(at+1)));}))):null,
      h('p',{className:'rssh-status-note'},t('status.safety'))));
}
