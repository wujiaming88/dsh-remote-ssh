import React from 'react';
import { api, useT, ui, formatError, NativeIcon, FileGlyph } from './shared.js';

const h = React.createElement;
export const messages = {
  zh: {
    'rssh.flow.title': '添加工作区',
    'rssh.flow.mode': '工作区模式', 'rssh.flow.modeRemote': '远端 SSH', 'rssh.flow.modeHostRuntime': 'Host Runtime', 'rssh.flow.modeNative': '本机 DSH',
    'rssh.flow.modeRemoteHint': '连接远端主机并选择目录；Agent 在远端运行，本机保留工作区镜像。',
    'rssh.flow.modeHostRuntimeHint': '选择本机目录作为工作区；文件与命令通过本机 DSH 执行。',
    'rssh.flow.modeNativeHint': '选择本机目录作为 DSH 原生工作区；会话和工具都在本机运行。',
    'rssh.flow.modeNativeDetail': '不会连接 SSH 或创建远端会话；目录选择和创建都由 DSH 本机完成。',
    'rssh.flow.factWorkspace': '工作区目录', 'rssh.flow.factWorkspaceHostRuntime': '本机目录（创建时选择）',
    'rssh.flow.factAgent': '可选 Agent', 'rssh.flow.factAgentHostRuntime': '远端 Claude Code / Codex',
    'rssh.flow.factTools': '工具执行', 'rssh.flow.factToolsHostRuntime': '本机 DSH',
    'rssh.flow.chooseLocal': '选择本机目录…', 'rssh.flow.chooseLocalAndCreate': '选择本机目录并创建',
    'rssh.flow.sessionHint': 'Agent 和权限在新建会话时选择；同一工作区可使用不同 Agent。',
    'rssh.flow.remote': '远端 SSH 工作区', 'rssh.flow.profile': '连接配置', 'rssh.flow.chooseProfile': '选择连接配置',
    'rssh.flow.noProfiles': '尚无连接配置，请先在「设置 → 炼丹炉」中新建 SSH 密钥或 Kerberos 连接。',
    'rssh.flow.remoteDir': '远端目录', 'rssh.flow.browse': '转到', 'rssh.flow.browseHint': '列出这个路径下的目录', 'rssh.flow.reading': '正在读取目录…', 'rssh.flow.up': '上一级', 'rssh.flow.empty': '此目录没有子目录。',
    'rssh.flow.truncated': '目录内容已截断；可以直接输入完整远端路径。', 'rssh.flow.backend': 'Agent 后端',
    'rssh.flow.permission': '权限', 'rssh.flow.plan': 'Plan · 只读规划', 'rssh.flow.acceptEdits': 'Accept edits · 默认', 'rssh.flow.bypass': 'Bypass · 跳过审批',
    // What the plugin itself does under this permission, whichever name an Agent gives its mode: every approval request is allowed without asking.
    'rssh.flow.bypassWarning': '启用后，Agent 的审批请求由插件自动允许，不再向你确认，高风险操作也会直接执行。仅对可信工作区使用。',
    'rssh.flow.worktree': '创建独立 owned worktree',
    'rssh.flow.worktreeHint': '以所选远端目录为 Git 仓库创建独立 worktree。取消不会清理文件；以后移除必须单独确认。',
    'rssh.flow.branch': '新分支名称', 'rssh.flow.base': '基准分支 / 提交（可选）', 'rssh.flow.baseHint': '留空使用 HEAD',
    'rssh.flow.create': '创建远端工作区', 'rssh.flow.cancel': '取消', 'rssh.flow.close': '关闭', 'rssh.flow.retry': '重试',
    'rssh.flow.loading': '加载中…', 'rssh.flow.working': '正在处理…', 'rssh.flow.invalid': '请选择连接配置并填写远端目录。',
    'rssh.flow.invalidBranch': '请填写有效的新分支名称；基准引用不能以 - 开头。',
    'rssh.flow.nativeUnavailable': '当前 DSH 未提供原生目录选择器。请检查本机目录选择器的配置；不会替换成本机文件浏览器。',
    'rssh.flow.createdUnregistered': '远端 worktree 已创建，但工作区注册失败。文件已保留，本次不会重试或清理。请先检查下方目录和分支，再决定后续操作；普通注册不能恢复 owned 归属记录。', 'rssh.flow.missingPath': 'Host 未返回可供 DSH 采用的工作区路径。已创建的文件保持不变。',
  },
  en: {
    'rssh.flow.title': 'Add workspace',
    'rssh.flow.mode': 'Workspace mode', 'rssh.flow.modeRemote': 'Remote SSH', 'rssh.flow.modeHostRuntime': 'Host Runtime', 'rssh.flow.modeNative': 'Local DSH',
    'rssh.flow.modeRemoteHint': 'Connect to a remote host and choose a directory; the Agent runs remotely and a workspace mirror stays on this machine.',
    'rssh.flow.modeHostRuntimeHint': 'Choose a local directory as the workspace; files and commands run through the local DSH host.',
    'rssh.flow.modeNativeHint': 'Choose a local directory as a native DSH workspace; sessions and tools run on this machine.',
    'rssh.flow.modeNativeDetail': 'No SSH connection or remote session is created; DSH chooses the directory and creates the workspace locally.',
    'rssh.flow.factWorkspace': 'Workspace directory', 'rssh.flow.factWorkspaceHostRuntime': 'Local directory (chosen when creating)',
    'rssh.flow.factAgent': 'Available Agents', 'rssh.flow.factAgentHostRuntime': 'Remote Claude Code / Codex',
    'rssh.flow.factTools': 'Tool execution', 'rssh.flow.factToolsHostRuntime': 'Local DSH',
    'rssh.flow.chooseLocal': 'Choose local directory…', 'rssh.flow.chooseLocalAndCreate': 'Choose local directory and create',
    'rssh.flow.sessionHint': 'Choose the Agent and permissions in each new session. One workspace can use different Agents.',
    'rssh.flow.remote': 'Remote SSH workspace', 'rssh.flow.profile': 'Connection profile', 'rssh.flow.chooseProfile': 'Choose a connection profile',
    'rssh.flow.noProfiles': 'No connections yet. Create an SSH key or Kerberos profile in Settings → The Crucible first.',
    'rssh.flow.remoteDir': 'Remote directory', 'rssh.flow.browse': 'Go', 'rssh.flow.browseHint': 'List the directories under this path', 'rssh.flow.reading': 'Reading the directory…', 'rssh.flow.up': 'Parent directory', 'rssh.flow.empty': 'No subdirectories in this directory.',
    'rssh.flow.truncated': 'Directory listing truncated. You can enter a full remote path directly.', 'rssh.flow.backend': 'Agent backend',
    'rssh.flow.permission': 'Permission', 'rssh.flow.plan': 'Plan · read-only planning', 'rssh.flow.acceptEdits': 'Accept edits · default', 'rssh.flow.bypass': 'Bypass · skip approvals',
    'rssh.flow.bypassWarning': 'Once enabled, approval requests from the Agent are allowed by the plugin without asking you, and high-risk operations run as they are. Use only in trusted workspaces.',
    'rssh.flow.worktree': 'Create an independent owned worktree',
    'rssh.flow.worktreeHint': 'Creates an independent worktree from the selected remote Git repository. Cancelling does not remove files. Removal requires a separate confirmation.',
    'rssh.flow.branch': 'New branch name', 'rssh.flow.base': 'Base branch / commit (optional)', 'rssh.flow.baseHint': 'Leave blank to use HEAD',
    'rssh.flow.create': 'Create remote workspace', 'rssh.flow.cancel': 'Cancel', 'rssh.flow.close': 'Close', 'rssh.flow.retry': 'Retry',
    'rssh.flow.loading': 'Loading…', 'rssh.flow.working': 'Working…', 'rssh.flow.invalid': 'Choose a connection profile and enter a remote directory.',
    'rssh.flow.invalidBranch': 'Enter a valid new branch name. The base reference must not start with a hyphen.',
    'rssh.flow.nativeUnavailable': 'DSH has no native directory chooser in this configuration. Check the local directory-picker setup; no custom local file browser will replace it.',
    'rssh.flow.createdUnregistered': 'The remote worktree was created, but workspace registration failed. Files are retained; this flow will not retry or clean them up. Inspect the directory and branch below before proceeding. Ordinary registration cannot restore the owned record.', 'rssh.flow.missingPath': 'The Host did not return a workspace path for DSH to adopt. Created files remain untouched.',
  },
};
export const css = `
.rssh-flow{display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;min-width:0}
.rssh-flow-modeSwitch{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px;padding:3px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.rssh-flow-modeOption{display:flex;align-items:center;justify-content:center;gap:6px;appearance:none;border:0;border-radius:7px;padding:7px 8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;font-weight:500;line-height:20px;cursor:pointer;text-align:center;white-space:nowrap}
.rssh-flow-modeOption:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.rssh-flow-modeOption[aria-pressed="true"]{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-2);font-weight:600}
.rssh-flow-modeOption:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.rssh-flow-modeOption:disabled{cursor:default;opacity:.6}
.rssh-flow-modeDescription{margin:0;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.rssh-flow-facts{display:grid;gap:6px;margin:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);list-style:none}
.rssh-flow-facts li{display:grid;grid-template-columns:110px minmax(0,1fr);gap:10px;font-size:12px;line-height:18px}
.rssh-flow-facts li > span{color:var(--dsw-alias-label-tertiary)}
.rssh-flow-facts li > strong{color:var(--dsw-alias-label-primary);font-weight:500;overflow-wrap:anywhere}
.rssh-flow-modeNote{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.rssh-flow-remoteFields{display:flex;flex-direction:column;gap:14px}
.rssh-flow-field{display:flex;flex-direction:column;gap:5px}.rssh-flow-line{display:flex;align-items:center;gap:8px}.rssh-flow-line > .rssh-native-input-wrap{flex:1;min-width:0}
.rssh-flow-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.rssh-flow-select{width:100%;min-width:0}
.rssh-flow-muted{color:var(--dsw-alias-label-secondary);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}.rssh-flow-error{color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;overflow-wrap:anywhere}
.rssh-flow-warning{padding:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;color:var(--dsw-alias-state-warn-label);white-space:pre-wrap}
.rssh-flow-dialog{width:min(720px,calc(100vw - 32px))}
.rssh-flow-browser{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:8px;display:flex;flex-direction:column;gap:8px;min-height:96px}
.rssh-flow-crumbs{display:flex;flex-wrap:wrap;align-items:center;gap:2px;padding:2px 4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rssh-flow-crumb-sep{color:var(--dsw-alias-label-tertiary);font-size:12px;padding:0 2px}
.rssh-flow-folders{display:grid;grid-template-columns:repeat(auto-fill,minmax(172px,1fr));gap:4px;max-height:320px;overflow:auto}
.rssh-flow-folder{justify-content:flex-start;min-width:0;text-align:left}
.rssh-flow-folder-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rssh-flow-reading{grid-column:1/-1;padding:6px 4px}
.rssh-flow-path{font-family:monospace;overflow-wrap:anywhere}.rssh-flow-worktree{display:flex;flex-direction:column;gap:10px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
@media(max-width:500px){.rssh-flow-grid{grid-template-columns:1fr}.rssh-flow-line{align-items:stretch;flex-direction:column}.rssh-flow-modeOption{font-size:12px;padding:6px 4px}.rssh-flow-facts li{grid-template-columns:92px minmax(0,1fr)}}
`;

