import {acpNormalizeExit} from './presentation.js';
const PROCESS_TYPES = new Set(['thought','tool','subagent','terminal_event','compaction']);
const processValue = item => item?.type === 'tool' ? item.tool : item?.type === 'subagent' ? item.subagent : item;
export function transcriptScope(item) {
  const value = processValue(item);
  return JSON.stringify([value?.sessionId || '',value?.turnId || item?.key || '']);
}
export function transcriptPolicy(preferences={},defaultMode='detailed') {
  const mode=['compact','standard','detailed','verbose'].includes(preferences.transcriptView)?preferences.transcriptView:defaultMode;
  // A settled thought previews its first line in every view but the compact one, as the app's own
  // presentation policy does (DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/presentation-policy.ts:27-60).
  return {mode,stepGrouping:mode==='verbose'?'none':mode==='detailed'?'history':'collapsed',foldCompleted:mode!=='verbose',showProcessSummary:mode!=='compact',showSettledReasoning:mode!=='compact',
    collapseTiming:preferences.collapseTiming==='next-input'?'next-input':'completion',
    foldedReplies:preferences.foldedReplies==='final'?'final':'all'};
}
export function visibleTranscriptItem(item) {
  if (!item) return false;
  // Unsubmitted inputs belong to the native queue dock, not duplicate chat
  // bubbles. The canonical turn_start makes accepted input visible later.
  if (item.type==='user'&&['queued','cancelled'].includes(item.delivery)) return false;
  if (item.type==='system'&&item.submitted===false&&item.stopReason==='cancelled') return false;
  if (['assistant','thought'].includes(item.type)) return !!String(item.text || '').trim();
  if (item.type === 'state') {
    if (item.error || item.errorMessage) return true;
    if (!item.stopReason) return false;
    // A normally completed idle status is not a transcript row; the Turn summary
    // and reply already say it. Keep failed or stopped states as rows.
    return !['end_turn', 'completed'].includes(String(item.stopReason));
  }
  if (item.type === 'native_event' && ['title','lifecycle'].includes(item.event?.type)) return false;
  if (item.type==='plan') return !item.removed && ((Array.isArray(item.entries)&&item.entries.length>0)||!!String(item.content||'').trim());
  return true;
}
// Select across the full transcript using authoritative completion, never the
// current visual tail or connection state. This is also the final-copy contract.
export function completedResponseFinals(items=[],turns={}) {
  const finalByScope=new Map();
  for(const item of items){
    if(item?.type!=='assistant'||!item.key||!String(item.text||'').trim())continue;
    const scope=transcriptScope(item),turn=turns[scope],seq=item.lastSeq??item.seq;
    if(turn?.status!=='completed'||!Number.isSafeInteger(turn.endSeq)||!Number.isSafeInteger(seq)||seq<1||seq>=turn.endSeq)continue;
    const previous=finalByScope.get(scope);
    if(!previous||seq>(previous.lastSeq??previous.seq))finalByScope.set(scope,item);
  }
  return finalByScope;
}
export function completedResponseCopyKeys(items=[],turns={}) {
  return new Set([...completedResponseFinals(items,turns).values()].map(item=>item.key));
}
function responseEntries(items,turns,finalResponses) {
  const responses=new Map(),entries=new Map(),finals=finalResponses??completedResponseFinals(items,turns);
  for(const item of items){
    if(item.type!=='assistant'||!visibleTranscriptItem(item))continue;
    const scope=transcriptScope(item);
    if(!responses.has(scope))responses.set(scope,[]);
    responses.get(scope).push(item);
  }
  for(const [scope,parts] of responses){
    const responseText=parts.map(item=>String(item.text||'')).join('\n\n'),finalKey=finals.get(scope)?.key;
    for(const [index,item] of parts.entries())entries.set(item,{kind:'item',key:item.key??`response:${scope}:${index}`,item,scope,responseText,
      responseTail:item===parts.at(-1),finalResponse:finalKey===item.key,hasFinalResponse:finalKey!==undefined,turn:turns[scope]||null});
  }
  return entries;
}
// Render every assistant row with the same aggregate copy metadata. Pass the
// original sibling items so one nested or paginated row never changes another.
export function responseEntry(item,turns={},items=[item]) {
  return responseEntries(items,turns).get(item)||{kind:'item',key:item.key,item,scope:transcriptScope(item),turn:turns[transcriptScope(item)]||null};
}
function carryProcessKeys(entries,previousEntries) {
  const owners=new Map(),tokens=new Map();
  for(const entry of entries){
    if(entry.kind!=='process')continue;
    const keys=entry.items.map(item=>item.key??item);tokens.set(entry,keys);
    for(let index=0;index<keys.length;index++){
      const token=keys[index];if(!owners.has(token))owners.set(token,[]);
      owners.get(token).push({entry,index});
    }
  }
  const previous=previousEntries||[],used=new Set(),carried=new Set();
  const previousKeys=new Set(previous.filter(entry=>entry?.kind==='process').map(entry=>entry.key));
  for(const oldEntry of previous){
    if(oldEntry?.kind!=='process'||!oldEntry.items?.length||used.has(oldEntry))continue;
    const oldKeys=oldEntry.items.map(item=>item.key??item),candidates=owners.get(oldKeys[0])||[];
    for(const {entry,index} of candidates){
      if(used.has(entry)||entry.scope!==oldEntry.scope||index+oldKeys.length>entry.items.length)continue;
      const keys=tokens.get(entry);
      if(!oldKeys.every((key,offset)=>keys[index+offset]===key))continue;
      // Native-style retained identity: a complete old run may gain contiguous
      // history or live output without remounting. A newly discovered boundary
      // splits it and therefore cannot incorrectly reuse the old key twice.
      entry.key=oldEntry.key;used.add(entry);used.add(oldEntry);carried.add(entry);break;
    }
  }
  // A fresh run can have the same first-member key as an old run that was just
  // split by newly loaded history. Reserve all old keys, not only carried ones,
  // so this coincidence cannot make two logical runs share a React identity.
  const occupied=new Set(entries.filter(entry=>carried.has(entry)).map(entry=>entry.key));
  for(const entry of entries){
    if(entry.kind!=='process'||carried.has(entry))continue;
    const base=entry.key;let key=base,suffix=1;
    if(previousKeys.has(key)||occupied.has(key))key=`${base}:split`;
    while(occupied.has(key))key=`${base}:split:${++suffix}`;
    entry.key=key;occupied.add(key);
  }
  return entries;
}
export function transcriptEntries(items,{turns={},previousEntries=[],finalResponses}={}) {
  const visible=items.filter(visibleTranscriptItem),entries=[],latestUser=new Map(),latestStart=new Map();
  const responses=responseEntries(visible,turns,finalResponses);
  // Plans are Turn-level execution artifacts, not process rows. A plan update
  // never splits the tool run around it and never appears twice: the stack is
  // emitted once after the Turn's user input (or before its first entry when
  // there is none), and plan items themselves are transparent to grouping.
  const plansByScope=new Map(),userScopes=new Set();
  for(const item of visible){
    if(item.type==='plan'){
      const scope=transcriptScope(item);
      if(!plansByScope.has(scope))plansByScope.set(scope,[]);
      plansByScope.get(scope).push(item);
    }else if(item.type==='user')userScopes.add(transcriptScope(item));
  }
  const emittedPlans=new Set();
  const emitPlans=scope=>{
    if(emittedPlans.has(scope)||!plansByScope.has(scope))return;
    entries.push({kind:'plans',key:`plans:${scope}`,scope,items:plansByScope.get(scope)});
    emittedPlans.add(scope);
  };
  for(const [scope,turn] of Object.entries(turns)){
    const sessionId=JSON.parse(scope)[0];
    if(Number.isFinite(turn.startSeq))latestStart.set(sessionId,Math.max(latestStart.get(sessionId)||0,turn.startSeq));
  }
  for(let index=0;index<visible.length;index++){
    const item=visible[index];
    if(item.type==='user')latestUser.set(item.sessionId||'',index);
  }
  let pending=null,pendingScoped=false;
  for(let index=0;index<visible.length;index++){
    const item=visible[index],scope=transcriptScope(item);
    if(item.type==='plan'){
      if(!userScopes.has(scope))emitPlans(scope);
      continue;
    }
    // Visible assistant prose is always a reply row, including live and
    // intermediate prose. Settlement changes copy authority, not row position.
    const inProcess=PROCESS_TYPES.has(item.type);
    if(!inProcess){
      // Independent rows are semantic boundaries. Never relocate them around a
      // process: their canonical order is also their visible relative order.
      entries.push(responses.get(item)||{kind:'item',key:item.key??`item:${index}`,item,scope});pending=null;
      if(item.type==='user')emitPlans(scope);
      continue;
    }
    if(!userScopes.has(scope))emitPlans(scope);
    const source=processValue(item),scoped=!!source?.turnId;
    // A Turn owns a logical summary, not one physical process group. Consecutive
    // process records form a run; input, replies, notices, and scope changes end
    // that run. Consequently earlier work can never cross a later steered input.
    if(pending&&(!scoped||!pendingScoped||pending.scope!==scope))pending=null;
    if(!pending){
      pendingScoped=scoped;
      const key=scoped?`process:${scope}:item:${item.key??index}`:`process:item:${JSON.stringify([source?.sessionId||'',item.key??index])}`;
      const settled=turns[scope]?.status && turns[scope].status!=='running';
      pending={kind:'process',key,items:[],responses:new Map(),scope,settled:!!settled,
        laterInput:(latestUser.get(source?.sessionId||'')??-1)>index || Number.isFinite(turns[scope]?.endSeq)&&(latestStart.get(source?.sessionId||'')||0)>turns[scope].endSeq,
        interrupted:!!settled&&turns[scope].status!=='completed'};
      entries.push(pending);
    }
    pending.items.push(item);
    if(responses.has(item))pending.responses.set(item.key,responses.get(item));
  }
  for(const scope of plansByScope.keys())emitPlans(scope);
  // Flattening process runs must reproduce the visible canonical items exactly.
  // This pure, order-preserving projection makes prepends and reply promotion
  // local changes; no hidden history metadata or anchor correction is required.
  return carryProcessKeys(entries,previousEntries);
}
// Facts for a group header, independent of text, React, or an inferred outcome.
export function processGroupSummary(entry) {
  const items=entry?.items || [];
  let runningItem=null,latest=-Infinity,failedCount=0;
  for(const item of items){
    const value=processValue(item)||{};
    const raw=value.state ?? value.status;
    const status=String(typeof raw==='object' ? raw?.type || raw?.state || raw?.status || '' : raw || '').toLowerCase();
    const terminals=[...(Array.isArray(value.terminals)?value.terminals:[]),...(Array.isArray(value.content)?value.content.filter(block=>block?.type==='terminal'):[])];
    const exits=[value.exitStatus ?? value.exitCode,...terminals.map(terminal=>terminal.exitStatus ?? terminal.exitCode)]
      .filter(exit=>exit!==undefined&&exit!==null&&exit!=='').map(acpNormalizeExit);
    const failed=['failed','error'].includes(status)||exits.some(exit=>Number.isFinite(exit.exitCode)&&exit.exitCode!==0||!!exit.signal);
    if(failed)failedCount++;
    const active=item.type==='assistant' ? item.streaming!==false && item.inherited!==true && item===items.at(-1)
      : item.type==='thought' ? item.streaming===true && item.inherited!==true && item===items.at(-1)
      : item.type==='plan' ? item.settled!==true && !item.removed && (Array.isArray(item.entries)?item.entries:[]).some(step=>step.status==='in_progress')
      : ['running','working','in_progress','pending'].includes(status)||exits.some(exit=>exit.running===true);
    const seq=Number(value.lastSeq ?? item.lastSeq ?? value.seq ?? item.seq ?? 0);
    if(!entry.settled&&!failed&&active&&seq>=latest){runningItem=item;latest=seq;}
  }
  return {runningItem,failedCount,count:items.length};
}
export function processGroupPresentation(entry,policy,manual) {
  const flat=policy.stepGrouping==='none'||policy.stepGrouping==='history'&&
    (!entry.settled||policy.collapseTiming==='next-input'&&!entry.laterInput);
  const requested=typeof manual==='object'?manual?.open:manual;
  const open=flat||requested===true;
  // Never crop a reader's already-open flat content when the turn ends.
  // A deliberate close/reopen clears this exception and restores the normal cap.
  const scrollBody=!flat&&!(open&&manual?.readingFlat);
  return {flat,open,scrollBody};
}
export function processGroupOpen(entry,policy,manual) {
  return processGroupPresentation(entry,policy,manual).open;
}
// A bounded process list opens at the live tail or at the start of history.
// Subsequent updates preserve a reader's scroll position unless they follow the tail.
export function processBodyScrollTop({scrollHeight,clientHeight,scrollTop},{opening,running,following}) {
  if(opening&&!running)return 0;
  if(running&&(opening||following))return Math.max(0,scrollHeight-clientHeight);
  return scrollTop;
}
export function responseHidden(entry,policy,foldedScopes) {
  // Native foldedReplies=final hides earlier replies only with an authoritative
  // completed-Turn answer. Without that evidence every reply stays visible.
  return entry?.kind==='item'&&entry.item?.type==='assistant'&&policy.foldedReplies==='final'&&
    entry.hasFinalResponse===true&&entry.finalResponse!==true&&foldedScopes?.has(entry.scope)===true;
}
export function followsTranscriptTail({scrollHeight,scrollTop,clientHeight}, threshold=32) {
  return scrollHeight-scrollTop-clientHeight <= threshold;
}
export function anchoredScrollTop({currentTop,previousOffset,nextOffset}) {
  return Math.max(0,currentTop+nextOffset-previousOffset);
}
export function mayRestoreTranscriptAnchor({startedAtGeneration,currentGeneration,sameViewport,live}) {
  return live&&sameViewport&&startedAtGeneration===currentGeneration;
}
