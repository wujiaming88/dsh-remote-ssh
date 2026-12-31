
import {useEffect, useState} from 'react';
import {guarded} from './guard.js';
import { api, h, ui, useT, locale, NAMESPACE, NativeIcon } from './shared.js';
import { isAccepted, formatError } from './api.js';
import {watchSessionCompletion} from './session-completion.js';
import { createBackendRouter, knownRemoteBlank, displayedSession } from './router.js';
import {REMOTE_SESSION_PROJECTION_KEY} from '../../lib/protocol.js';
import { ChatPane } from './chat.js';
import {SessionClientPool} from './session-pool.js';
import {refreshRemoteSessionList,refreshRemoteSessionListForTurn} from './session-list-refresh.js';
import {SessionStatusStore} from './session-status-store.js';
import {installSessionStatus,messages as sessionStatusMessages} from './session-status.js';
import { SessionSetup, messages as setupMessages } from './session-setup.js';
import { NewRemoteSession } from './new-session.js';
import { ConversationBar, NativeModeIcon, messages as headerMessages } from './conversation-header.js';
import { SessionPanel } from './session-panel.js';
import panelCss from './session-panel.css';
import { RemoteFilesSidebar, assertFileCloseAllowed, messages as fileMessages } from './files.js';
import filesCss from './files.css';
import { messages as searchMessages, css as searchCss } from './files-search.js';
import { messages as gitMessages, css as gitCss } from './files-git.js';
import { openRemoteTerminal } from './workspace-views-model.js';
import { messages as forwardsMessages, css as forwardsCss } from './forwards.js';
import { SettingsSection, messages as settingsMessages } from './settings.js';
import {installSessionActions, messages as sessionActionMessages} from './session-actions.js';
import {installSessionCopy, messages as sessionCopyMessages} from './session-copy.js';
import {messages as usageMessages} from './usage.js';
import {messages as flowMessages} from './transcript.js';
import { PlanPreviewSidebar } from './plan-preview-sidebar.js';
import { installPlanPreviewOpener } from './plan-preview.js';
import {ConversationStatus, messages as statusMessages} from './status.js';
import {messages as connectionMessages} from './connection-status.js';
import { RemoteWorkspaceFlow, messages as workspaceMessages } from './workspaces.js';
import { installWorkspaceEdit, workspaceModeFor, messages as workspaceEditMessages } from './workspace-edit.js';
import zh from './zh.js';
import en from './en.js';
import css from './styles.css';
import uiCss from './ui.css';
import nativeControlsCss from './native-controls.css';
import nativeOverlaysCss from './native-overlays.css';
import nativeTextCss from './native-text-controls.css';
import toolCss from './tool-stream.css';
import attachmentCss from './attachments.css';
import sentAttachmentCss from './sent-attachments.css';
import nativeMessageCss from './native-message-view.css';
import turnSummaryCss from './turn-summary-view.css';
import nativeToolRowCss from './native-tool-row.css';
import nativeComposerCss from './native-composer-view.css';
import approvalCardCss from './approval-card.css';
import workspaceEditCss from './workspace-edit.css';
import questionCardCss from './question-card.css';
import emptyHeroCss from './empty-hero.css';
import queueCss from './native-queue-view.css';
import nativeAttachmentCss from './native-attachment-view.css';
import outputImageCss from './output-image.css';
import connectionCss from './connection-status.css';
import { SideChatPanel, sideChatMessages } from './side-chat.js';
import { createSideChatBridge } from './side-chat-model.js';
import { composerState } from './draft-bridge.js';
import { PATH_MENU_TARGET, MENU_ICONS, MENU_ICON_PREFIX, pathMenuActions, pathMenuPage } from './workspace-path-menu.js';
import { openSurface, openSidebar, toggleFiles as showFiles } from './sidebar-placement.js';
import sideChatCss from './side-chat.css';
import { installFurnace, messages as furnaceMessages } from './furnace.js';
import furnaceCss from './furnace.css';
import planCss from './plan.css';