/** Each open owns an epoch; a closed/replaced flow can never adopt a late path. */
export function createFlowLifetime() {
  let epoch = 0; let alive = false; let settled = false;
  return {
    open() { alive = true; settled = false; return ++epoch; },
    close() { alive = false; settled = true; epoch++; },
    current() { return epoch; },
    accepts(token) { return alive && !settled && token === epoch; },
    settle(token) { if (!this.accepts(token)) return false; settled = true; return true; },
  };
}
export function remoteWorkspacePayload(form) {
  if (!form.profileId || !form.remotePath.trim() || /[\0\r\n]/.test(form.remotePath)) return { error: 'invalid' };
  const value = { profileId: form.profileId, remotePath: form.remotePath.trim() };
  if (form.worktree) {
    const branch = form.branch.trim(); const base = form.base.trim();
    if (!branch || branch.startsWith('-') || branch.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(branch) || base.startsWith('-') || /[\0\r\n]/.test(base)) return { error: 'invalidBranch' };
    value.worktree = { branch, ...(base ? { base } : {}) };
  }
  return { value };
}
function parentPath(path) {
  if (!path?.startsWith('/') || path === '/') return null;
  const clean = path.replace(/\/+$/, ''); const index = clean.lastIndexOf('/');
  return index === 0 ? '/' : clean.slice(0, index);
}
/** Every directory from the root down to `path`: each is a step that can be taken back with one click. */
export function pathCrumbs(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return [];
  const parts = path.split('/').filter(Boolean);
  return [{ path: '/', name: '/' }, ...parts.map((name, index) => ({ path: '/' + parts.slice(0, index + 1).join('/'), name }))];
}
function field(label, control) { return h('label', { className: 'rssh-flow-field' }, h('span', null, label), control); }
function select(value, onChange, options, disabled) {
  return h(ui.SelectField, { value, disabled, className: 'rssh-flow-select', onChange: event => onChange(event.target.value) },
    options.map(([id, text]) => h('option', { key: id, value: id }, text)));
}

