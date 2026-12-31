import { ForwardsPanel } from './forwards.js';
import React from 'react';
import { api, useT, ui, formatError ,NativeIcon} from './shared.js';
import {connectionRowKey} from './settings-model.js';

const h = React.createElement;
export const messages = {
  zh: {
    'rssh.settings.more': '更多操作', 'rssh.settings.testing': '正在测试连接…',
    'rssh.settings.profilesDescription': '管理 SSH 密钥与 Kerberos 连接。',
    'rssh.settings.workspacesDescription': '工作区只管理连接与目录；Agent 和权限在每个新会话中选择。',
    'rssh.settings.targetImmutable': '主机、用户、端口和跳板机确定连接身份；更换目标请新建连接，避免已有会话与文件访问指向不同机器。',
    'rssh.settings.title': '炼丹炉', 'rssh.settings.profiles': '连接配置', 'rssh.settings.workspaces': '远端工作区',
    'rssh.settings.newProfile': '新建连接', 'rssh.settings.import': '从 SSH config 导入', 'rssh.settings.refresh': '刷新',
    'rssh.settings.emptyProfiles': '还没有连接配置。新建 SSH 密钥或 Kerberos 连接后即可添加远端工作区。',
    'rssh.settings.emptyWorkspaces': '还没有远端工作区。通过「添加工作区」选择远端目录。',
    'rssh.settings.name': '名称', 'rssh.settings.host': '主机 / SSH 别名', 'rssh.settings.user': '用户名', 'rssh.settings.port': '端口',
    'rssh.settings.auth': '认证方式', 'rssh.settings.key': 'SSH 密钥', 'rssh.settings.kerberos': 'Kerberos',
    'rssh.settings.keyPath': '私钥路径（可选）', 'rssh.settings.keyHint': '留空时使用 SSH config 或 ssh-agent；不读取或上传私钥内容。',
    'rssh.settings.krbHint': '使用本机现有 Kerberos 票据。自动维护首次需在本机交互式执行 kinit --keychain --renewable。',
    'rssh.settings.remoteRoot': '默认远端目录', 'rssh.settings.proxyJump': '跳板机 ProxyJump（可选）',
    'rssh.settings.save': '保存', 'rssh.settings.cancel': '取消', 'rssh.settings.close': '关闭', 'rssh.settings.edit': '编辑',
    'rssh.settings.delete': '删除连接', 'rssh.settings.test': '测试连接', 'rssh.settings.testOk': '连接成功',
    'rssh.settings.deleteProfileTitle': '删除连接配置？',
    'rssh.settings.deleteProfileHint': '请先解除此连接下的工作区注册。删除连接不会删除本机或远端文件。',
    'rssh.settings.deleteProfileBlocked': '此连接仍有已注册工作区，请先在下方解除注册。',
    'rssh.settings.importTitle': '导入 SSH config', 'rssh.settings.importHint': '选择主机以填入新连接表单；检查用户名和认证方式后保存。',
    'rssh.settings.noSshHosts': 'SSH config 中没有可导入的具体主机。', 'rssh.settings.required': '请填写主机、用户名及有效端口（1–65535）。',
    'rssh.settings.unregister': '解除注册', 'rssh.settings.unregisterTitle': '解除工作区注册？',
    'rssh.settings.unregisterHint': '只解除注册，保留远端文件、本机目录、Git 分支和会话历史。已创建的 worktree 也将保留。',
    'rssh.settings.removeWorktree': '移除 owned worktree', 'rssh.settings.removeWorktreeTitle': '移除远端 worktree？',
    'rssh.settings.removeWorktreeHint': '这将删除由本插件创建的远端 worktree 目录并解除注册。Git 分支及会话历史保留。未提交改动或活动实例会阻止移除；不会强制删除。',
    'rssh.settings.removeConfirm': '我确认移除上方显示的远端 worktree 目录', 'rssh.settings.saved': '配置已保存',
    'rssh.settings.loading': '加载中…', 'rssh.settings.loadFailed': '加载失败，请重试。', 'rssh.settings.owned': 'Owned worktree',
    'rssh.settings.hostRuntime': 'Host 运行设置', 'rssh.settings.hostDescription': '控制 DSH Host 本机的电源行为与 Kerberos 凭据维护。',
    'rssh.settings.preventSleepTitle': '运行时防止系统休眠',
    'rssh.settings.preventSleepDescription': '开启后 Host 会持续保持唤醒，无论是否有远端 turn 运行；锁屏但保持通电时可继续执行。关闭后释放断言，系统可照常休眠。开启期间可能增加耗电。',
    'rssh.settings.preventSleepFailed': '无法保存防休眠设置，请重试。',
    'rssh.settings.remoteRuntime': '远端 Runtime',
    'rssh.settings.remoteRuntimeDescription': '本机 DSH 工作区 + 远端 Agent Runtime 的默认主机与恢复行为；项目文件、终端和工具仍在本机执行。',
    'rssh.settings.runtimeDefaultHost': '默认远端 Runtime 主机',
    'rssh.settings.runtimeDefaultHostAuto': '自动（第一个连接配置）',
    'rssh.settings.runtimeDefaultHostRemoved': '已删除的连接配置',
    'rssh.settings.runtimeKeepAwakeTitle': '锁屏时保持 Host 运行',
    'rssh.settings.runtimeKeepAwakeDescription': '存在 Host Runtime 工作区时保持 Host 唤醒；锁屏但保持通电时可继续执行。合盖、断电或系统强制睡眠会中断当前轮，恢复后按 Host 恢复流程接续。开启期间可能增加耗电。',
    'rssh.settings.runtimeAutoContinueTitle': 'Host 恢复后自动继续',
    'rssh.settings.runtimeAutoContinueDescription': '仅当远端会话恢复成功、没有未决审批且上一轮没有未知副作用时，发送续写提示；不重发原消息，也不自动批准工具。',
    'rssh.settings.runtimeSaveFailed': '无法保存远端 Runtime 设置，请重试。',
    'rssh.settings.kerberosTitle': '自动刷新 Kerberos 凭据',
    'rssh.settings.kerberosDescription': '为本机默认凭据缓存提供启动、定时及 SSH 前维护。优先无密码续期，macOS 可使用已有 Keychain；插件不会读取或保存密码。',
    'rssh.settings.kerberosFailed': '无法保存 Kerberos 设置，请重试。',
    'rssh.settings.kerberosNoProfiles': '添加 Kerberos 连接后启用本机凭据维护。',
    'rssh.settings.kerberosUnsupported': '当前 Host 平台不支持；仅支持 macOS 系统 Heimdal。',
    'rssh.settings.kerberosChecking': '正在检查本机 Kerberos 凭据…', 'rssh.settings.kerberosRenewing': '正在续期 Kerberos 票据…',
    'rssh.settings.kerberosReacquiring': '正在使用系统安全凭据重建票据…',
    'rssh.settings.kerberosValid': '凭据有效至 {expiry}', 'rssh.settings.kerberosLastRefresh': '最近自动刷新：{time}',
    'rssh.settings.kerberosAuthRequired': '需要重新认证。请在本机交互式执行 kinit --keychain --renewable（必要时附 principal）；插件不会请求密码。',
    'rssh.settings.kerberosAuthRequiredValid': '当前票据仍有效至 {expiry}，但下一次刷新需要重新认证。',
    'rssh.settings.kerberosRefreshFailed': '自动刷新失败；SSH 仍将使用现有认证流程。',
    'rssh.settings.kerberosRefreshFailedValid': '自动刷新失败；当前票据仍有效至 {expiry}。',
    'rssh.settings.remoteSubagents': '远端子代理',
    'rssh.settings.remoteSubagentsDescription': '把一次性任务交给远端主机上的 Agent。每次委派新建会话，看不到本地对话、不能追问，也收不到中间进度；遇到提问会取消并说明。运行中收到权限请求会自动允许。',
    'rssh.settings.remoteDefaultWorkspace': '默认远端工作区', 'rssh.settings.remoteDefaultWorkspaceNone': '未选择',
    'rssh.settings.remoteDefaultWorkspaceRemoved': '（已移除的工作区）',
    'rssh.settings.remotePermission': '权限',
    'rssh.settings.remotePermissionPlan': '只读（plan）',
    'rssh.settings.remotePermissionAcceptEdits': '接受文件修改（acceptEdits）',
    'rssh.settings.remotePermissionBypass': '完全权限（bypass）',
    'rssh.settings.remotePiPolicy': 'Pi 的工具权限由 Pi 自身策略决定，插件不设置。',
    'rssh.settings.remoteMaxDuration': '最长等待（分钟，0 = 不限）',
    'rssh.settings.remoteMaxResult': '结果上限（KiB，0 = 不限）',
    'rssh.settings.remoteMaxConcurrent': '并发上限（0 = 不限）',
    'rssh.settings.remoteStartTimeout': '启动超时（秒）',
    'rssh.settings.remoteNumberInvalid': '请输入范围内的整数：前三项与并发不小于 0，启动超时至少 1 秒。',
    'rssh.settings.remoteSaveFailed': '无法保存远端子代理设置，请重试。',
    'rssh.settings.remoteBypassTitle': '确认启用「{mode}」？',
    'rssh.settings.remoteBypassWarning': '启用后，Agent 的审批请求由插件自动允许，不再向你确认，高风险操作也会直接执行。仅对可信工作区使用。',
    'rssh.settings.remoteBypassAck': '我理解风险，确认启用 {mode}',
    'rssh.settings.remoteBypassConfirm': '确认启用',
  },
  en: {
    'rssh.settings.more': 'More actions', 'rssh.settings.testing': 'Testing connection…',
    'rssh.settings.profilesDescription': 'Manage SSH key and Kerberos connections.',
    'rssh.settings.workspacesDescription': 'Workspaces manage connections and directories. Choose the Agent and permissions in each new session.',
    'rssh.settings.targetImmutable': 'Host, user, port and jump host define this connection. Create a new profile to change the target, so existing sessions and files cannot switch machines independently.',
    'rssh.settings.title': 'The Crucible', 'rssh.settings.profiles': 'Connection profiles', 'rssh.settings.workspaces': 'Remote workspaces',
    'rssh.settings.newProfile': 'New connection', 'rssh.settings.import': 'Import SSH config', 'rssh.settings.refresh': 'Refresh',
    'rssh.settings.emptyProfiles': 'No connections yet. Add an SSH key or Kerberos profile to create remote workspaces.',
    'rssh.settings.emptyWorkspaces': 'No remote workspaces yet. Choose a remote directory through Add workspace.',
    'rssh.settings.name': 'Name', 'rssh.settings.host': 'Host / SSH alias', 'rssh.settings.user': 'Username', 'rssh.settings.port': 'Port',
    'rssh.settings.auth': 'Authentication', 'rssh.settings.key': 'SSH key', 'rssh.settings.kerberos': 'Kerberos',
    'rssh.settings.keyPath': 'Private key path (optional)', 'rssh.settings.keyHint': 'Leave blank to use SSH config or ssh-agent. Private key contents are never read or uploaded.',
    'rssh.settings.krbHint': 'Uses existing local Kerberos tickets. For automatic maintenance, run kinit --keychain --renewable interactively once.',
    'rssh.settings.remoteRoot': 'Default remote directory', 'rssh.settings.proxyJump': 'ProxyJump (optional)',
    'rssh.settings.save': 'Save', 'rssh.settings.cancel': 'Cancel', 'rssh.settings.close': 'Close', 'rssh.settings.edit': 'Edit',
    'rssh.settings.delete': 'Delete connection', 'rssh.settings.test': 'Test connection', 'rssh.settings.testOk': 'Connection successful',
    'rssh.settings.deleteProfileTitle': 'Delete connection profile?',
    'rssh.settings.deleteProfileHint': 'Unregister workspaces using this connection first. Deleting a profile does not delete local or remote files.',
    'rssh.settings.deleteProfileBlocked': 'This connection has registered workspaces. Unregister them below first.',
    'rssh.settings.importTitle': 'Import SSH config', 'rssh.settings.importHint': 'Choose a host to fill a new connection form, then review the username and authentication before saving.',
    'rssh.settings.noSshHosts': 'No concrete hosts to import from SSH config.', 'rssh.settings.required': 'Enter a host, username and valid port (1–65535).',
    'rssh.settings.unregister': 'Unregister', 'rssh.settings.unregisterTitle': 'Unregister workspace?',
    'rssh.settings.unregisterHint': 'Only removes registration. Remote files, local directories, Git branches and session history remain. Any created worktree is also retained.',
    'rssh.settings.removeWorktree': 'Remove owned worktree', 'rssh.settings.removeWorktreeTitle': 'Remove remote worktree?',
    'rssh.settings.removeWorktreeHint': 'Deletes the remote worktree directory created by this plugin and unregisters it. Git branches and session history remain. Uncommitted changes or active instances block removal; deletion is never forced.',
    'rssh.settings.removeConfirm': 'I confirm removal of the remote worktree directory shown above', 'rssh.settings.saved': 'Configuration saved',
    'rssh.settings.loading': 'Loading…', 'rssh.settings.loadFailed': 'Could not load. Please retry.', 'rssh.settings.owned': 'Owned worktree',
    'rssh.settings.hostRuntime': 'Host runtime', 'rssh.settings.hostDescription': 'Control local DSH Host power behavior and Kerberos credential maintenance.',
    'rssh.settings.preventSleepTitle': 'Prevent system sleep while running',
    'rssh.settings.preventSleepDescription': 'When on, the Host stays awake continuously whether or not any remote turn is running. A locked screen on power can keep working. Turn it off to release the assertion and let the system sleep normally. Keeping it on may use more power.',
    'rssh.settings.preventSleepFailed': 'Could not save the sleep setting. Please retry.',
    'rssh.settings.remoteRuntime': 'Remote runtime',
    'rssh.settings.remoteRuntimeDescription': 'Defaults and recovery for a local DSH workspace with a remote Agent Runtime. Project files, terminal and tools still run on this Host.',
    'rssh.settings.runtimeDefaultHost': 'Default remote runtime host',
    'rssh.settings.runtimeDefaultHostAuto': 'Automatic (first connection)',
    'rssh.settings.runtimeDefaultHostRemoved': 'Deleted connection profile',
    'rssh.settings.runtimeKeepAwakeTitle': 'Keep the Host awake while locked',
    'rssh.settings.runtimeKeepAwakeDescription': 'Keeps the Host awake while a Host Runtime workspace exists. A locked screen on power can keep working; closing the lid, losing power or forced sleep interrupts the current turn and recovery resumes it later. Keeping it on may use more power.',
    'rssh.settings.runtimeAutoContinueTitle': 'Continue automatically after Host recovery',
    'rssh.settings.runtimeAutoContinueDescription': 'Only when the remote session resumes, there are no pending approvals and the last turn has no unknown side effects, send a continuation prompt. The original message is not resent and tools are never approved automatically.',
    'rssh.settings.runtimeSaveFailed': 'Could not save the remote runtime setting. Please retry.',
    'rssh.settings.kerberosTitle': 'Automatically refresh Kerberos credentials',
    'rssh.settings.kerberosDescription': 'Maintain the local default cache at startup, periodically and before SSH. Prefer noninteractive renewal and an existing macOS Keychain entry; this plugin never reads or stores passwords.',
    'rssh.settings.kerberosFailed': 'Could not save the Kerberos setting. Please retry.',
    'rssh.settings.kerberosNoProfiles': 'Add a Kerberos connection to maintain its local credential cache.',
    'rssh.settings.kerberosUnsupported': 'This Host platform is unsupported; macOS system Heimdal is required.',
    'rssh.settings.kerberosChecking': 'Checking local Kerberos credentials…', 'rssh.settings.kerberosRenewing': 'Renewing the Kerberos ticket…',
    'rssh.settings.kerberosReacquiring': 'Reacquiring a ticket with the operating system credential store…',
    'rssh.settings.kerberosValid': 'Credential valid until {expiry}', 'rssh.settings.kerberosLastRefresh': 'Last automatic refresh: {time}',
    'rssh.settings.kerberosAuthRequired': 'Authentication is required. Run kinit --keychain --renewable interactively on this Host (add the principal if needed); the plugin will not ask for a password.',
    'rssh.settings.kerberosAuthRequiredValid': 'The current ticket remains valid until {expiry}, but its next refresh requires authentication.',
    'rssh.settings.kerberosRefreshFailed': 'Automatic refresh failed; SSH will still use the existing authentication flow.',
    'rssh.settings.kerberosRefreshFailedValid': 'Automatic refresh failed; the current ticket remains valid until {expiry}.',
    'rssh.settings.remoteSubagents': 'Remote subagents',
    'rssh.settings.remoteSubagentsDescription': 'Hand one-off tasks to an Agent on a remote host. Every delegation starts a new session; it cannot see this conversation, accept follow-ups or send progress, and a question cancels it with a note. Permission requests during a run are allowed automatically.',
    'rssh.settings.remoteDefaultWorkspace': 'Default remote workspace', 'rssh.settings.remoteDefaultWorkspaceNone': 'Not selected',
    'rssh.settings.remoteDefaultWorkspaceRemoved': '(removed workspace)',
    'rssh.settings.remotePermission': 'Permission',
    'rssh.settings.remotePermissionPlan': 'Read-only (plan)',
    'rssh.settings.remotePermissionAcceptEdits': 'Accept file edits (acceptEdits)',
    'rssh.settings.remotePermissionBypass': 'Full permissions (bypass)',
    'rssh.settings.remotePiPolicy': 'Pi uses its own tool policy; the plugin does not set a mode.',
    'rssh.settings.remoteMaxDuration': 'Longest wait (minutes, 0 = unlimited)',
    'rssh.settings.remoteMaxResult': 'Result limit (KiB, 0 = unlimited)',
    'rssh.settings.remoteMaxConcurrent': 'Concurrency limit (0 = unlimited)',
    'rssh.settings.remoteStartTimeout': 'Start timeout (seconds)',
    'rssh.settings.remoteNumberInvalid': 'Enter whole numbers in range: the first three and concurrency at least 0, start timeout at least 1 second.',
    'rssh.settings.remoteSaveFailed': 'Could not save the remote subagent settings. Please retry.',
    'rssh.settings.remoteBypassTitle': 'Enable "{mode}"?',
    'rssh.settings.remoteBypassWarning': 'Once enabled, approval requests from the Agent are allowed by the plugin without asking you, and high-risk operations run as they are. Use only in trusted workspaces.',
    'rssh.settings.remoteBypassAck': 'I understand the risks and want to enable {mode}',
    'rssh.settings.remoteBypassConfirm': 'Enable',
  },
};

