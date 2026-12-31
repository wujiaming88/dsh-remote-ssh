import {processGroupPresentation} from './transcript-model.js';

const SETTLED_STATUSES=new Set(['completed','cancelled','interrupted','failed','error']);
const payload=item=>item?.type==='tool'?item.tool:item?.type==='subagent'?item.subagent:item;

function scopeSession(scope) {
  try {
    const parts=JSON.parse(scope);
    return Array.isArray(parts)&&parts.length===2&&typeof parts[0]==='string'?parts[0]:null;
  } catch { return null; }
}

function completedSeconds(turn) {
  if(turn.status!=='completed')return null;
  const {startedAt:start,endedAt:end}=turn;
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<=0||end<=0||end<start)return null;
  const seconds=Math.floor((end-start)/1000);
  return Number.isSafeInteger(seconds)?seconds:null;
}

// One authoritative summary per visible Turn; neither group boundaries nor the
// last assistant segment establish completion. Entries remain in their own order.
export function settledTurnSummaries(entries,turns,rootSessionId) {
  const groups=new Map(),summaries=new Map();
  for(const entry of entries){
    const sessionId=scopeSession(entry.scope);
    if(sessionId===null||rootSessionId!==undefined&&sessionId!==rootSessionId)continue;
    if(!groups.has(entry.scope))groups.set(entry.scope,{entries:[],child:false});
    const group=groups.get(entry.scope);
    group.entries.push(entry);
    if(rootSessionId===undefined){
      const items=entry.kind==='process'?entry.items:[entry.item];
      if((items||[]).some(item=>{
        const value=payload(item);
        return !!value?.rootSessionId&&!!value?.sessionId&&value.rootSessionId!==value.sessionId;
      }))group.child=true;
    }
  }
  for(const [scope,group] of groups){
    if(group.child)continue;
    const turn=turns instanceof Map?turns.get(scope):Object.hasOwn(turns||{},scope)?turns[scope]:undefined;
    if(!turn||!SETTLED_STATUSES.has(turn.status))continue;
    // Anchor the summary to process or reply content, not to a status item: a
    // Session-level state can arrive after the user input but is not the Turn's
    // first visible work. Keep a status-only Turn anchored to that status.
    const owner=group.entries.find(entry=>entry.kind!=='plans'&&(entry.kind!=='item'||!['user','state'].includes(entry.item?.type)))
      ||group.entries.find(entry=>entry.kind!=='plans'&&(entry.kind!=='item'||entry.item?.type!=='user'));
    const fallback=group.entries.filter(entry=>entry.kind!=='plans').at(-1)||group.entries.at(-1);
    let seenProcess=false,interleaved=false;
    for(const entry of group.entries){
      if(entry.kind==='process'){seenProcess=true;continue;}
      // Only a later visible input is native interleaving evidence. Replies and
      // notices keep their own positions without disabling Turn disclosure.
      if(seenProcess&&entry.item?.type==='user')interleaved=true;
    }
    summaries.set(scope,{scope,ownerKey:(owner||fallback).key,afterOwner:!owner,
      processKeys:group.entries.filter(entry=>entry.kind==='process').map(entry=>entry.key),interleaved,
      // How the turn ended travels with its row: a page that has the turn's end but not yet its start must still
      // say how it ended.
      status:turn.status,seconds:completedSeconds(turn),...(turn.stopReason===undefined?{}:{stopReason:turn.stopReason})});
  }
  return summaries;
}

// The words for a Turn by how it ended. A Turn that nobody reported ended, or that a new message took over, says
// so — the Host records those two reasons only for a turn the Agent began by itself — and is never drawn as
// completed, nor as interrupted without saying why.
function turnEndKey(turn) {
  if(turn.status==='completed')return 'flow.turnCompleted';
  if(turn.status==='cancelled')return 'flow.stopped';
  return {idle_unreported:'flow.turnEndedUnreported',superseded:'flow.turnSuperseded'}[turn.stopReason]||
    (turn.status==='interrupted'?'flow.interrupted':'flow.turnFailed');
}
// What a reply's own row says of how its Turn ended when the Turn did not complete: the Turn's row's words.
export function turnEndText(turn,t) { return t(turnEndKey(turn)); }