// Mount one request conversation per open. Closing unmounts all local state and
// invalidates even non-abortable native chooser / SSH operations. No cleanup
// ever removes user directories, worktrees, or a successfully registered path.
export function RemoteWorkspaceFlow(props) {
  return props.open ? h(OpenRemoteWorkspaceFlow, props) : null;
}
function OpenRemoteWorkspaceFlow(props) {
  const t = useT(); const latest = React.useRef(props); latest.current = props;
  const life = React.useRef(null); if (!life.current) life.current = createFlowLifetime();
  const operation = React.useRef(0); const pending = React.useRef(false);
  const profileRequest = React.useRef(0); const loadController = React.useRef(null);
  const [working, setWorking] = React.useState(false); const [delivered, setDelivered] = React.useState(false);
  const [error, setError] = React.useState(''); const [profiles, setProfiles] = React.useState([]);
  const [loading, setLoading] = React.useState(true); const [profileError, setProfileError] = React.useState('');
  const [listing, setListing] = React.useState(null); const [recovery, setRecovery] = React.useState(null);
  const [mode, setMode] = React.useState('remote');
  const [form, setForm] = React.useState({ profileId: '', remotePath: '', worktree: false, branch: '', base: '' });
  const formRef = React.useRef(form); formRef.current = form;
  const disabled = !!props.busy || working || delivered;
  React.useLayoutEffect(() => {
    life.current.open();
    return () => { life.current.close(); operation.current++; profileRequest.current++; pending.current = false; loadController.current?.abort(); };
  }, []);
  async function loadProfiles() {
    const token = life.current.current(); const request = ++profileRequest.current;
    loadController.current?.abort(); const controller = new AbortController(); loadController.current = controller;
    setLoading(true); setProfileError('');
    try {
      const result = await api('listProfiles', {}, controller.signal);
      if (!life.current.accepts(token) || request !== profileRequest.current) return;
      if (!result?.ok) { setProfileError(formatError(result)); return; }
      setProfiles(result.profiles);
      // The form as it is now is read through a ref: a state update's function runs when the form is next drawn, which is too late to act on it here.
      const current = formRef.current;
      if (current.profileId || !result.profiles.length) return;
      const chosen = result.profiles[0];
      setForm({ ...current, profileId: chosen.id, remotePath: chosen.remoteRoot || '~' });
      // The dialog opens on the connection's own directory, so that what is there can be seen without asking for it first.
      listDirectory(chosen.id, chosen.remoteRoot || '~');
    } catch (reason) { if (life.current.accepts(token) && request === profileRequest.current) setProfileError(formatError(reason)); }
    finally { if (life.current.accepts(token) && request === profileRequest.current) setLoading(false); }
  }
  React.useEffect(() => { void loadProfiles(); }, []);
  // A path typed by hand leaves the listing, which told of another directory; Enter or the button beside the field lists it again.
  const change = (key, value) => { if (key === 'remotePath') setListing(null); setForm(current => ({ ...current, [key]: value })); setError(''); };
  function cancel() {
    const token = life.current.current();
    if (!life.current.settle(token)) return;
    operation.current++; loadController.current?.abort(); latest.current.onCancel();
  }
  async function run(method, args, onSuccess, onFailure) {
    if (pending.current || latest.current.busy || delivered) return;
    const token = life.current.current(); if (!life.current.accepts(token)) return;
    const op = ++operation.current; pending.current = true; setWorking(true); setError('');
    try {
      const result = await api(method, args);
      if (!life.current.accepts(token) || op !== operation.current) return;
      if (!result?.ok) { setError(formatError(result)); onFailure?.(result); return; }
      onSuccess(result, token);
    } catch (reason) {
      if (life.current.accepts(token) && op === operation.current) setError(formatError(reason));
    } finally {
      if (life.current.accepts(token) && op === operation.current) { pending.current = false; setWorking(false); }
    }
  }
  function pickLocal() {
    // The Host delegates to the real ctx.directoryPicker capability. No local
    // list/mkdir calls and no private browser package or global bridge imports.
    run('directoryPicker', { action: 'pick' }, (result, token) => {
      if (!life.current.settle(token)) return;
      setDelivered(true);
      if (result.path === null) latest.current.onCancel();
      else if (typeof result.path === 'string' && result.path) latest.current.onPicked(result.path);
      else latest.current.onError(t('rssh.flow.missingPath'));
    }, result => {
      // Keep this choice dialog open: remote selection and native retry remain available.
      if (['directory_picker_unavailable', 'directory_picker_browse_required'].includes(result.code)) setError(t('rssh.flow.nativeUnavailable'));
    });
  }
  async function pickHostRuntime() {
    if (pending.current || props.busy || delivered) return;
    const token = life.current.current(); if (!life.current.accepts(token)) return;
    const op = ++operation.current; pending.current = true; setWorking(true); setError('');
    try {
      const picked = await api('directoryPicker', { action: 'pick' });
      if (!life.current.accepts(token) || op !== operation.current) return;
      if (!picked?.ok) { setError(formatError(picked)); return; }
      if (picked.path === null) { latest.current.onCancel(); return; }
      if (typeof picked.path !== 'string' || !picked.path) { setError(t('rssh.flow.missingPath')); return; }
      const created = await api('createHostRuntimeWorkspace', { path: picked.path });
      if (!life.current.accepts(token) || op !== operation.current) return;
      if (!created?.ok) { setError(formatError(created)); return; }
      if (typeof created.workspaceId !== 'string' || !created.workspaceId) { setError(t('rssh.flow.missingPath')); return; }
      if (!life.current.settle(token)) return;
      setDelivered(true);
      latest.current.onBackendChanged?.(created);
      latest.current.openWorkspace?.(created.workspaceId);
      latest.current.onCancel();
    } catch (reason) { if (life.current.accepts(token) && op === operation.current) setError(formatError(reason)); }
    finally { if (life.current.accepts(token) && op === operation.current) { pending.current = false; setWorking(false); } }
  }
  // Listing a directory is also choosing it: the path the Host resolved becomes the one the workspace will use.
  function listDirectory(profileId, path) {
    if (!profileId || !path?.trim()) { setError(t('rssh.flow.invalid')); return; }
    run('listDir', { profileId, path: path.trim() }, result => {
      setListing({ path: result.path, entries: result.entries.filter(entry => entry.type === 'directory'), truncated: result.truncated });
      setForm(current => ({ ...current, remotePath: result.path }));
    });
  }
  const browse = (path = form.remotePath) => listDirectory(form.profileId, path);
  function create(event) {
    event?.preventDefault();
    if (mode !== 'remote' || recovery) return;
    const payload = remoteWorkspacePayload(form);
    if (payload.error) { setError(t('rssh.flow.' + payload.error)); return; }
    run('createRemoteWorkspace', payload.value, (result, token) => {
      if (typeof result.mirrorPath !== 'string' || !result.mirrorPath) { setError(t('rssh.flow.missingPath')); return; }
      if (!life.current.settle(token)) return;
      setDelivered(true);
      latest.current.onBackendChanged?.(result);
      latest.current.onPicked(result.mirrorPath);
    }, result => { if (result.worktreeCreated && result.recovery) setRecovery(result.recovery); });
  }
  const input = (key, placeholder, more = {}) => h(ui.Input, { value: form[key], placeholder, disabled, onChange: event => change(key, event.target.value), ...more });
  const crumbs = pathCrumbs(listing?.path);
  const up = parentPath(listing?.path);
  const modeOptions = [
    ['remote', 'rssh.flow.modeRemote', 'rssh.flow.modeRemoteHint', 'external-link'],
    ['host-runtime', 'rssh.flow.modeHostRuntime', 'rssh.flow.modeHostRuntimeHint', 'sparkle'],
    ['native', 'rssh.flow.modeNative', 'rssh.flow.modeNativeHint', 'folder'],
  ];
  const modeHint = modeOptions.find(([id]) => id === mode)?.[2] || 'rssh.flow.modeRemoteHint';
  const primaryLabel = mode === 'remote' ? t('rssh.flow.create')
    : mode === 'host-runtime' ? t('rssh.flow.chooseLocalAndCreate') : t('rssh.flow.chooseLocal');
  const primaryDisabled = mode === 'remote'
    ? disabled || loading || !form.profileId || !form.remotePath.trim() || !!recovery
    : disabled;
  const primaryAction = () => {
    if (mode === 'remote') create();
    else if (mode === 'host-runtime') void pickHostRuntime();
    else pickLocal();
  };
  return h(ui.Modal, { open: true, className: 'rssh-flow-dialog', title: t('rssh.flow.title'), closeLabel: t('rssh.flow.close'), onClose: cancel,
    footer: h(React.Fragment, null,
      h(ui.Button, { disabled: delivered || !!props.busy, onClick: cancel }, t('rssh.flow.cancel')),
      h(ui.Button, { variant: 'primary', loading: working || !!props.busy, disabled: primaryDisabled, onClick: primaryAction }, primaryLabel)) },
    h('style', null, css),
    h('form', { className: 'rssh-flow', onSubmit: create },
      h('div', { className: 'rssh-flow-modeSwitch', role: 'group', 'aria-label': t('rssh.flow.mode') },
        modeOptions.map(([id, label, , icon]) => h('button', { key: id, type: 'button', className: 'rssh-flow-modeOption',
          'aria-pressed': mode === id, disabled, onClick: () => { setMode(id); setError(''); } },
          h(NativeIcon, { name: icon, size: 14, 'aria-hidden': true }), h('span', null, t(label))))),
      h('p', { className: 'rssh-flow-modeDescription', 'aria-live': 'polite' }, t(modeHint)),
      mode === 'host-runtime' ? h('ul', { className: 'rssh-flow-facts', 'aria-label': t('rssh.flow.modeHostRuntime') },
        h('li', null, h('span', null, t('rssh.flow.factWorkspace')), h('strong', null, t('rssh.flow.factWorkspaceHostRuntime'))),
        h('li', null, h('span', null, t('rssh.flow.factAgent')), h('strong', null, t('rssh.flow.factAgentHostRuntime'))),
        h('li', null, h('span', null, t('rssh.flow.factTools')), h('strong', null, t('rssh.flow.factToolsHostRuntime')))) : null,
      mode === 'native' ? h('p', { className: 'rssh-flow-modeNote' }, t('rssh.flow.modeNativeDetail')) : null,
      mode === 'remote' ? h('div', { className: 'rssh-flow-remoteFields' },
        loading ? h('div', { role: 'status' }, t('rssh.flow.loading')) : null,
        profileError ? h('div', { role: 'alert', className: 'rssh-flow-error' }, profileError, h(ui.Button, { disabled, onClick: loadProfiles }, t('rssh.flow.retry'))) : null,
        !loading && !profileError && profiles.length === 0 ? h('div', { className: 'rssh-flow-muted' }, t('rssh.flow.noProfiles')) : null,
        field(t('rssh.flow.profile'), select(form.profileId, profileId => {
          setListing(null); setError('');
          setForm(current => ({ ...current, profileId, remotePath: profiles.find(profile => profile.id === profileId)?.remoteRoot || '~' }));
        }, [['', t('rssh.flow.chooseProfile')], ...profiles.map(profile => [profile.id, profile.name || `${profile.user}@${profile.host}`])], disabled || loading)),
        field(t('rssh.flow.remoteDir'), h('span', { className: 'rssh-flow-line' },
          input('remotePath', undefined, { 'aria-label': t('rssh.flow.remoteDir'), onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); browse(); } } }),
          h(ui.Button, { disabled: disabled || !form.profileId, title: t('rssh.flow.browseHint'), onClick: () => browse() }, t('rssh.flow.browse')))),
        // Where one is, as a line of steps: every directory above the current one is one click away.
        listing ? h('div', { className: 'rssh-flow-browser', 'aria-label': t('rssh.flow.remoteDir'), 'aria-busy': working },
          h('div', { className: 'rssh-flow-crumbs' }, crumbs.map((crumb, index) => h(React.Fragment, { key: crumb.path },
            index > 0 ? h('span', { className: 'rssh-flow-crumb-sep', 'aria-hidden': true }, '›') : null,
            h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-flow-crumb', title: crumb.path, disabled: disabled || index === crumbs.length - 1,
              'aria-current': index === crumbs.length - 1 ? 'location' : undefined, onClick: () => browse(crumb.path) }, crumb.name)))),
          h('div', { className: 'rssh-flow-folders', role: 'list' },
            working ? h('div', { className: 'rssh-flow-muted rssh-flow-reading', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }), ' ', t('rssh.flow.reading')) : null,
            up ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-flow-folder', role: 'listitem', disabled, onClick: () => browse(up) }, h(NativeIcon, { name: 'chevron-up', size: 14 }), t('rssh.flow.up')) : null,
            listing.entries.map(entry => h(ui.Button, { key: entry.path, size: 'sm', variant: 'ghost', className: 'rssh-flow-folder', role: 'listitem', title: entry.path, disabled,
              onClick: () => browse(entry.path) }, h(FileGlyph, { directory: true, name: entry.name }), h('span', { className: 'rssh-flow-folder-name' }, entry.name))),
            listing.entries.length === 0 ? h('div', { className: 'rssh-flow-muted' }, t('rssh.flow.empty')) : null),
          listing.truncated ? h('div', { className: 'rssh-flow-muted' }, t('rssh.flow.truncated')) : null) : null,
        h('div', { className: 'rssh-flow-worktree' }, h(ui.Checkbox, { checked: form.worktree, disabled: disabled || !!recovery, onChange: value => change('worktree', value), label: t('rssh.flow.worktree') }),
          form.worktree ? h(React.Fragment, null, h('div', { className: 'rssh-flow-muted' }, t('rssh.flow.worktreeHint')),
            field(t('rssh.flow.branch'), input('branch')), field(t('rssh.flow.base'), input('base', t('rssh.flow.baseHint')))) : null)) : null,
      h('div', { className: 'rssh-flow-muted' }, t('rssh.flow.sessionHint')),
      recovery ? h('div', { className: 'rssh-flow-warning', role: 'status' }, t('rssh.flow.createdUnregistered'), h('p', { className: 'rssh-flow-path' }, recovery.path), h('p', { className: 'rssh-flow-path' }, recovery.branch)) : null,
      error ? h('div', { className: 'rssh-flow-error', role: 'alert' }, error) : null,
      working || props.busy ? h('div', { role: 'status' }, h(ui.StateDot, { state: 'ongoing' }), ' ', t('rssh.flow.working')) : null));
}
