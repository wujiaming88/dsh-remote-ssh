import { api, stream, responseError, uploadFileAttachment } from './api.js';
import { initialState, applySnapshot, reduceEvent, replay, reconcileRunningTurns, personTurnRunning } from './events.js';
import {ComposerSession} from './composer-session.js';
import {createSentImageLoader} from './sent-image-loader.js';
import {remoteRecoveryRequired,remoteSleeping} from './stream-view-model.js';

let clientSequence=0;
// History paging window, mirroring the native DSH history page. A page ends on
// a turn boundary once it holds HISTORY_MIN_TURNS whole turns; HISTORY_PAGE_LIMIT
// is only the hard ceiling for pathologically large turns.
export const HISTORY_MIN_TURNS=3;
export const HISTORY_PAGE_LIMIT=2000;
const ACCESS_DENIED=new Set(['unauthenticated','request_forbidden','remote_access_denied','http_401','http_403']);
const TERMINAL_ATTACH=new Set(['acp_not_found','acp_not_running','binding_mismatch','session_archived','session_not_found']);
// A host reboot clears /tmp. The Host's helper reports that missing socket as a
// lost owner with this marker; unlike other lost-owner cases it is safe to try
// one automatic rebuild, because the old process is gone and no prompt is resent.
const ownerSocketGone=error=>error?.code==='remote_broker_lost'&&(error.result?.socketGone===true||error.result?.error?.socketGone===true||error.socketGone===true);
// Diagnostics are bounded protocol identifiers, never remote error text or payloads.
const subscriptionFailureCode=error=>ACCESS_DENIED.has(error.code)||TERMINAL_ATTACH.has(error.code)||
  ['network_error','cancelled'].includes(error.code)||/^http_[1-5]\d{2}$/.test(error.code||'')?error.code:'stream_error';
// A wake asked of a sleeping owner (`waking`, stream-view-model.js) is settled by the Host's next word about the owner:
// a snapshot that no longer says `sleeping` is the owner awake. One that still says it leaves the wake in flight — the
// sleeping facade reports itself once more while it is being replaced — until the wake's own answer, event or failure ends it.
const settled=state=>remoteSleeping(state)?state:{...state,waking:false};

// One clock per sleeping-owner resume. These are store/request milestones, not browser paint times.
function wakeTrace() {
  try {
    const wakeTraceId=crypto.randomUUID(),start=performance.now();
    return {wakeTraceId,mark(phase){
      try { console.info('[remote-wake]',{side:'client',wakeTraceId,phase,elapsedMs:Math.round(performance.now()-start)}); } catch {}
    }};
  } catch { return null; } // Diagnostics must not be required to open the Session.
}

