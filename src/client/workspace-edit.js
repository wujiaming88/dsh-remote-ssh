import React from 'react';
import { h, ui, useT, NativeIcon, api, formatError } from './shared.js';
import { guarded } from './guard.js';
import { workspaceBaseTitle, workspaceModeTitle } from '../../lib/workspace-mode.js';

// The DSH Edit workspace dialog is owned by ui-workspace and has no slot inside it. A Host Runtime workspace
// and a native workspace can point at the same local directory, so the dialog's name field alone cannot say
// which mode is being edited. The plugin shadows the dialog's shell.overlay entry with the same native layout
// and adds a read-only mode block; the native entry's own edit-request store still opens and closes it.
export const messages = {
  zh: {
    'workspace.edit.title': '编辑工作区',
    'workspace.edit.mode': '工作区模式',
    'workspace.edit.modeHostRuntime': 'Host Runtime',
    'workspace.edit.modeRemote': '远端 SSH',
    'workspace.edit.modeNative': '本机 DSH',
    'workspace.edit.modeHostRuntimeHint': '本机目录 + 远端 Agent Runtime；会话使用远端 Claude Code / Codex，工具在本机 DSH 执行。模式创建后不可修改。',
    'workspace.edit.modeRemoteHint': '远端 SSH 目录的镜像工作区；会话在远端主机运行 Agent。模式创建后不可修改。',
    'workspace.edit.modeNativeHint': 'DSH 原生工作区；会话和工具都在本机运行。模式创建后不可修改。',
    'workspace.edit.name': '工作区名称',
    'workspace.edit.defaultName': '默认工作区',
    'workspace.edit.folders': '目录',
    'workspace.edit.foldersHint': '目录的修改对这个工作区的全部会话生效，已有会话从下一轮开始使用新的目录',
    'workspace.edit.main': '主目录',
    'workspace.edit.makeMain': '设为主目录',
    'workspace.edit.removeFolder': '移除 {name}',
    'workspace.edit.addFolder': '添加文件夹',
    'workspace.edit.unavailable': '不可用',
    'workspace.edit.unavailableReason': '这个文件夹不存在，或者不是文件夹',
    'workspace.edit.error.foldersUnavailable': '标为「不可用」的文件夹不存在或不是文件夹，请移除后重试。',
    'workspace.edit.error.foldersInvalid': '有文件夹不存在或不是文件夹，请移除后重试。',
    'workspace.edit.error.gone': '这个工作区已不存在。',
    'workspace.edit.error.saveFailed': '保存失败，请重试。',
    'workspace.edit.close': '关闭',
    'workspace.edit.cancel': '取消',
    'workspace.edit.save': '保存',
  },
  en: {
    'workspace.edit.title': 'Edit workspace',
    'workspace.edit.mode': 'Workspace mode',
    'workspace.edit.modeHostRuntime': 'Host Runtime',
    'workspace.edit.modeRemote': 'Remote SSH',
    'workspace.edit.modeNative': 'Local DSH',
    'workspace.edit.modeHostRuntimeHint': 'Local directory + remote Agent Runtime. Sessions use remote Claude Code / Codex while tools run on the local DSH host. The mode cannot be changed after creation.',
    'workspace.edit.modeRemoteHint': 'A mirror of a remote SSH directory; sessions run the Agent on the remote host. The mode cannot be changed after creation.',
    'workspace.edit.modeNativeHint': 'A native DSH workspace; sessions and tools run locally. The mode cannot be changed after creation.',
    'workspace.edit.name': 'Workspace name',
    'workspace.edit.defaultName': 'Default workspace',
    'workspace.edit.folders': 'Folders',
    'workspace.edit.foldersHint': 'Folder changes apply to every session in this workspace. Existing sessions use the new folders from their next turn.',
    'workspace.edit.main': 'Main folder',
    'workspace.edit.makeMain': 'Set as main folder',
    'workspace.edit.removeFolder': 'Remove {name}',
    'workspace.edit.addFolder': 'Add folder',
    'workspace.edit.unavailable': 'Unavailable',
    'workspace.edit.unavailableReason': 'This folder is missing or is not a folder',
    'workspace.edit.error.foldersUnavailable': 'A folder marked Unavailable is missing or is not a folder. Remove it and try again.',
    'workspace.edit.error.foldersInvalid': 'A folder in the list is missing or is not a folder. Remove it and try again.',
    'workspace.edit.error.gone': 'This workspace no longer exists.',
    'workspace.edit.error.saveFailed': 'Could not save the workspace. Try again.',
    'workspace.edit.close': 'Close',
    'workspace.edit.cancel': 'Cancel',
    'workspace.edit.save': 'Save',
  },
};

