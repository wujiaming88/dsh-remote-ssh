/**
 * The side chat panel of a remote conversation (docs/SIDE_CHAT.md). It shows the
 * side chat of the conversation that is on screen, and starts one with the first
 * message sent from it. The transcript, the permission cards and the composer
 * are the main conversation's own components.
 */
import React from 'react';
import { h, api, useT, formatError, NativeIcon } from './shared.js';
import { SessionClient } from './session.js';
import { ComposerSession } from './composer-session.js';
import { makeQuote } from './quote-bridge.js';
import { composerEnterGesture } from './composer-delivery-model.js';
import { acpBlockLabels } from './presentation.js';
import { Transcript, RunningTail } from './transcript.js';
import { OutsideFilePreview } from './outside-file-preview.js';
import { visibleTranscriptItem } from './transcript-model.js';
import { AcpPermissionCard, AcpElicitationCard } from './cards.js';
import { NativeComposerView } from './native-composer-view.js';
import { ComposerControls } from './composer-controls.js';
import { ACP_AGENTS } from '../../lib/acp-agents.js';
import { composerConfiguration } from './native-composer-model.js';
import { composerSeats } from './acp-model-select.js';
import { usageDetails } from './usage-model.js';
import { ConversationStatus } from './status.js';
import { ConnectionStatusBar, useConnectionGrace } from './connection-status.js';
import { connectionPresentation } from './stream-view-model.js';
import { followsTail, sideChatFailureText, createStartChoice, startConfiguration, sideChatStarters } from './side-chat-model.js';
import { tailState, transcriptTurns } from './session-ledger-model.js';
import { useTurnLedger } from './session-ledger.js';
import { guarded } from './guard.js';

const NO_ITEMS = [], NO_PREFERENCES = {};
/** What is read of a side chat that has not been started: nothing, and nothing changes. */
const NO_CLIENT = { subscribe: () => () => {}, getSnapshot: () => null };
/** What the Host says of a side chat that is no more. */
const ENDED = new Set(['session_closed', 'acp_not_found']);

/** What is said where a part of the conversation could not be drawn: said there, with a way to try again. */
function RenderFailure({ message, onRetry, t }) {
  return h('div', { className: 'rssh-side-chat-renderFailure', role: 'alert' },
    h('p', null, message),
    h('button', { type: 'button', className: 'rssh-side-chat-renderRetry', onClick: onRetry }, t('status.retry')));
}

// One entry that cannot be drawn must not take the whole panel with it: the
// conversation is caught here, apart from the composer, so that a person can
// still read what came before, write, and try again. An error boundary has to
// be a class; there is no other way to catch a failure of drawing.
class TranscriptBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(previous) { if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false }); }
  render() {
    return this.state.failed ? h(RenderFailure, { message: this.props.t('side.renderFailed'), onRetry: () => this.setState({ failed: false }), t: this.props.t })
      : this.props.children;
  }
}

