import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {readClaudeSessionHistory} from './claude-session-history.js';
import {acpHistoryRecords,captureAcpHistoryCut,contextAttachmentName,contextBootstrapText,contextSnapshotBytes,historyRecordsFromNdjson,readContextSnapshot,storedHistoryRecords,writeContextSnapshot} from './session-context.js';
import {normalizeBackend} from './config.js';
import {error} from './ssh.js';

const COPY_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const failure=e=>({code:e.code||'session_copy_failed',message:String(e.message||e)});
const publicContext=op=>({operationId:op.operationId,sourceDshSessionId:op.sourceDshSessionId,sourceId:op.source.id,sourceSessionId:op.source.sessionId,
  sourceKind:op.snapshot.sourceKind,records:op.snapshot.records,parts:op.snapshot.parts,ancestors:[...(op.ancestors||[])]});

/** Durable, source-state-independent history copies and lazy prompt publication. */
export function createSessionCopyActions({ctx,stateDir,store,runtime,bindings,configuration,workspaces,sessionBackend,files,ssh,active,track}) {
  const tasks=new Map(),handles=new Map(),publications=new Map(),deliveryScans=new Map(),deliveryStates=new Map();let disposed=false;
  const assertActive=()=>{if(disposed)throw error('host_stopped','Context-copy service is disposed');active();};
  const directory=operationId=>join(stateDir,'context-copies',operationId);
  async function commit(op,phase,patch={}) {
    const next={...op,...patch,phase:phase||op.phase,updatedAt:Date.now()};await store.saveCopy(next);return next;
  }
  async function sourceHeader(id) {
    const live=ctx.sessions.get(id);if(live)return structuredClone(live.header);
    if(!ctx.get('sessionQuery')?.inspectSession)throw error('context_native_unavailable','Public SessionQuery is required to read the source Session header');
    return ctx.sessionQuery.inspectSession(id,session=>structuredClone(session.header));
  }
  function environmentFor(workspaceId) {
    workspaces.assertAvailable(workspaceId);
    const workspace=configuration.snapshot().workspaces.find(value=>value.id===workspaceId);
    if(!workspace)throw error('workspace_removed','The copied Session workspace was removed; the context snapshot is retained');
    const nativeWorkspace=ctx.workspaceRegistry.get(workspace.shellWorkspaceId);
    if(!nativeWorkspace)throw error('workspace_removed','The native workspace for the copied Session is unavailable');
    return{workspace,nativeWorkspace};
  }
  async function* withAncestors(op,current) {
    const seen=new Set([op.operationId]);
    for(const ancestorId of op.ancestors||[]){
      if(seen.has(ancestorId))throw error('context_lineage_cycle','Context-copy ancestry contains a cycle');seen.add(ancestorId);
      const ancestor=await readContextSnapshot(directory(ancestorId));
      yield* storedHistoryRecords(ancestor);
    }
    yield* current;
  }
  async function adoptSnapshot(op) {
    const snapshot=await readContextSnapshot(directory(op.operationId)),source=snapshot.manifest.source;
    if(source.sourceSessionId!==op.source.sessionId||JSON.stringify(source.ancestors||[])!==JSON.stringify(op.ancestors||[]))throw error('context_snapshot_mismatch','The existing context package belongs to another source or lineage');
    if(!['claude-session','acp-journal'].includes(source.sourceKind)||!Number.isSafeInteger(snapshot.manifest.stats?.records)||snapshot.manifest.stats.records<1||!Number.isSafeInteger(snapshot.manifest.stats.bytes))throw error('context_snapshot_unreadable','The existing context package has invalid statistics');
    return commit(op,'snapshotCreated',{snapshot:{sourceKind:source.sourceKind,records:snapshot.manifest.stats.records,parts:snapshot.manifest.files.filter(file=>file.name.startsWith('history-')).length,bytes:snapshot.manifest.stats.bytes},error:null});
  }
  async function makeSnapshot(op) {
    try{return await adoptSnapshot(op);}catch(e){if(e.code!=='context_snapshot_not_found')throw e;}
    let sourceKind='acp-journal',cut=op.source.acpCut,records;
    if(op.source.agent==='claude'){
      try{
        const remote=await readClaudeSessionHistory({ssh,profile:configuration.profile(op.profileId),agentSessionId:op.source.sessionId,remoteCwd:op.source.remotePath});
        sourceKind='claude-session';cut=remote.cut;records=historyRecordsFromNdjson(remote.ndjson);
      }catch(e){ctx.logger.warn('Direct Claude history unavailable; using the strictly validated local ACP journal: %s',e.code||'remote_history_failed');}
    }
    if(!records){
      if(!op.source.acpCut){const acpCut=await captureAcpHistoryCut(runtime.store,op.source.id);op=await commit(op,'accepted',{source:{...op.source,acpCut}});}
      cut=op.source.acpCut;records=acpHistoryRecords(runtime.store,{id:op.source.id,cut});
    }
    const snapshot=await writeContextSnapshot({directory:directory(op.operationId),records:withAncestors(op,records),source:{sourceKind,sourceSessionId:op.source.sessionId,cut,ancestors:[...(op.ancestors||[])]}});
    return commit(op,'snapshotCreated',{snapshot:{sourceKind,records:snapshot.manifest.stats.records,parts:snapshot.manifest.files.filter(file=>file.name.startsWith('history-')).length,bytes:snapshot.manifest.stats.bytes},error:null});
  }
  async function initialOperation(sessionId,operationId) {
    const resolved=await sessionBackend(sessionId,{capture:false});
    if(!resolved.remote||!resolved.backend||resolved.backend.type==='dsh')throw error('backend_not_acp','Only an established remote ACP Session can be copied');
    const state=resolved.binding;if(!state?.id||!state.sessionId)throw error('context_history_missing','This Session has no persisted remote history binding');
    const live=runtime.get(state.id),acpCut=live?await captureAcpHistoryCut(runtime.store,state.id,{liveState:live}):null;
    const header=await sourceHeader(sessionId),ancestors=[...(resolved.contextCopy?.ancestors||[]),...(resolved.contextCopy?[resolved.contextCopy.operationId]:[])];
    return{operationId,sourceDshSessionId:sessionId,childDshSessionId:randomUUID(),phase:'accepted',createdAt:Date.now(),
      source:{id:state.id,sessionId:state.sessionId,agent:state.agent,remotePath:state.remotePath,acpCut},
      workspaceId:resolved.workspace.id,profileId:resolved.workspace.profileId,cwd:resolved.cwd,configuredRemotePath:resolved.binding.configuredRemotePath,
      backend:normalizeBackend(resolved.backend),agentPath:resolved.agentPath||state.agentPath||'',agentPreset:header.agentPreset||'',ancestors,error:null};
  }
  function assertBlankNative(native,childId) {
    if(!native||native.id!==childId||native.header?.isSeeded!==false||typeof native.snapshotEvents!=='function'||native.snapshotEvents().length)throw error('context_native_mismatch','The copied native Session is missing or is no longer blank');
    const agent=ctx.get('agents')?.get?.(childId);if(agent?.inbox?.hasPending)throw error('context_native_mismatch','The copied native Session has pending inbox input');
  }
  async function runCopy(op,permitted) {
    assertActive();if(!permitted())throw error('remote_access_denied','Session access was revoked before history copying');
    if(op.phase==='completed')return{ok:true,sessionId:op.childDshSessionId,context:publicContext(op),recovered:true};
    if(op.phase==='accepted')op=await makeSnapshot(op);
    assertActive();environmentFor(op.workspaceId);
    let native=ctx.sessions.get(op.childDshSessionId);
    if(!native){
      const persisted=await ctx.get('sessionPersistence')?.stat(op.childDshSessionId);
      if(persisted)await ctx.sessionController.resolveAgent(op.childDshSessionId);
      else{
        if(!ctx.get('agents')?.create)throw error('context_native_unavailable','Public AgentFactory is required to create the copied Session');
        const handle=await ctx.agents.create({sessionId:op.childDshSessionId,meta:{cwd:op.cwd,...(op.agentPreset?{agentPreset:op.agentPreset}:{})},setup:(_agentCtx,agent)=>{
          if(agent.inbox.hasPending)throw error('context_native_input_pending','The copied native Session must remain blank until its remote Agent starts');
        }});
        try{assertActive();}catch(e){try{await handle.dispose();}catch(cleanupError){e.details={...(e.details||{}),cleanupError:failure(cleanupError)};}throw e;}
        handles.set(op.childDshSessionId,handle);
      }
      native=ctx.sessions.get(op.childDshSessionId);
    }
    assertBlankNative(native,op.childDshSessionId);
    if(op.phase==='snapshotCreated')op=await commit(op,'nativeCreated');
    assertActive();if(!permitted())throw error('remote_access_denied','Session access was revoked before native publication');
    const current=environmentFor(op.workspaceId);await current.nativeWorkspace.attachSession(op.childDshSessionId);await ctx.sessions.flush(native);
    const selected=await bindings.bindCopy({sessionId:op.childDshSessionId,workspaceId:op.workspaceId,profileId:op.profileId,cwd:op.cwd,
      configuredRemotePath:op.configuredRemotePath,backend:op.backend,agentPath:op.agentPath,contextCopy:publicContext(op)});
    if(!selected||selected.contextCopy?.operationId!==op.operationId)throw error('binding_conflict','The copied Session binding was not retained');
    if(op.phase!=='bound')op=await commit(op,'bound');
    op=await commit(op,'completed',{error:null});
    return{ok:true,sessionId:op.childDshSessionId,context:publicContext(op)};
  }
  function copyToNew(args,permitted=()=>true) {
    assertActive();const sessionId=args?.sessionId,operationId=args?.operationId;
    if(typeof sessionId!=='string'||!sessionId||typeof operationId!=='string'||!COPY_ID.test(operationId))return Promise.reject(error('invalid_operation_id','sessionId and a stable operationId (1–128 safe characters) are required'));
    if(tasks.has(operationId))return tasks.get(operationId);
    const task=(async()=>{
      await store.load();let op=store.copy(operationId);
      if(op&&op.sourceDshSessionId!==sessionId)throw error('copy_operation_conflict','This operationId belongs to another source Session');
      if(!op){op=await initialOperation(sessionId,operationId);op=await commit(op,'accepted');}
      try{return await runCopy(op,permitted);}
      catch(e){
        const latest=store.copy(operationId)||op;try{await commit(latest,latest.phase,{error:failure(e)});}catch(persistenceError){e.details={...(e.details||{}),persistenceError:failure(persistenceError)};}
        throw e;
      }
    })();
    tasks.set(operationId,task);task.finally(()=>{if(tasks.get(operationId)===task)tasks.delete(operationId);}).catch(()=>{});
    return track?track(task):task;
  }
  async function publicationFor(opId,sessionId,permitted) {
    assertActive();const snapshot=await readContextSnapshot(directory(opId));
    const receipts=new Map(),ordered=[...snapshot.manifest.files].sort((a,b)=>(a.name==='manifest.json')-(b.name==='manifest.json'));
    for(const file of ordered){
      assertActive();if(!permitted())throw error('remote_access_denied','Session access was revoked before context publication');
      const input={sessionId,uploadId:file.uploadId,name:file.name,type:'remote_file',version:'sha256:'+file.sha256,size:file.size};
      let receipt;
      try{receipt=(await files.verifyAttachment(input)).attachment;}
      catch(e){if(e.code!=='file_not_found')throw e;}
      if(!receipt){
        const bytes=await contextSnapshotBytes(snapshot,file);
        receipt=(await files.uploadAttachment({sessionId,uploadId:file.uploadId,name:file.name},bytes,{beforeWrite:()=>{
          if(!permitted())throw error('remote_access_denied','Session access was revoked before context upload');
        }})).attachment;
      }
      if(receipt?.version!==input.version||receipt.size!==input.size||typeof receipt.remotePath!=='string'||!receipt.remotePath.startsWith('/'))throw error('context_publication_invalid','Published context file did not match its immutable descriptor');
      receipts.set(file.name,receipt);
    }
    const manifest=receipts.get('manifest.json'),overview=(await contextSnapshotBytes(snapshot,snapshot.manifest.files.find(file=>file.name==='overview.txt'))).toString('utf8');
    assertActive();return{type:'text',name:contextAttachmentName(opId),text:contextBootstrapText({snapshot,manifestPath:manifest.remotePath,overview})};
  }
  async function publish(operationId,sessionId,permitted) {
    assertActive();if(publications.has(operationId))return publications.get(operationId);
    const task=publicationFor(operationId,sessionId,permitted);
    publications.set(operationId,task);
    try{const result=await task;publications.set(operationId,result);return result;}
    catch(e){publications.delete(operationId);throw e;}
  }
  async function hasDelivered(acpId,operationId) {
    const key=acpId+'|'+operationId;
    if(deliveryScans.has(key))return deliveryScans.get(key);
    const scan=(async()=>{
      const state=deliveryStates.get(key)||{cursor:0,delivered:false,markerSeq:0,candidates:new Set()};
      const marker=contextAttachmentName(operationId);
      for await(const event of runtime.store.streamEvents(acpId,{sinceSeq:state.cursor})){
        state.cursor=Math.max(state.cursor,event.seq);
        if(event.type==='user_message'&&event.attachments?.some(file=>file.name===marker)){
          state.candidates.add(JSON.stringify([event.requestId||'',event.turnId||'']));state.markerSeq=event.seq;
        }else if(event.type==='turn_start'&&event.submitted===true&&state.candidates.has(JSON.stringify([event.requestId||'',event.turnId||'']))){
          state.delivered=true;state.markerSeq=event.seq;
        }else if(event.type==='user_message'&&/^\/(clear|compact)(?:\s|$)/.test(String(event.text||'').trim())&&event.seq>state.markerSeq){
          state.delivered=false;state.candidates.clear();
        }
      }
      if(disposed)throw error('host_stopped','Context-copy service is disposed');deliveryStates.set(key,state);return state.delivered;
    })();
    deliveryScans.set(key,scan);
    try{return await scan;}finally{deliveryScans.delete(key);}
  }
  async function promptAttachments({session,resolved,args,attachments,permitted=()=>true}) {
    assertActive();const selected=await bindings.get(resolved.sessionId),context=selected?.contextCopy;
    if(!context?.operationId||!resolved.binding?.id)return attachments;
    const requestId=String(args.requestId||''),priorAdmission=!!requestId&&session.nativeContentFor?.({requestId,generation:session.generation})!==undefined;
    // Slash commands never consume the one-time historical bootstrap. A retry
    // with durable native admission is the sole exception: its bytes cannot change.
    if(!priorAdmission&&String(args.text||'').trim().startsWith('/'))return attachments;
    if(!priorAdmission&&await hasDelivered(resolved.binding.id,context.operationId))return attachments;
    if(attachments.length>=16)throw error('attachment_limit_with_context','At most 15 user attachments are accepted when the historical bootstrap is attached');
    const bootstrap=await publish(context.operationId,resolved.sessionId,permitted);assertActive();
    const textBytes=attachments.reduce((sum,file)=>sum+(file?.type==='text'?Buffer.byteLength(String(file.text||'')):0),0);
    if(textBytes+Buffer.byteLength(bootstrap.text)>1024*1024)throw error('attachment_text_limit_with_context','User text attachments plus the historical bootstrap exceed 1 MiB');
    return[...attachments,{...bootstrap}];
  }
  async function dispose() {
    if(disposed)return;disposed=true;
    const results=await Promise.allSettled([...handles.values()].map(handle=>handle.dispose()));handles.clear();publications.clear();deliveryStates.clear();deliveryScans.clear();
    const failures=results.filter(result=>result.status==='rejected');if(failures.length)throw new AggregateError(failures.map(result=>result.reason),'Copied native Session cleanup failed');
  }
  return{copyToNew,promptAttachments,dispose};
}