const ROOT = /^(?:[/\\]|[A-Za-z]:[/\\])$/;
const MODES = {
  'host-runtime': { label: 'workspace.edit.modeHostRuntime', hint: 'workspace.edit.modeHostRuntimeHint', tone: 'info', icon: 'sparkle' },
  remote: { label: 'workspace.edit.modeRemote', hint: 'workspace.edit.modeRemoteHint', tone: 'outline', icon: 'external-link' },
  native: { label: 'workspace.edit.modeNative', hint: 'workspace.edit.modeNativeHint', tone: 'neutral', icon: 'folder' },
};

/** Which mode a DSH workspace id has: the plugin's Host Runtime or remote workspace, otherwise native. */
export function workspaceModeFor(catalog, workspaceId) {
  const record = Array.isArray(catalog) ? catalog.find(workspace => workspace.shellWorkspaceId === workspaceId) : undefined;
  if (!record) return 'native';
  return record.mode === 'host-runtime' ? 'host-runtime' : 'remote';
}

function useObservable(source) {
  const subscribe = React.useCallback(listener => source.subscribe(listener), [source]);
  const getSnapshot = React.useCallback(() => source.getSnapshot(), [source]);
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
function resourceListKey(resources) {
  return resources.map(resource => `${resource.kind}\0${resource.path}`).join('\0');
}
function sameResources(left, right) { return resourceListKey(left) === resourceListKey(right); }
function isWindowsStylePath(path) { return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\'); }
function abbreviateHomePath(path, home) {
  if (home === undefined || home === '') return path;
  if (isWindowsStylePath(path) || isWindowsStylePath(home)) return path;
  const root = home.replace(/\/+$/, '');
  if (root === '' || root === '/') return path;
  if (path.replace(/\/+$/, '') === root) return '~';
  if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`;
  return path;
}
function pathPartsOf(path) {
  const trimmed = path.replace(/[/\\]+$/, '');
  if (trimmed === '') return { directory: '', name: path };
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1;
  return { directory: trimmed.slice(0, cut), name: trimmed.slice(cut) };
}
function folderParts(path, home) {
  const { directory, name } = pathPartsOf(abbreviateHomePath(path, home));
  return { name, parent: ROOT.test(directory) ? directory : directory.replace(/[/\\]+$/, '') };
}
function failureOf(reason) {
  const code = reason && reason.rpcError && reason.rpcError.code;
  if (code === 'workspace/environment-resources-invalid') return { kind: 'foldersInvalid' };
  if (code === 'workspace/not-found' || code === 'workspace/environment-not-found') return { kind: 'gone' };
  return { kind: 'saveFailed' };
}
function errorText(error, anyUnavailable, t) {
  if (error.kind === 'pick') return error.message;
  if (error.kind === 'foldersInvalid' && anyUnavailable) return t('workspace.edit.error.foldersUnavailable');
  return t(`workspace.edit.error.${error.kind}`);
}

function FolderRow({ path, home, main, sole, editable, unavailable, busy, onMakeMain, onRemove, t }) {
  const { name, parent } = folderParts(path, home);
  return h('li', { className: 'rssh-workspace-edit-folderRow', 'data-project-folder': '', 'data-unavailable': unavailable ? '' : undefined },
    h('span', { className: 'rssh-workspace-edit-folderIcon', 'aria-hidden': 'true' },
      h(NativeIcon, { name: unavailable ? 'warning' : 'folder', size: 16 })),
    h('span', { className: 'rssh-workspace-edit-folder', title: path },
      h('span', { className: 'rssh-workspace-edit-folderName' }, name),
      unavailable
        ? h('span', { className: 'rssh-workspace-edit-unavailable', title: t('workspace.edit.unavailableReason') }, t('workspace.edit.unavailable'))
        : parent !== '' ? h('span', { className: 'rssh-workspace-edit-folderParent' }, parent) : null),
    main && !sole ? h('span', { className: 'rssh-workspace-edit-mainTag' }, t('workspace.edit.main')) : null,
    !main && editable ? h(ui.Button, { size: 'sm', disabled: busy || unavailable, onClick: () => onMakeMain(path) }, t('workspace.edit.makeMain')) : null,
    editable ? h(ui.Button, { size: 'sm', className: 'rssh-workspace-edit-removeFolder',
      'aria-label': t('workspace.edit.removeFolder', { name }), title: t('workspace.edit.removeFolder', { name }),
      disabled: busy || sole, onClick: () => onRemove(path), icon: h(NativeIcon, { name: 'close', size: 14 }) }) : null);
}

function WorkspaceEditForm(props) {
  const { project, mode, native, renderFactorySlot, useRemoteAccess, workspaceFor, updateTitle } = props;
  const t = useT();
  const environments = useObservable(native.hooks.environments);
  const hostInfo = useObservable(native.hooks.hostInfo);
  const unavailable = useObservable(native.hooks.unavailableDirectories);
  const flowAvailable = useObservable(native.hooks.directoryFlow);
  const mayChangeFolders = typeof useRemoteAccess === 'function' ? useRemoteAccess('workspace/updateEnvironment') : true;
  const mayCheckFolders = typeof useRemoteAccess === 'function' ? useRemoteAccess('workspace/checkResources') : true;
  const savedResources = Array.isArray(environments)
    ? environments.find(row => row.environmentId === project.defaultEnvironmentId)?.resources : undefined;
  const listedFolders = React.useMemo(() => savedResources ?? [{ kind: 'dir', path: project.path }], [savedResources, project.path]);
  const home = hostInfo && typeof hostInfo.home === 'string' ? hostInfo.home : undefined;
  const unavailablePaths = unavailable && typeof unavailable.has === 'function' ? unavailable : new Set();
  const shownTitle = workspaceBaseTitle(project.title) || t('workspace.edit.defaultName');
  const [editedName, setEditedName] = React.useState(null);
  const draft = editedName ?? shownTitle;
  const [editedFolders, setEditedFolders] = React.useState(null);
  const folders = editedFolders ?? listedFolders;
  const [flowOpen, setFlowOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState(null);
  const composing = React.useRef(false);
  const foldersLabelId = React.useId();
  const foldersEditable = mayChangeFolders && savedResources !== undefined;
  const trimmed = draft.trim();
  const titleChanged = trimmed !== project.title && trimmed !== shownTitle;
  const foldersChanged = !sameResources(folders, listedFolders);
  const blocked = saving || trimmed === '';
  const modeInfo = MODES[mode] || MODES.native;
  const close = () => { if (!saving) native.settleEditProject(); };
  const save = () => {
    if (blocked) return;
    if (!titleChanged && !foldersChanged) { native.settleEditProject(); return; }
    setSaving(true); setError(null);
    const pluginWorkspace = typeof workspaceFor === 'function' ? workspaceFor(project.workspaceId) : undefined;
    const savingProject = titleChanged && pluginWorkspace && typeof updateTitle === 'function'
      ? Promise.resolve(updateTitle(project.workspaceId, trimmed)).then(() => (
        foldersChanged ? native.saveProject(project, { resources: folders }) : undefined))
      : Promise.resolve(native.saveProject(project, {
        ...(titleChanged ? { title: workspaceModeTitle(mode, trimmed) } : {}),
        ...(foldersChanged ? { resources: folders } : {}),
      }));
    savingProject.then(() => native.settleEditProject(), reason => {
      const failure = failureOf(reason);
      setSaving(false); setError(failure);
      if (failure.kind === 'foldersInvalid' && mayCheckFolders) native.checkFolders?.(folders);
    });
  };
  const selectName = event => event.target.select();
  const changeName = event => { setEditedName(event.target.value); setError(null); };
  const startComposition = () => { composing.current = true; };
  const endComposition = () => { composing.current = false; };
  const saveOnEnter = event => {
    if (event.key !== 'Enter' || composing.current) return;
    event.preventDefault(); save();
  };
  const changeFolders = next => { setEditedFolders(next); setError(null); };
  const makeMain = path => { changeFolders([...folders.filter(other => other.path === path), ...folders.filter(other => other.path !== path)]); };
  const removeFolder = path => { changeFolders(folders.filter(other => other.path !== path)); };
  const openFlow = () => { setFlowOpen(true); };
  const addPicked = path => {
    setFlowOpen(false); setError(null);
    if (!folders.some(other => other.path === path)) setEditedFolders([...folders, { kind: 'dir', path }]);
  };
  const cancelFlow = () => { setFlowOpen(false); };
  const failFlow = message => { setFlowOpen(false); setError({ kind: 'pick', message }); };
  const flowOwner = React.useMemo(() => ({ open: flowOpen, busy: false, onPicked: addPicked, onCancel: cancelFlow, onError: failFlow }), [flowOpen, folders]);
  React.useEffect(() => { if (flowOpen && !flowAvailable) setFlowOpen(false); }, [flowOpen, flowAvailable]);
  React.useEffect(() => {
    if (!mayCheckFolders) return undefined;
    const check = () => { native.checkFolders?.(listedFolders); };
    check();
    window.addEventListener('focus', check);
    return () => { window.removeEventListener('focus', check); };
  }, [mayCheckFolders, listedFolders, native]);
  return h(React.Fragment, null,
    h(ui.Modal, {
      open: true, onClose: close, closeLabel: t('workspace.edit.close'),
      className: 'rssh-workspace-edit-dialog', title: t('workspace.edit.title'),
      footer: h(React.Fragment, null,
        h(ui.Button, { variant: 'outline', disabled: saving, onClick: close }, t('workspace.edit.cancel')),
        h(ui.Button, { variant: 'primary', disabled: blocked, onClick: save }, t('workspace.edit.save'))),
    },
      h('div', { className: 'rssh-workspace-edit-mode', role: 'group', 'aria-label': t('workspace.edit.mode') },
        h('div', { className: 'rssh-workspace-edit-modeHead' },
          h('span', { className: 'rssh-workspace-edit-modeLabel' }, t('workspace.edit.mode')),
          h(ui.Tag, { tone: modeInfo.tone, className: 'rssh-workspace-edit-modeTag' },
            h(NativeIcon, { name: modeInfo.icon, size: 12, 'aria-hidden': true }), h('span', null, t(modeInfo.label)))),
        h('p', { className: 'rssh-workspace-edit-modeHint' }, t(modeInfo.hint))),
      h('input', { className: 'rssh-workspace-edit-name', value: draft, 'aria-label': t('workspace.edit.name'),
        'data-modal-autofocus': true, disabled: saving, onFocus: selectName, onChange: changeName,
        onCompositionStart: startComposition, onCompositionEnd: endComposition, onKeyDown: saveOnEnter }),
      h('div', { className: 'rssh-workspace-edit-fieldLabel', id: foldersLabelId }, t('workspace.edit.folders')),
      h('div', { className: 'rssh-workspace-edit-folderList' },
        h('ul', { className: 'rssh-workspace-edit-folders', 'aria-labelledby': foldersLabelId },
          folders.map(({ path }, index) => h(FolderRow, {
            key: path, path, home, main: index === 0, sole: folders.length === 1,
            editable: foldersEditable, unavailable: unavailablePaths.has(path), busy: saving,
            onMakeMain: makeMain, onRemove: removeFolder, t,
          }))),
        foldersEditable && flowAvailable ? h('button', { type: 'button', className: 'rssh-workspace-edit-addFolder',
          disabled: saving || flowOpen, onClick: openFlow },
          h(NativeIcon, { name: 'plus', size: 14 }), t('workspace.edit.addFolder')) : null),
      foldersEditable ? h('p', { className: 'rssh-workspace-edit-hint' }, t('workspace.edit.foldersHint')) : null,
      error ? h('div', { className: 'rssh-workspace-edit-error', role: 'alert' },
        errorText(error, folders.some(folder => unavailablePaths.has(folder.path)), t)) : null),
    typeof renderFactorySlot === 'function'
      ? renderFactorySlot('directory.browser', flowOwner, { fallback: null })
      : null);
}

export function WorkspaceEditDialog(props) {
  const { native, modeFor, modeStore, workspaces } = props;
  useObservable(modeStore);
  const requestId = useObservable(native.hooks.editProjectRequest);
  const list = useObservable(workspaces);
  const project = requestId != null && list && Array.isArray(list.items)
    ? list.items.find(item => item.workspaceId === requestId) : undefined;
  if (!project) return null;
  const mode = typeof modeFor === 'function' ? modeFor(project.workspaceId) : 'native';
  return h(WorkspaceEditForm, { key: project.workspaceId, ...props, project, mode });
}

/** Shadow ui-workspace's Edit workspace dialog, reusing its own request store and save actions. */
export function installWorkspaceEdit(ctx, { modeFor, modeStore, workspaceFor }) {
  const slots = ctx.slots;
  if (!slots || typeof slots.inject !== 'function' || typeof slots.entries !== 'function') return;
  slots.inject('shell.overlay', () => {
    let dispose = null;
    let off = null;
    let failed = false;
    let ours = null;
    const findNative = () => slots.entries('shell.overlay').find(entry =>
      entry.options?.id === 'workspace.edit-project' && entry.component !== ours && typeof entry.inject === 'function');
    const attach = () => {
      if (failed || dispose) return;
      const entry = findNative();
      if (!entry) return;
      let native;
      try { native = entry.inject(); } catch { return; }
      if (!native || !native.hooks || !native.hooks.editProjectRequest || typeof native.saveProject !== 'function' || typeof native.settleEditProject !== 'function') return;
      const onFailure = error => {
        failed = true;
        console.warn('[dsh-remote-ssh] workspace editor:', error?.message || error);
        const current = dispose; dispose = null;
        try { current?.(); } catch {}
      };
      ours = guarded(WorkspaceEditDialog, onFailure);
      const updateTitle = async (workspaceId, title) => {
        const record = typeof workspaceFor === 'function' ? workspaceFor(workspaceId) : undefined;
        if (!record) throw new Error('Workspace not found');
        const result = await api('updateWorkspace', { id: record.id, title });
        if (!result?.ok) throw new Error(formatError(result));
      };
      try {
        dispose = slots.register({ name: 'shell.overlay', id: 'workspace.edit-project', priority: -100,
          inject: () => ({ native, modeFor, modeStore, workspaceFor, updateTitle, workspaces: ctx.workspaces.list }) }, ours);
      } catch (error) {
        failed = true; dispose = null;
        console.warn('[dsh-remote-ssh] workspace editor registration:', error?.message || error);
      }
    };
    attach();
    if (!dispose && !failed && typeof slots.subscribe === 'function') off = slots.subscribe('shell.overlay', attach);
    return () => {
      off?.(); off = null;
      const current = dispose; dispose = null;
      try { current?.(); } catch {}
    };
  });
}