// Browser subscription lifetime is independent from the remote agent lifetime.
export class SessionClient {
  constructor(backend, dependencies = {}) {
    this.backend = backend;
    this.viewKey = ++clientSequence;
    this.api = dependencies.api || api;
    this.stream = dependencies.stream || stream;
    this.uploadAttachment = dependencies.uploadAttachment || uploadFileAttachment;
    // The router's Host snapshot is authoritative for an existing binding. Restore
    // its control state immediately; only history and the browser subscription
    // are cold. A selected Agent without an ACP binding still shows real startup.
    this.state = typeof backend.binding?.id === 'string' && backend.binding.id
      ? applySnapshot(initialState(), backend.binding) : initialState();
    this.listeners = new Set();
    this.acknowledgements = new Set();
    this.events = new Map();
    this.controllers = new Set();
    this.disposed = false;
    this.retryTimer = null;
    this.attaching = false;
    this.retryCount = 0;
    this.connecting = null;
    this.ready = false;
    this.epoch = 0;
    this.attempt = 0;
    this.replayRevision = 0;
    // Control snapshots can change SSH/runtime state without advancing the journal.
    this.snapshotRevision = 0;
    this.attachController = null;
    this.onAuthorized = dependencies.onAuthorized || (()=>{});
    this.onBinding = dependencies.onBinding || (()=>{});
    this.onTurnStart = dependencies.onTurnStart || (()=>{});
    this.retryBlocked = false;
    this.suspended = false;
    this.composer = dependencies.composer || new ComposerSession(backend.sessionId,dependencies.storage);
    this.imageLoader = dependencies.imageLoader || createSentImageLoader();
    this.onAccessDenied = dependencies.onAccessDenied || (error=>this.invalidate(error));
    // Window timers reject a SessionClient receiver; only bind native defaults.
    this.later = dependencies.setTimeout || globalThis.setTimeout.bind(globalThis);
    this.cancelTimer = dependencies.clearTimeout || globalThis.clearTimeout.bind(globalThis);
    this.heartbeatMs = dependencies.heartbeatMs || 45000;
    this.openTimeoutMs = dependencies.openTimeoutMs || 120000;
    this.probeMs = dependencies.probeMs || Math.min(30000,Math.max(1000,Math.floor(this.heartbeatMs*2/3)));
    this.heartbeatTimer = null;
    this.probeTimer = null;
    this.probeController = null;
  }
  getSnapshot = () => this.state;
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  onAcknowledged(listener) { this.acknowledgements.add(listener); return () => this.acknowledgements.delete(listener); }
  acknowledge(requestId) {
    this.composer.acknowledge(requestId);
    for(const listener of this.acknowledgements)listener(requestId);
  }
  reconcileSubmission(event) {
    if ((event.type === 'request_ack' || event.type === 'user_message') && event.requestId) this.acknowledge(event.requestId);
    // A turn that began is past coming back as not sent, whatever a later event says of it.
    if(event.type==='turn_start'&&event.requestId&&event.inherited!==true)this.composer.began(event.requestId);
    if(event.type==='stop'&&event.requestId){
      if(['end_turn','completed'].includes(event.stopReason))this.acknowledge(event.requestId);
      else if(event.stopReason==='error'){
        this.composer.fail(event.requestId,this.state.error);
        // The Host's journal says this turn failed before it began (lib/acp.js: `submitted: false`): the Agent never got the message. The journal keeps
        // it as not submitted and the turn is shown as interrupted; what was sent comes back to the composer as a new draft, with the conversations
        // it referred to.
        if(event.submitted===false&&event.inherited!==true)this.composer.takeBack(event.requestId);
      }
      else if(event.stopReason==='cancelled')this.composer.fail(event.requestId,'');
    }
  }
  markClosed(snapshot) {
    if(this.disposed||!snapshot||snapshot.id!==this.state.binding?.id)return;
    this.ready=false;this.retryBlocked=true;this.snapshotRevision++;
    this.cancelTimer(this.retryTimer);this.cancelTimer(this.heartbeatTimer);this.cancelTimer(this.probeTimer);this.probeController?.abort();this.attachController?.abort();
    this.publish({...applySnapshot(this.state,{...snapshot,status:'closed',busy:false,pendingPermissions:[],pendingElicitations:[]}),resuming:false,connected:false,waking:false,transportError:'',subscriptionDiagnostic:null,failure:null,error:snapshot.lastError||''});
  }
  invalidate(error) {
    this.epoch++;this.retryBlocked=true;this.ready=false;
    this.cancelTimer(this.retryTimer);this.cancelTimer(this.heartbeatTimer);this.cancelTimer(this.probeTimer);
    for(const controller of this.controllers)controller.abort();
    this.events.clear();this.composer.clear();
    this.publish({...initialState(),everConnected:false,transportError:'',loading:false,error:error.message,failure:error.result||{code:error.code}});
  }
  publish(patch) {
    if (this.disposed) return;
    // Stamp the moment the subscription last went down, so the presentation can
    // tell a brief re-attach (silence it) from a stall (show it). One place,
    // not six: every `connected:false` passes through here. The moment the
    // first connection began is stamped the same way, for the silence a live
    // link gives a page that has never been connected.
    if(patch.connected===false&&this.state.connected!==false)patch={...patch,disconnectedAt:Date.now()};
    if(patch.connecting===true&&this.state.connecting!==true)patch={...patch,connectingAt:Date.now()};
    if(patch.connected===true)patch={...patch,disconnectedAt:null,connectingAt:null};
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  receive = event => {
    if (this.disposed||this.retryBlocked||event?.type==='heartbeat') return;
    if(event?.type==='snapshot'){
      const snapshot=event.state,cursor=snapshot?.cursor;
      // A control snapshot may not skip history, roll it back, or change binding.
      if(!snapshot||snapshot.id!==this.state.binding?.id||!cursor||cursor.seq!==this.state.cursor.seq||cursor.generation!==this.state.cursor.generation)return;
      if(snapshot.status==='closed')this.markClosed(snapshot);
      else {this.snapshotRevision++;this.publish(settled(applySnapshot(this.state,snapshot)));}
      return;
    }
    const reset=event.type==='replay'&&event.reset||event.generation&&this.state.cursor.generation&&event.generation!==this.state.cursor.generation;
    if(reset){this.events.clear();this.replayRevision++;}
    if (Number.isSafeInteger(event.seq)) this.events.set(event.seq, event);
    // Transport state is not journal state: replay/reset cannot disconnect a live stream. A journal event is the owner's
    // own: an owner that writes is awake, so the wait for a wake ends with its first event.
    const reduced=reduceEvent(this.state, event);
    this.state = {...reduced,connected:this.state.connected,everConnected:this.state.everConnected,
      waking:Number.isSafeInteger(event.seq)?false:reduced.waking,
      transportError:this.state.transportError,subscriptionDiagnostic:this.state.subscriptionDiagnostic,replayRevision:this.replayRevision};
    this.reconcileSubmission(event);
    if(event.type==='turn_start'&&event.inherited!==true&&(!event.rootSessionId||event.rootSessionId===event.sessionId)){
      // Remote ACP prompts bypass the native sender's local blank-to-engaged
      // transition. A list-refresh side effect must never break transcript projection.
      try{this.onTurnStart();}catch{}
    }
    for (const listener of this.listeners) listener();
  };
  controller() {
    const controller = new AbortController();
    if (this.disposed || this.suspended) controller.abort();
    this.controllers.add(controller);
    return controller;
  }
  async request(method, payload = {}, canApply) {
    const epoch=this.epoch;
    const controller = this.controller();
    try {
      const result = await this.api(method, payload, controller.signal);
      if (this.disposed||this.suspended||controller.signal.aborted||epoch!==this.epoch||(!result.ok&&canApply?.()===false)) throw Object.assign(new Error('Conversation detached'), { code: 'cancelled' });
      if (!result.ok) {
        const error=responseError(result);
        if(ACCESS_DENIED.has(error.code))this.onAccessDenied(error);
        throw error;
      }
      return result;
    } finally { this.controllers.delete(controller); }
  }
  ensureConnected() {return this.retryBlocked?Promise.resolve():this.connect();}
  // `mode` is 'retry' (the default: acquire the existing owner) or 'recreate'
  // (the reader explicitly gave up on the lost owner). Recreate is meaningful
  // after a persistence failure, and when the Host answered that the original
  // owner is gone without a record of how it ended: a retry of that is refused
  // again. Otherwise it degrades to an ordinary resume.
  connect(mode) {
    if(this.disposed)return Promise.resolve();
    this.suspended=false;
    if (this.connecting) return this.connecting;
    const recreate=mode==='recreate'&&!!(this.state.binding?.remoteExecution?.persistenceError||this.state.failure?.code==='remote_broker_lost');
    if(this.ready&&!this.state.failure&&this.state.binding?.status!=='error'&&!['error','disconnected','detached'].includes(this.state.binding?.transportState)){this.attach();return Promise.resolve();}
    this.retryBlocked=false;
    return this.startOpening(recreate);
  }
  startOpening(recreate, resumeSession = false) {
    const opening = this.startConnection({recreate, resumeSession}).finally(() => { if(this.connecting===opening)this.connecting=null; });
    return this.connecting=opening;
  }
  async startConnection({recreate=false, resumeSession=false}={}) {
    const epoch=this.epoch;this.ready=false;
    // Each attempt has a number. A page of history is asked for on behalf of one,
    // and is applied by that one only: a later attempt — a retry, a recreate —
    // has its own, and the journal it reads may be another.
    const attempt=++this.attempt;
    const current=()=>!this.disposed&&!this.suspended&&epoch===this.epoch&&attempt===this.attempt;
    this.cancelTimer(this.retryTimer);this.attachController?.abort();
    // Keep a previously loaded transcript visible while the durable owner is
    // re-attached; only a genuinely cold Session needs the full-page loader.
    // Owner acquisition is not synonymous with remote recovery: healthy cold
    // mounts and Host facade reattachment use the message-stream indicator.
    const id = this.state.binding?.id || this.backend.binding?.id;
    const binding = this.state.binding || this.backend.binding;
    // Opening a sleeping Session wakes it: the resume takes seconds, and that wait is said to be a wake (stream-view-model.js).
    const waking=!!id && remoteSleeping({binding});
    const wakeResume=waking&&!recreate;
    const trace=wakeResume ? wakeTrace() : null;
    const snapshotRevision=this.snapshotRevision;
    this.publish({ loading: !id, resuming: !!id && remoteRecoveryRequired(binding), connecting:true, connected:false, waking, error: '', failure: null });
    trace?.mark('waiting_published');
    // The journal is the record of what happened, and it is local. The owner's
    // snapshot is of what is happening now, and it may be a world away. Reading
    // the one does not wait for the other: the page of history is asked for
    // with the resume, from the binding the router's Host snapshot already
    // restored. That page speaks for the conversation only — what the owner is
    // doing is the resume's to say — so it does not matter which lands first.
    // A recreate is the exception: it is about to discard a journal it cannot
    // vouch for, and its history is read after.
    const page = id && !recreate ? this.history(undefined, {control:false, canApply: () => attempt === this.attempt, trace}) : null;
    if (page) page.catch(error => trace?.mark(error?.code==='cancelled'||error?.name==='AbortError'?'history_cancelled':'history_failed')); // reported where it is awaited
    let resumeAnswered=false;
    try {
      trace?.mark('resume_request');
      const result = !id ? await this.request('acpStart', { dshSessionId: this.backend.sessionId })
        : recreate ? await this.request('acpRecreate', { id, dshSessionId: this.backend.sessionId, confirm: true, ...(resumeSession ? {resumeSession: true} : {}) })
        : await this.request('acpResume', { id, dshSessionId: this.backend.sessionId, ...(trace && {wakeTraceId:trace.wakeTraceId}) });
      trace?.mark('resume_response');
      if(!current())return;
      if (!result.session?.id || (wakeResume && result.session.id!==id)) throw new Error('Invalid ACP session response');
      resumeAnswered=true;
      // A standby can repeat its sleeping snapshot before the wake reply. It must not veto the awake
      // owner. Conversely, never revive a closed owner or roll a newer awake observation back to standby.
      const observed=this.state.binding;
      if(wakeResume && snapshotRevision!==this.snapshotRevision && (observed?.status==='closed' ||
        (!remoteSleeping(this.state) && remoteSleeping({binding:result.session}) && result.session.status!=='closed'))){
        this.publish({waking:false});
      } else {
        this.onBinding(result.session);
        this.snapshotRevision++;
        const next={...applySnapshot(this.state,result.session),waking:false};
        if(wakeResume)this.publish(next); // Wake feedback is independent of the journal.
        else this.state=next;
      }
      trace?.mark('resume_published');
      // The page asked for above, if there is one; otherwise the first page,
      // read now that the owner has answered.
      if (page) await page; else await this.history();
      if(!current()||this.retryBlocked)return;
      this.onAuthorized();
      if(this.state.binding?.status==='closed'){this.markClosed(this.state.binding);return;}
      this.ready=true;this.publish({resuming:false});this.attach();
    } catch (error) {
      trace?.mark(error?.code==='cancelled'||error?.name==='AbortError'?'cancelled':resumeAnswered?'open_failed':'resume_failed');
      if (current() && !recreate && ownerSocketGone(error)) return this.startOpening(true, true);
      if (current()) this.publish({ loading: false, resuming:false, waking:false, error: error.message, failure: error.result || { code: error.code } });
    } finally {
      if(current())this.publish({connecting:false});
    }
  }
  async history(beforeSeq,{beforeApply,canApply,control=true,trace}={}) {
    const epoch=this.epoch,revision=this.replayRevision,snapshotRevision=this.snapshotRevision;
    const id = this.state.binding?.id;
    if (!id) return;
    const startingCursor = this.state.cursor;
    // Page on turn boundaries like native DSH (minMessages + minTurns): a page
    // holds at least HISTORY_MIN_TURNS whole turns and never splits one. The
    // event ceiling is only a safety cap; previously a flat 250-event page
    // covered ~2 turns and cut the last one in half.
    trace?.mark('history_request');
    const result = await this.request('acpEvents', { id, limit: HISTORY_PAGE_LIMIT, turnWindow: { minTurns: HISTORY_MIN_TURNS },
      ...(beforeSeq == null ? { tail: true } : { beforeSeq }) },canApply);
    trace?.mark('history_response');
    if(this.disposed||this.suspended||epoch!==this.epoch||revision!==this.replayRevision||canApply?.()===false)return;
    // A page is read for one Session. One that is not a page, or that speaks for
    // another Session, is not merged into this one — it is said so instead.
    if(!Array.isArray(result.events)||(result.session&&result.session.id!==id))throw new Error('Invalid ACP history response');
    const current = this.state;
    const advanced = current.cursor.generation !== startingCursor.generation || current.cursor.seq > startingCursor.seq;
    if (advanced && result.cursor?.generation !== current.cursor.generation) return;
    const snapshotChanged=snapshotRevision!==this.snapshotRevision;
    const sameGeneration=result.cursor?.generation===current.cursor.generation;
    // A late page from another journal cannot revive an observed terminal close.
    if(snapshotChanged&&current.binding?.status==='closed'&&!sameGeneration)return;
    const reset=result.reset||result.cursor?.generation&&current.cursor.generation&&result.cursor.generation!==current.cursor.generation;
    if(reset){this.events.clear();this.replayRevision++;}
    for (const event of result.events) this.events.set(event.seq, event);
    // A page can name a parent tool call that lives before its oldest event. The Host
    // sends that call's original events as replay context so the projection can link
    // them; they do not advance the page cursor or prove that any earlier page was read.
    for (const event of Array.isArray(result.contextEvents) ? result.contextEvents : []) {
      if (!event || !Number.isSafeInteger(event.seq) || this.events.has(event.seq)) continue;
      this.events.set(event.seq, event);
    }
    // `control: false` is the page asked for alongside a resume. It speaks for
    // the conversation only: what the owner is doing is the resume's to say,
    // and a page read before the owner answered must not write its older word
    // over it, whichever of the two lands first.
    const next = replay([...this.events.values()], control ? result.session : null, current);
    // An open turn is the owner's to declare finished or lost. Once the owner
    // has answered since this page was asked for, its word stands; until then
    // the journal's — the turn is open — is all that is known.
    if (!control && snapshotRevision !== this.snapshotRevision) next.turns = reconcileRunningTurns(next.turns, current.binding?.busy);
    // An empty journal has no event from which to learn its generation. Only a
    // zero-head history cursor can establish it without skipping unseen events.
    if(!next.cursor.generation&&next.cursor.seq===0&&result.cursor?.seq===0&&
      typeof result.cursor.generation==='string'&&result.cursor.generation)
      next.cursor={generation:result.cursor.generation,seq:0};
    // Journal updates and same-generation control snapshots supersede a history
    // request's snapshot. Never carry old-journal runtime state across a reset.
    // What the owner is doing — its queue included — and, for the page asked
    // for alongside a resume, which may land while that resume is still on its
    // way, how far the connection has got. A page of history speaks for neither.
    const speaksFor = ['binding', 'running', 'permissions', 'elicitations', 'config', 'capabilities', 'commands', 'error', 'title'];
    if (advanced||!control||snapshotChanged&&sameGeneration) for (const key of [...speaksFor, ...(!control ? ['connecting', 'resuming', 'failure', 'queuedMessages', 'queueCursor'] : [])]) next[key] = current[key];
    if(!reset)beforeApply?.();
    this.publish({ ...next, replayRevision:this.replayRevision, connected:current.connected, everConnected:current.everConnected,
      transportError:current.transportError,subscriptionDiagnostic:current.subscriptionDiagnostic,oldestSeq: result.oldestSeq, hasEarlier: !!result.hasEarlier });
    trace?.mark('history_published');
    for (const event of result.events) this.reconcileSubmission(event);
  }
  attach() {
    if (this.disposed || this.suspended || this.retryBlocked || this.attaching || !this.state.binding?.id) return;
    this.cancelTimer(this.retryTimer);this.retryTimer=null;
    this.attaching = true;
    const controller = this.controller();
    this.attachController=controller;
    const id = this.state.binding.id;
    let outcome=null,established=false;
    const diagnostic=(reason,code=null)=>({reason,code,retryAttempt:Math.min(this.retryCount+1,Number.MAX_SAFE_INTEGER)});
    const cancelProbe=()=>{
      this.cancelTimer(this.probeTimer);this.probeTimer=null;
      const probe=this.probeController;this.probeController=null;probe?.abort();
    };
    const watch=()=>{
      this.cancelTimer(this.heartbeatTimer);
      cancelProbe();
      const active=this.attachController;
      this.heartbeatTimer=this.later(()=>{
        if(this.disposed||active!==this.attachController||active?.signal.aborted)return;
        outcome=established?'heartbeat_timeout':'attach_timeout';
        const message=established?'Connection heartbeat timed out':'Connection opening timed out';
        this.publish({connected:false,transportError:message,subscriptionDiagnostic:diagnostic(outcome)});
        cancelProbe();active?.abort();
      },established?this.heartbeatMs:this.openTimeoutMs);
      // Make-before-break: a silent established stream gets a same-cursor
      // standby while its primary remains connected. Only the first standby
      // frame transfers ownership; a probe itself is never evidence of health.
      if(established)this.probeTimer=this.later(startProbe,this.probeMs);
    };
    const run=async(controller,probing=false)=>{
      try {
        await this.stream('acpAttach', { id, cursor: this.state.cursor }, controller.signal, event => {
          if (this.disposed||this.suspended||controller.signal.aborted||this.retryBlocked) return;
          if(this.attachController!==controller){
            if(!probing||this.probeController!==controller)return;
            const previous=this.attachController;
            this.attachController=controller;this.probeController=null;
            previous?.abort();
          }
          established=true;this.retryCount=0;watch();
          if(event.type!=='heartbeat')this.receive(event);
          if (!controller.signal.aborted&&!this.retryBlocked&&(!this.state.connected||this.state.transportError||this.state.subscriptionDiagnostic))
            this.publish({ connected: true, everConnected:true, transportError:'',subscriptionDiagnostic:null });
        });
      } catch(error) {
        const ownsController=this.attachController===controller,activeProbe=probing&&this.probeController===controller;
        // A late rejection from an aborted/retired probe is inert. Only the
        // current primary or a still-active probe may invalidate authorization.
        if(controller.signal.aborted||this.disposed||this.suspended||(!ownsController&&!activeProbe))return;
        if(ACCESS_DENIED.has(error.code)){this.onAccessDenied(error);return;}
        // A failed probe is not a primary failure. Keep the still-owned stream
        // and its original watchdog instead of manufacturing a visible retry.
        if(probing&&!ownsController)return;
        if(ownerSocketGone(error)){
          if(!this.connecting&&!this.retryBlocked)this.startOpening(true, true);
          return;
        }
        if(TERMINAL_ATTACH.has(error.code)){
          this.retryBlocked=true;this.ready=false;
          this.publish({loading:false,failure:error.result||{code:error.code},error:error.message});
        }
        outcome='error';
        this.publish({ connected: false, transportError: error.message,subscriptionDiagnostic:diagnostic(outcome,subscriptionFailureCode(error)) });
      } finally {
        if(this.probeController===controller)this.probeController=null;
        const ownsAttach=this.attachController===controller;
        if(ownsAttach){
          this.cancelTimer(this.heartbeatTimer);this.heartbeatTimer=null;
          cancelProbe();this.attaching=false;this.attachController=null;
        }
        this.controllers.delete(controller);
        if (!ownsAttach||this.disposed||this.suspended||this.retryBlocked||this.connecting&&!this.ready) return;
        this.publish({ connected: false,...(!outcome&&!controller.signal.aborted?{subscriptionDiagnostic:diagnostic('eof')}:{}) });
        const delay=Math.min(1000 * 2 ** this.retryCount,10000);
        this.retryCount=Math.min(this.retryCount+1,Number.MAX_SAFE_INTEGER);
        this.retryTimer = this.later(() => this.attach(), delay);
      }
    };
    const startProbe=()=>{
      // Cancel any scheduled probe first: when the timer itself calls this the
      // slot is already empty, but a visibility-triggered call must retire the
      // pending one or the takeover below would leave an orphan that opens a
      // second, redundant standby later.
      if(this.probeTimer!==null&&this.probeTimer!==undefined){this.cancelTimer(this.probeTimer);}
      this.probeTimer=null;
      const active=this.attachController;
      if(!established||this.probeController||!active||active.signal.aborted||this.disposed||this.suspended||this.retryBlocked)return;
      const candidate=this.controller();this.probeController=candidate;
      void run(candidate,true);
    };
    // Exposed so a return to the foreground can ask for a probe without waiting
    // for a timer that background throttling may have held back.
    this.probeNow=startProbe;
    watch();
    void run(controller);
  }
  async action(method, payload = {}) {
    const epoch=this.epoch,snapshotRevision=this.snapshotRevision,startingCursor=this.state.cursor,id=this.state.binding?.id;
    const result = await this.request(method, { id, dshSessionId: this.backend.sessionId, ...payload });
    if(this.disposed||this.suspended||epoch!==this.epoch)throw Object.assign(new Error('Conversation detached'),{code:'cancelled'});
    if (result.session) {
      const current=this.state,cursor=result.session.cursor;
      const changed=snapshotRevision!==this.snapshotRevision||current.cursor.generation!==startingCursor.generation||current.cursor.seq>startingCursor.seq;
      const newerHead=cursor?.generation===current.cursor.generation&&!!cursor.generation&&Number.isSafeInteger(cursor.seq)&&cursor.seq>current.cursor.seq;
      const sameBinding=current.binding?.id===id&&(!result.session.id||result.session.id===current.binding?.id);
      // An operation receipt is still returned, even when its snapshot lost the
      // race to live delivery. Missing cursors cannot prove freshness; neither
      // late receipts nor different bindings may revive an observed close.
      if(sameBinding&&current.binding?.status!=='closed'&&(!changed||newerHead)){
        this.snapshotRevision++;this.publish(settled(applySnapshot(current,result.session)));
      }
    }
    return result;
  }
  async prepareUploads(request,attempt) {
    if(!this.state.binding)throw new Error('Agent is not connected');
    const epoch=this.epoch,controller=this.controller();
    const active=()=>!this.disposed&&!this.suspended&&!this.retryBlocked&&!controller.signal.aborted&&epoch===this.epoch&&
      this.composer.pending?.requestId===request.requestId&&this.composer.attempt===attempt;
    const check=()=>{if(!active())throw Object.assign(new Error('File upload interrupted; the draft was not sent'),{code:'cancelled'});};
    try {
      const result=[];
      for(const file of request.attachments) {
        check();
        if(file.type!=='file_upload'){result.push(file);continue;}
        let receipt=this.composer.getSnapshot().uploads[file.uploadId]?.receipt;
        if(!receipt) {
          this.composer.setUpload(file.uploadId,{status:'uploading'});
          try {
            receipt=await this.uploadAttachment(this.backend.sessionId,file,controller.signal);
            check();
            this.composer.setUpload(file.uploadId,{status:'uploaded',remotePath:receipt.remotePath,receipt});
          } catch(error) {
            // An evicted view keeps its composer. Clear a stale spinner even when
            // the client is disposed, but never overwrite a newer attempt or clear.
            if(this.composer.pending?.requestId===request.requestId&&this.composer.attempt===attempt)
              this.composer.setUpload(file.uploadId,{status:'failed',error:error.message});
            throw error;
          }
        }
        result.push(receipt);
      }
      check();return result;
    } catch(error) {
      if(active()&&ACCESS_DENIED.has(error.code))this.onAccessDenied(error);
      throw error;
    } finally {this.controllers.delete(controller);}
  }
  async sendDraft(mode='queue') {
    // A failed runtime needs an explicit user send, not a separate connection
    // chore. Resume first, then create the submission under the recovered state.
    if(this.state.binding?.status==='error'){
      await this.connect();
      if(this.disposed||this.suspended||this.retryBlocked||!this.ready||this.state.failure||!this.state.binding||this.state.binding.status==='error'){
        const code=this.state.failure?.code||'connection_recovery_failed';
        throw Object.assign(new Error(this.state.error||'Agent connection recovery failed; draft retained'),{code});
      }
    }
    const pendingKind=this.composer.getSnapshot().pendingKind;
    const kind=mode==='retry'&&pendingKind?pendingKind:personTurnRunning(this.state)?(mode==='steer'?'steer':'queue'):'prompt';
    if(!['queue','steer','retry'].includes(mode))throw Object.assign(new Error('Invalid message submission mode'),{code:'bad_request'});
    if(kind==='steer'&&!pendingKind&&this.state.capabilities?.steering?.supported!==true){
      const error=Object.assign(new Error('This adapter does not advertise native steering. Choose queue instead.'),{code:'steering_unsupported'});
      this.composer.publish({error:error.message});throw error;
    }
    const {request,attempt}=this.composer.begin(kind);
    let failure;
    try {
      let submission=request;
      if(request.attachments.some(file=>file.type==='file_upload')) {
        const attachments=await this.prepareUploads(request,attempt);
        if(this.disposed||this.suspended||this.retryBlocked||this.composer.pending?.requestId!==request.requestId||this.composer.attempt!==attempt)
          throw Object.assign(new Error('Conversation detached'),{code:'cancelled'});
        submission={...request,attachments};
      }
      const result=await this.submit(submission);
      if(this.composer.pending?.requestId===request.requestId)throw Object.assign(new Error('Message acknowledgment is unknown. Retry will reuse the same request.'),{code:'acknowledgment_unknown'});
      return result;
    }
    catch(error){failure=error;throw error;}
    finally {this.composer.finish(request,attempt,failure);}
  }
  // `references`: the conversations the message refers to, as the draft kept them; the Host reads their text as it admits the message.
  async submit({ text, attachments = [], references = [], requestId, kind }) {
    if (!this.state.binding) throw new Error('Agent is not connected');
    this.publish({ error: '' });
    const epoch=this.epoch;
    const payload = { id: this.state.binding.id, dshSessionId: this.backend.sessionId, text, attachments, ...(references.length ? { references } : {}), requestId };
    const submissionKind=kind||(personTurnRunning(this.state)?'queue':'prompt');
    if (submissionKind==='steer'||submissionKind==='queue') {
      const result = await this.action(submissionKind==='steer'?'acpSteer':'acpQueue', payload);
      if(submissionKind==='steer'&&result.requestId===requestId&&result.outcome==='promptRequired')throw Object.assign(new Error('The running turn ended before injection. Your draft was kept; send again or choose queue.'),{code:'steering_not_injected'});
      if(submissionKind==='steer'&&result.requestId===requestId&&result.outcome==='failed')throw Object.assign(new Error('Could not send now; the message was kept.'),{code:'steering_failed'});
      const accepted=result.requestId===requestId&&(submissionKind==='steer'?result.outcome==='injected':result.accepted===true&&['queued','started'].includes(result.outcome));
      if(!accepted)throw Object.assign(new Error('Message acknowledgment is unknown. Retry the original request; it was not resent.'),{code:'acknowledgment_unknown'});
      this.acknowledge(requestId);
      return result;
    }
    const controller = this.controller();
    // A message to a sleeping owner wakes it, and that takes seconds: said so from the moment the message leaves,
    // until the owner's own first event or snapshot says it is awake.
    if(remoteSleeping(this.state))this.publish({waking:true});
    try {
      await this.stream('acpPrompt', { ...payload, cursor: this.state.cursor }, controller.signal, event=>{
        if(!this.suspended&&!controller.signal.aborted&&epoch===this.epoch)this.receive(event);
      });
    } catch(error) {
      if(!this.disposed&&!this.suspended&&!controller.signal.aborted&&epoch===this.epoch&&ACCESS_DENIED.has(error.code))this.onAccessDenied(error);
      throw error;
    } finally {
      this.controllers.delete(controller);
      // Stream termination is not a task state transition.
      if (!this.disposed&&!this.suspended&&!this.retryBlocked&&epoch===this.epoch) await this.action('acpState').catch(error => {
        if(!this.disposed&&!this.suspended&&!this.retryBlocked&&epoch===this.epoch)this.publish({ transportError: error.message });
      });
      // The wake this message asked for is over, however it went; an owner still asleep is said so by its snapshot.
      if (!this.disposed&&epoch===this.epoch)this.publish({ waking:false });
    }
  }
  async prepare(confirmed = false) {
    return this.request('acpPrepareRuntime', { sessionId: this.backend.sessionId, confirm: confirmed });
  }
  // Close the browser subscription and stop the retry loop while retaining the
  // projected transcript and binding so a later remount can re-attach instantly
  // instead of re-running resume/history. Never cancels or closes remote work.
  suspend() {
    if (this.disposed || this.suspended) return;
    this.suspended = true;this.attempt++;
    this.cancelTimer(this.retryTimer);this.retryTimer=null;
    this.cancelTimer(this.heartbeatTimer);this.heartbeatTimer=null;
    this.cancelTimer(this.probeTimer);this.probeTimer=null;this.probeController=null;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.attaching = false;this.attachController=null;
    this.connecting = null;
    this.listeners.clear();
    this.acknowledgements.clear();
    if (this.state.connected) this.publish({ connected: false });
  }
  // A reader taken back from the pool waits from its return. The grace window
  // of a re-attach (stream-view-model.js) is not spent while the page is away,
  // or every return to a conversation would open on a notice.
  resume() {
    this.suspended = false;
    const {disconnectedAt,connectingAt}=this.state;
    if(disconnectedAt==null&&typeof connectingAt!=='number')return;
    const now=Date.now();
    this.state={...this.state,...(disconnectedAt==null?{}:{disconnectedAt:now}),...(typeof connectingAt==='number'?{connectingAt:now}:{})};
  }
  // Called when the page becomes visible again. Timers were throttled while it
  // was hidden (background tabs get one tick a minute), so a scheduled probe or
  // reconnect may be long overdue. Two cases, both reusing existing paths so
  // there is one copy of each rule:
  //  - an established stream: run the make-before-break probe. The stale stream
  //    is kept until a fresh one proves itself, and startProbe's own guards
  //    reject the call when a probe is already running or none is needed.
  //  - no stream at all: a pending retry was throttled; run it now instead of
  //    letting the reader stare at a frozen spinner. attach() re-checks every
  //    guard itself, so this cannot double-attach.
  onVisible() {
    if (this.disposed||this.suspended||this.retryBlocked) return;
    if (this.attachController) { if (typeof this.probeNow==='function') this.probeNow(); return; }
    if (this.retryTimer!==null&&this.retryTimer!==undefined) { this.attach(); }
  }
  dispose() {
    this.disposed = true;
    this.imageLoader.dispose();
    this.suspended = false;
    this.cancelTimer(this.retryTimer);this.cancelTimer(this.heartbeatTimer);
    // A standby probe planned before disposal has nothing left to stand by for.
    this.cancelTimer(this.probeTimer);this.probeTimer=null;this.probeController?.abort();this.probeController=null;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.listeners.clear();
    this.acknowledgements.clear();
    // Never cancel/close the Host session as a side effect of unmounting.
  }
}