import css from './settings.css';
export {css};

// A separate lifetime for each dialog prevents delayed results from a closed
// editor updating its replacement or triggering routing refreshes after unmount.
function useRequest() {
  const generation = React.useRef(0);
  const live = React.useRef(false);
  const pending = React.useRef(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  React.useLayoutEffect(() => { live.current = true; return () => { live.current = false; pending.current = false; generation.current++; }; }, []);
  async function run(method, args, success) {
    if (pending.current || !live.current) return;
    pending.current = true;
    const token = ++generation.current;
    setBusy(true); setError('');
    try {
      const result = await api(method, args);
      if (!live.current || token !== generation.current) return;
      if (!result?.ok) { setError(formatError(result)); return; }
      await success?.(result);
    } catch (reason) {
      if (live.current && token === generation.current) setError(formatError(reason));
    } finally {
      if (live.current && token === generation.current) { pending.current = false; setBusy(false); }
    }
  }
  return { busy, error, setError, run };
}
function SettingsIcon({kind}) { return h(NativeIcon,{name:kind,size:14}); }
function SettingsMore({name,items,onAction,disabled=false}) {
  const t=useT(); const [open,setOpen]=React.useState(false);
  const label=`${t('rssh.settings.more')}: ${name}`;
  return h(ui.Menu,{open,onClose:()=>setOpen(false),align:'end',items,'aria-label':label,
    onSelect:id=>{setOpen(false);onAction(id);},
    anchor:h(ui.Button,{size:'sm',variant:'ghost',className:'rssh-settings-icon-button',disabled,title:label,'aria-label':label,onClick:()=>setOpen(value=>!value)},h(SettingsIcon,{kind:'more'}))});
}
function ConnectionRow({profile,removeBlocked,onEdit,onDelete}) {
  const t=useT(); const request=useRequest(); const [result,setResult]=React.useState('');
  const name=profile.name||profile.host;
  const test=()=>{setResult('');request.run('testConnection',{id:profile.id},value=>setResult(t('rssh.settings.testOk')+(value.warning?'\n'+value.warning:'')));};
  return h('div',{className:'rssh-settings-row'},
    h('div',{className:'rssh-settings-info'},h('div',{className:'rssh-settings-row-title'},name),
      h('div',{className:'rssh-settings-meta'},h('span',{className:'rssh-settings-muted'},`${profile.user}@${profile.host}:${profile.port}`),
        h(ui.Tag,{tone:'neutral'},t(profile.authMethod==='kerberos'?'rssh.settings.kerberos':'rssh.settings.key'))),
      request.busy?h('div',{className:'rssh-settings-row-result',role:'status'},h(ui.StateDot,{state:'ongoing'}),t('rssh.settings.testing')):null,
      request.error?h('div',{className:'rssh-settings-row-result','data-tone':'error',role:'alert'},request.error):null,
      result&&!request.busy?h('div',{className:'rssh-settings-row-result','data-tone':'success',role:'status'},h(ui.StateDot,{state:'done'}),result):null),
    h('div',{className:'rssh-settings-actions'},h(ui.Button,{size:'sm',variant:'ghost',disabled:request.busy,'aria-label':`${t('rssh.settings.test')}: ${name}`,onClick:test},t('rssh.settings.test')),
      h(SettingsMore,{name,disabled:request.busy,items:[{id:'edit',label:t('rssh.settings.edit')},{type:'separator'},{id:'delete',label:t('rssh.settings.delete'),disabled:removeBlocked,danger:true}],onAction:id=>id==='edit'?onEdit():onDelete()})));
}
function field(label, control, hint) {
  return h('label', { className: 'rssh-settings-field' }, h('span', null, label), control,
    hint ? h('span', { className: 'rssh-settings-muted' }, hint) : null);
}
function errorView(error) { return error ? h('div', { className: 'rssh-settings-error', role: 'alert' }, error) : null; }
function choices(value, onChange, options, disabled) {
  return h(ui.SelectField, { className: 'rssh-settings-select', value, disabled, onChange: event => onChange(event.target.value) },
    options.map(([id, label]) => h('option', { key: id, value: id }, label)));
}
function blankProfile() { return { name: '', host: '', user: '', port: 22, authMethod: 'key', keyPath: '', remoteRoot: '~', proxyJump: '' }; }
export function profilePayload(form) {
  const port = Number(form.port);
  if (!form.host.trim() || !form.user.trim() || !Number.isInteger(port) || port < 1 || port > 65535 || !['key', 'kerberos'].includes(form.authMethod)) return null;
  return { ...(form.id ? { id: form.id } : {}), name: form.name.trim() || form.host.trim(), host: form.host.trim(),
    user: form.user.trim(), port, authMethod: form.authMethod === 'kerberos' ? 'kerberos' : 'key',
    keyPath: form.authMethod === 'kerberos' ? '' : form.keyPath.trim(), remoteRoot: form.remoteRoot.trim() || '~', proxyJump: form.proxyJump.trim() };
}
function ProfileEditor({ profile, onClose, onSaved }) {
  const t = useT();
  const [form, setForm] = React.useState(() => ({ ...blankProfile(), ...profile }));
  const request = useRequest();
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const input = (key, type = 'text') => h(ui.Input, { value: form[key], type,
    disabled: request.busy || !!profile?.id && ['host', 'user', 'port', 'proxyJump'].includes(key),
    onChange: event => change(key, event.target.value) });
  function save(event) {
    event?.preventDefault();
    const payload = profilePayload(form);
    if (!payload) { request.setError(t('rssh.settings.required')); return; }
    request.run('saveProfile', payload, onSaved);
  }
  return h(ui.Modal, { open: true, className:'rssh-settings-dialog', title: t(profile?.id ? 'rssh.settings.edit' : 'rssh.settings.newProfile'), closeLabel: t('rssh.settings.close'), onClose,
    footer: h(React.Fragment, null, h(ui.Button, { variant:'ghost', onClick: onClose }, t('rssh.settings.cancel')), h(ui.Button, { variant: 'primary', loading: request.busy, onClick: save }, t('rssh.settings.save'))) },
    h('form', { className: 'rssh-settings-form', onSubmit: save },
      profile?.id ? h('p', {className:'rssh-settings-muted'}, t('rssh.settings.targetImmutable')) : null,
      field(t('rssh.settings.name'), input('name')),
      h('div', { className: 'rssh-settings-grid' }, field(t('rssh.settings.host'), input('host')), field(t('rssh.settings.port'), input('port', 'number'))),
      field(t('rssh.settings.user'), input('user')),
      field(t('rssh.settings.auth'), choices(form.authMethod, value => change('authMethod', value), [['key', t('rssh.settings.key')], ['kerberos', t('rssh.settings.kerberos')]], request.busy)),
      form.authMethod === 'key' ? field(t('rssh.settings.keyPath'), input('keyPath'), t('rssh.settings.keyHint')) : h('div', { className: 'rssh-settings-muted' }, t('rssh.settings.krbHint')),
      field(t('rssh.settings.remoteRoot'), input('remoteRoot')), field(t('rssh.settings.proxyJump'), input('proxyJump')), errorView(request.error)));
}
function SshImporter({ onClose, onChoose }) {
  const t = useT(); const request = useRequest(); const [hosts, setHosts] = React.useState(null); const [warnings, setWarnings] = React.useState([]);
  const load = () => request.run('listSshConfigHosts', {}, result => { setHosts(result.hosts); setWarnings(result.warnings); });
  React.useEffect(() => { load(); }, []);
  return h(ui.Modal, { open: true, className:'rssh-settings-dialog', title: t('rssh.settings.importTitle'), description: t('rssh.settings.importHint'), closeLabel: t('rssh.settings.close'), onClose,
    footer: h(ui.Button, { variant:'ghost', onClick: onClose }, t('rssh.settings.cancel')) },
    h('div', { className: 'rssh-settings-form' }, errorView(request.error),
      request.error ? h(ui.Button, { onClick: load, loading: request.busy }, t('rssh.settings.refresh')) : null,
      request.busy ? h('div', { role: 'status' }, t('rssh.settings.loading')) : null,
      warnings.map((warning, index) => h('div', { key: index, className: 'rssh-settings-warning' }, String(warning))),
      hosts?.length === 0 ? h('p', { className: 'rssh-settings-muted' }, t('rssh.settings.noSshHosts')) : null,
      hosts?.map(host => h(ui.Button, { key: host.name, onClick: () => onChoose({ ...blankProfile(), name: host.name, host: host.name, user: host.user || '', port: host.port || 22, keyPath: host.identityFile || '', proxyJump: host.proxyJump || '', authMethod: host.gssapi ? 'kerberos' : 'key' }) }, host.name))));
}
function DeleteDialog({ target, kind, blocked, onClose, onSaved }) {
  const t = useT(); const request = useRequest(); const [confirmed, setConfirmed] = React.useState(false);
  const worktree = kind === 'worktree';
  const title = kind === 'profile' ? 'deleteProfileTitle' : worktree ? 'removeWorktreeTitle' : 'unregisterTitle';
  const hint = kind === 'profile' ? 'deleteProfileHint' : worktree ? 'removeWorktreeHint' : 'unregisterHint';
  const label = kind === 'profile' ? 'delete' : worktree ? 'removeWorktree' : 'unregister';
  function remove() {
    if (blocked || worktree && !confirmed) return;
    request.run(kind === 'profile' ? 'deleteProfile' : worktree ? 'removeRemoteWorktree' : 'deleteWorkspace',
      worktree ? { workspaceId: target.id, confirm: true } : { id: target.id }, onSaved);
  }
  return h(ui.Modal, { open: true, className:'rssh-settings-dialog', title: t('rssh.settings.' + title), description: t('rssh.settings.' + hint), closeLabel: t('rssh.settings.close'), onClose,
    footer: h(React.Fragment, null, h(ui.Button, { variant:'ghost', onClick: onClose }, t('rssh.settings.cancel')), h(ui.Button, { variant:'primary', className:'rssh-settings-destructive', loading: request.busy, disabled: blocked || worktree && !confirmed, onClick: remove }, t('rssh.settings.' + label))) },
    h('div', { className: 'rssh-settings-form' }, h('strong', { className: 'rssh-settings-path' }, target.remotePath || target.name || target.host),
      worktree ? h(ui.Checkbox, { checked: confirmed, onChange: setConfirmed, disabled: request.busy, label: t('rssh.settings.removeConfirm') }) : null,
      blocked ? errorView(t('rssh.settings.deleteProfileBlocked')) : null, errorView(request.error)));
}
function localTime(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toLocaleString() : '';
}
function kerberosStatusText(value, t) {
  if (!value?.enabled) return '';
  if (!value.managed) return t('rssh.settings.kerberosNoProfiles');
  if (!value.supported || value.phase === 'unsupported') return t('rssh.settings.kerberosUnsupported');
  if (value.phase === 'inspecting') return t('rssh.settings.kerberosChecking');
  if (value.phase === 'renewing') return t('rssh.settings.kerberosRenewing');
  if (value.phase === 'reacquiring') return t('rssh.settings.kerberosReacquiring');
  // An expiry that cannot be read is not shown as an empty slot: the sentence that carries none says the same thing, or, for a
  // credential said to be valid with no readable expiry, that it is still being checked.
  const expiry = localTime(value.expiresAt);
  const valid = expiry && value.credential === 'valid';
  if (value.lastError?.code === 'kerberos_authentication_required') return t(valid ? 'rssh.settings.kerberosAuthRequiredValid' : 'rssh.settings.kerberosAuthRequired', { expiry });
  if (value.lastError) return t(valid ? 'rssh.settings.kerberosRefreshFailedValid' : 'rssh.settings.kerberosRefreshFailed', { expiry });
  if (value.credential === 'valid') return expiry ? t('rssh.settings.kerberosValid', { expiry }) : t('rssh.settings.kerberosChecking');
  return t('rssh.settings.kerberosChecking');
}

const REMOTE_SUBAGENT_DEFAULTS = Object.freeze({
  claude: { enabled: true, permission: 'bypass' }, codex: { enabled: true, permission: 'bypass' }, pi: { enabled: true },
  defaultWorkspaceId: '', maxDurationMinutes: 0, maxResultKiB: 0, maxConcurrent: 0, startTimeoutSeconds: 90,
});
const REMOTE_AGENT_LABELS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['pi', 'Pi']];
const REMOTE_PERMISSION_OPTIONS = [['plan', 'remotePermissionPlan'], ['acceptEdits', 'remotePermissionAcceptEdits'], ['bypass', 'remotePermissionBypass']];
const REMOTE_NUMBERS = [['maxDurationMinutes', 'remoteMaxDuration', 0], ['maxResultKiB', 'remoteMaxResult', 0], ['maxConcurrent', 'remoteMaxConcurrent', 0], ['startTimeoutSeconds', 'remoteStartTimeout', 1]];
function remoteSubagentSettings(value) {
  const base = REMOTE_SUBAGENT_DEFAULTS;
  const source = value && typeof value === 'object' ? value : {};
  return { ...base, ...source, claude: { ...base.claude, ...source.claude }, codex: { ...base.codex, ...source.codex }, pi: { ...base.pi, ...source.pi } };
}

