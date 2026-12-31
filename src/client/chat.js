import React from 'react';
import { ACP_AGENTS } from '../../lib/acp-agents.js';
import { h, ui, api, useT, FileGlyph, formatError ,NativeIcon} from './shared.js';
import {sessionClientKey} from './session-pool.js';
import { pickerScrollTop } from './picker.js';
import { UsageMeter, SessionStatsPill, UsagePill } from './usage.js';
import { dockState, tailState, transcriptTurns } from './session-ledger-model.js';
import { useTurnLedger } from './session-ledger.js';
import { useSessionMetrics } from './session-metrics.js';
import { ComposerControls, AttachmentButton } from './composer-controls.js';
import {acpBlockLabels,acpCommandGroups,acpCommandName,acpCommandTakesNoInput,acpNoInputCommandWithArguments} from './presentation.js';
import {CommandMenu} from './command-menu.js';
import {AcpPermissionCard,AcpElicitationCard} from './cards.js';
import {questionFlowModel} from './question-model.js';
import {withQuestionAnswers} from './question-answer.js';
import {Transcript,RunningTail} from './transcript.js';
import {useTranscriptScroll} from './transcript-scroll.js';
import {visibleTranscriptItem} from './transcript-model.js';
import {personTurnRunning} from './events.js';
import {remoteConnectionPresentation,connectionPresentation} from './stream-view-model.js';
import {ConnectionStatusBar,useConnectionGrace} from './connection-status.js';
import {ConversationStatus,PrepareRuntimeDialog,slowStartNote} from './status.js';
import {EmptyHero} from './empty-hero.js';
import {AttachmentList, ToolImagePreview} from './attachments.js';
import {OutsideFilePreview} from './outside-file-preview.js';
import {removeAttachmentById} from './attachments-model.js';
import {toolImageSource} from './output-image-model.js';
import {NativeComposerView} from './native-composer-view.js';
import {NativeQueueView} from './native-queue-view.js';
import {resolveDeliveryMode,composerEnterGesture,deliveryConflicts} from './composer-delivery-model.js';
import {composerConfiguration} from './native-composer-model.js';
import {composerSeats} from './acp-model-select.js';
import {formatFileSize,formatFileSizeOver} from './files-model.js';
import {MAX_TEXT_BYTES} from './file-intake.js';

// What an intake failure carries — which file, how much, how much was allowed — as words.
const sized=details=>details&&Object.fromEntries(Object.entries(details).map(([key,value])=>[key,key==='size'?formatFileSizeOver(value,details.limit):key==='limit'?formatFileSize(value):value]));
import {usageDetails} from './usage-model.js';
import {installQuoteBridge,makeQuote} from './quote-bridge.js';
import {showComposer} from './draft-bridge.js';
import {SessionRows,ComposerReferences} from './session-reference.js';
import {readCandidates,readHome,MAX_REFERENCES,atMention,replaceMention,referenceFailure} from './session-reference-model.js';
import {slashCommandAt,pickSlashCommand} from './command-trigger-model.js';

function useClient(backend,clients) {
  const [client,setClient]=React.useState(()=>clients.peek(backend));
  const [error,setError]=React.useState(null),[retry,setRetry]=React.useState(0);
  const identity=JSON.stringify([sessionClientKey(backend),backend.binding?.id,backend.canonicalRemotePath]);
  React.useEffect(()=>{
    let lease;
    try {lease=clients.acquire(backend);}catch(failure){setClient(null);setError(failure);return;}
    setError(null);setClient(lease.client);lease.client.ensureConnected();
    return ()=>lease.release();
  },[clients,identity,retry]);
  return {client:client===clients.peek(backend)?client:null,error,retry:()=>setRetry(value=>value+1)};
}