export const sideChatMessages = {
  zh: {
    'side.title': '侧边聊天',
    'side.startLead': '在旁边提问，不会打断主对话',
    'side.suggestTitle': '点一下即可提问',
    'side.rules': 'Agent 能看到主对话中已完成的内容，但只把它们当作参考：不会继续主对话的任务，也不会修改文件，除非你在这里明确要求。',
    'side.suggest.progress': '主对话目前做到哪一步了？',
    'side.suggest.why': '刚才那一步为什么要这样做？',
    'side.suggest.risks': '有没有遗漏的风险或更好的做法？',
    'side.suggest.meaning': '这段话是什么意思？',
    'side.suggest.problem': '这段话有什么问题？',
    'side.suggest.relate': '它和主对话的进展有什么关系？',
    'side.placeholder': '问一个关于主对话的问题',
    'side.history': '侧边聊天记录',
    'side.loading': '正在查找侧边聊天…',
    'side.starting': '正在启动侧边聊天…',
    'side.renderFailed': '有一部分内容没能显示。你的对话记录都还在，可以重试。',
    'side.startingHint': '它分叉自主对话，把主对话到目前为止的内容带过来。',
    'side.failed.unstarted': '主对话还没有开始。先在主对话里发一条消息。',
    'side.failed.unsupported': '这个 Agent 的适配器不支持侧边聊天。',
    'side.failed.unconfirmed': '主对话的权限模式还没有确定，稍后再试。',
    'side.failed.archived': '主对话已归档，无法使用侧边聊天。',
    'side.failed.ended': '这个侧边聊天已经结束。主对话结束时，它的侧边聊天也随之结束。',
    'side.failed.notRemote': '这个会话没有远程对话，无法使用侧边聊天。',
    'side.failed.other': '侧边聊天无法打开。',
    // The Agent reports that the conversation to fork is still answering; it does not say so for every Agent, and the sentence is keyed on that report alone.
    'side.failed.busy': 'Hermes 正在回答，这一轮结束后才能打开侧边对话。',
  },
  en: {
    'side.title': 'Side chat',
    'side.startLead': 'Ask here. The main conversation goes on.',
    'side.suggestTitle': 'Ask this question',
    'side.rules': "The Agent can see what was completed in the main conversation, and treats it as reference only: it will not continue that work or modify files unless you ask for that here.",
    'side.suggest.progress': 'Where is the main conversation now?',
    'side.suggest.why': 'Why was that step taken?',
    'side.suggest.risks': 'What risks or better options were missed?',
    'side.suggest.meaning': 'What does this passage mean?',
    'side.suggest.problem': 'What is wrong with this passage?',
    'side.suggest.relate': 'How does it relate to the work at hand?',
    'side.placeholder': 'Ask about the main conversation',
    'side.history': 'Side chat history',
    'side.loading': 'Looking for a side chat…',
    'side.starting': 'Starting the side chat…',
    'side.renderFailed': 'Part of this conversation could not be shown. Nothing of it was lost; you can try again.',
    'side.startingHint': 'It forks the main conversation, bringing along what has been said in it so far.',
    'side.failed.unstarted': 'The main conversation has not started. Send a message there first.',
    'side.failed.unsupported': "This Agent's adapter does not support side chats.",
    'side.failed.unconfirmed': "The main conversation's permission mode is not settled yet. Try again shortly.",
    'side.failed.archived': 'The main conversation is archived, so it has no side chat.',
    'side.failed.ended': 'This side chat has ended. A side chat ends with its main conversation.',
    'side.failed.notRemote': 'This Session has no remote conversation, so it has no side chat.',
    'side.failed.other': 'The side chat could not be opened.',
    'side.failed.busy': 'Hermes is answering; the side conversation can be opened once this turn has ended.',
  },
};

/** A session client of the side chat `snapshot` (the Host's answer of `sideChatOpen`), outside the session pool. */
function sideChatClient(dshSessionId, snapshot, composer) {
  return new SessionClient({ sessionId: dshSessionId, binding: snapshot, backend: { type: snapshot.agent }, side: true }, { composer });
}

// The panel behind a boundary of its own. A part that throws while it is drawn is left out by the app without a word, and a
// panel left out is a blank tab; here the failure is said in the panel, with its reason, and the panel can be drawn again.
const SideChatBoundary = guarded(SideChatSidebar, (error, props) => { props.onSideChatFailure?.(error); });
export function SideChatPanel(props) {
  const t = useT();
  const [failure, setFailure] = React.useState(null);
  // A boundary that has failed stays failed for as long as it is mounted: a retry draws a new one.
  const [attempt, retry] = React.useState(0);
  if (failure) return h('div', { className: 'rssh-side-chat-status', role: 'alert' },
    h(ConversationStatus, { kind: 'error', title: t('side.renderFailed'), description: t('side.failed.other'), onRetry: () => { setFailure(null); retry(value => value + 1); } }),
    // The reason in the words of the error: what was asked of the page, and what it did not have.
    h('p', { className: 'rssh-side-chat-failure-reason' }, String(failure.message || failure)));
  return h(SideChatBoundary, { key: attempt, ...props, onSideChatFailure: setFailure });
}