export function SettingsSection(props) {
  const t = useT();
  const [profiles, setProfiles] = React.useState([]); const [workspaces, setWorkspaces] = React.useState([]);
  const [preventHostSleep, setPreventHostSleep] = React.useState(true);
  const [sleepSaving, setSleepSaving] = React.useState(false); const [sleepError, setSleepError] = React.useState('');
  const [kerberosAutoRefresh, setKerberosAutoRefresh] = React.useState(false); const [kerberos, setKerberos] = React.useState(null);
  const [kerberosSaving, setKerberosSaving] = React.useState(false); const [kerberosError, setKerberosError] = React.useState('');
  const [hostRuntime, setHostRuntime] = React.useState({ defaultProfileId: '', autoContinue: false, keepAwake: true });
  const [runtimeSaving, setRuntimeSaving] = React.useState(false); const [runtimeError, setRuntimeError] = React.useState('');
  const [remoteSubagents, setRemoteSubagents] = React.useState(() => remoteSubagentSettings());
  const [remoteDrafts, setRemoteDrafts] = React.useState({});
  const [remoteSaving, setRemoteSaving] = React.useState(false); const [remoteError, setRemoteError] = React.useState('');
  const [bypassAck, setBypassAck] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false); const [dialog, setDialog] = React.useState(null); const [status, setStatus] = React.useState('');
  // Independent load generation also covers the three-request snapshot and StrictMode replay.
  const loadGeneration = React.useRef(0); const live = React.useRef(false);
  const [loading, setLoading] = React.useState(true); const [loadError, setLoadError] = React.useState('');
  async function load() {
    const token = ++loadGeneration.current; setLoading(true); setLoadError('');
    try {
      const [p, w, pref] = await Promise.all([api('listProfiles', {}), api('listWorkspaces', {}), api('getHostPreferences', {})]);
      if (!live.current || token !== loadGeneration.current) return;
      if (!p?.ok || !w?.ok || !pref?.ok) { setLoadError(formatError(!p?.ok ? p : !w?.ok ? w : pref)); return; }
      setProfiles(p.profiles); setWorkspaces(w.workspaces); setPreventHostSleep(pref.preventHostSleep !== false);
      setKerberosAutoRefresh(pref.kerberosAutoRefresh === true); setKerberos(pref.kerberos || null); setLoaded(true);
      setHostRuntime({ defaultProfileId: '', autoContinue: false, keepAwake: true, ...(pref.hostRuntime && typeof pref.hostRuntime === 'object' ? pref.hostRuntime : {}) }); setRuntimeError('');
      setRemoteSubagents(remoteSubagentSettings(pref.remoteSubagents)); setRemoteDrafts({}); setRemoteError('');
    } catch (error) { if (live.current && token === loadGeneration.current) setLoadError(formatError(error)); }
    finally { if (live.current && token === loadGeneration.current) setLoading(false); }
  }
  async function togglePreventSleep(value) {
    if (sleepSaving) return;
    const previous = preventHostSleep;
    setPreventHostSleep(value); setSleepSaving(true); setSleepError('');
    try {
      const result = await api('saveHostPreferences', { preventHostSleep: value });
      if (!result?.ok) throw result;
      if (live.current) setPreventHostSleep(result.preventHostSleep !== false);
    } catch (error) {
      // The Host's words when it gave any; otherwise this plugin's own sentence — never a bare status for a refusal.
      if (live.current) { setPreventHostSleep(previous); setSleepError(formatError(error, '') || t('rssh.settings.preventSleepFailed')); }
    } finally { if (live.current) setSleepSaving(false); }
  }
  async function toggleKerberos(value) {
    if (kerberosSaving) return;
    const previous = kerberosAutoRefresh;
    setKerberosAutoRefresh(value); setKerberosSaving(true); setKerberosError('');
    try {
      const result = await api('saveHostPreferences', { kerberosAutoRefresh: value });
      if (!result?.ok) throw result;
      if (live.current) { setKerberosAutoRefresh(result.kerberosAutoRefresh === true); setKerberos(result.kerberos || null); }
    } catch (error) {
      if (live.current) { setKerberosAutoRefresh(previous); setKerberosError(formatError(error, '') || t('rssh.settings.kerberosFailed')); }
    } finally { if (live.current) setKerberosSaving(false); }
  }
  async function saveRuntime(patch) {
    if (runtimeSaving) return;
    const previous = hostRuntime; const next = { ...hostRuntime, ...patch };
    setHostRuntime(next); setRuntimeSaving(true); setRuntimeError('');
    try {
      const result = await api('saveHostPreferences', { hostRuntime: next });
      if (!result?.ok) throw result;
      if (live.current) setHostRuntime({ defaultProfileId: '', autoContinue: false, keepAwake: true, ...(result.hostRuntime || next) });
    } catch (error) {
      if (live.current) { setHostRuntime(previous); setRuntimeError(formatError(error, '') || t('rssh.settings.runtimeSaveFailed')); }
    } finally { if (live.current) setRuntimeSaving(false); }
  }
  async function saveRemote(next, confirmBypass = false) {
    if (remoteSaving) return false;
    const previous = remoteSubagents;
    setRemoteSubagents(next); setRemoteSaving(true); setRemoteError('');
    try {
      const result = await api('saveRemoteSubagents', { ...next, ...(confirmBypass ? { confirmBypass: true } : {}) });
      if (!result?.ok) throw result;
      if (live.current) { setRemoteSubagents(remoteSubagentSettings(result.remoteSubagents)); setRemoteDrafts({}); }
      return true;
    } catch (error) {
      if (live.current) { setRemoteSubagents(previous); setRemoteDrafts({}); setRemoteError(formatError(error, '') || t('rssh.settings.remoteSaveFailed')); }
      return false;
    } finally { if (live.current) setRemoteSaving(false); }
  }
  function toggleRemoteAgent(agent, enabled) {
    void saveRemote({ ...remoteSubagents, [agent]: { ...remoteSubagents[agent], enabled } });
  }
  function changeRemotePermission(agent, permission) {
    if (permission === 'bypass' && remoteSubagents[agent].permission !== 'bypass') { setBypassAck(false); setDialog({ kind: 'remoteBypass', agent }); return; }
    void saveRemote({ ...remoteSubagents, [agent]: { ...remoteSubagents[agent], permission } });
  }
  function confirmRemoteBypass() {
    if (!bypassAck || remoteSaving || dialog?.kind !== 'remoteBypass') return;
    const agent = dialog.agent; setDialog(null); setBypassAck(false);
    void saveRemote({ ...remoteSubagents, [agent]: { ...remoteSubagents[agent], permission: 'bypass' } }, true);
  }
  function changeRemoteWorkspace(value) {
    void saveRemote({ ...remoteSubagents, defaultWorkspaceId: value });
  }
  function setRemoteDraft(key, value) { setRemoteDrafts(current => ({ ...current, [key]: value })); }
  function commitRemoteNumber(key, minimum) {
    if (!Object.hasOwn(remoteDrafts, key)) return;
    const raw = String(remoteDrafts[key]).trim();
    const value = raw === '' ? NaN : Number(raw);
    if (!Number.isInteger(value) || value < minimum) {
      setRemoteDrafts(current => { const next = { ...current }; delete next[key]; return next; });
      setRemoteError(t('rssh.settings.remoteNumberInvalid')); return;
    }
    if (value === remoteSubagents[key]) {
      setRemoteDrafts(current => { const next = { ...current }; delete next[key]; return next; }); return;
    }
    void saveRemote({ ...remoteSubagents, [key]: value });
  }
  React.useLayoutEffect(() => { live.current = true; return () => { live.current = false; loadGeneration.current++; }; }, []);
  React.useEffect(() => { load(); }, []);
  function saved(result) { setDialog(null); setStatus(t('rssh.settings.saved')); void load(); props.onBackendChanged?.(result); }
  const close = () => setDialog(null);
  const kerberosStatus = kerberosStatusText(kerberos,t), lastRefresh = localTime(kerberos?.lastRefreshedAt);
  const remoteWorkspaceChoices = [['', t('rssh.settings.remoteDefaultWorkspaceNone')], ...workspaces.map(workspace => [workspace.id, `${workspace.title} · ${workspace.remotePath}`])];
  if (remoteSubagents.defaultWorkspaceId && !workspaces.some(workspace => workspace.id === remoteSubagents.defaultWorkspaceId)) remoteWorkspaceChoices.push([remoteSubagents.defaultWorkspaceId, t('rssh.settings.remoteDefaultWorkspaceRemoved')]);
  // What cannot be read is not shown as an empty slot: a refresh time that is no date is left out.
  return h('section', { className: 'rssh-settings', 'aria-label': t('rssh.settings.title') }, h('style', null, css),
    h('section', {className:'rssh-settings-group','aria-label':t('rssh.settings.profiles')},
      h('div', { className: 'rssh-settings-header' },
        h('div',{className:'rssh-settings-heading'},h('h2', null, t('rssh.settings.profiles')),h('p',{className:'rssh-settings-description'},t('rssh.settings.profilesDescription'))),
        h('div', { className: 'rssh-settings-actions rssh-settings-toolbar' },
          h(ui.Button,{size:'sm',variant:'ghost',className:'rssh-settings-icon-button',disabled:loading,title:t('rssh.settings.refresh'),'aria-label':t('rssh.settings.refresh'),onClick:load},h(SettingsIcon,{kind:'refresh'})),
          h(ui.Button,{size:'sm',variant:'ghost',onClick:()=>setDialog({kind:'import'})},t('rssh.settings.import')),
          h(ui.Button,{size:'sm',variant:'primary',onClick:()=>setDialog({kind:'profile',target:null})},h(SettingsIcon,{kind:'plus'}),t('rssh.settings.newProfile')))),
      errorView(loadError), loading ? h('p', {className:'rssh-settings-muted',role:'status'},t('rssh.settings.loading')):null,
      status?h('p',{className:'rssh-settings-status',role:'status'},h(ui.StateDot,{state:'done'}),status):null,
      loaded&&!profiles.length?h('p',{className:'rssh-settings-muted rssh-settings-empty'},t('rssh.settings.emptyProfiles')):null,
      profiles.length?h('div',{className:'rssh-settings-list'},profiles.map(profile=>h(ConnectionRow,{key:connectionRowKey(profile),profile,removeBlocked:loading||!!loadError,
        onEdit:()=>setDialog({kind:'profile',target:profile}),onDelete:()=>setDialog({kind:'deleteProfile',target:profile})}))):null),
    h('section', {className:'rssh-settings-group','aria-label':t('rssh.settings.hostRuntime')},
      h('div',{className:'rssh-settings-header'},h('div',{className:'rssh-settings-heading'},h('h2',null,t('rssh.settings.hostRuntime')),h('p',{className:'rssh-settings-description'},t('rssh.settings.hostDescription')))),
      h('div',{className:'rssh-settings-row'},
        h('div',{className:'rssh-settings-info'},
          h('div',{className:'rssh-settings-row-title'},t('rssh.settings.preventSleepTitle')),
          h('div',{className:'rssh-settings-muted'},t('rssh.settings.preventSleepDescription')),
          sleepError?h('div',{className:'rssh-settings-row-result','data-tone':'error',role:'alert'},sleepError):null),
        // The app's own boolean setting row (DSH 0.3.0-rc.1 dsh-client-ui-settings-general/src/client/DeveloperToolsRow.tsx:29-37): the title and
        // its description at the left, and the app's Switch at the right, named by the title itself — no second word for "on".
        h('div',{className:'rssh-settings-actions'},h(ui.Switch,{checked:preventHostSleep,disabled:loading||sleepSaving,
          onChange:togglePreventSleep,label:t('rssh.settings.preventSleepTitle')}))),
      h('div',{className:'rssh-settings-row'},
        h('div',{className:'rssh-settings-info'},
          h('div',{className:'rssh-settings-row-title'},t('rssh.settings.kerberosTitle')),
          h('div',{className:'rssh-settings-muted'},t('rssh.settings.kerberosDescription')),
          kerberosAutoRefresh?h('div',{className:'rssh-settings-muted',role:'status'},kerberosStatus):null,
          kerberosAutoRefresh&&lastRefresh?h('div',{className:'rssh-settings-muted'},t('rssh.settings.kerberosLastRefresh',{time:lastRefresh})):null,
          kerberosError?h('div',{className:'rssh-settings-row-result','data-tone':'error',role:'alert'},kerberosError):null),
        h('div',{className:'rssh-settings-actions'},h(ui.Switch,{checked:kerberosAutoRefresh,disabled:loading||kerberosSaving,
          onChange:toggleKerberos,label:t('rssh.settings.kerberosTitle')})))),
    h('section', { className: 'rssh-settings-group', 'aria-label': t('rssh.settings.remoteRuntime') },
      h('div', { className: 'rssh-settings-header' }, h('div', { className: 'rssh-settings-heading' }, h('h2', null, t('rssh.settings.remoteRuntime')), h('p', { className: 'rssh-settings-description' }, t('rssh.settings.remoteRuntimeDescription')))),
      runtimeError ? h('div', { className: 'rssh-settings-row-result', 'data-tone': 'error', role: 'alert' }, runtimeError) : null,
      h('label', { className: 'rssh-settings-field rssh-settings-remote-workspace' }, h('span', null, t('rssh.settings.runtimeDefaultHost')),
        h(ui.SelectField, { className: 'rssh-settings-select', value: hostRuntime.defaultProfileId, disabled: loading || runtimeSaving, onChange: event => saveRuntime({ defaultProfileId: event.target.value }) },
          [['', t('rssh.settings.runtimeDefaultHostAuto')], ...profiles.map(profile => [profile.id, profile.name || `${profile.user}@${profile.host}`]),
            ...(hostRuntime.defaultProfileId && !profiles.some(profile => profile.id === hostRuntime.defaultProfileId) ? [[hostRuntime.defaultProfileId, t('rssh.settings.runtimeDefaultHostRemoved')]] : [])]
            .map(([id, label]) => h('option', { key: id, value: id }, label)))),
      h('div', { className: 'rssh-settings-row' },
        h('div', { className: 'rssh-settings-info' },
          h('div', { className: 'rssh-settings-row-title' }, t('rssh.settings.runtimeKeepAwakeTitle')),
          h('div', { className: 'rssh-settings-muted' }, t('rssh.settings.runtimeKeepAwakeDescription'))),
        h('div', { className: 'rssh-settings-actions' }, h(ui.Switch, { checked: hostRuntime.keepAwake !== false, disabled: loading || runtimeSaving, onChange: value => saveRuntime({ keepAwake: value }), label: t('rssh.settings.runtimeKeepAwakeTitle') }))),
      h('div', { className: 'rssh-settings-row' },
        h('div', { className: 'rssh-settings-info' },
          h('div', { className: 'rssh-settings-row-title' }, t('rssh.settings.runtimeAutoContinueTitle')),
          h('div', { className: 'rssh-settings-muted' }, t('rssh.settings.runtimeAutoContinueDescription'))),
        h('div', { className: 'rssh-settings-actions' }, h(ui.Switch, { checked: hostRuntime.autoContinue === true, disabled: loading || runtimeSaving, onChange: value => saveRuntime({ autoContinue: value }), label: t('rssh.settings.runtimeAutoContinueTitle') })))),
    h('section', { className: 'rssh-settings-group', 'aria-label': t('rssh.settings.remoteSubagents') },
      h('div', { className: 'rssh-settings-header' }, h('div', { className: 'rssh-settings-heading' }, h('h2', null, t('rssh.settings.remoteSubagents')), h('p', { className: 'rssh-settings-description' }, t('rssh.settings.remoteSubagentsDescription')))),
      remoteError ? h('div', { className: 'rssh-settings-row-result', 'data-tone': 'error', role: 'alert' }, remoteError) : null,
      h('label', { className: 'rssh-settings-field rssh-settings-remote-workspace' }, h('span', null, t('rssh.settings.remoteDefaultWorkspace')),
        h(ui.SelectField, { className: 'rssh-settings-select', value: remoteSubagents.defaultWorkspaceId, disabled: loading || remoteSaving, onChange: event => changeRemoteWorkspace(event.target.value) },
          remoteWorkspaceChoices.map(([id, label]) => h('option', { key: id, value: id }, label)))),
      REMOTE_AGENT_LABELS.map(([agent, title]) => h('div', { key: agent, className: 'rssh-settings-row' },
        h('div', { className: 'rssh-settings-info' },
          h('div', { className: 'rssh-settings-row-title' }, title),
          agent === 'pi' ? h('div', { className: 'rssh-settings-muted' }, t('rssh.settings.remotePiPolicy'))
            : h('label', { className: 'rssh-settings-field rssh-settings-remote-permission' }, h('span', null, t('rssh.settings.remotePermission')),
              h(ui.SelectField, { className: 'rssh-settings-select', 'aria-label': `${title} ${t('rssh.settings.remotePermission')}`, value: remoteSubagents[agent].permission, disabled: loading || remoteSaving, onChange: event => changeRemotePermission(agent, event.target.value) },
                REMOTE_PERMISSION_OPTIONS.map(([id, key]) => h('option', { key: id, value: id }, t('rssh.settings.' + key)))))),
        h('div', { className: 'rssh-settings-actions' }, h(ui.Switch, { checked: remoteSubagents[agent].enabled, disabled: loading || remoteSaving, onChange: value => toggleRemoteAgent(agent, value), label: title })))),
      h('div', { className: 'rssh-settings-numbers' }, REMOTE_NUMBERS.map(([key, labelKey, minimum]) => {
        const label = t('rssh.settings.' + labelKey);
        return h('label', { key, className: 'rssh-settings-field' }, h('span', null, label),
          h(ui.Input, { type: 'number', min: minimum, step: 1, 'aria-label': label, value: remoteDrafts[key] ?? String(remoteSubagents[key]), disabled: loading || remoteSaving,
            onChange: event => setRemoteDraft(key, event.target.value), onBlur: () => commitRemoteNumber(key, minimum),
            onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); commitRemoteNumber(key, minimum); } } }));
      }))),
    h('section', {className:'rssh-settings-group','aria-label':t('rssh.settings.workspaces')},
      h('div',{className:'rssh-settings-header'},h('div',{className:'rssh-settings-heading'},h('h2',null,t('rssh.settings.workspaces')),h('p',{className:'rssh-settings-description'},t('rssh.settings.workspacesDescription')))),
      loaded&&!workspaces.length?h('p',{className:'rssh-settings-muted rssh-settings-empty'},t('rssh.settings.emptyWorkspaces')):null,
      workspaces.length?h('div',{className:'rssh-settings-list'},workspaces.map(workspace=>h('div',{key:workspace.id,className:'rssh-settings-row'},
        h('div',{className:'rssh-settings-info'},h('div',{className:'rssh-settings-row-title rssh-settings-path'},workspace.remotePath),
          h('div',{className:'rssh-settings-meta'},h('span',{className:'rssh-settings-muted'},profiles.find(profile=>profile.id===workspace.profileId)?.name||workspace.profileId)),
          workspace.worktree?.owned?h('div',{className:'rssh-settings-muted'},`${t('rssh.settings.owned')} · ${workspace.worktree.branch}`):null),
        h('div',{className:'rssh-settings-actions'},
          h(SettingsMore,{name:workspace.remotePath,items:[{id:'unregister',label:t('rssh.settings.unregister')},...(workspace.worktree?.owned?[{id:'worktree',label:t('rssh.settings.removeWorktree')}]:[])],
            onAction:id=>setDialog({kind:id==='worktree'?'worktree':'workspace',target:workspace})}))))):null),
    // The port forwards group carries its own header: its one action opens the form the group holds.
    h(ForwardsPanel, { profiles }),
    dialog?.kind === 'remoteBypass' ? h(ui.Modal, { open: true, className: 'rssh-settings-dialog', title: t('rssh.settings.remoteBypassTitle', { mode: t('rssh.settings.remotePermissionBypass') }), description: t('rssh.settings.remoteBypassWarning'), closeLabel: t('rssh.settings.close'), onClose: () => { setDialog(null); setBypassAck(false); },
      footer: h(React.Fragment, null,
        h(ui.Button, { variant: 'ghost', disabled: remoteSaving, onClick: () => { setDialog(null); setBypassAck(false); } }, t('rssh.settings.cancel')),
        h(ui.Button, { variant: 'primary', disabled: !bypassAck || remoteSaving, onClick: confirmRemoteBypass }, t('rssh.settings.remoteBypassConfirm'))) },
      h(ui.Checkbox, { checked: bypassAck, disabled: remoteSaving, onChange: setBypassAck, label: t('rssh.settings.remoteBypassAck', { mode: t('rssh.settings.remotePermissionBypass') }) })) : null,
    dialog?.kind === 'profile' ? h(ProfileEditor, { key: dialog.target?.id || 'new', profile: dialog.target, onClose: close, onSaved: saved }) : null,
    dialog?.kind === 'import' ? h(SshImporter, { onClose: close, onChoose: profile => setDialog({ kind: 'profile', target: profile }) }) : null,
    dialog && ['deleteProfile', 'workspace', 'worktree'].includes(dialog.kind) ? h(DeleteDialog, { key: dialog.kind + dialog.target.id, target: dialog.target, kind: dialog.kind === 'deleteProfile' ? 'profile' : dialog.kind,
      blocked: dialog.kind === 'deleteProfile' && workspaces.some(workspace => workspace.profileId === dialog.target.id), onClose: close, onSaved: saved }) : null);
}