// What fails while the conversation is drawn is left out, and the rest stays. A failure this plugin cannot place
// costs it the page for that conversation on purpose — the app then draws its own — so that the plugin never
// believes it shows a page that it does not, and the next conversation is registered afresh.
const ConversationEntry = guarded(RemoteConversation, (error, props) => { props.viewCrashed?.(props.sessionId); });

function RemoteConversation(props) {
  const t = useT();
  const routing = props.useRemoteBackend(value => value);
  const title = props.useSessions(value => value.byId[props.sessionId]?.displayTitle || '');
  const preferences=props.useChatPreferences(snapshot=>snapshot.value);
  const conversationPreferences=props.useConversationPreferences(snapshot=>snapshot.value);
  const conversationSelected=props.usePanelInfo(info=>info.activePanelId===null);
  const viewing=conversationSelected&&routing.phase==='remote'&&routing.sessionId===props.sessionId;
  const [panelSession, setPanelSession] = useState(null);
  const remote = routing.phase === 'remote' && routing.sessionId === props.sessionId;
  const panelOpen = remote && panelSession === props.sessionId;
  const togglePanel = () => setPanelSession(current => current === props.sessionId ? null : props.sessionId);
  useEffect(()=>viewing?props.trackSessionView(props.sessionId):undefined,[viewing,props.sessionId,props.trackSessionView]);
  // Told by the view itself which Session the app is showing through it, for as long as it is on screen.
  useEffect(() => { props.viewShown?.(props.sessionId); return () => props.viewHidden?.(props.sessionId); }, [props.sessionId]);
  if (routing.sessionId !== props.sessionId) return null;
  return h('main', { className: 'rssh-conversation' },
    // What the Session is, what it is doing, the ways into its workspace that sit in the header, and last its menu — the app's own control over the
    // app's `sessionHeader` menu, which the plugin registers the conversation's actions on (src/client/conversation-header.js, session-actions.js).
    h(ConversationBar, { key: props.sessionId, title: title || t('acp.hero'), sessionId: props.sessionId, active: viewing,
      backend: routing.phase === 'remote' ? routing.value : null, clients: props.clients, useRemoteSessionStatuses: props.useRemoteSessionStatuses, useSessions: props.useSessions,
      onTerminal: props.openTerminal, onFiles: props.toggleFiles, renderFactorySlot: props.renderFactorySlot, openMenu: props.openMenu,
      panelOpen, onTogglePanel: remote ? togglePanel : undefined,
      newSession: routing.value?.workspace?.shellWorkspaceId && routing.value.backend ? h(NewRemoteSession, { workspaceId: routing.value.workspace.shellWorkspaceId,
        createSession: props.createRemoteSession, openSession: props.openSession, beginNavigation: props.beginNavigation }) : null }),
    // What the conversation could not do is said briefly by the app's own notice, handed down from the plugin's context (apply, below).
    routing.phase === 'remote' ? h(ChatPane, { key: props.sessionId, backend: routing.value, clients:props.clients, preferences, busyEnter:conversationPreferences?.busyEnter, renderFactorySlot:props.renderFactorySlot, openRemoteFile: props.openRemoteFile, inputActions: props.inputActions, askInSideChat: props.askInSideChat, notify: props.notify,
      aside: panelOpen ? h(SessionPanel, { key: props.sessionId, sessionId: props.sessionId, backend: routing.value, clients: props.clients, onClose: () => setPanelSession(null) }) : null })
      : routing.phase === 'selection' ? h(SessionSetup, { key: props.sessionId, backend: routing.value, onSelected: props.refreshBackend })
      : h(ConversationStatus, { kind: routing.phase === 'loading' ? 'loading' : 'error',
        title: t(routing.phase === 'loading' ? 'session.setup.loading' : 'session.setup.loadFailed'),
        description: routing.error || '', meta: t('session.setup.loadingHint'), onRetry: props.refreshBackend }));
}