export function SideChatSidebar(props) {
  const t = useT();
  const dshSessionId = String(props.sessionId || '');
  // A side chat is a fork of this conversation and runs its Agent. Which one that is, is read from the page's own record
  // of the conversation's status — the Host's answer of a lookup passes on what the Agent reported, not its name.
  const agent = props.useRemoteSessionStatuses ? props.useRemoteSessionStatuses(snapshot => snapshot.byId[dshSessionId]?.agent) : undefined;
  const preferences = props.useChatPreferences ? props.useChatPreferences(snapshot => snapshot.value) || NO_PREFERENCES : NO_PREFERENCES;
  const [entry, setEntry] = React.useState({ phase: 'loading' });
  const [attempt, retry] = React.useState(0);
  React.useEffect(() => {
    if (!dshSessionId) return;
    let current = true;
    setEntry({ phase: 'loading' });
    // Asked for, never started: looking for a side chat runs nothing on any host.
    api('sideChatLookup', { dshSessionId }).then(result => {
      if (!current) return;
      setEntry(!result?.ok ? { phase: 'failed', code: result.code, error: formatError(result) }
        : result.sideChat?.id ? { phase: 'open', id: String(result.sideChat.id), inherited: result.inherited || null } : { phase: 'none', inherited: result.inherited || null });
    }, error => { if (current) setEntry({ phase: 'failed', error: error.message }); });
    return () => { current = false; };
  }, [dshSessionId, attempt]);
  // Nothing is on screen until there is a conversation to be beside.
  if (!dshSessionId) return null;
  if (entry.phase === 'loading') return h('div', { className: 'rssh-side-chat-status' }, h(ConversationStatus, { kind: 'loading', title: t('side.loading') }));
  if (entry.phase === 'failed') return h('div', { className: 'rssh-side-chat-status' }, h(ConversationStatus, { kind: 'error', code: entry.code,
    description: sideChatFailureText(entry.code, t, entry.error), onRetry: () => retry(value => value + 1) }));
  return h(SideChatConversation, { key: dshSessionId, dshSessionId, id: entry.phase === 'open' ? entry.id : null,
    bridge: props.bridge, preferences, openRemoteFile: props.openRemoteFile, renderFactorySlot: props.renderFactorySlot, restart: () => retry(value => value + 1), inherited: entry.inherited, agent });
}