export function ChatPane({backend,clients,...props}) {
  const t=useT(),binding=useClient(backend,clients),client=binding.client;
  return client?h(ConnectedChatPane,{...props,key:client.viewKey,backend,client}):h(ConversationStatus,{kind:binding.error?'error':'loading',
    title:t(binding.error?'session.setup.loadFailed':'session.setup.loading'),description:binding.error?.message,onRetry:binding.error?binding.retry:undefined});
}
function ConnectedChatPane({ backend, client, openRemoteFile, preferences, busyEnter, renderFactorySlot, inputActions, askInSideChat, notify, aside }) {
  const t = useT(), sid = backend.sessionId;
  const labels=React.useMemo(()=>acpBlockLabels(t),[t]);
  const attachmentContext=React.useMemo(()=>({id:client.state.binding?.id,dshSessionId:sid,loadImage:client.imageLoader}),[client,sid,client.state.binding?.id]);
  // An image opened from a tool row, shown in a modal.
  const [toolImage,setToolImage]=React.useState(null);
  // A text file named by an absolute path outside the workspace, shown here read-only — never in the sidebar.
  const [outsideFile,setOutsideFile]=React.useState(null);
  const state=React.useSyncExternalStore(client.subscribe,client.getSnapshot,client.getSnapshot);
  const remoteStatus=remoteConnectionPresentation(state);
  // Whole-Session turns for the dock and for the running line (session-ledger.js,
  // session-ledger-model.js).
  const ledger=useTurnLedger(state,sid);
  const metrics=useSessionMetrics(state,sid);
  const dock=dockState(state,ledger);
  const tail=tailState(state,ledger);
  // Per-turn footers read the whole-Session ledger's token detail where a
  // history page splits a long turn; the transcript's other fields stay loaded.
  const turns=React.useMemo(()=>transcriptTurns(state,ledger),[state.turns,state.hasEarlier,ledger]);
  // The items with the answers drawn into them change only when the items do: the transcript is not drawn again for another reason.
  const answeredItems=React.useMemo(() => withQuestionAnswers(state.items), [state.items]);
  // A silent grace window must not stay silent forever: when it lapses with the
  // stream still down, the bar has to appear. State does not change on its own
  // at that moment, so the page is drawn once more at the deadline.
  useConnectionGrace(state);
  // A reader taken back from the pool is drawn once before it is resumed (useClient peeks it first). Its state still
  // says it has been out of date since it left the page, minutes ago, and the bar would be drawn for that one draw
  // before the resume starts its grace window (session.js). A suspended reader is not waiting for anything.
  const connection=client.suspended?null:connectionPresentation(state,{now:Date.now});
  const composer=client.composer;
  const composerState=React.useSyncExternalStore(composer.subscribe,composer.getSnapshot,composer.getSnapshot);
  const {draft,quotes,attachments,sending,readingFiles,uploads,pendingKind}=composerState;
  const references=composerState.references||[];
  const inputUnavailable=remoteStatus.offline||remoteStatus.closed||!state.connected;
  // While only a turn of the Agent's own runs, what the person sends is a prompt, as when nothing runs (events.js).
  const personRunning=personTurnRunning(state);
  const codexDefault=(state.binding?.agent||state.agent||backend?.backend?.type)==='codex'&&state.capabilities?.steering?.supported===true;
  const primaryMode=resolveDeliveryMode(busyEnter,personRunning,'enter',{codex:codexDefault});
  const draftRef=React.useRef(draft);draftRef.current=draft;
  const editorRef=React.useRef(null);
  const sectionRef=React.useRef(null);
  const [quoteSelection,setQuoteSelection]=React.useState(null);
  const setDraft=value=>{composer.setDraft(value);draftRef.current=composer.getSnapshot().draft;};
  const insertQuote=React.useCallback(text => {
    const snapshot=composer.getSnapshot();
    if(snapshot.sending)return false;
    const quote=makeQuote(text);
    if(!quote)return false;
    composer.addQuote(quote);
    requestAnimationFrame(()=>editorRef.current?.focus({preventScroll:true}));
    return true;
  }, [composer]);
  React.useLayoutEffect(() => installQuoteBridge(inputActions, insertQuote), [inputActions, insertQuote]);
  React.useEffect(() => {
    const update = () => {
      const selection=window.getSelection();
      if(!selection||selection.isCollapsed||!selection.rangeCount||!selection.toString().trim()){setQuoteSelection(null);return;}
      const range=selection.getRangeAt(0), container=sectionRef.current;
      const node=range.commonAncestorContainer.nodeType===1?range.commonAncestorContainer:range.commonAncestorContainer.parentElement;
      if(!container||!node||!container.contains(node)||node.closest('.rssh-native-composer-root,.ra-acp-cmd-panel')){setQuoteSelection(null);return;}
      const rect=range.getBoundingClientRect();
      if(!rect||(!rect.width&&!rect.height)){setQuoteSelection(null);return;}
      setQuoteSelection({text:selection.toString(),left:rect.left+rect.width/2,top:Math.max(8,rect.top-42)});
    };
    const clear=()=>setQuoteSelection(null);
    document.addEventListener('selectionchange',update);
    document.addEventListener('mouseup',update);
    document.addEventListener('keyup',update);
    window.addEventListener('scroll',clear,true);
    return ()=>{document.removeEventListener('selectionchange',update);document.removeEventListener('mouseup',update);document.removeEventListener('keyup',update);window.removeEventListener('scroll',clear,true);};
  }, []);
  const setAttachments=composer.setAttachments;
  const attachmentInput=React.useRef(null);
  const [busy, setBusy] = React.useState('');
  const [actionError, setError] = React.useState('');
  // What could not be done — an attachment the Agent cannot take, a mode that did not change, a queued message that was not sent — is said
  // briefly by the app's own notice (`notify`: a banner that holds a few seconds and goes, `ctx.contextMenus.notify`), as the app's composer
  // says a refused attachment or a failed change (DSH 0.3.0-rc.1 dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:139-148,442-450).
  // Why a control cannot be used stays written with the control. Where no notice is given — a surface without the app's service — the
  // composer's own line says it, as before.
  // The notice is reached through what was last given, so a surface that hands a new function each time it is drawn does not say one failure twice.
  const notice = React.useRef(notify); notice.current = notify;
  const say = React.useCallback(text => { if (notice.current) notice.current(text); else setError(text); }, []);
  const nativeRecordingNoticed = React.useRef('');
  const showNativeRecordingWarning = React.useCallback(result => {
    const failure = result?.nativeRecordingError;
    if (!failure) { if (result?.ok) nativeRecordingNoticed.current = ''; return; }
    const key = JSON.stringify([failure.code, failure.message]);
    if (nativeRecordingNoticed.current === key) return;
    nativeRecordingNoticed.current = key;
    say(t('acp.nativeRecordingWarning'));
  }, [say, t]);
  React.useEffect(() => {
    if (!state.binding?.nativeRecordingError) { nativeRecordingNoticed.current = ''; return; }
    showNativeRecordingWarning(state.binding);
  }, [state.binding?.nativeRecordingError, showNativeRecordingWarning]);
  const composerFailure = composerState.error;
  // The composer says a failure in the Host's words first, and the page may say the same failure at once in its own (send, below: an
  // attachment the Agent cannot take, a message refused for the conversations it refers to). The notice waits for the turn to settle, so
  // that it is said once, in the words it ends with.
  const failureNow = React.useRef(composerFailure); failureNow.current = composerFailure;
  React.useEffect(() => {
    if (!composerFailure) return;
    const timer = setTimeout(() => { if (failureNow.current === composerFailure && notice.current) notice.current(composerFailure); }, 0);
    return () => clearTimeout(timer);
  }, [composerFailure]);
  const error=actionError||(notify?'':composerFailure)||(state.binding?.status==='closed'?state.error:'');
  const [preparePlan, setPreparePlan] = React.useState(null);
  const [caretAt,setCaretAt]=React.useState(undefined);
  const [commandDismissed,setCommandDismissed]=React.useState(false);
  // What is being typed after `@` — its words, and whether they are quoted — as taken up to the caret (atMention); nothing while no `@` is being typed.
  const [mention, setMention] = React.useState(null);
  const fileQuery = mention ? mention.query : null, quoted = mention?.quoted === true;
  // Where the caret is, as the editor last told of it; after the page itself rewrote the text it is at the text's end, as a browser puts it.
  const caretRef = React.useRef(undefined);
  const [fileOptions, setFileOptions] = React.useState([]);
  // The conversations the Host answered for the `@` panel (lib/session-reference.js): their rows and the Host's home directory, or nothing
  // while the Host has not answered — and nothing either when it failed, for then it has not said that there are none.
  const [conversations, setConversations] = React.useState(null);
  // How the Host failed to list them, as it answered or threw: said in the notice line in the page's own words, by its reason — the files are still
  // offered. Nothing is said before the Host has answered, and an answer that there are none is not a failure.
  const [listingFailure, setListingFailure] = React.useState(null);
  // The conversations of the draft the Host reported it could not read, by their id (lib/session-reference.js names one when it refuses a message for
  // it): each is said so by its block, which can be taken out as any other, until the person takes it out.
  const [unreadable, setUnreadable] = React.useState([]);
  // What is said of a listing that failed, in the page's own words: by the Host's reason when it gave one, else as one that could not be read.
  const listingSentence=listingFailure?(referenceFailure(listingFailure,t).sentence||t('acp.sessionsListFailed')):'';
  const [choice, setChoice] = React.useState(0);
  const pickerPanel = React.useRef(null);
  const [pendingAnswers, setPendingAnswers] = React.useState(new Set());
  const alive = React.useRef(false);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // A new attempt to connect — a retry, a rebuild — supersedes the failure of
  // whatever was tried from the failure screen before it.
  React.useEffect(() => { if (state.connecting) setError(''); }, [state.connecting]);
  const historyIdentity=value=>JSON.stringify([sid,value.cursor.generation,value.replayRevision||0]);
  const scroll=useTranscriptScroll(historyIdentity(state),state.items,!!state.binding&&!state.loading&&!state.failure,{
    getPage:()=>{const value=client.getSnapshot();return {identity:historyIdentity(value),
      ready:!!value.binding&&!value.loading&&!value.failure,hasEarlier:value.hasEarlier,beforeSeq:value.oldestSeq};},
    load:(page,beforeApply,canApply)=>client.history(page.beforeSeq,{beforeApply,canApply}),
  });
  React.useEffect(() => {
    if (fileQuery === null) { setFileOptions([]); setConversations(null); setListingFailure(null); return; }
    const controller = new AbortController();
    const slash = fileQuery.lastIndexOf('/'), directory = slash < 0 ? '.' : fileQuery.slice(0, slash) || '.';
    const fragment = fileQuery.slice(slash + 1).toLowerCase();
    const timer = setTimeout(() => {
      const lookup = async () => {
        const result = await api('sessionFiles', { sessionId: sid, action: 'list', path: directory }, controller.signal);
        if (controller.signal.aborted) return;
        setFileOptions(result.ok ? result.entries.filter(entry => entry.name.toLowerCase().includes(fragment)).slice(0, 30).map(entry => ({ ...entry, path: `${directory === '.' ? '' : directory + '/'}${entry.name}` })) : []);
      };
      // A lookup that fails outright leaves the panel empty, as a failed one does: nothing is listed that the Host has not said.
      lookup().catch(() => { if (!controller.signal.aborted) setFileOptions([]); });
      // The conversations are asked of the Host while the panel is open, by what was typed after `@` — unless the words are quoted, the app's way
      // to name a file alone: then they are not asked for, and none is listed.
      if (quoted) { setConversations(null); setListingFailure(null); return; }
      const listing = async () => {
        const result = await api('sessionReferenceCandidates', { sessionId: sid, query: fileQuery }, controller.signal);
        if (controller.signal.aborted) return;
        // Drawn only when the answer is for this conversation and these words, as it says itself (readCandidates): one for another conversation, or for
        // words typed earlier, draws nothing — and is not a failure of the Host's either.
        const candidates = readCandidates(result, sid, fileQuery);
        setConversations(candidates && { candidates, home: readHome(result), query: fileQuery });
        // An answer that is not an accepted one is the Host's failure to list them, said in the notice line; an empty list is not.
        setListingFailure(result?.ok === true ? null : result);
      };
      listing().catch(failure => { if (!controller.signal.aborted) { setConversations(null); setListingFailure(failure || {}); } });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
    // Asked again when the quote is typed or taken back: the same words are another ask.
  }, [sid, fileQuery, quoted]);

  const commandHit = mention ? null : slashCommandAt(draft, caretAt);
  const commandQuery = commandHit ? commandHit.query : '';
  const commandGroups = acpCommandGroups(state.commands, commandQuery, backend.backend?.type);
  const commands = commandGroups.flatMap(group => group.items);
  const commandMenuOpen = !!commandHit && !commandDismissed;
  // The text as the person changed it, and where the caret is in it: the `@` panel is opened, or kept open, for an `@` whose words end at the caret.
  function input(value, caret) {
    setDraft(value); setChoice(0); setCommandDismissed(false); setCaretAt(caret);
    setMention(atMention(value, caret));
    caretRef.current = caret;
    dismissedRef.current = null;
  }
  // The caret moves without a word being typed — an arrow key, a click: the panel stays open only for the `@` whose words end where it is now.
  // An `@` closed with Escape stays closed while the caret stays right after its words — through the key\'s own release, a click where it is — as in
  // the app\'s own menu; a word typed, or the caret moved, decides anew.
  const dismissedRef = React.useRef(null);
  const caretMoved = event => {
    const caret = event.target.selectionStart, found = atMention(event.target.value, caret), dismissed = dismissedRef.current;
    caretRef.current = caret;
    setCaretAt(caret);
    setMention(found && dismissed && dismissed.query === found.query && dismissed.quoted === found.quoted && dismissed.caret === caret ? null : found);
  };
  // After a pick from a panel — by the pointer, a touch or a screen reader — the text has the focus again, as the app's own composer keeps it.
  const backToEditor = () => editorRef.current?.focus({ preventScroll: true });
  function chooseFile(file) {
    if(composer.getSnapshot().sending||composer.getSnapshot().readingFiles)return;
    if (file.type === 'directory') { input(replaceMention(draftRef.current, caretRef.current, `@${file.path}/`)); backToEditor(); return; }
    if (attachments.length >= 16) { say(t('acp.attachmentCountExceeded')); return; }
    setAttachments(previous => [...previous, { id: crypto.randomUUID(), path: file.path, name: file.name }]);
    input(replaceMention(draftRef.current, caretRef.current));
    backToEditor();
  }
  function chooseCommand(command) {
    const text = `/${acpCommandName(command)}${acpCommandTakesNoInput(command, backend.backend?.type) ? '' : ' '}`;
    const chosen = pickSlashCommand(draftRef.current, caretRef.current, text) || { value: draftRef.current, caret: draftRef.current.length };
    const editor = editorRef.current;
    input(chosen.value, chosen.caret);
    // A command that takes no input ends without a space, so the caret stays
    // on its token; keep the menu from reopening over the chosen command.
    setCommandDismissed(true);
    backToEditor();
    // The draft has been rendered by the next frame: leave the caret after the command picked in the middle, not at the text's end.
    if (editor) requestAnimationFrame(() => {
      if (editorRef.current === editor && editor.value === chosen.value) editor.setSelectionRange(chosen.caret, chosen.caret);
    });
  }
  // A conversation chosen becomes a block above the composer, kept with the draft; what was typed to find it is taken out of the draft.
  function chooseSession(candidate) {
    if(composer.getSnapshot().sending||composer.getSnapshot().readingFiles)return;
    if(composer.addReference(candidate))setError('');
    else if(!references.some(reference=>reference.sessionId===candidate.sessionId))say(t('acp.referenceLimit',{count:MAX_REFERENCES}));
    input(replaceMention(draftRef.current, caretRef.current));
    backToEditor();
  }
  async function send(gesture='enter') {
    if (!client || inputUnavailable || busy || sending || readingFiles || (!draft.trim() && !quotes.length && !attachments.length && !references.length)) return;
    // A quotation or a referenced conversation is written before the draft, so
    // the line no longer begins with the slash command the Agent would parse.
    const noInput = !quotes.length && !references.length ? acpNoInputCommandWithArguments(draft, state.commands, backend.backend?.type) : null;
    if (noInput) { say(t('acp.commandNoInput', {command: '/' + noInput})); return; }
    const mode=resolveDeliveryMode(busyEnter,personRunning,gesture,{codex:codexDefault});
    // A message that refers to conversations is not steered into a running turn. It is not sent now: the draft keeps it, and the person is told.
    if(mode==='steer'&&references.length){say(t('acp.referenceNoSteer'));return;}
    if(pendingKind&&gesture==='accelerated'&&deliveryConflicts(pendingKind,mode,personRunning)) {
      say(t('acp.deliveryLocked'));return;
    }
    setError(''); setIntakeNotice(''); scroll.latest();
    try { showNativeRecordingWarning(await client.sendDraft(pendingKind?'retry':mode)); }
    // The retained composer records the current attempt's outcome: the draft, with its conversations, is kept. Of the Host's failures about those
    // conversations each is said in its own words, where the message is written — into the composer's own error, so that the Host's words never stand
    // there; of a conversation the Host could not read, its block says so as well.
    catch (failure) {
      // An attachment the Agent cannot take — a file of the workspace attached by its path, for an Agent that did not report
      // embedded context — is refused by the Host before anything is sent (lib/acp.js, `attachment_unsupported`). It is said in
      // the page's own words, as the same refusal is when such a file is chosen, and the files that cannot go are taken off the
      // draft, so that nothing half-attached is left on it.
      if (failure?.code === 'attachment_unsupported') {
        composer.dropUnsupported(state.capabilities);
        composer.publish({ error: t('acp.attachmentUnsupported') });
        return;
      }
      if (failure?.code === 'steering_failed') { composer.publish({ error: t('acp.steerFailed') }); return; }
      const said = referenceFailure(failure, t);
      if (!said) return;
      composer.publish({ error: said.sentence });
      if (alive.current && said.sessionId) setUnreadable(ids => ids.includes(said.sessionId) ? ids : [...ids, said.sessionId]);
    }
  }
  async function action(method, payload, key = method) {
    if (!client || busy) return;
    setBusy(key); setError('');
    try { showNativeRecordingWarning(await client.action(method, payload)); }
    catch (failure) { if (alive.current) say(failure.message); }
    finally { if (alive.current) setBusy(''); }
  }
  async function answer(request, payload, method) {
    if (!client || state.resuming || !state.connected || pendingAnswers.has(request.requestId)) return;
    setPendingAnswers(previous => new Set([...previous, request.requestId]));
    try {
      showNativeRecordingWarning(await client.action(method, { requestId: request.requestId, ...payload }));
    }
    catch (failure) { if (alive.current) setError(failure.message); }
    finally { if (alive.current) setPendingAnswers(previous => new Set([...previous].filter(id => id !== request.requestId))); }
  }
  async function prepare(confirmed) {
    if (!client || busy) return;
    setBusy('prepare'); setError('');
    try {
      const result = await client.prepare(confirmed);
      if (!alive.current) return;
      if (!confirmed) setPreparePlan(result.preparation);
      else { setPreparePlan(null); await client.connect(); }
    } catch (failure) { if (alive.current) { setPreparePlan(null); setError(failure.message); } }
    finally { if (alive.current) setBusy(''); }
  }
  // An image the agent READ opens here, in a modal. It needs the row's proof
  // (seq + toolCallId + generation), and the server re-checks all of it against
  // the recorded tool call, so this is narrower than the sidebar, not wider:
  // the sidebar needs only a path inside the workspace. Taken first because a
  // workspace image is still better seen than opened in a text editor.
  //
  // Returns what happened, so the row that was clicked can say so itself:
  // 'image' | 'opened' | 'outside' | 'unavailable'. The workspace root is only
  // known for sure from the server (the client's copy arrives late), which is
  // why this stays async and the row cannot know in advance. A line the tool
  // named with the file goes to the panel with it: the file opens at that line.
  async function openFile(path, proof, line) {
    // A proof is an object. The subagent output button already passed a second
    // argument — the subagent's title, a string — before this parameter existed;
    // anything that is not the proof object falls through to the old path.
    const source=proof&&typeof proof==='object'?toolImageSource(proof,String(path)):null;
    if(source){setToolImage({source:source.src,name:String(path).split('/').pop()||t('acp.previewImage')});return 'image';}
    const result = await api('sessionBackend', { sessionId: sid });
    if (!alive.current) return 'unavailable';
    if (!result.ok) { say(formatError(result)); return 'unavailable'; }
    let relative = String(path);
    if (relative.startsWith('/')) {
      const root = result.canonicalRemotePath?.replace(/\/$/, '');
      if (!root || !relative.startsWith(root + '/')) { setOutsideFile({path: relative, line}); return 'opened'; }
      relative = relative.slice(root.length + 1);
    }
    openRemoteFile(relative, line);
    return 'opened';
  }
  // The conversation is drawn again only when what it shows has changed (transcript.js, sameTranscript) — never because the page around it was
  // drawn again, as it is for every key typed in the composer. So the way to open a file must be the same function each time the page is drawn,
  // while it still opens a file as the page does now: it is reached through a ref that always holds the page's latest one.
  const openFileLatest = React.useRef(openFile);
  openFileLatest.current = openFile;
  const openFileStable = React.useCallback((...args) => openFileLatest.current(...args), []);
  // While the composer is on screen, other parts of the plugin may put text into this conversation's draft (src/client/draft-bridge.js);
  // where it is not, nothing is. The side chat of a conversation is offered where its composer is shown, as the toolbar for
  // selected text is.
  const composerShown = !remoteStatus.closed && !(state.loading || !state.binding || state.failure);
  React.useLayoutEffect(() => composerShown ? showComposer(sid, composer) : undefined, [sid, composer, composerShown]);
  // A conversation the draft refers to may no longer be there when the draft is opened again. The Host is asked for it by its id, as the `@` panel
  // asks: an answer that is a list without it says so by the block, where it can still be taken out. Until the Host answers — or when it fails —
  // nothing is said: the page does not guess.
  const [gone, setGone] = React.useState([]);
  // Asked again only when the conversations the draft refers to are other ones, not each time the page is drawn.
  const referredIds = references.map(reference => reference.sessionId).join('\n');
  React.useEffect(() => {
    if (!composerShown || !references.length) { setGone([]); return; }
    const controller = new AbortController();
    // Each answer is awaited: what is said is what the Host answered of every conversation the draft refers to, this time.
    Promise.all(references.map(async reference => {
      const candidates = readCandidates(await api('sessionReferenceCandidates', { sessionId: sid, query: reference.sessionId }, controller.signal), sid, reference.sessionId);
      return candidates && !candidates.some(candidate => candidate.sessionId === reference.sessionId) ? reference.sessionId : null;
    })).then(ids => { if (!controller.signal.aborted) setGone(ids.filter(id => id !== null)); });
    return () => controller.abort();
  }, [sid, composerShown, referredIds]);
  // A text-like file too large to paste was attached as a file instead; said
  // once, here — for as long as it is still on the message — and forgotten
  // when the message is sent, when an attachment is removed, or with the next files.
  const [intakeNotice,setIntakeNotice]=React.useState('');
  const intakeNoticeText=asFile=>asFile.length?t(asFile.length===1?'acp.attachmentUploadedInstead':'acp.attachmentUploadedInsteadMany',{
    name:asFile[0].name,count:asFile.length,size:formatFileSizeOver(asFile.reduce((sum,item)=>sum+item.size,0),MAX_TEXT_BYTES),limit:formatFileSize(MAX_TEXT_BYTES)}):'';
  async function receiveFiles(files) {
    if(sending||readingFiles||!files.length)return;
    setError('');setIntakeNotice('');
    try {setIntakeNotice(intakeNoticeText(await composer.receiveFiles(files,state.capabilities,failure=>t(`acp.${failure.code}`,sized(failure.details)))));}
    catch { /* Session-owned intake retains the localized error and original draft. */ }
  }
  // The adapter's resolved model rides the seat's tooltip, never its label.
  const configuration = composerConfiguration(state.config, t, !!busy || sending, usageDetails(state).model, ACP_AGENTS[backend.backend?.type]?.modeScope === 'edits');
  // Built the one way every composer of the plugin builds them.
  const {controls: configs, modes: permission, advanced} = composerSeats(configuration, action);
  const waiting = state.permissions.length || state.elicitations.length;
  // An elicitation whose schema reads as the app's own question flow takes the composer's place, as an approval does;
  // a form that cannot be read as questions keeps the generic form above the composer, where it always was.
  const nativeQuestions = state.elicitations.filter(request => questionFlowModel(request) !== null);
  const formQuestions = state.elicitations.filter(request => questionFlowModel(request) === null);
  const hasVisibleContent=state.items.some(visibleTranscriptItem);
  // Whether this conversation has been known to have earlier pages than the newest (read while drawing, as the app's `historyWasPartial` is).
  const historyPartial=React.useRef(false);
  // The one state the history button is in, as ChatView.tsx:280-283 chooses it: the start once nothing earlier is left, then loading, a failure, or ready.
  const historyState=!state.hasEarlier?'start':scroll.history.loading?'loading':scroll.history.error?'error':'more';
  const agentLabel = ACP_AGENTS[backend.backend?.type]?.label || '';
  const remotePath = backend.workspace?.remotePath || backend.canonicalRemotePath || '';
  const startMeta = [agentLabel, remotePath].filter(Boolean).join(' · ');
  // What the Agent suggests next, when the turn has stopped: plain-text follow-ups the person can put into the composer.
  const plainSuggestions = !state.running ? state.suggestions.filter(value => value.text && Array.isArray(value.content) && value.content.every(block => block.type === 'text')) : [];
  // The list shows two rows at a time. Measuring the real DOM (and watching its size) tells us when more
  // follow-ups are hidden, so the tray can offer an explicit show-all control instead of silently
  // scrolling suggestions out of sight.
  const suggestionSignature = JSON.stringify(plainSuggestions.map(value => value.text));
  const suggestionListRef = React.useRef(null);
  const [suggestionsExpanded, setSuggestionsExpanded] = React.useState(false);
  const [suggestionsOverflow, setSuggestionsOverflow] = React.useState(false);
  React.useEffect(() => { setSuggestionsExpanded(false); }, [suggestionSignature]);
  React.useLayoutEffect(() => {
    const list = suggestionListRef.current;
    if (!list) { setSuggestionsOverflow(false); return undefined; }
    if (suggestionsExpanded) return undefined;
    // While collapsed the list is bounded to its two rows, so scrollHeight > clientHeight means more exist.
    const measure = () => setSuggestionsOverflow(list.scrollHeight > list.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [suggestionSignature, suggestionsExpanded]);
  // Not for a quoted one either: its words may be those of an earlier, unquoted ask, and that answer is not an answer to it.
  const conversationsAnswered = !quoted && conversations && conversations.query === fileQuery ? conversations : null;
  const sessionCandidates = conversationsAnswered?.candidates || [];
  // The highlighted row, by its flat index: the files and then the conversations of the `@` panel, or the commands of the `/` menu.
  const activeChoice = Math.min(choice, Math.max((fileQuery !== null ? fileOptions.length + sessionCandidates.length : commands.length) - 1, 0));
  React.useLayoutEffect(() => {
    const panel = pickerPanel.current;
    // Find the row by its flat index, not by child position: both menus
    // interleave section titles between rows, so children[i] is not row i.
    const selected = panel?.querySelector(`[data-index="${activeChoice}"]`);
    if (!selected) return;
    panel.scrollTop = pickerScrollTop({ scrollTop: panel.scrollTop, height: panel.clientHeight,
      itemTop: selected.offsetTop - panel.clientTop, itemHeight: selected.offsetHeight });
  }, [activeChoice, commandMenuOpen, commandQuery, fileQuery, fileOptions, sessionCandidates.length, state.commands]);

  return h('section', { ref: sectionRef, className: 'ra-acp-view', 'aria-label': t('acp.hero') },
    preparePlan ? h(PrepareRuntimeDialog, { plan: preparePlan, onConfirm: () => prepare(true), onClose: () => { if (!busy) setPreparePlan(null); }, busy: !!busy }) : null,
    // An image opened from a tool row (see ToolImagePreview in attachments.js).
    toolImage ? h(ToolImagePreview, { src: toolImage.source, name: toolImage.name, t, onClose: () => setToolImage(null) }) : null,
    outsideFile ? h(OutsideFilePreview, {sessionId: sid, path: outsideFile.path, line: outsideFile.line, t, onClose: () => setOutsideFile(null)}) : null,
    state.loading || !state.binding || state.failure ? h(ConversationStatus, {
      kind: state.loading ? 'loading' : 'error',
      code: state.failure?.code,
      // The composer is not on this screen, so a failure of what was tried
      // here — preparing the runtime — is said in its place: the newest reason
      // the Agent is not running, in the Host's words.
      description: actionError || state.error,
      needsPrepare: state.failure?.needsPrepare,
      nodeMissing: state.failure?.code === 'remote_node_missing',
      meta: startMeta,
      note: slowStartNote(backend.backend?.type, t),
      onRetry: () => client?.connect(),
      onRecreate: () => client?.connect('recreate'),
      onPrepare: () => prepare(false),
      busy: !!busy })
    : h('div', { className: 'ra-acp' },
      // An action/composer failure (mode change, attachment validation,
      // directory drop) is said by the composer, where it happened — never
      // the connection state, which has its own bar.
      h('div',{className:'rssh-transcript-frame'},
        h('div', {className:'ra-acp-messages',ref:scroll.viewportRef,tabIndex:0,role:'region','aria-label':t('acp.messageHistory'),onScroll:scroll.onScroll,onWheel:scroll.onWheel,onKeyDown:scroll.onKeyDown,onPointerDown:scroll.onPointerDown,onTouchStart:scroll.onTouchStart,onTouchMove:scroll.onTouchMove,onTouchEnd:scroll.onTouchEnd,onTouchCancel:scroll.onTouchEnd},
          h('div',{className:'rssh-transcript-column',ref:scroll.contentRef},
            // DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/ChatView.tsx:269-289: the top of the history is one button, saying in its
            // states what became of what came before — to load, loading, failed (it is pressed to try again), the start reached — with the
            // other states kept in the button but hidden, so it does not change width from one state to the next. It is drawn once the
            // conversation is known to have had earlier pages (the app's `historyWasPartial`); a conversation that never did says nothing.
            // The app has a fifth state, processing, for pages it holds back while input is pending; the plugin's pager has no such hold.
            state.hasEarlier?historyPartial.current=true:null,
            state.hasEarlier||historyPartial.current?h('div',{className:'rssh-history-older','data-chat-history':historyState},
              h('button',{type:'button',className:'rssh-history-button',disabled:!state.hasEarlier,'aria-busy':scroll.history.loading||undefined,
                // A failure's reason — the Host's own words, or the plugin's sentence where it has none — is the button's hover text.
                title:scroll.history.error?(scroll.history.error.message||t(scroll.history.error.code==='history_no_progress'?'acp.historyNoProgress':'acp.historyFailed')):undefined,
                onClick:()=>{if(state.hasEarlier)scroll.loadEarlier();}},
                [['more',t('acp.historyLoadOlder')],['loading',t('acp.historyLoadingOlder')],['error',t('acp.historyRetryOlder')],['start',t('acp.historyStart')]]
                  .map(([kind,label])=>h('span',{key:kind,'aria-hidden':kind===historyState?undefined:true,className:kind===historyState?undefined:'rssh-history-hidden'},label)))):null,
            hasVisibleContent?h(Transcript,{guardItems:true,items:answeredItems,running:state.running,turns,preferences,t,labels,openFile:openFileStable,renderFactorySlot,rootSessionId:state.binding.sessionId,attachmentContext}):null,
            // A conversation without a message yet is not told what it could do (rc.150 and before wrote 「发送消息，或从命令面板…」 here): as the app's
            // new-session page has its hero in the middle of the page, what was settled when this conversation was started stands here — its Agent, its
            // directory and its permission, and nothing that was not (src/client/empty-hero.js). A Session that has ended runs nothing: the bar says so, and
            // nothing stands in the middle.
            !hasVisibleContent&&!state.running&&!waiting&&state.connected&&!remoteStatus.closed?h(EmptyHero,{backend,state}):null,
            h(RunningTail,{state:tail,t}))),
        // The way back to the latest message is the app's own: one bare icon, a chevron on a floating disc, named for what it does
        // (DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/ChatView.tsx:317-328, .toBottom) — not an outlined button with words on hover.
        scroll.showLatest?h('button',{type:'button',className:'rssh-jump-latest','aria-label':t('flow.latest'),onClick:()=>{
          scroll.latest();scroll.viewportRef.current?.focus({preventScroll:true});
        }},h(NativeIcon,{name:'chevron-down',size:16})):null,aside),
      // A permission request or a question the Agent puts takes the composer's place, as an approval takes over the app's composer
      // (DSH 0.3.0-rc.1 dsh-client-ui-conversation/src/client/skeleton/ConversationContent.tsx:199-213): the composer is kept mounted and
      // hidden under the seat, so a draft being written is where it was once the request is settled. A generic form (not readable as the
      // app's question flow) stays above the composer, where the plugin always drew it.
      formQuestions.length ? h('div', { className: 'ra-acp-perms' },
        formQuestions.map(request => h(AcpElicitationCard, { key: request.requestId, request, t, busy: inputUnavailable || pendingAnswers.has(request.requestId), onAnswer: (request, result) => answer(request, result, 'acpElicitation') }))) : null,
      plainSuggestions.length ? h('div', {className:'ra-acp-suggestions', role:'group', 'aria-label':t('acp.suggestions')},
        h('div', {className:'rssh-suggestions-lead'},
          h('span', {className:'rssh-suggestions-label'}, h(NativeIcon, {name:'sparkle', size:14}), h('span', null, t('acp.suggestions'))),
          suggestionsOverflow || suggestionsExpanded ? h('button', {type:'button', className:'rssh-suggestions-toggle', 'aria-expanded':suggestionsExpanded,
            onClick:()=>setSuggestionsExpanded(expanded=>!expanded)},
            h('span', null, t(suggestionsExpanded ? 'acp.suggestionsShowLess' : 'acp.suggestionsShowAll')),
            h(NativeIcon, {name:suggestionsExpanded ? 'chevron-up' : 'chevron-down', size:12})) : null),
        h('div', {className:'rssh-suggestions-list', ref:suggestionListRef, 'data-expanded':suggestionsExpanded ? 'true' : undefined}, plainSuggestions.map((value,index)=>
          h(ui.Button, {key:index,variant:'ghost',size:'sm',className:'rssh-suggestion',
            title:value.text + '\n' + t('acp.suggestionFill'),
            'aria-label':value.text + ' · ' + t('acp.suggestionFill'),
            onClick:()=>{input(value.text);backToEditor();}},
            h('span', {className:'rssh-suggestion-text'}, value.text))))) : null,
      state.binding?.interruptedTurn && state.binding.id ? h('div', {className:'rssh-connection-bar','data-tone':'warning','data-kind':'interrupted',role:'status'},
        h('div',{className:'rssh-connection-body'},
          h('p',{className:'rssh-connection-title'},t('flow.interruptedTitle')),
          h('p',{className:'rssh-connection-detail'},t(state.binding.interruptedTurn.unsafe?'flow.interruptedUnsafe':'flow.interruptedDetail'))),
        h(ui.Button,{variant:'primary',size:'sm',disabled:inputUnavailable||state.connecting,
          onClick:async()=>{setError('');try{const result=await api('acpContinue',{id:state.binding.id,dshSessionId:sid});if(!result?.ok)throw result;client.connect?.();}catch(failure){setError(formatError(failure));}}},t('flow.continueInterrupted'))) : null,
      h(ConnectionStatusBar,{presentation:connection,onRetry:mode=>client.connect(mode),busy:state.connecting,
        // A successful retry unmounts the bar; hand focus back to the editor
        // rather than letting it fall to <body>.
        onReturnFocus:()=>editorRef.current?.focus({preventScroll:true}),t}),
      state.permissions.length ? h('div', { className: 'rssh-approval-seat' },
        // A refusal of an answer is said where the answer was given. The composer's own line said it until now; the composer is hidden here.
        error ? h('div', { className: 'rssh-native-composer-notice rssh-native-composer-noticeError', role: 'alert' }, error) : null,
        state.permissions.map(request => h(AcpPermissionCard, { key: request.requestId, permission: request, t, busy: inputUnavailable || pendingAnswers.has(request.requestId),
          pending: pendingAnswers.has(request.requestId),
          onAnswer: (request, optionId) => answer(request, { optionId }, 'acpPermission'), onDismiss: request => answer(request, { cancelled: true }, 'acpPermission') }))) : null,
      nativeQuestions.length ? h('div', { className: 'rssh-question-seat' },
        // A refusal of an answer is said where the answer was given; the approval seat above already says it when one is pending.
        !state.permissions.length && error ? h('div', { className: 'rssh-native-composer-notice rssh-native-composer-noticeError', role: 'alert' }, error) : null,
        nativeQuestions.map(request => h(AcpElicitationCard, { key: request.requestId, request, t, busy: inputUnavailable || pendingAnswers.has(request.requestId),
          pending: pendingAnswers.has(request.requestId), onAnswer: (request, result) => answer(request, result, 'acpElicitation') }))) : null,
      remoteStatus.closed?null:h('div',{className:'rssh-native-composer-stack',hidden:!!(state.permissions.length||nativeQuestions.length)},
      h(NativeQueueView,{items:state.queuedMessages,disabled:inputUnavailable,canSendNow:state.running===true&&state.capabilities?.steering?.supported===true,sendNowReason:state.running===true?'':'acp.queueSendNowNoTurn',
        onRemove:async targetRequestId=>{const result=await client.action('acpRemoveQueued',{targetRequestId});showNativeRecordingWarning(result);return result;},
        onEdit:async(targetRequestId,text)=>{const result=await client.action('acpUpdateQueued',{targetRequestId,text});showNativeRecordingWarning(result);return result;},
        notify,
        imageContext: attachmentContext,
        onSendNow: async targetRequestId=>{const result=await client.action('acpPromoteQueued',{targetRequestId});
          if(result?.outcome!=='injected')throw Object.assign(new Error('Queued message was not injected; it remains queued'),{code:result?.outcome==='promptRequired'?'queue_awaiting_turn':result?.outcome==='failed'?'steering_failed':'queue_not_injected'});
          showNativeRecordingWarning(result);
          return result;},t}),
      h(NativeComposerView, {
        editorRef,
        // The accessory strip exists only while it holds something: an empty one kept its top pad and the card's gap above the draft, which put the hint and the first line in the middle of the composer.
        accessory: references.length || quotes.length ? h(React.Fragment,null,
          references.length?h(ComposerReferences,{references,gone,failed:unreadable.filter(id=>references.some(reference=>reference.sessionId===id)),
            onRemove:id=>{composer.removeReference(id);setUnreadable(ids=>ids.filter(value=>value!==id));},t}):null,
          quotes.length ? h('div',{className:'rssh-native-composer-quotes'},quotes.map(quote=>
          h('div',{key:quote.id,className:'rssh-native-composer-quote'},
            h('span',{className:'rssh-native-composer-quoteMark','aria-hidden':true},'“'),
            h('span',{className:'rssh-native-composer-quoteText'},quote.text),
            h('button',{type:'button',className:'rssh-native-composer-quoteRemove',
              'aria-label':t('acp.removeQuote'),title:t('acp.removeQuote'),
              onClick:()=>composer.removeQuote(quote.id)},'×')))) : null) : null,
        // The pending-submission notice is the more urgent status; an intake
        // notice waits for it. An error stands above both.
        // While a permission request takes the composer's place, an error is said in that place instead (above the card), once.
        error: state.permissions.length || nativeQuestions.length ? '' : error,
        notice: pendingKind&&!sending?t('acp.pendingSubmissionNotice'):intakeNotice||listingSentence,
        // The notice says in a few words what happened (the submission is not confirmed); the sentence that says what Send will do about it is its hover text.
        noticeHint: pendingKind&&!sending?t('acp.pendingSubmissionHint'):undefined,
        cardProps: {onDragOver: event => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); },
        onDrop: event => {
          if ([...event.dataTransfer.items].some(item=>item.webkitGetAsEntry?.()?.isDirectory)) {
            event.preventDefault();say(t('acp.attachmentInvalidFile'));return;
          }
          if (event.dataTransfer.files.length) { event.preventDefault(); receiveFiles([...event.dataTransfer.files]); }
        }},
        overlay: commandMenuOpen || fileQuery !== null ? h('div', { ref: pickerPanel, className: 'ra-acp-cmd-panel' + (fileQuery === null ? ' rssh-cmd-menu' : ''),
          role: fileQuery === null ? 'listbox' : 'dialog', 'aria-label': t(fileQuery !== null ? 'acp.fileMentions' : 'acp.commandsPanel') },
        fileQuery === null && commands.length === 0
          ? h('div', { className: 'ra-acp-cmd-empty', role: 'status' }, t('acp.noCommands'))
        // The command menu: one row per command, sectioned where the agent
        // itself distinguishes skills (see command-menu.js).
        : fileQuery === null
          ? h(CommandMenu, { groups: commandGroups, agent: backend.backend?.type, active: activeChoice,
            onPick: chooseCommand, onHover: setChoice, t })
        // The file panel keeps its own row: a glyph plus the path. Its files come first, under the app's title for them; the conversations the
        // Host answered come after them, under 「对话」. While the Host has not answered — or when it failed — there is no row and no title for
        // conversations; only an answer that there are none gives the empty words.
        : h(React.Fragment,null,
          fileOptions.length ? h('div',{className:'rssh-cmd-section-title',role:'presentation'},t('acp.sectionFiles')) : null,
          fileOptions.map((value, index) => h('button', { key: value.path || value.name, type: 'button', 'data-index': index,
            className: 'ra-acp-cmd-row' + (index === activeChoice ? ' ra-acp-command-selected' : ''),
            'aria-current': index === activeChoice ? 'true' : undefined,
            title: value.description || value.path,
            onClick: () => chooseFile(value) },
          h('span', { className: 'ra-acp-cmd-heading' },
            h(FileGlyph, { directory: value.type === 'directory', name: value.name }),
            h('span', { className: 'ra-acp-cmd-label' }, value.path)),
          value.description ? h('small', { className: 'ra-acp-cmd-description' }, value.description) : null)),
          fileOptions.length === 0 ? h('div', { className: 'ra-acp-cmd-empty', role: 'status' }, t('acp.noFiles')) : null,
          sessionCandidates.length ? h(SessionRows,{candidates:sessionCandidates,offset:fileOptions.length,active:activeChoice,
            onPick:chooseSession,onHover:setChoice,now:Date.now(),home:conversationsAnswered.home,t}) : null,
          conversationsAnswered && !sessionCandidates.length ? h('div', { className: 'ra-acp-cmd-empty', role: 'status' }, t('acp.noSessions')) : null)) : null,
        fileInput: h('input',{ref:attachmentInput,type:'file',hidden:true,multiple:true,disabled:sending||readingFiles,
          onChange:event=>{const files=[...event.target.files];event.target.value='';receiveFiles(files);}}),
        attachments: h(AttachmentList,{attachments,uploads,sending,t,onRemove:id=>{
          if(!composer.getSnapshot().sending){setIntakeNotice('');setAttachments(old=>removeAttachmentById(old,id));}
        }}),
        editor: {value: draft, readOnly: sending, 'aria-label': t('acp.composerPlaceholder'),
          onChange: event => input(event.target.value, event.target.selectionStart), onKeyUp: caretMoved, onClick: caretMoved, onPaste: event => { if (event.clipboardData.files.length) { event.preventDefault(); receiveFiles([...event.clipboardData.files]); } },
          onKeyDown: event => {
            if (event.isComposing || event.nativeEvent.isComposing || event.keyCode===229 || event.nativeEvent.keyCode===229) return;
            const gesture=composerEnterGesture(event);
            if(event.key==='Enter'&&gesture===null)return;
            if ((commandMenuOpen || fileQuery !== null) && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
              if (event.key === 'Escape') { event.preventDefault(); setCommandDismissed(true); dismissedRef.current = mention ? { ...mention, caret: caretRef.current } : null; setMention(null); return; }
              const count = fileQuery !== null ? fileOptions.length + sessionCandidates.length : commands.length;
              if (count && !event.shiftKey) {
                event.preventDefault();
                if (event.key === 'ArrowDown') setChoice((activeChoice + 1) % count);
                else if (event.key === 'ArrowUp') setChoice((activeChoice + count - 1) % count);
                else if (fileQuery === null) chooseCommand(commands[activeChoice]);
                else if (activeChoice < fileOptions.length) chooseFile(fileOptions[activeChoice]);
                else chooseSession(sessionCandidates[activeChoice - fileOptions.length]);
                return;
              }
            }
            if (gesture!==null) { event.preventDefault(); send(gesture); }
          }},
        // Since 3.0.0-rc.151 the placeholder is the one sentence of an empty composer whatever the connection says
        // (notes/session-lifecycle-inventory.md 3.7): as in the app, which keeps its own placeholder while offline
        // and only pauses, the connection bar above names the state, and a composer that cannot be sent from is
        // disabled. Until then the placeholder read 「连接后即可发送」 while the first frame was awaited and
        // 「连接恢复后即可发送」 while the connection was down.
        placeholder: t('acp.composerPlaceholder'),
        showPlaceholder: !draft && !quotes.length && !attachments.length && !references.length,
        add: h(AttachmentButton,{disabled:sending||readingFiles,onClick:()=>attachmentInput.current?.click()}),
        modes: permission, controls: advanced ? [...configs, advanced] : configs,
        primary: h(ComposerControls, {running:state.running,personRunning,draft,quotes,attachments,references,sending,readingFiles,busy,status:state.binding.status,
          mode:primaryMode,pendingKind,disabled:inputUnavailable,
          onStop:()=>action('acpCancel'),onSend:()=>send()}),
        dock: h(React.Fragment,null,h(SessionStatsPill,{metrics}),h(UsagePill,{state:dock}),h(UsageMeter,{state})),
      }))),
    // Two things can be done with selected text: quote it in this conversation,
    // or ask about it beside the conversation (docs/SIDE_CHAT.md). One floating
    // toolbar, kept inside the window however wide it is.
    quoteSelection?h('div',{className:'rssh-quote-selection','data-quote-fallback':'',role:'toolbar','aria-label':t('acp.selectionActions'),
      style:{left:`${Math.min(Math.max(quoteSelection.left,130),Math.max(130,(typeof window!=='undefined'?window.innerWidth:260)-130))}px`,top:`${quoteSelection.top}px`},
      onPointerDown:event=>event.preventDefault()},
      h('button',{type:'button',className:'rssh-quote-selectionAction',
        onClick:()=>{if(insertQuote(quoteSelection.text)){window.getSelection()?.removeAllRanges();setQuoteSelection(null);}}},
        t('acp.quoteSelection')),
      h('span',{className:'rssh-quote-selectionDivider','aria-hidden':'true'}),
      h('button',{type:'button',className:'rssh-quote-selectionAction',
        onClick:()=>{if(askInSideChat?.(quoteSelection.text)){window.getSelection()?.removeAllRanges();setQuoteSelection(null);}}},
        t('acp.askInSideChat'))):null);
}
