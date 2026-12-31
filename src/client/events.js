// Pure event projection shared by live delivery and durable history replay.
import {normalizeTurnUsage,emptyAcpTokenUsage,accumulateAcpTokenUsage,summarizeAcpTokenUsage} from './message-meta-model.js';
import {transportFailureKind} from './transport-error.js';
const list = value => Array.isArray(value) ? value : [];
const defined = (before, patch) => Object.assign({}, before, Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined && value !== null)));
const itemKey = event => `${event.generation || 'event'}:${event.seq}`;
const requestKey = event => {
  const id = event.requestId || event.displayRequestId;
  return id ? JSON.stringify([id, event.sessionId || '', event.parentToolCallId || '']) : '';
};
const origin = event => [event.sessionId, event.turnId, event.messageId, event.parentToolCallId].map(value => value || '').join('|');
const sameOrigin = (left,right) => (left.sessionId||'')===(right.sessionId||'')&&(left.turnId||'')===(right.turnId||'')&&
  (left.messageId||'')===(right.messageId||'')&&(left.parentToolCallId||'')===(right.parentToolCallId||'');

export function initialState() {
  return { cursor: { generation: '', seq: 0 }, items: [], permissions: [], elicitations: [], elicitationSchemas: {}, commands: [],
    config: {}, capabilities: {}, usage: null, suggestions: [], cursors: {}, binding: null, queuedMessages: [], queueCursor: { generation: '', seq: 0 }, compactions: {},
    running: false, loading: true, resuming: false, connecting: false, connected: false, everConnected: false, transportError: '', subscriptionDiagnostic: null,
    error: '', title: '', turns: {}, turnTokenUsage: {}, hasEarlier: false, oldestSeq: null };
}
// An HTTP receipt can race newer SSE queue events. Never resurrect a consumed
// or removed row from an older snapshot, including after history pagination.
function queueProjection(state,queuedMessages,cursor) {
  if(!Array.isArray(queuedMessages)||!Number.isSafeInteger(cursor?.seq)||cursor.seq<0||!cursor.generation)return {};
  const previous=state.queueCursor||{generation:'',seq:0};
  if(previous.generation===cursor.generation&&previous.seq>cursor.seq)return {};
  if(previous.generation&&previous.generation!==cursor.generation&&state.cursor.generation&&state.cursor.generation!==cursor.generation)return {};
  return {queuedMessages,queueCursor:{generation:cursor.generation,seq:cursor.seq}};
}
// A turn that began but never received its `stop` stays `running` in the local
// projection for as long as the client lives. That is correct while the owner
// is still working, and a lie once it is not: if the stream dropped and the
// stop event was lost, or the owner was restarted, the reader sees "Running"
// forever on a Session that is idle. The owner's `busy` is authoritative. Only
// an explicit `false` reconciles — a snapshot that does not carry the field
// (undefined) has no opinion and must not touch the turns. Settled turns are
// never rewritten.
export function reconcileRunningTurns(turns, busy) {
  if (busy !== false || !turns) return turns;
  let changed = false;
  const next = {};
  for (const [scope, turn] of Object.entries(turns)) {
    if (turn?.status === 'running') { next[scope] = { ...turn, status: 'interrupted', stopReason: turn.stopReason ?? 'lost' }; changed = true; }
    else next[scope] = turn;
  }
  return changed ? next : turns;
}
// A Session runs one turn at a time, so a `turn_start` is itself proof that
// the previous turn of that Session has ended — whether or not its `stop`
// reached this reader (a dropped stream loses it). Without this, a lost stop
// leaves a second `running` turn behind and the dock counts two.
export function retirePreviousRunningTurn(turns, sessionId) {
  if (!turns) return turns;
  let changed = false;
  const next = {};
  for (const [scope, turn] of Object.entries(turns)) {
    // A scope is JSON.stringify([sessionId, turnId]); parse it rather than
    // prefix-match, or an id that is a prefix of another Session's id matches.
    let owner = null;
    try { owner = JSON.parse(scope)[0]; } catch { owner = null; }
    if (turn?.status === 'running' && owner === (sessionId || '')) {
      next[scope] = { ...turn, status: 'interrupted', stopReason: turn.stopReason ?? 'lost' }; changed = true;
    } else next[scope] = turn;
  }
  return changed ? next : turns;
}
// Whether a turn the person began is running. A turn the Agent began on its own (`initiator: 'agent'`) keeps the
// Session running, but nothing can be steered into it or queued behind it: what the person sends then is a prompt.
export function personTurnRunning(state) {
  if (!state?.running) return false;
  // Without a known open turn the Host's word that the Session runs is all there is, and it stands as before.
  const open = Object.values(state.turns || {}).filter(turn => turn?.status === 'running');
  return !(open.length && open.every(turn => turn.initiator === 'agent'));
}
export function applySnapshot(state, snapshot = {}) {
  const running = snapshot.busy === true || snapshot.status === 'prompting' || snapshot.status === 'starting';
  return { ...state, ...queueProjection(state,snapshot.queuedMessages,snapshot.cursor), binding: { ...state.binding, ...snapshot }, loading: false,
    config: snapshot.config || state.config, capabilities: snapshot.capabilities || state.capabilities,
    commands: Array.isArray(snapshot.commands) && (snapshot.commands.length > 0 || state.commands.length === 0) ? snapshot.commands : state.commands,
    turns: reconcileRunningTurns(state.turns, snapshot.busy),
    running,
    permissions: list(snapshot.pendingPermissions), elicitations: list(snapshot.pendingElicitations),
    // A question the snapshot finds pending keeps its schema beside it, for the answer's bubble once it is resolved (resolveInteraction).
    elicitationSchemas: { ...state.elicitationSchemas, ...Object.fromEntries(list(snapshot.pendingElicitations)
      .filter(value => value && value.requestId != null && value.requestedSchema && typeof value.requestedSchema === 'object').map(value => [String(value.requestId), value.requestedSchema])) },
    title: snapshot.title || state.title, error: snapshot.lastError || '' };
}
function upsert(items, match, next) {
  const index = items.findIndex(match);
  if (index < 0) return [...items, next()];
  const result = items.slice(); result[index] = next(items[index]); return result;
}
function upsertTool(items,event,next,context) {
  const match=item => item.type === 'tool' && item.tool.toolCallId === event.toolCallId && item.tool.sessionId === event.sessionId;
  if(!context)return upsert(items,match,next);
  if(!context.toolIndices){
    context.toolIndices=new Map();
    for(let index=0;index<items.length;index++){
      const item=items[index];if(item.type!=='tool')continue;
      const identity=JSON.stringify([item.tool.sessionId||'',item.tool.toolCallId||'']);
      if(!context.toolIndices.has(identity))context.toolIndices.set(identity,index);
    }
  }
  const identity=JSON.stringify([event.sessionId||'',event.toolCallId||'']);
  let index=context.toolIndices.get(identity);
  if(index===undefined||!items[index]||!match(items[index]))index=items.findIndex(match);
  if(index<0){context.toolIndices.set(identity,items.length);return [...items,next()];}
  context.toolIndices.set(identity,index);
  const result=items.slice();result[index]=next(items[index]);return result;
}
// ACP v2 reports a shell call twice: the tool_call that names the operation, and a
// terminal stream for the same terminal. Codex uses the tool call id as the terminal id.
// Native DSH draws one tool row and keeps the terminal inside it, so the terminal's
// command, cwd, output and exit are folded into that row. A terminal nobody claims
// stays a standalone item, as before.
function overlayFields(base={},patch={}) {
  const next={...base};
  for(const [key,value] of Object.entries(patch))if(value!==undefined&&value!==null)next[key]=value;
  return next;
}
function toolTerminalBlocks(tool={}) {
  const blocks=[];
  for(const list of [tool.terminals,tool.content])for(const block of Array.isArray(list)?list:[]) {
    if(!block||typeof block!=='object'||block.type!=='terminal')continue;
    const id=String(block.terminalId||'');
    const index=id?blocks.findIndex(value=>String(value.terminalId||'')===id):-1;
    if(index<0)blocks.push({...block});else blocks[index]=overlayFields(blocks[index],block);
  }
  return blocks;
}
function terminalIdsOfTool(tool={}) {
  const ids=new Set();
  if(tool.toolCallId)ids.add(String(tool.toolCallId));
  for(const block of toolTerminalBlocks(tool))if(block.terminalId)ids.add(String(block.terminalId));
  return ids;
}
function toolOwnsTerminal(item,event) {
  if(item?.type!=='tool'||!item.tool)return false;
  const id=String(event.terminalId||'');
  if(!id)return false;
  const own=item.tool.sessionId??item.sessionId??'';
  if(own!==(event.sessionId??''))return false;
  return terminalIdsOfTool(item.tool).has(id);
}
function mergeTerminalRecord(tool,event) {
  const id=String(event.terminalId||'');
  const blocks=toolTerminalBlocks(tool).map(block=>({...block}));
  let index=blocks.findIndex(block=>String(block.terminalId||'')===id);
  if(index<0){blocks.push({type:'terminal',terminalId:id});index=blocks.length-1;}
  const previous=blocks[index];
  let output=previous.output;
  if(event.chunk===true)output=String(previous.output||'')+String(event.output||'');
  else if(event.output!==undefined&&event.output!==null)output=String(event.output);
  else if(output===undefined)output='';
  const next=overlayFields(previous,{command:event.command,cwd:event.cwd,exitStatus:event.exitStatus,size:event.size,outputBase64:event.outputBase64,
    ...(event.native!==undefined?{native:event.native}:{})});
  next.type='terminal';next.terminalId=id;next.output=output;
  blocks[index]=next;
  return {...tool,terminals:blocks};
}
// A later tool_call_update may re-send a bare terminal reference; never let that
// erase the output and exit already folded into the same terminal.
function preserveTerminalEvidence(previous,next) {
  const before=toolTerminalBlocks(previous);
  if(!before.length)return next;
  const blocks=before.map(block=>({...block}));
  for(const incoming of toolTerminalBlocks(next)) {
    const id=String(incoming.terminalId||'');
    const index=id?blocks.findIndex(block=>String(block.terminalId||'')===id):-1;
    if(index<0)blocks.push({...incoming});else blocks[index]=overlayFields(blocks[index],incoming);
  }
  return {...next,terminals:blocks};
}
function joinToolTerminals(items,event,context) {
  const index=items.findIndex(item=>item?.type==='tool'&&item.tool?.toolCallId===event.toolCallId&&
    (item.tool.sessionId??item.sessionId??'')===(event.sessionId??''));
  if(index<0)return items;
  let merged=items[index].tool;
  const ownSession=merged.sessionId??items[index].sessionId??'';
  const dropped=new Set();
  for(let position=0;position<items.length;position++) {
    const item=items[position];
    if(item?.type!=='terminal_event'||(item.sessionId??'')!==ownSession)continue;
    if(!terminalIdsOfTool(merged).has(String(item.terminalId||'')))continue;
    merged=mergeTerminalRecord(merged,item);dropped.add(position);
  }
  if(!dropped.size)return items;
  if(context)context.toolIndices=null;
  return items.flatMap((item,position)=>dropped.has(position)?[]:position===index?[{...item,tool:merged}]:[item]);
}
// A model can leak its reasoning tags into an assistant message instead of a
// thought event (seen in a Codex journal: a whole message was `<think>...`).
// Only a message that is entirely think blocks is reclassified; prose or code
// that merely mentions the tags stays as the Agent wrote it.
const THINK_BLOCKS = /^\s*(?:<think>[\s\S]*?<\/think>\s*)+$/i;
function thinkBlockText(text) {
  if (!THINK_BLOCKS.test(text)) return null;
  const parts = [];
  text.replace(/<think>([\s\S]*?)<\/think>/gi, (_, inner) => {
    const value = inner.trim();
    if (value) parts.push(value);
    return '';
  });
  return parts.join('\n\n');
}
function appendText(items, event, type) {
  const last = items.at(-1), identity = origin(event);
  let item, rest = items;
  if (last?.type === type && last.identity === identity) {
    item = { ...last, lastSeq: event.seq, ...(type === 'thought' ? {streaming:true} : {}), text: event.append === false ? String(event.text || '') : last.text + String(event.text || '') };
    rest = items.slice(0, -1);
  } else {
    item = { ...event, key: itemKey(event), type, identity, lastSeq: event.seq, ...(type === 'thought' ? {streaming:true} : {}), text: String(event.text || '') };
  }
  if (type === 'assistant') {
    const thought = thinkBlockText(item.text);
    if (thought !== null) item = { ...item, type: 'thought', streaming: false, text: thought };
  }
  return [...rest, item];
}
function finishThoughts(items, event) {
  return items.map(item => item.sessionId === event.sessionId && (!event.turnId || item.turnId === event.turnId)
    ? item.type === 'thought' ? {...item,streaming:false} : item
    : item);
}
// A planId is unique within a Session (ACP v2), not within a Turn: the same
// plan may be updated or removed in a later Turn and keeps one identity.
const planIdentity = event => JSON.stringify([event.sessionId || '',event.parentToolCallId || '',event.planId || '']);
const receiptIdentity = item => JSON.stringify([item.interaction,item.sessionId || '',item.turnId || '',item.requestId || '',item.parentToolCallId || '']);
function resolveInteraction(state, event, interaction) {
  const field = interaction === 'permission' ? 'permissions' : 'elicitations';
  const pending = state[field];
  let matches = event.requestId == null ? pending : pending.filter(item => String(item.requestId) === String(event.requestId));
  // Broker request IDs are unique. If a replay contains collisions, only a
  // supplied matching scope may disambiguate them; never resolve both by guess.
  if (matches.length > 1 && event.requestId != null) {
    matches = matches.filter(item => ['sessionId','turnId','parentToolCallId'].every(key => event[key] == null || event[key] === item[key]));
    if (matches.length !== 1) return state;
  }
  const outcome = event.type.endsWith('_cancelled') || event.outcome === 'cancelled' || event.action === 'cancel' ? 'cancelled' : 'resolved';
  const previousReceipts = state.items.filter(item => item.type === 'interaction_receipt' && item.interaction === interaction &&
    event.requestId != null && item.requestId === String(event.requestId) &&
    ['sessionId','turnId','parentToolCallId'].every(key => event[key] == null || event[key] === item[key]));
  const sources = matches.length ? matches : event.requestId != null ? [previousReceipts.length === 1 ? previousReceipts[0] : event] : [];
  let items = state.items;
  for (const source of sources) {
    // Deliberate allowlist: no message, answer, option value, schema or raw data.
    const receipt = {type:'interaction_receipt',interaction,outcome,
      sessionId:source.sessionId || event.sessionId || '',turnId:source.turnId || event.turnId || '',
      requestId:String(source.requestId ?? event.requestId ?? ''),parentToolCallId:source.parentToolCallId || event.parentToolCallId || ''};
    const previousDecision = source.type === 'interaction_receipt' && ['allowed','denied','answered','declined','resolved','cancelled'].includes(source.decision) ? source.decision : 'resolved';
    const kind = interaction === 'permission' && event.outcome === 'selected'
      ? list(source.options).find(option => option.optionId === event.optionId)?.kind : null;
    receipt.decision = outcome === 'cancelled' ? 'cancelled'
      : interaction === 'question' && event.action === 'accept' ? 'answered'
      : interaction === 'question' && event.action === 'decline' ? 'declined'
      : ['allow_once','allow_always'].includes(kind) ? 'allowed'
      : ['reject_once','reject_always'].includes(kind) ? 'denied' : previousDecision;
    // Since 3.0.0-rc.151 the journal keeps an accepted answer's fields (lib/acp.js, journalElicitationContent: never a password field, never a
    // field of unknown type), and the receipt carries them with the schema the Agent gave, so the answer's bubble is drawn from the journal
    // after a reload exactly as it was on screen. A journal written before keeps no answer: its receipt stays the line of the flow it was.
    if (receipt.decision === 'answered' && event.content && typeof event.content === 'object' && !Array.isArray(event.content)) {
      receipt.content = { ...event.content };
      // The form's schema: on the request if it is still pending, else as the question's event left it when it arrived — a snapshot that
      // already reports no pending question (the Host's answer to the submission is such a snapshot) must not take the schema away
      // before the resolution's event arrives.
      const schema = source.requestedSchema || source.schema || state.elicitationSchemas?.[String(event.requestId)];
      if (schema && typeof schema === 'object') receipt.schema = schema;
    }
    if (interaction === 'question' && event.requestId != null && state.elicitationSchemas) {
      const { [String(event.requestId)]: answered, ...elicitationSchemas } = state.elicitationSchemas;
      state = { ...state, elicitationSchemas };
    }
    const identity = receiptIdentity(receipt);
    items = upsert(items,item => item.type === 'interaction_receipt' && receiptIdentity(item) === identity,
      item => ({...receipt,key:item?.key || `receipt:${identity}`,seq:event.seq,lastSeq:event.seq}));
  }
  return {...state,items,[field]:pending.filter(item => !matches.includes(item))};
}
export function reduceEvent(previous,event) {
  return reduceReplayEvent(previous,event,null);
}
function reduceReplayEvent(previous, event, context) {
  if (!event || typeof event !== 'object') return previous;
  if (event.type === 'replay') {
    if (!event.reset) return previous;
    if(context)context.toolIndices=null;
    return { ...initialState(), binding: previous.binding, capabilities: previous.capabilities, config: previous.config,
      loading: false, cursor: { generation: event.cursor?.generation || '', seq: 0 } };
  }
  if (!Number.isSafeInteger(event.seq) || event.seq < 1) return previous;
  let state = previous;
  if (event.generation && state.cursor.generation && state.cursor.generation !== event.generation) {
    if(context)context.toolIndices=null;
    state = { ...initialState(), binding: state.binding, config: state.config, capabilities: state.capabilities, loading: false };
  }
  if (event.seq <= state.cursor.seq) return state;
  state = { ...state, cursor: { generation: event.generation || state.cursor.generation, seq: event.seq } };
  const key = itemKey(event), items = state.items;
  const rootEvent = !event.rootSessionId || event.rootSessionId === event.sessionId;
  switch (event.type) {
    case 'queue_snapshot': return rootEvent?{...state,...queueProjection(state,event.queuedMessages,state.cursor)}:state;
    case 'text': return { ...state, items: appendText(items, event, 'assistant') };
    case 'thought': return { ...state, items: appendText(items, event, 'thought') };
    case 'user_message': return { ...state, running: event.inherited===true?state.running:true, items: upsert(items,
      item => item.type === 'user' && requestKey(event) && requestKey(item) === requestKey(event),
      item => ({ ...item, ...event, key: item?.key || key, type: 'user', text: String(event.text || '') })) };
    case 'turn_start': {
      const scope=JSON.stringify([event.sessionId||'',event.turnId||'']);
      // A queued message is admitted at enqueue time, which lands before the
      // previous turn's completion. Promote it to the transcript tail so it
      // appears after that turn's final reply, not interleaved inside it.
      let accepted = null;
      const remaining = [];
      for (const item of items) {
        if (item.type === 'user' && item.delivery === 'queued' && requestKey(event) && requestKey(item) === requestKey(event)) accepted = { ...item, delivery: 'accepted' };
        else remaining.push(item);
      }
      if (accepted) {remaining.push(accepted);if(context)context.toolIndices=null;}
      return { ...state, running: rootEvent&&event.inherited!==true ? true : state.running,
        turns: event.turnId ? {...retirePreviousRunningTurn(state.turns,event.sessionId),[scope]:{...state.turns[scope],status:'running',startSeq:event.seq,startedAt:Number.isFinite(event.ts)?event.ts:null,...(event.initiator==='agent'?{initiator:'agent'}:{})}} : state.turns,
        items: remaining };
    }
    case 'tool_call': case 'tool_call_update': {
      const next=upsertTool(items,event,
        item => {
          // An image opened from a tool row is proven by the tool_call that
          // OPENED the call: keep that event's seq and generation before a
          // later update overwrites `tool.seq` with its own position. An item
          // first seen mid-call (a history page starting at an update) has no
          // opening event to name until its tool_call is recorded.
          const call = item?.callSeq ? { callSeq: item.callSeq, callGeneration: item.callGeneration }
            : event.type === 'tool_call' ? { callSeq: event.seq, callGeneration: event.generation || '' } : {};
          return { ...call, key: item?.key || key, type: 'tool', tool: preserveTerminalEvidence(item?.tool, defined(item?.tool, event)) };
        },context);
      return { ...state, items: joinToolTerminals(next,event,context) };
    }
    case 'permission': {
      if (event.autoResolved) return state;
      // A request that does not say where it acts is about a call the
      // transcript already holds, so that call's own report stands in for it.
      const tool = event.tool || {};
      const call = !tool.locations?.length && tool.rawInput === undefined && tool.toolCallId
        && items.find(item => item.type === 'tool' && item.tool.toolCallId === tool.toolCallId && (!event.sessionId || !item.tool.sessionId || item.tool.sessionId === event.sessionId));
      const request = call ? { ...event, tool: { ...tool,
        ...(call.tool.locations?.length ? { locations: call.tool.locations } : {}),
        ...(call.tool.rawInput !== undefined ? { rawInput: call.tool.rawInput } : {}) } } : event;
      return { ...state, permissions: [...state.permissions.filter(value => value.requestId !== event.requestId), request] };
    }
    case 'permission_resolved': case 'permission_cancelled': return resolveInteraction(state,event,'permission');
    case 'elicitation':
      return event.supported === false ? state : { ...state, elicitations: [...state.elicitations.filter(value => value.requestId !== event.requestId), event],
        ...(event.requestedSchema && typeof event.requestedSchema === 'object' ? { elicitationSchemas: { ...state.elicitationSchemas, [String(event.requestId)]: event.requestedSchema } } : {}) };
    case 'elicitation_resolved': case 'elicitation_cancelled':
      return resolveInteraction(state,event,'question');
    case 'commands': return { ...state, commands: list(event.commands) };
    case 'config': return { ...state, config: event.config || state.config };
    case 'mode': return { ...state, config: event.config || { ...state.config, mode: event.currentModeId,
      modes: { ...state.config.modes, currentModeId: event.currentModeId } } };
    case 'session': return { ...state, binding: { ...state.binding, ...event.session }, config: event.config || state.config,
      capabilities: event.capabilities || state.capabilities };
    case 'session_info': return { ...state, title: event.title ?? state.title,
      ...(event.suggestions !== undefined ? { suggestions: list(event.suggestions) } : {}) };
    case 'usage': {
      if(!rootEvent||event.inherited===true)return state;
      const usage=event.usage||event,scope=event.turnId?JSON.stringify([event.sessionId||'',event.turnId]):null;
      return {...state,usage,turns:scope?{...state.turns,[scope]:{...state.turns[scope],usage}}:state.turns};
    }
    case 'suggestions': return { ...state, suggestions: list(event.suggestions) };
    case 'cursor': {
      if (!event.cursorId) return state;
      return { ...state, cursors: { ...state.cursors, [event.cursorId]: { cursorId: event.cursorId,
        ...(event.capabilities !== undefined ? { capabilities: event.capabilities } : {}),
        ...(event.anchor !== undefined ? { anchor: event.anchor } : {}) } } };
    }
    case 'session_rewound': {
      if (!event.cursorId || !state.cursors || !Object.hasOwn(state.cursors, event.cursorId)) return state;
      const cursors = { ...state.cursors };
      delete cursors[event.cursorId];
      return { ...state, cursors };
    }
    case 'replay_complete': return state;
    case 'token_usage': {
      if(!event.turnId||!event.usage||typeof event.usage!=='object')return state;
      const previous=state.turnTokenUsage?.[event.turnId];
      // A stop response's usage is authoritative; never add event totals to it.
      if(previous?.locked)return state;
      const entry={...accumulateAcpTokenUsage(previous,event.usage,event.model),...(previous?.scope?{scope:previous.scope}:{})};
      const turnTokenUsage={...(state.turnTokenUsage||{}),[event.turnId]:entry};
      const turn=entry.scope?state.turns?.[entry.scope]:null;
      if(!turn||turn.status==='running')return {...state,turnTokenUsage};
      // A late model call (for example a subagent settling after the prompt) still belongs to its turn.
      const tokens=summarizeAcpTokenUsage(entry,state.config?.models?.currentValue||state.config?.model);
      return {...state,turnTokenUsage,turns:{...state.turns,[entry.scope]:{...turn,tokens}}};
    }
    case 'stop': {
      const finished = finishThoughts(items,event);
      const updated = event.submitted === false && requestKey(event)
        ? finished.map(item => item.type === 'user' && requestKey(item) === requestKey(event) ? { ...item, delivery: 'cancelled' } : item) : finished;
      const scope=JSON.stringify([event.sessionId||'',event.turnId||'']);
      const status=event.stopReason==='cancelled'?'cancelled':event.stopReason==='end_turn'||event.stopReason==='completed'?'completed':'interrupted';
      const previousTurn=state.turns[scope];
      const model=state.config?.models?.currentValue||state.config?.model;
      const responseTokens=normalizeTurnUsage(event.response,model);
      const previousUsage=event.turnId?state.turnTokenUsage?.[event.turnId]:null;
      // ACP v2 reports each model call with token_usage and its prompt response carries no usage.
      const tokens=responseTokens||summarizeAcpTokenUsage(previousUsage,model);
      const turnTokenUsage=event.turnId?{...(state.turnTokenUsage||{}),[event.turnId]:{
        ...(previousUsage||emptyAcpTokenUsage()),scope,...(responseTokens?{locked:true}:{})}}:state.turnTokenUsage;
      // How a turn the Agent began ended is said by the Turn's own row (turn-summary-model.js), in words; a row
      // carrying the reason word is for a turn the person began.
      const reasonRow=event.stopReason&&event.stopReason!=='end_turn'&&event.initiator!=='agent';
      // The reason row's text is what the Agent said of the failure when it said something besides its message (kept with the turn by the error event), and otherwise the reason word as before.
      const reasonText=previousTurn?.reason||event.stopReason;
      return { ...state, running: rootEvent&&event.inherited!==true ? event.busy === true || event.pendingTurns > 0 : state.running,
        turnTokenUsage,
        turns: event.turnId ? {...state.turns,[scope]:{...previousTurn,status,stopReason:event.stopReason,endSeq:event.seq,endedAt:Number.isFinite(event.ts)?event.ts:null,usage:previousTurn?.usage||null,tokens:tokens||previousTurn?.tokens||null}} : state.turns,
        items: reasonRow ? [...updated, { ...event, key, type: 'system', text: reasonText }] : updated };
    }
    case 'error': {
      const text = event.message || event.code || '';
      const last = items[items.length - 1];
      // A lost connection is reported twice in quick succession: first the SDK's
      // generic close, then the adapter exit with the SSH stderr. Keep one item,
      // with the fuller report, so the transcript shows one cause, not two walls.
      const merge = event.inherited !== true && last?.type === 'error' && last.inherited !== true && transportFailureKind(text) && transportFailureKind(last.text);
      const item = merge && String(last.text || '').length > text.length ? last : { ...event, key, type: 'error', text };
      const turnEvent = merge && item === last ? last : event;
      const fatal = merge ? !!(event.fatal || last.fatal) : !!event.fatal;
      return { ...state, error: event.inherited===true?state.error:(merge ? item.text || 'Agent error' : text || 'Agent error'), running: event.inherited===true?state.running:fatal ? false : state.running,
        binding: event.inherited!==true&&fatal ? { ...state.binding, status: 'error' } : state.binding,
        // What the Agent said of a failed turn besides its message (`reason`) is kept with the turn, to be its reason row's text when it ends.
        turns: turnEvent.turnId&&typeof turnEvent.reason==='string'&&turnEvent.reason ? {...state.turns,[JSON.stringify([turnEvent.sessionId||'',turnEvent.turnId])]:{...state.turns[JSON.stringify([turnEvent.sessionId||'',turnEvent.turnId])],reason:turnEvent.reason}} : state.turns,
        items: merge ? [...items.slice(0, -1), item] : [...items, item] };
    }
    case 'plan': {
      const identity = planIdentity(event);
      const index = items.findIndex(item => item.type === 'plan' && planIdentity(item) === identity);
      const previous = index >= 0 ? items[index] : null;
      // plan_update replaces the whole plan, including its type: never merge
      // entries/content/path from the snapshot it supersedes.
      const next = {...event,key:previous?.key || key,type:'plan',lastSeq:event.seq};
      if (previous && previous.turnId !== event.turnId) {
        return {...state,items:[...items.filter((_,at)=>at!==index),next]};
      }
      return {...state,items:previous?items.map((item,at)=>at===index?next:item):[...items,next]};
    }
    case 'plan_removed': return {...state,items:items.map(item => item.type === 'plan' && planIdentity(item) === planIdentity(event)
      ? {...item,removed:true,lastSeq:event.seq} : item)};
    case 'notice': return { ...state, items: [...items, { ...event, key, type: 'notice' }] };
    case 'compaction': case 'compaction_chunk': {
      const match = item => item.type === 'compaction' && item.compactionId === event.compactionId && item.sessionId === event.sessionId;
      if (event.type === 'compaction') {
        // The dock needs "this Session has been compacted N times" to explain
        // why context fell from 22% to 3%. Count completed compactions by id:
        // agents emit `completed` twice for one compaction (with and without the
        // summary), and transcript items are paged out of `items` over time.
        // The agents repeat `completed` for one compaction, and the repeat may
        // come without a timestamp: keep the one already known rather than
        // overwriting it with null.
        const stamp = Number.isFinite(event.ts) ? event.ts : null, id = `${event.sessionId || ''}|${event.compactionId}`;
        const compactions = event.status === 'completed' && event.compactionId
          ? { ...state.compactions, [id]: stamp ?? state.compactions?.[id] ?? null }
          : state.compactions;
        return { ...state, compactions, items: upsert(items, match, item => ({ ...item, ...event, key: item?.key || key, type: 'compaction' })) };
      }
      const text = event.content && event.content.type === 'text' ? String(event.content.text || '') : '';
      return { ...state, items: upsert(items, match, item => ({ ...item, key: item?.key || key, type: 'compaction',
        compactionId: item?.compactionId || event.compactionId, summaryText: String(item?.summaryText || '') + text })) };
    }
    case 'subagent': case 'subagent_update': {
      const identity = event.taskId || event.toolUseId || event.agentId || event.sessionId || key;
      const startedAt = Number.isFinite(event.ts) ? event.ts : null;
      return { ...state, items: upsert(items, item => item.type === 'subagent' && item.identity === identity,
        item => ({ key: item?.key || key, type: 'subagent', identity, _key: identity,
          parentToolCallId: event.parentToolCallId || item?.parentToolCallId,
          startedAt: item?.startedAt ?? startedAt,
          subagent: defined(item?.subagent, event) })) };
    }
    case 'state': {
      const value = typeof event.state === 'object' ? event.state?.state : event.state;
      const running = ['running', 'working', 'requires_action', 'requires-action'].includes(value) ? true : ['idle', 'unknown'].includes(value) ? false : state.running;
      const finished = value === 'idle' ? finishThoughts(items,event) : items;
      // A state is the Session's latest status, not one status per Turn. Keep one
      // item, but move it to this event's position with this event's key: keeping
      // the first state's key and slot made the latest completed Turn's summary
      // anchor to an old position and hid its process before the Turn itself.
      const previous = finished.find(item => item.type === 'state' && item.sessionId === event.sessionId);
      const stateItems = [...previous ? finished.filter(item => item !== previous) : finished, { ...event, key, type: 'state' }];
      if(previous && context)context.toolIndices=null;
      // Codex's ACP v2 child sessions report their own running/idle state as a `state_update`
      // with the child's sessionId, while announcing the child with `subagent_update`. Carry
      // that state into the matching sub-agent; without it a finished child stays 'running'.
      const child = event.sessionId && stateItems.some(item => item.type === 'subagent' && item.subagent?.sessionId === event.sessionId);
      const childState = child ? { ...(event.state && typeof event.state === 'object' ? event.state : { state: event.state }),
        ...(Array.isArray(event.background) ? { background: event.background } : {}),
        ...(event.stopReason !== undefined ? { stopReason: event.stopReason } : {}),
        ...(event.error !== undefined ? { error: event.error } : {}) } : null;
      const nextItems = child ? stateItems.map(item => item.type === 'subagent' && item.subagent?.sessionId === event.sessionId
        ? { ...item, subagent: { ...item.subagent, ...(Number.isFinite(event.ts) ? { ts: event.ts } : {}), state: childState } } : item) : stateItems;
      return { ...state, running: rootEvent&&event.inherited!==true ? running : state.running, items: nextItems };
    }
    case 'terminal': {
      let joined=false;
      const next=items.map(item=>{
        if(!toolOwnsTerminal(item,event))return item;
        joined=true;return {...item,tool:mergeTerminalRecord(item.tool,event)};
      });
      if(joined)return {...state,items:next};
      return { ...state, items: upsert(items, item => item.type === 'terminal_event' && item.terminalId === event.terminalId && item.sessionId === event.sessionId,
        item => ({ ...defined(item, event), key: item?.key || key, type: 'terminal_event',
          output: event.chunk ? String(item?.output || '') + String(event.output || '') : String(event.output ?? item?.output ?? '') })) };
    }
    case 'session_message': {
      const match = item => item.type === 'session_message' && item.messageId && item.messageId === event.messageId && item.sessionId === event.sessionId;
      return { ...state, items: upsert(items, match, item => ({ ...defined(item, event), key: item?.key || key, type: 'session_message',
        text: event.chunk ? String(item?.text || '') + String(event.text || '') : String(event.text || '') })) };
    }
    // Internal acknowledgements and transport notices: the Host and queue
    // snapshot already carry any visible effect. They are not transcript rows.
    case 'request_ack': case 'steering_result': case 'title': case 'lifecycle': return state;
    default: return { ...state, items: [...items, { ...event, key, type: 'native_event', event }] };
  }
}
export function replay(events, snapshot, previous = initialState()) {
  let state = { ...initialState(), binding: previous.binding, capabilities: previous.capabilities, config: previous.config,
    queuedMessages:previous.queuedMessages||[],queueCursor:previous.queueCursor||{generation:'',seq:0},loading: false };
  const ordered=events.slice().sort((a, b) => a.seq - b.seq),context={toolIndices:null};
  for(let index=0;index<ordered.length;index++){
    const first=ordered[index];
    // appendText already coalesces adjacent chunks. Replay the whole run once
    // instead of copying the growing items array for every network fragment.
    // The first event owns identity/key/append semantics; the last owns cursor
    // and lastSeq. Any boundary falls back to the authoritative reducer.
    if((first?.type==='text'||first?.type==='thought')&&Number.isSafeInteger(first.seq)&&first.seq>state.cursor.seq){
      let end=index+1,text=String(first.text||'');
      while(end<ordered.length){
        const next=ordered[end],previousEvent=ordered[end-1];
        if(next?.type!==first.type||!sameOrigin(next,first)||next.generation!==first.generation||next.append===false||
          !Number.isSafeInteger(next.seq)||next.seq<=previousEvent.seq)break;
        text+=String(next.text||'');end++;
      }
      if(end>index+1){
        state=reduceReplayEvent(state,{...first,text},context);
        const last=ordered[end-1],items=state.items,item=items.at(-1);
        state={...state,cursor:{generation:last.generation||state.cursor.generation,seq:last.seq},
          items:[...items.slice(0,-1),{...item,lastSeq:last.seq}]};
        index=end-1;continue;
      }
    }
    state=reduceReplayEvent(state,first,context);
  }
  // A page that speaks for the conversation only (`snapshot` null) leaves the
  // owner's state as the reader holds it — and brings no opinion on whether the
  // owner is busy, which is not the journal's to say: an open turn stays open.
  return applySnapshot(state, snapshot || (previous.binding ? { ...previous.binding, busy: undefined } : {}));
}
