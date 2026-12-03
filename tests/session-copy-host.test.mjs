import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
const installed=!!process.versions.electron&&!!process.env.DSH_INSTALL_DIR;
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
if(!installed){
  test('context-copy Host contracts run against installed DSH',()=>{
    const env={...process.env,ELECTRON_RUN_AS_NODE:'1'};delete env.NODE_TEST_CONTEXT;
    const result=spawnSync(process.env.DSH_NODE_EXECUTABLE,[fileURLToPath(import.meta.url)],{env,encoding:'utf8',timeout:60000});
    assert.equal(result.status,0,result.stdout+result.stderr);process.stdout.write(result.stdout);
  });
}else{
  registerHooks({resolve(specifier,context,next){return next(specifier,specifier.startsWith('@deepseek-ai/')||specifier==='zod'?{...context,parentURL:pathToFileURL(process.env.DSH_INSTALL_DIR+'/package.json').href}:context);}});
  const [{Context},{SessionStore},{SessionProjectionRegistry},{SessionQueryEngine},{AgentRegistry},{AgentLoop},storage,storageJson,storageDomain,persistence,{WorkspaceRegistry},{AcpStore},{ACP_AGENTS},{AcpSession},{runtimeOptions},{SessionActionStore},{BackendBindings},{createSessionCopyActions},{contextAttachmentName,readContextSnapshot}]=await Promise.all([
    import('@deepseek-ai/cordis'),import('@deepseek-ai/dsh-session'),import('@deepseek-ai/dsh-session-projection'),import('@deepseek-ai/dsh-session-query'),import('@deepseek-ai/dsh-agent'),import('@deepseek-ai/dsh-agent-loop'),import('@deepseek-ai/dsh-storage'),import('@deepseek-ai/dsh-storage-json'),import('@deepseek-ai/dsh-storage-domain'),import('@deepseek-ai/dsh-session-persistence-jsonl'),import('@deepseek-ai/dsh-workspace'),import('../lib/acp-store.js'),import('../lib/acp-core.js'),import('../lib/acp.js'),import('../lib/workspace-backend.js'),import('../lib/session-action-store.js'),import('../lib/bindings.js'),import('../lib/session-copy.js'),import('../lib/session-context.js')
  ]);
  async function fixture(t,{agent='claude'}={}){
    const directory=await mkdtemp(join(tmpdir(),'rssh-copy-host-')),cwd=join(directory,'workspace');await mkdir(cwd);
    const root=new Context();await root.plugin(SessionStore);await root.plugin(SessionProjectionRegistry);
    await root.plugin(persistence,{root:join(directory,'native-logs'),compression:'none'});
    await root.plugin(storage.Storage);await root.plugin(storageJson,{root:join(directory,'native-storage')});await root.plugin(storageDomain,{backend:'json'});
    await root.plugin(WorkspaceRegistry);await root.plugin(AgentRegistry);root.provide('llm',{stream(){throw Error('native model must not run');}});root.provide('tools',{list:()=>[]});root.provide('systemPrompt',{variable:()=>()=>{}});
    await root.plugin(AgentLoop,{agents:[],maxParallelToolCalls:1});await root.plugin(SessionQueryEngine);
    const nativeWorkspace=await root.workspaceRegistry.create(cwd,'remote');
    const workspace={id:'w',profileId:'p',title:'remote',remotePath:'/remote',mirrorPath:cwd,shellWorkspaceId:nativeWorkspace.id};
    const profile={id:'p',name:'fixture',host:'fixture.invalid',user:'fixture',port:22,authMethod:'key',remoteRoot:'~'};
    const configuration={snapshot:()=>({workspaces:[workspace]}),profile:()=>profile};
    const store=new AcpStore({storePath:join(directory,'sessions.json')}),actions=new SessionActionStore(join(directory,'session-actions.json')),bindings=new BackendBindings(join(directory,'bindings.json'));
    const agentPath='/custom/'+agent,backend=agent==='pi'?{type:'pi',permission:'default',model:'pi-model',modeId:'',remoteRuntimeDir:'~/pi-runtime'}:agent==='codex'?{type:'codex',permission:'acceptEdits',model:'codex-model',modeId:'codex-mode',remoteRuntimeDir:'~/codex-runtime'}:{type:'claude',permission:'plan',model:'claude-model',modeId:'plan',remoteRuntimeDir:'~/claude-runtime'};
    const state={id:'source-acp',sessionId:'remote-source',agent,remotePath:'/remote',configuredRemotePath:'/remote',agentPath,status:'error',closedAt:1};
    const append=(id,seq,type,data={})=>store.appendEvent(id,{eventVersion:1,generation:'g',sessionId:'remote-'+id,seq,type,...data});
    append('source-acp',1,'user_message',{text:'remember the frozen source',turnId:'t1',requestId:'r1',delivery:'accepted'});
    append('source-acp',2,'turn_start',{turnId:'t1',requestId:'r1',submitted:true});append('source-acp',3,'text',{text:'source answer',turnId:'t1',append:true});
    append('source-acp',4,'stop',{turnId:'t1',requestId:'r1',submitted:true,stopReason:'error',busy:false,pendingTurns:0});
    const sourceHandle=await root.agents.create({sessionId:'source-native',meta:{cwd,agentPreset:'fixture'}}),native=sourceHandle.agent.session;
    const resolved={sessionId:native.id,remote:true,archived:true,workspace,backend,binding:state,cwd,remoteCwd:'/remote',agentPath};
    const sessionBackend=async id=>{if(id===native.id)return resolved;const selected=await bindings.get(id);if(!selected)throw Error('unknown child');return{sessionId:id,remote:true,workspace,backend:selected.backend,binding:{id:'child-acp',sessionId:'remote-child',agent,remotePath:'/remote',configuredRemotePath:'/remote',status:'ready'},cwd,remoteCwd:'/remote',agentPath:selected.agentPath,contextCopy:selected.contextCopy};};
    const calls={create:0,uploads:[],verifies:0,directReads:0};let permit=true,missing=true,direct=null,stopped=false;
    const files={
      verifyAttachment:async input=>{calls.verifies++;if(missing)throw Object.assign(Error('missing'),{code:'file_not_found'});return{attachment:{...input,remotePath:'/remote/.dsh-attachments/'+input.uploadId+'/'+input.name}};},
      uploadAttachment:async(input,bytes,{beforeWrite})=>{await beforeWrite();if(!permit)throw Object.assign(Error('revoked'),{code:'remote_access_denied'});calls.uploads.push({input,bytes});return{attachment:{type:'remote_file',uploadId:input.uploadId,name:input.name,version:'sha256:'+(await import('node:crypto')).createHash('sha256').update(bytes).digest('hex'),size:bytes.length,remotePath:'/remote/.dsh-attachments/'+input.uploadId+'/'+input.name}};}
    };
    const ssh={run:async()=>{calls.directReads++;if(direct)return{stdout:JSON.stringify(direct)};throw Object.assign(Error('offline'),{code:'ssh_connection_failed'});}};
    const options={ctx:root,stateDir:directory,store:actions,runtime:{store,get:()=>undefined},bindings,configuration,workspaces:{assertAvailable(){}},sessionBackend,files,ssh,active(){if(stopped)throw Object.assign(Error('stopped'),{code:'host_stopped'});},track:task=>task};
    let service=createSessionCopyActions(options);
    t.after(async()=>{await service.dispose();await sourceHandle.dispose();await root.fiber.dispose();await rm(directory,{recursive:true,force:true});});
    return{directory,root,store,actions,bindings,native,resolved,backend,calls,options,append,get service(){return service},set service(value){service=value},setMissing(value){missing=value},setPermit(value){permit=value},createService:()=>createSessionCopyActions(options),setDirect(value){direct=value},setStopped(value){stopped=value},sourceHandle};
  }
  test('cold failed archived source creates one blank child with frozen backend and idempotent recovery',async t=>{
    const f=await fixture(t),first=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-one'});
    assert.equal(first.ok,true);assert.equal(first.context.sourceKind,'acp-journal');assert.equal(first.context.records,3);
    const child=f.root.sessions.get(first.sessionId);assert.ok(child);assert.equal(child.header.isSeeded,false);assert.equal(child.snapshotEvents().length,0);
    const selected=await f.bindings.get(child.id);assert.equal(selected.backend.permission,'plan');assert.equal(selected.agentPath,'/custom/claude');assert.equal(selected.contextCopy.operationId,'copy-one');
    assert.equal((await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-one'})).sessionId,child.id);
    const restarted=f.createService();assert.equal((await restarted.copyToNew({sessionId:f.native.id,operationId:'copy-one'})).sessionId,child.id);await restarted.dispose();
    await assert.rejects(f.service.copyToNew({sessionId:'another',operationId:'copy-one'}),{code:'copy_operation_conflict'});
  });
  for(const agent of Object.keys(ACP_AGENTS))test(`every registered remote Agent copies history and preserves its launch/prompt contract: ${agent}`,async t=>{
    const f=await fixture(t,{agent}),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-'+agent});
    assert.equal(created.context.sourceKind,'acp-journal');assert.equal(created.context.records,3);assert.equal(f.calls.directReads,agent==='claude'?1:0,'only Claude attempts provider-native JSONL');
    const child=f.root.sessions.get(created.sessionId),selected=await f.bindings.get(child.id),resolved=await f.options.sessionBackend(child.id);
    assert.equal(child.snapshotEvents().length,0);assert.deepEqual(selected.backend,f.backend);assert.equal(selected.agentPath,'/custom/'+agent);
    const launch=runtimeOptions(resolved,f.options.configuration.profile());assert.equal(launch.agent,agent);assert.equal(launch.permission,f.backend.permission);assert.equal(launch.model,f.backend.model);assert.equal(launch.modeId,f.backend.modeId);assert.equal(launch.remoteRuntimeDir,f.backend.remoteRuntimeDir);assert.equal(launch.agentPath,'/custom/'+agent);
    const attachments=await f.service.promptAttachments({session:{generation:'g'},resolved,args:{requestId:'prompt-'+agent,text:'continue'},attachments:[],permitted:()=>true});
    const prepared=AcpSession.prototype.preparePrompt.call({capabilities:{agentCapabilities:{promptCapabilities:{image:false,embeddedContext:false}}}},'continue',{attachments});
    assert.equal(prepared.prompt.length,2);assert.equal(prepared.prompt[1].type,'text');assert.match(prepared.prompt[1].text,/remember the frozen source/);assert.equal(prepared.attachments[0].name,contextAttachmentName('copy-'+agent));
    const directory=join(f.directory,'context-copies','copy-'+agent),before=await readContextSnapshot(directory);
    await f.actions.saveCopy({...f.actions.copy('copy-'+agent),phase:'accepted'});await rm(f.store.historyPath('source-acp'),{force:true});f.setDirect(null);
    const restarted=f.createService(),recovered=await restarted.copyToNew({sessionId:f.native.id,operationId:'copy-'+agent});await restarted.dispose();
    assert.equal(recovered.sessionId,child.id);assert.deepEqual((await readContextSnapshot(directory)).manifest,before.manifest,'every provider adopts its completed snapshot without the source journal');
  });
  test('native publication failure recovers the same child and immutable snapshot',async t=>{
    const f=await fixture(t),original=f.bindings.bindCopy.bind(f.bindings);let fail=true;
    f.bindings.bindCopy=async record=>{if(fail)throw Object.assign(Error('injected'),{code:'binding_failed'});return original(record);};
    await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-recover'}),{code:'binding_failed'});
    const op=f.actions.copy('copy-recover');assert.equal(op.phase,'nativeCreated');const childId=op.childDshSessionId;fail=false;
    const result=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-recover'});assert.equal(result.sessionId,childId);assert.equal(f.root.sessions.get(childId).snapshotEvents().length,0);
  });
  test('recovery rejects an adopted child that acquired native events before binding',async t=>{
    const f=await fixture(t),original=f.bindings.bindCopy.bind(f.bindings);f.bindings.bindCopy=async()=>{throw Object.assign(Error('injected'),{code:'binding_failed'});};
    await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-not-blank'}),{code:'binding_failed'});
    const op=f.actions.copy('copy-not-blank'),child=f.root.sessions.get(op.childDshSessionId);child.append('turn/start',{turn:1});
    f.bindings.bindCopy=original;await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-not-blank'}),{code:'context_native_mismatch'});
    assert.equal(await f.bindings.get(child.id),null);
  });
  test('a late native create is disposed after service teardown',async t=>{
    const f=await fixture(t),gate=deferred(),started=deferred(),create=f.root.agents.create.bind(f.root.agents);
    f.root.agents.create=async(...args)=>{started.resolve();await gate.promise;return create(...args);};
    const task=f.service.copyToNew({sessionId:f.native.id,operationId:'copy-late-create'});await started.promise;
    const childId=f.actions.copy('copy-late-create').childDshSessionId;f.setStopped(true);await f.service.dispose();gate.resolve();
    await assert.rejects(task,{code:'host_stopped'});assert.equal(f.root.sessions.get(childId),undefined);
  });
  test('first ordinary prompt publishes manifest last, started marker stops duplication, retries preserve bytes, clear rearms',async t=>{
    const f=await fixture(t),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-prompt'}),resolved=await f.options.sessionBackend(created.sessionId);
    const session={generation:'g',nativeContentFor:()=>undefined},args={requestId:'request-one',text:'continue'};
    const attachments=await f.service.promptAttachments({session,resolved,args,attachments:[],permitted:()=>true});
    assert.equal(attachments.length,1);assert.equal(attachments[0].type,'text');assert.match(attachments[0].text,/remember the frozen source/);assert.match(attachments[0].text,/manifest\.json/);
    assert.equal(f.calls.uploads.at(-1).input.name,'manifest.json');const marker=contextAttachmentName('copy-prompt'),text=attachments[0].text;
    assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'slash',text:'/status'},attachments:[],permitted:()=>true})).length,0);
    f.append('child-acp',1,'user_message',{text:'continue',requestId:'request-one',turnId:'t1',attachments:[{name:marker}]});
    assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'second',text:'next'},attachments:[],permitted:()=>true})).length,1,'admission alone does not prove submission');
    f.append('child-acp',2,'turn_start',{requestId:'request-one',turnId:'t1',submitted:true});
    assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'second',text:'next'},attachments:[],permitted:()=>true})).length,0);
    const admitted={...session,nativeContentFor:({requestId})=>requestId==='request-one'?[{type:'text',text:'admitted'}]:undefined};
    const retry=await f.service.promptAttachments({session:admitted,resolved,args,attachments:[],permitted:()=>true});assert.equal(retry[0].text,text);
    f.append('child-acp',3,'user_message',{text:'/clear',requestId:'clear',turnId:'clear'});f.setMissing(false);
    assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'after-clear',text:'new question'},attachments:[],permitted:()=>true})).length,1);
    const uploads=f.calls.uploads.length,restarted=f.createService();
    await restarted.promptAttachments({session,resolved,args:{requestId:'after-clear-2',text:'again'},attachments:[],permitted:()=>true});
    assert.equal(f.calls.uploads.length,uploads,'query-first restart verifies instead of reuploading');await restarted.dispose();
  });
  test('cold native source metadata is read through SessionQuery without restoring its Agent',async t=>{
    const f=await fixture(t),sourceId=f.native.id;await f.root.sessions.flush(f.native);await f.sourceHandle.dispose();assert.equal(f.root.sessions.get(sourceId),undefined);
    const result=await f.service.copyToNew({sessionId:sourceId,operationId:'copy-cold-header'});
    assert.ok(f.root.sessions.get(result.sessionId));assert.equal(f.root.sessions.get(sourceId),undefined,'copying must not mount the old native Agent');
  });
  test('direct Claude session records are preferred and copy-of-copy includes ancestor history',async t=>{
    const f=await fixture(t),ndjson=JSON.stringify({version:1,id:'claude-u',role:'user',uuid:'claude-u',timestamp:'2026-01-01T00:00:00Z',blocks:[{type:'text',text:'provider-only fact'}]})+'\n';
    f.setDirect({ok:true,sourceKind:'claude-session',sourceSessionId:'remote-source',cut:{path:'/remote/source.jsonl',offset:100},ndjson,stats:{sourceLines:1,records:1}});
    // A valid remote provider history does not depend on a local ACP fallback.
    await rm(f.store.historyPath('source-acp'),{force:true});
    const first=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-direct'});assert.equal(first.context.sourceKind,'claude-session');
    f.setDirect(null);await f.actions.saveCopy({...f.actions.copy('copy-direct'),phase:'accepted'});
    const adopted=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-direct'});assert.equal(adopted.context.sourceKind,'claude-session','crash-after-rename adopts the manifest without rereading the missing source');
    let snapshot=await readContextSnapshot(join(f.directory,'context-copies','copy-direct'));
    assert.match((await f.options.sessionBackend(first.sessionId)).contextCopy.operationId,/copy-direct/);
    assert.match(await readFile(join(snapshot.directory,'overview.txt'),'utf8'),/provider-only fact/);
    f.setDirect(null);f.append('child-acp',1,'user_message',{text:'second-generation question',requestId:'r2',turnId:'t2'});
    const second=await f.service.copyToNew({sessionId:first.sessionId,operationId:'copy-grandchild'});
    snapshot=await readContextSnapshot(join(f.directory,'context-copies','copy-grandchild'));
    const history=await readFile(join(snapshot.directory,'history-00001.jsonl'),'utf8');
    assert.match(history,/provider-only fact/);assert.match(history,/second-generation question/);assert.deepEqual(second.context.ancestors,['copy-direct']);
    await f.actions.saveCopy({...f.actions.copy('copy-grandchild'),phase:'accepted'});await rm(join(f.directory,'context-copies','copy-direct'),{recursive:true,force:true});
    const lineageRecovered=await f.service.copyToNew({sessionId:first.sessionId,operationId:'copy-grandchild'});
    assert.equal(lineageRecovered.context.sourceKind,'acp-journal','an already complete lineage package does not reread an unavailable ancestor');
  });
  test('the historical bootstrap has explicit attachment count and text-byte boundaries',async t=>{
    const f=await fixture(t),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-limits'}),resolved=await f.options.sessionBackend(created.sessionId),session={generation:'g'};
    await assert.rejects(f.service.promptAttachments({session,resolved,args:{requestId:'r',text:'go'},attachments:Array.from({length:16},()=>({type:'text',text:'x'})),permitted:()=>true}),{code:'attachment_limit_with_context'});
    assert.equal(f.calls.uploads.length,0);
    await assert.rejects(f.service.promptAttachments({session,resolved,args:{requestId:'r2',text:'go'},attachments:[{type:'text',text:'x'.repeat(1024*1024)}],permitted:()=>true}),{code:'attachment_text_limit_with_context'});
  });
  test('revocation before a missing artifact write fails without publication',async t=>{
    const f=await fixture(t),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-access'}),resolved=await f.options.sessionBackend(created.sessionId);
    await assert.rejects(f.service.promptAttachments({session:{generation:'g'},resolved,args:{requestId:'r',text:'go'},attachments:[],permitted:()=>false}),{code:'remote_access_denied'});
    assert.equal(f.calls.uploads.length,0);
  });
}