function SideChatConversation({ dshSessionId, id, bridge, preferences, openRemoteFile, renderFactorySlot, restart, inherited, agent }) {
  // The side chat this panel is showing now, for the Host to release when the panel leaves the screen.
  const sideId = React.useRef(id); sideId.current = id;
  const t = useT(), labels = React.useMemo(() => acpBlockLabels(t), [t]);
  const composer = React.useMemo(() => new ComposerSession('side:' + dshSessionId), [dshSessionId]);
  const [client, setClient] = React.useState(() => (id ? sideChatClient(dshSessionId, { id }, composer) : null));
  const clientRef = React.useRef(client); clientRef.current = client;
  const alive = React.useRef(false);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [opening, setOpening] = React.useState(false);
  const [action, setAction] = React.useState('');
  const [failure, setFailure] = React.useState(null);
  const [pendingAnswers, setPendingAnswers] = React.useState(new Set());
  const [outsideFile, setOutsideFile] = React.useState(null);
  // Read on every render, whether or not a client exists yet: a hook is never called conditionally.
  const state = React.useSyncExternalStore(client ? client.subscribe : NO_CLIENT.subscribe, client ? client.getSnapshot : NO_CLIENT.getSnapshot, client ? client.getSnapshot : NO_CLIENT.getSnapshot);
  const draft = React.useSyncExternalStore(composer.subscribe, composer.getSnapshot, composer.getSnapshot);
  // The Host's record of the side chat's turns, for its running line and complete token detail (session-ledger.js).
  const ledger = useTurnLedger(state, dshSessionId);
  const turns = React.useMemo(() => transcriptTurns(state, ledger), [state?.turns, state?.hasEarlier, ledger]);
  // A silent grace window is ended by a clock, not by a change of state: the bar appears when the window lapses.
  useConnectionGrace(state);
  const viewportRef = React.useRef(null), editorRef = React.useRef(null), atEnd = React.useRef(true);
  const items = state?.items || NO_ITEMS;

  React.useEffect(() => { if (client) void client.ensureConnected(); }, [client]);
  // Rule 5: a side chat lasts until its tab is closed — that is told to the plugin's entry, which ends it — or until
  // its main conversation ends. Leaving the screen — another tab, a folded sidebar, another Session — only releases
  // its Agent, at once when it is idle and when its answer is done otherwise. What was said stays, and the side chat
  // is taken up again when its panel comes back.
  React.useEffect(() => () => {
    clientRef.current?.dispose();
    api('sideChatRelease', { dshSessionId, id: sideId.current }).catch(() => {});
  }, [dshSessionId]);
  // Text offered by the selection toolbar of the main conversation.
  React.useEffect(() => {
    if (!bridge) return;
    const take = () => { for (const text of bridge.take(dshSessionId)) { const quote = makeQuote(text); if (quote) composer.addQuote(quote); } };
    take();
    return bridge.subscribe(take);
  }, [bridge, dshSessionId, composer]);
  // The newest content stays in view for as long as the reader has not scrolled away from the end.
  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (viewport && atEnd.current) viewport.scrollTop = viewport.scrollHeight;
  }, [items, state?.running]);

  // Before the side chat has an Agent of its own, what is chosen in its composer is kept here and applied the moment
  // it starts, ahead of the first message: the first answer already runs with it.
  const [start] = React.useState(createStartChoice);
  const choice = React.useSyncExternalStore(start.subscribe, start.get, start.get);
  async function act(method, payload) {
    const current = clientRef.current;
    if (!current) { if (method === 'acpSetMode' || method === 'acpSetConfig') start.choose(method, payload); return; }
    if (action) return;
    setAction(method);
    try { await current.action(method, payload); }
    catch (error) { if (alive.current) setFailure({ message: error.message }); }
    finally { if (alive.current) setAction(''); }
  }
  // A permission request and a question are answered on their own routes, as the main conversation answers them (chat.js): the Host's
  // acpPermission looks the request up among the permission requests and refuses anything else (permission_not_found), so a question's
  // answer sent that way — as it was until 3.0.0-rc.151 — was refused and the question stayed open.
  async function answer(request, payload, method = 'acpPermission') {
    const current = clientRef.current;
    if (!current || pendingAnswers.has(request.requestId)) return;
    setPendingAnswers(previous => new Set([...previous, request.requestId]));
    try { await current.action(method, { requestId: request.requestId, ...payload }); }
    catch (error) { if (alive.current) setFailure({ message: error.message }); }
    finally { if (alive.current) setPendingAnswers(previous => new Set([...previous].filter(key => key !== request.requestId))); }
  }
  // A question offered in place of an empty conversation is asked as it is written.
  function ask(text) {
    if (opening || action) return;
    composer.setDraft(text);
    editorRef.current?.focus({ preventScroll: true });
    void send();
  }
  async function send() {
    const snapshot = composer.getSnapshot();
    if (opening || action || snapshot.sending || (!snapshot.draft.trim() && !snapshot.quotes.length)) return;
    setFailure(null); setOpening(true);
    try {
      let current = clientRef.current;
      if (!current) {
        // The first message is what starts the side chat: before it there is nothing to run.
        const opened = await api('sideChatOpen', { dshSessionId });
        if (!alive.current) { api('sideChatRelease', { dshSessionId, id: opened.session.id }).catch(() => {}); return; }
        if (!opened?.ok) throw Object.assign(new Error(sideChatFailureText(opened?.code, t, formatError(opened), opened)), { code: opened?.code });
        current = sideChatClient(dshSessionId, opened.session, composer);
        sideId.current = opened.session.id; clientRef.current = current; setClient(current);
      }
      await current.connect();
      if (!current.ready || current.state.failure) throw Object.assign(new Error(current.state.error || t('side.failed.other')), { code: current.state.failure?.code });
      // What was chosen before there was an Agent to apply it to goes first.
      await start.apply((method, payload) => current.action(method, payload)); start.clear();
      // One message at a time: while an answer is being written, the control offered is the one that stops it.
      if (!current.state.running) { atEnd.current = true; await current.sendDraft('queue'); }
    } catch (error) { if (alive.current) setFailure({ message: error.message }); }
    finally { if (alive.current) setOpening(false); }
  }
  // A file a tool row names opens in the files page of the main conversation's workspace, and only inside it — at the line
  // the tool named with it, when it named one.
  async function openFile(path, proof, line) {
    const result = await api('sessionBackend', { sessionId: dshSessionId });
    if (!result?.ok || !openRemoteFile) return 'unavailable';
    let relative = String(path);
    const root = result.canonicalRemotePath?.replace(/\/$/, '');
    if (relative.startsWith('/')) {
      if (!root || !relative.startsWith(root + '/')) { setOutsideFile({ path: relative, line }); return 'opened'; }
      relative = relative.slice(root.length + 1);
    }
    openRemoteFile(relative, line);
    return 'opened';
  }

  const running = !!state?.running;
  const quotes = draft.quotes || [];
  const hasVisibleContent = items.some(visibleTranscriptItem);
  // Whether the invitation is what the panel shows: nothing said yet, and nothing being started or failing.
  const starting = !hasVisibleContent && !running && !(state && (state.loading || !state.binding || state.failure));
  const connecting = state?.loading || opening;
  // What the side chat runs with, as its Agent reports it. A fork begins with the
  // permission mode and the model of the main conversation, and a change made
  // here is made to the side chat alone. An Agent that reports no permission
  // modes has no seat for one.
  // Until the side chat's own Agent has reported anything, the seats show what the first message will be sent with:
  // what the side chat starts with — its main conversation's reported modes and models — with a choice made here in place of that.
  const reported = state?.config && (state.config.modes || state.config.models || state.config.reasoning || state.config.configOptions?.length) ? state.config : null;
  const configuration = composerConfiguration(reported || startConfiguration(inherited, choice) || {}, t, !!action || draft.sending, state ? usageDetails(state).model : null, ACP_AGENTS[state?.binding?.agent || agent]?.modeScope === 'edits');
  const { controls, modes, advanced } = composerSeats(configuration, act);
  return h('section', { className: 'rssh-side-chat', 'aria-label': t('side.title') },
    outsideFile ? h(OutsideFilePreview, {sessionId: dshSessionId, path: outsideFile.path, line: outsideFile.line, t, onClose: () => setOutsideFile(null)}) : null,
    // The panel has no heading of its own: its tab names it.
    h('div', { className: 'rssh-side-chat-transcript', ref: viewportRef, tabIndex: 0, role: 'region', 'aria-label': t('side.history'),
        onScroll: event => { atEnd.current = followsTail(event.currentTarget); } },
      h('div', { className: starting ? 'rssh-transcript-column rssh-side-chat-column--start' : 'rssh-transcript-column' },
        state && (state.loading || !state.binding || state.failure)
          ? h(ConversationStatus, { kind: state.loading ? 'loading' : 'error', title: state.loading ? t('side.starting') : undefined, meta: state.loading ? t('side.startingHint') : undefined,
              code: state.failure?.code, description: state.error || state.failure?.error, busy: !!action || opening,
              // One that ended elsewhere — with its main conversation — is not brought back: the panel starts over, empty.
              onRetry: ENDED.has(state.failure?.code) && restart ? restart : () => client?.connect() })
          : h(TranscriptBoundary, { t, resetKey: id },
              hasVisibleContent && state ? h(Transcript, { items, running, turns, preferences, t, labels, openFile, renderFactorySlot,
                rootSessionId: state.binding.sessionId, attachmentContext: { id: state.binding.id, dshSessionId, loadImage: client.imageLoader } }) : null,
              // Before the first message: an invitation where the conversation will be, in one sentence, with questions to start from.
              !hasVisibleContent && !running ? h('div', { className: 'rssh-side-chat-start' },
                h('p', { className: 'rssh-side-chat-startLead' }, t('side.startLead')),
                h('p', { className: 'rssh-side-chat-startNote' }, t('side.rules')),
                h('div', { className: 'rssh-side-chat-suggest' }, sideChatStarters(t, quotes.length > 0).map(question =>
                  h('button', { key: question.key, type: 'button', className: 'rssh-side-chat-suggestion', disabled: opening || draft.sending,
                    title: t('side.suggestTitle'), onClick: () => ask(question.text) }, question.text)))) : null,
              state ? h(RunningTail, { state: tailState(state, ledger), t }) : null))),
    state?.permissions?.length || state?.elicitations?.length ? h('div', { className: 'ra-acp-perms' },
      state.permissions.map(request => h(AcpPermissionCard, { key: request.requestId, permission: request, t, busy: !!action || pendingAnswers.has(request.requestId),
        pending: pendingAnswers.has(request.requestId),
        onAnswer: (request, optionId) => answer(request, { optionId }), onDismiss: request => answer(request, { cancelled: true }) })),
      state.elicitations.map(request => h(AcpElicitationCard, { key: request.requestId, request, t, busy: !!action || pendingAnswers.has(request.requestId),
        pending: pendingAnswers.has(request.requestId), onAnswer: (request, result) => answer(request, result, 'acpElicitation') }))) : null,
    state ? h(ConnectionStatusBar, { presentation: connectionPresentation(state, { now: Date.now }), onRetry: mode => client.connect(mode), busy: state.connecting,
      onReturnFocus: () => editorRef.current?.focus({ preventScroll: true }), t }) : null,
    h('div', { className: 'rssh-side-chat-composer' },
      h(NativeComposerView, {
        editorRef,
        accessory: quotes.length ? h('div', { className: 'rssh-native-composer-quotes' }, quotes.map(quote =>
          h('div', { key: quote.id, className: 'rssh-native-composer-quote' },
            h('span', { className: 'rssh-native-composer-quoteMark', 'aria-hidden': true }, '“'),
            h('span', { className: 'rssh-native-composer-quoteText' }, quote.text),
            h('button', { type: 'button', className: 'rssh-native-composer-quoteRemove', 'aria-label': t('acp.removeQuote'), title: t('acp.removeQuote'),
              onClick: () => composer.removeQuote(quote.id) }, '×')))) : null,
        // What could not be done is said where it was asked for, and stays until the next attempt.
        error: failure?.message || draft.error || '',
        editor: { value: draft.draft, readOnly: draft.sending || opening, 'aria-label': t('side.placeholder'),
          onChange: event => composer.setDraft(event.target.value),
          onKeyDown: event => {
            if (event.isComposing || event.nativeEvent.isComposing || event.keyCode === 229 || event.nativeEvent.keyCode === 229) return;
            if (composerEnterGesture(event) !== null) { event.preventDefault(); send(); }
          } },
        placeholder: t('side.placeholder'), showPlaceholder: !draft.draft && !quotes.length,
        modes, controls: advanced ? [...controls, advanced] : controls,
        primary: h(ComposerControls, { running, draft: draft.draft, quotes, attachments: draft.attachments || [], sending: draft.sending,
          readingFiles: false, busy: action || opening, status: state?.binding?.status, mode: 'queue', pendingKind: draft.pendingKind,
          disabled: connecting || !!action, onStop: () => act('acpCancel'), onSend: send }) })));
}