// What a reply's own badge says of how its Turn ended: one word, by the Turn's status — 「已停止」 for a Turn that was stopped and 「已中断」 for
// one that was interrupted (DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/AssistantMarkdown.tsx:153-155 marks a reply a stopped Turn cut
// off with 「已停止」 alone). Why the Host recorded an interruption — the Agent reported no end, or a new message took the Turn over — is the
// badge's hover text, not its words.
export function turnEndBadge(turn,t) {
  const text=t(turn.status==='cancelled'?'flow.stopped':'flow.interrupted'),words=turnEndText(turn,t);
  return {text,hint:words===text?null:words};
}

// Numeric fragments let the native-style view use tabular code-font digits.
export function turnSummaryText(summary,t) {
  const seconds=summary.seconds;
  if(summary.status!=='completed'||!Number.isSafeInteger(seconds)||seconds<0)return {label:t(turnEndKey(summary)),parts:[]};
  const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60),rest=seconds%60;
  const units=[];
  if(hours)units.push([hours,'flow.hour']);
  if(hours||minutes)units.push([minutes,'flow.minute']);
  units.push([rest,'flow.second']);
  const parts=units.flatMap(([value,unit],index)=>[
    ...(index?[{text:t('flow.durationGap')}]:[]),{text:String(value),numeric:true},{text:t(unit)},
  ]);
  return {label:t('flow.turnTook'),parts};
}

// Protect the flat -> folded transition, not just the completion event: with
// next-input collapse a settled Turn can stay flat until a later Turn starts.
// The caller consumes the captured wasFlat flag after persisting this protection,
// so an explicit later close is never forced open again.
export function processFocusProtection(entries,policy,manual,focus) {
  if(!focus?.wasFlat)return null;
  const entry=entries.find(value=>value.kind==='process'&&value.key===focus.key&&value.scope===focus.scope);
  if(!entry||processGroupPresentation(entry,policy,manual?.[entry.key]).flat)return null;
  return {key:entry.key,scope:entry.scope,open:true,readingFlat:true};
}

// When prepend reveals interleaving, an outer summary can no longer be the one
// folding control. Carry its explicit open choice into each newly independent
// run as a default, until that run receives its own explicit disclosure choice.
export function processRunOpen(summary,turnChoice,manual,fallback) {
  return summary?.interleaved&&turnChoice===true&&manual===undefined?true:fallback;
}

// Coordinate the Turn summary with its process disclosure. Entry construction
// owns prose placement; flat policy wins and only actual reading/focus pins open.
export function settledTurnPresentation(summary,entries,policy,manual,choice,focused=false) {
  const keys=new Set(summary.processKeys);
  const groups=entries.filter(entry=>entry.kind==='process'&&entry.scope===summary.scope&&keys.has(entry.key));
  if(!groups.length)return {open:false,collapsible:false,pin:false};
  if(summary.interleaved)return {open:true,collapsible:false,pin:false};
  // As in the app (turnProcessAlwaysOpen): only a Turn that completed folds at its end. A Turn that was stopped,
  // interrupted or failed keeps each group as the person left it, and its row is not a fold control.
  if(summary.status!=='completed')return {open:true,collapsible:false,pin:false};
  const saved=key=>manual instanceof Map?manual.get(key):manual?.[key];
  const flat=groups.some(entry=>processGroupPresentation(entry,policy,saved(entry.key)).flat);
  const reading=focused||groups.some(entry=>{
    const value=saved(entry.key);
    return (typeof value==='object'?value?.open:value)===true;
  });
  const pin=choice===undefined&&reading;
  return {open:flat||(typeof choice==='boolean'?choice:reading),collapsible:!flat,pin};
}