export function apply(ctx) {
  const { slots } = ctx;
  // The overview page — "运行看板" — and its entry in the sidebar's plugin list (src/client/furnace.js).
  installFurnace(ctx);
  const clients=new SessionClientPool({onTurnStart:sessionId=>refreshRemoteSessionListForTurn(ctx,sessionId)});
  ctx.effect(()=>()=>clients.dispose());
  // Background tabs throttle timers to one tick a minute, which outlasts the
  // subscription heartbeat. When the page is visible again, let every live
  // client check its stream now rather than wait on a timer that was held back.
  ctx.effect(()=>{
    if(typeof document==='undefined'||!document.addEventListener)return;
    const onVisible=()=>{if(document.visibilityState==='visible')clients.onVisible();};
    document.addEventListener('visibilitychange',onVisible);
    return()=>document.removeEventListener('visibilitychange',onVisible);
  });
  ctx.effect(() => ctx.locale.register(NAMESPACE, {
    zh: { ...zh, ...settingsMessages.zh, ...workspaceMessages.zh, ...workspaceEditMessages.zh, ...setupMessages.zh, ...headerMessages.zh, ...sessionActionMessages.zh, ...sessionCopyMessages.zh, ...sessionStatusMessages.zh, ...usageMessages.zh, ...flowMessages.zh, ...statusMessages.zh, ...connectionMessages.zh, ...fileMessages.zh, ...searchMessages.zh, ...gitMessages.zh, ...forwardsMessages.zh, ...sideChatMessages.zh, ...furnaceMessages.zh },
    en: { ...en, ...settingsMessages.en, ...workspaceMessages.en, ...workspaceEditMessages.en, ...setupMessages.en, ...headerMessages.en, ...sessionActionMessages.en, ...sessionCopyMessages.en, ...sessionStatusMessages.en, ...usageMessages.en, ...flowMessages.en, ...statusMessages.en, ...connectionMessages.en, ...fileMessages.en, ...searchMessages.en, ...gitMessages.en, ...forwardsMessages.en, ...sideChatMessages.en, ...furnaceMessages.en },
  }));
  locale.t = ctx.locale.bind(NAMESPACE);
  locale.subscribe = listener => ctx.locale.subscribe(listener);
  locale.getSnapshot = () => ctx.locale.getSnapshot();
  installSessionActions(ctx,{onClosed:(sessionId,snapshot)=>clients.markClosed(sessionId,snapshot)});
  // A pre-upgrade bundle may already have disposed copied native Agents. One
  // public cold-list pull restores their persisted rows without resuming models.
  void refreshRemoteSessionList(ctx);
  installSessionCopy(ctx);
  const sessionStatuses=new SessionStatusStore();
  installSessionStatus(ctx,sessionStatuses);
  ctx.effect(()=>{sessionStatuses.start();return ()=>sessionStatuses.dispose();});
  ctx.effect(() => {
    const style = document.createElement('style'); style.textContent = nativeControlsCss + "\n" + nativeOverlaysCss + "\n" + nativeTextCss + "\n" + uiCss + "\n" + toolCss + "\n" + css + "\n" + panelCss + "\n" + nativeMessageCss + "\n" + turnSummaryCss + "\n" + nativeToolRowCss + "\n" + nativeComposerCss + "\n" + approvalCardCss + "\n" + workspaceEditCss + "\n" + questionCardCss + "\n" + emptyHeroCss + "\n" + queueCss + "\n" + nativeAttachmentCss + "\n" + filesCss + "\n" + searchCss + "\n" + gitCss + "\n" + forwardsCss + "\n" + attachmentCss + "\n" + sentAttachmentCss + "\n" + outputImageCss + "\n" + sideChatCss + "\n" + furnaceCss + "\n" + planCss + "\n" + connectionCss; document.head.appendChild(style);
    return () => style.remove();
  });

  let router, refreshRoute = () => {}, catalog = [], catalogVersion = 0, active = true;
  let catalogController;
  // The Edit workspace dialog asks which mode the workspace being edited has. Its mode lives in the
  // plugin catalog, which loads after apply; this source makes the dialog follow a late catalog answer.
  const workspaceModes = {
    version: 0, listeners: new Set(),
    subscribe: listener => { workspaceModes.listeners.add(listener); return () => { workspaceModes.listeners.delete(listener); }; },
    getSnapshot: () => workspaceModes.version,
    notify: () => { workspaceModes.version++; for (const listener of [...workspaceModes.listeners]) listener(); },
  };
  const workspaceFor = workspaceId => catalog.find(workspace => workspace.shellWorkspaceId === workspaceId);
  installWorkspaceEdit(ctx, { modeFor: workspaceId => workspaceModeFor(catalog, workspaceId), modeStore: workspaceModes, workspaceFor });
  slots.inject('conversation.header.leading', () => slots.register({ name: 'conversation.header.leading' }, guarded(NativeModeIcon)));
  const trackSessionView=sessionId=>watchSessionCompletion(sessionStatuses,sessionId,{canView:()=>
    ctx.uiSession.adapter.current.getSnapshot().key===sessionId&&ctx.layout.panelInfo.getSnapshot().activePanelId===null
    &&router?.getSnapshot().sessionId===sessionId&&router?.getSnapshot().phase==='remote'});
  async function loadCatalog() {
    const version=++catalogVersion;
    catalogController?.abort(); catalogController=new AbortController();
    const result=await api('listWorkspaces',{},catalogController.signal);
    if(!active||version!==catalogVersion||!result.ok||!Array.isArray(result.workspaces))return;
    catalog=result.workspaces;workspaceModes.notify();refreshRoute(true);
  }
  const changed = result => {
    if(Array.isArray(result?.workspaces)){catalogVersion++;catalog=result.workspaces;workspaceModes.notify();refreshRoute(true);}
    else if(result?.workspace){catalogVersion++;catalog=[...catalog.filter(value=>value.id!==result.workspace.id),result.workspace];workspaceModes.notify();refreshRoute(true);}
    else void loadCatalog();
  };
  ctx.effect(()=>()=>{active=false;catalogVersion++;catalogController?.abort();});
  void loadCatalog();
  slots.inject('settings.section', () => slots.register({ name: 'settings.section', id: 'remote-ssh', order: 40,
    label: () => locale.t('rssh.settings.title'), locale: NAMESPACE,
    inject: () => ({ onBackendChanged: changed }) }, guarded(SettingsSection)));
  // These seats adopt a workspace. Leave workspace.dialogs.directoryFlow (Add folder) to the
  // composed directory picker: creating an SSH workspace there would mutate the registry even on Cancel.
  for (const name of ['conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow']) {
    slots.inject(name, () => slots.register({ name, priority: -100, locale: NAMESPACE,
      inject: () => ({ onBackendChanged: changed, openWorkspace: id => ctx.uiWorkspace.openWorkspace(id) }) }, guarded(RemoteWorkspaceFlow)));
  }
  ctx.effect(() => ctx.sidebarRightTabs.register({ id: '@wujiaming88/dsh-remote-ssh/files', kind: 'remote-files',
    title: () => locale.t('agents.filesTitle'), keepMounted: true }));
  // The terminal of a Session's host is opened in DSH's own terminal panel, when DSH has one here; otherwise the entry is not offered.
  // Each way it can go wrong has its own words, and the reason DSH gave is passed on with them.
  const TERMINAL_FAILURES = { terminal_unavailable: 'files.terminalUnavailable', terminal_backend_failed: 'files.terminalBackendFailed', terminal_not_registered: 'files.terminalNotRegistered', launcher_not_offered: 'files.terminalNotOffered', terminal_service_failed: 'files.terminalServiceFailed',
    terminal_tab_failed: 'files.terminalTabFailed', terminal_not_started: 'files.terminalNotStarted' };
  const openTerminal = ctx.get('webTerminals') ? async (sessionId, report) => {
    const status = await api('remoteTerminal', {});
    // Three different things can be unavailable, and each is named: this plugin's own backend, the shell it registered with DSH, or DSH's terminal service.
    const result = !isAccepted(status) ? { ok: false, code: 'terminal_backend_failed', error: formatError(status) }
      : !status.installed ? { ok: false, code: 'terminal_not_registered' }
      : await openRemoteTerminal({ webTerminals: ctx.get('webTerminals'), sidebarRight: ctx.sidebarRight, sessionId, launcher: status.launcher });
    if (!result.ok) {
      console.warn('[dsh-remote-ssh] remote terminal:', result.code, result.error ?? '');
      report(locale.t(TERMINAL_FAILURES[result.code] || 'files.terminalFailed') + (result.error ? '（' + result.error + '）' : ''));
    }
  } : undefined;
  // The files page asks the app itself for what it needs (its tab's navigation and actions). What it cannot ask the app for is
  // handed to it: the plugin's own notice of each conversation's turns, by which the page knows when a turn has ended.
  slots.inject('sidebar.right.pane.tab', () => slots.register({ name: 'sidebar.right.pane.tab',
    key: '@wujiaming88/dsh-remote-ssh/files', locale: NAMESPACE, inject: () => ({ hooks: { remoteSessionStatuses: sessionStatuses } }) }, guarded(RemoteFilesSidebar)));
  ctx.effect(() => ctx.sidebarRight.registerCloseHandler('remote-files', assertFileCloseAllowed));
  // A side chat ends when its tab is closed, and at no other time that it leaves the screen: the app asks here first.
  ctx.effect(() => ctx.sidebarRight.registerCloseHandler('remote-side-chat', (sessionId) => { api('sideChatEnd', { dshSessionId: sessionId }).catch(() => {}); }));
  // The side chat of the conversation on screen (docs/SIDE_CHAT.md). It is not kept mounted:
  // while its tab is closed, no Agent of its own is running anywhere.
  ctx.effect(() => ctx.sidebarRightTabs.register({ id: '@wujiaming88/dsh-remote-ssh/side-chat', kind: 'remote-side-chat',
    title: () => locale.t('side.title') }));
  const sideChatBridge = createSideChatBridge();
  // The side chat and the files of a conversation are shown beside each other when the sidebar has room for two
  // columns, and one at a time otherwise (src/client/sidebar-placement.js).
  const sidebar = () => openSidebar(globalThis.document);
  const sideChatElement = () => globalThis.document?.querySelector('.rssh-side-chat') || null;
  const filesElement = () => globalThis.document?.querySelector('.rssh-session-files') || null;
  // A file of the workspace is opened in the files of its conversation — beside its side chat when there is room — at the line named
  // with it, when one is: the app keeps what a tab is asked to show as it is given, so a line that is no line of a file is not passed on.
  const openFiles = (path, line) => openSurface(ctx.sidebarRight, 'remote-files', { sidebar: sidebar(), beside: sideChatElement(),
    ...(path ? { params: { path, ...(Number.isSafeInteger(line) && line > 0 ? { line } : {}) } } : {}) });
  // A Markdown plan's optional path is a remote absolute path; open its file in the workspace files when it lies inside this Session's workspace.
  const openPlanFile = async (sessionId, path) => {
    const result = await api('sessionBackend', { sessionId });
    if (!result?.ok) return false;
    let relative = String(path || '');
    const root = result.canonicalRemotePath?.replace(/\/$/, '');
    if (relative.startsWith('/')) {
      if (!root || !relative.startsWith(root + '/')) return false;
      relative = relative.slice(root.length + 1);
    }
    openFiles(relative);
    return true;
  };
  ctx.effect(() => ctx.sidebarRightTabs.register({ id: '@wujiaming88/dsh-remote-ssh/plan', kind: 'remote-plan',
    title: () => locale.t('plan.title'), keepMounted: true }));
  slots.inject('sidebar.right.pane.tab', () => slots.register({ name: 'sidebar.right.pane.tab', key: '@wujiaming88/dsh-remote-ssh/plan', locale: NAMESPACE,
    inject: () => ({ openPlanFile }) }, guarded(PlanPreviewSidebar)));
  ctx.effect(() => installPlanPreviewOpener(key => {
    ctx.sidebarRight.openContent('remote-plan', { previewKey: key }, { key });
    if (!ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
  }));
  // Text is offered to the side chat of a conversation, and that side chat is opened beside what is named.
  const askBeside = (dshSessionId, text, beside) => {
    if (!sideChatBridge.offer(dshSessionId, text)) return false;
    openSurface(ctx.sidebarRight, 'remote-side-chat', { sidebar: sidebar(), beside });
    return true;
  };
  // Text selected in a remote conversation is asked about beside that conversation.
  const askInSideChat = text => askBeside(ctx.uiSession.adapter.current.getSnapshot().key || '', text, filesElement());
  // The menu of a path in the workspace of a conversation — a file or a folder of the tree, a file the search found, a file Git
  // reported as changed — is the app's own context menu. The plugin registers a kind of target of its own with the app's service —
  // not the app's `file` or `directory` kinds, whose items read the local disk — with a glyph of its own for each item, and each
  // time a menu opens the service asks here for its items (src/client/workspace-path-menu.js).
  // Each is drawn through the guard, as everything handed to the app is: a glyph that fails to draw is left out, and the item keeps its name.
  for (const name of Object.keys(MENU_ICONS)) slots.inject('contextMenu.icon', () => slots.register({ name: 'contextMenu.icon', key: MENU_ICON_PREFIX + name }, guarded(() => h(NativeIcon, { name: MENU_ICONS[name] }))));
  ctx.effect(() => ctx.contextMenus.register({ id: 'remote-files.path', target: PATH_MENU_TARGET, order: 100,
    // The words are the interface's, and are asked for again when its language changes.
    observe: () => [ctx.locale],
    // The app hands a contribution the target's value, not the { kind, value } wrapper (menus are resolved by kind; MenuRegistry
    // calls contribution.resolve(target.value, signal)). The path-menu module speaks of the whole target, so put it back here.
    resolve: value => {
      const target = { kind: PATH_MENU_TARGET, value };
      return pathMenuActions(target, {
        t: locale.t,
        page: pathMenuPage(target),
        // The side chat of a conversation is offered where the conversation is showing its chat, as it is for text selected in it
        // (src/client/draft-bridge.js); the question is asked beside the files it was asked from.
        ask: composerState(value.sessionId) === 'absent' ? undefined : text => askBeside(value.sessionId, text, filesElement()),
        notify: (text, success) => ctx.contextMenus.notify(text, success),
      });
    } }), 'remote files: the menu of a path');
  slots.inject('sidebar.right.pane.tab', () => slots.register({ name: 'sidebar.right.pane.tab',
    key: '@wujiaming88/dsh-remote-ssh/side-chat', locale: NAMESPACE,
    // The page's record of a conversation's status is a store: as for the files above and the conversation's page, it is named under
    // `hooks`, and the app binds a hook from it (useRemoteSessionStatuses). Passed at the top level it reached the panel as the store
    // itself — not a function — and the panel, thrown in its first line, was left blank (3.0.0-rc.136 to 3.0.0-rc.164).
    inject: () => ({ bridge: sideChatBridge, openRemoteFile: openFiles,
      hooks: { chatPreferences: ctx.configForms.get('ui-chat'), remoteSessionStatuses: sessionStatuses } }) }, guarded(SideChatPanel)));

  slots.inject('main.conversation', () => {
    let live = true;
    let disposeMain = null;
    // The app's shared notice (a Toast from the context menu's overlay: `ctx.contextMenus.notify`), one function for as long as the plugin is applied.
    const notify = (text, success, action) => ctx.contextMenus.notify(text, success, action);
    // The app's context menu, opened for a target at a point of the viewport — for the header's menu control where the app's own button is not had.
    const openMenu = (target, point) => ctx.contextMenus.open(target, point);
    // The Sessions the app is showing through this plugin's view right now.
    const shown = new Set();
    const show = active => {
        if (active && !disposeMain) disposeMain = slots.register({ name: 'main.conversation', priority: -100, locale: NAMESPACE,
          inject: () => ({ clients, trackSessionView, viewCrashed: () => { const dispose = disposeMain; disposeMain = null; try { dispose?.(); } catch {} }, viewShown: id => { shown.add(String(id)); }, viewHidden: id => { shown.delete(String(id)); refreshRoute(false); }, hooks: { remoteBackend: router, remoteSessionStatuses: sessionStatuses, chatPreferences:ctx.configForms.get('ui-chat'), conversationPreferences:ctx.configForms.get('ui-conversation') }, openTerminal, refreshBackend: () => router.refresh(),
            beginNavigation: () => ctx.layout.beginNavigation(),
            createRemoteSession: options => ctx.sessions.create(options),
            openSession: id => ctx.uiWorkspace.openSession(id),
            toggleFiles: () => showFiles(ctx.sidebarRight, { files: filesElement(), sidebar: sidebar(), beside: sideChatElement() }),
            openRemoteFile: openFiles,
            askInSideChat, notify, openMenu }) }, ConversationEntry);
        else if (!active && disposeMain) { const dispose = disposeMain; disposeMain = null; dispose(); }
    };
    router = createBackendRouter({
      load: sessionId => api('sessionBackend', { sessionId }),
      show });
    let identity = '', workspaceIdentity = '', projectionSource = null, disposeProjection = () => {};
    const current = ctx.uiSession.adapter.current;
    const refresh = force => {
      if (!live || !active) return;
      const id = displayedSession(current.getSnapshot().key, shown);
      const row = ctx.sessions.list.getSnapshot().byId[id];
      // Public SessionFace projection source: the same Host-computed value used
      // by the standard useProjection hook, not a DOM or private-journal guess.
      const source = id ? ctx.sessions.binding(id)?.session.projections.faceOf(REMOTE_SESSION_PROJECTION_KEY) : null;
      if(source!==projectionSource){disposeProjection();projectionSource=source;disposeProjection=source?source.subscribe(()=>refresh(true)):()=>{};}
      const evidence={recorded:source?.getSnapshot()?.remote===true,blankWorkspace:knownRemoteBlank(row,id,ctx.workspaces.list.getSnapshot().items,catalog)};
      const next = `${id}\n${row?.cwd || ''}\n${row?.blank}\n${evidence.recorded}\n${evidence.blankWorkspace}`;
      if (force || next !== identity) { identity = next; router.select(id, true, evidence); }
    };
    refreshRoute=refresh;
    const workspaceChanged=()=>{
      if (!live || !active) return;
      const next=ctx.workspaces.list.getSnapshot().items.map(value=>`${value.workspaceId}:${value.path}`).join('\n');
      if(next!==workspaceIdentity){workspaceIdentity=next;void loadCatalog();}
      refresh(true);
    };
    const disposers = [current.subscribe(() => refresh(false)), ctx.sessions.list.subscribe(() => refresh(false)), ctx.workspaces.list.subscribe(workspaceChanged)];
    refresh(true);
    return () => { live=false;for (const dispose of disposers) dispose();disposeProjection();refreshRoute=()=>{};router.dispose();router=null; };
  });
}
export const inject = ['slots', 'locale', 'theme', 'uiSession', 'sessions', 'workspaces', 'layout', 'sidebarRight', 'sidebarRightTabs', 'contextMenus', 'uiWorkspace', 'configForms'];
