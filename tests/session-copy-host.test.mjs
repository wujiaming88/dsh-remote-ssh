import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('session-copy-host.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,rm,stat,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
const installed=!!process.versions.electron&&!!process.env.DSH_INSTALL_DIR;
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
if(!installed){
  test('context-copy Host contracts run against installed DSH',()=>{
    const env={...process.env,ELECTRON_RUN_AS_NODE:'1'};markRenderChild(env);
    const result=spawnSync(process.env.DSH_NODE_EXECUTABLE,[fileURLToPath(import.meta.url)],{env,encoding:'utf8',timeout:60000});
    assert.equal(result.status,0,result.stdout+result.stderr);process.stdout.write(result.stdout);
  });
}else{
  registerHooks({resolve(specifier,context,next){return next(specifier,specifier.startsWith('@deepseek-ai/')||specifier==='zod'?{...context,parentURL:pathToFileURL(process.env.DSH_INSTALL_DIR+'/package.json').href}:context);}});
  const [{Context},{SessionStore},{SessionProjectionRegistry},{SessionQueryEngine},{AgentRegistry},{AgentLoop},storage,storageJson,storageDomain,persistence,{WorkspaceRegistry},{AcpStore},{ACP_AGENTS},{AcpSession},{runtimeOptions},{SessionActionStore},{BackendBindings},{createSessionCopyActions,contextAttachmentName}]=await Promise.all([
    import('@deepseek-ai/cordis'),import('@deepseek-ai/dsh-session-store'),import('@deepseek-ai/dsh-session-projection'),import('@deepseek-ai/dsh-session-query'),import('@deepseek-ai/dsh-agent'),import('@deepseek-ai/dsh-agent-loop'),import('@deepseek-ai/dsh-storage'),import('@deepseek-ai/dsh-storage-json'),import('@deepseek-ai/dsh-storage-domain'),import('@deepseek-ai/dsh-session-persistence-jsonl'),import('@deepseek-ai/dsh-workspace'),import('../lib/acp-store.js'),import('../lib/acp-core.js'),import('../lib/acp.js'),import('../lib/workspace-backend.js'),import('../lib/session-action-store.js'),import('../lib/bindings.js'),import('../lib/session-copy.js')
  ]);
  async function fixture(t,{agent='claude',preload=false}={}){
    const directory=await mkdtemp(join(tmpdir(),'rssh-copy-host-')),cwd=join(directory,'workspace');await mkdir(cwd);
    const root=new Context();await root.plugin(SessionStore);await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(SessionProjectionRegistry);
    await root.plugin(persistence,{root:join(directory,'native-logs'),compression:'none'});
    await root.plugin(storage.Storage);await root.plugin(storageJson,{root:join(directory,'native-storage')});await root.plugin(storageDomain,{backend:'json'});
    await root.plugin(WorkspaceRegistry);await root.plugin(AgentRegistry);root.provide('llm',{stream(){throw Error('native model must not run');}});root.provide('tools',{list:()=>[]});root.provide('systemPrompt',{variable:()=>()=>{}});
    await root.plugin(AgentLoop,{maxParallelToolCalls:1});await root.plugin(SessionQueryEngine);
    const nativeWorkspace=await root.workspaceRegistry.create(cwd,'remote');
    const workspace={id:'w',profileId:'p',title:'remote',remotePath:'/remote',mirrorPath:root.workspaceRegistry.environments.mainDirectory(nativeWorkspace.defaultEnvironmentId),shellWorkspaceId:nativeWorkspace.id};
    const profile={id:'p',name:'fixture',host:'fixture.invalid',user:'fixture',port:22,authMethod:'key',remoteRoot:'~'};
    const configuration={snapshot:()=>({workspaces:[workspace]}),profile:()=>profile};
    const store=new AcpStore({storePath:join(directory,'sessions.json')}),actions=new SessionActionStore(join(directory,'session-actions.json')),bindings=new BackendBindings(join(directory,'bindings.json'));
    const agentPath='/custom/'+agent,backend=agent==='pi'?{type:'pi',permission:'default',model:'pi-model',modeId:'',remoteRuntimeDir:'~/pi-runtime'}:agent==='traecli'?{type:'traecli',permission:'default',model:'traecli-model',modeId:'',remoteRuntimeDir:'~/traecli-runtime'}:agent==='codex'?{type:'codex',permission:'acceptEdits',model:'codex-model',modeId:'codex-mode',remoteRuntimeDir:'~/codex-runtime'}:agent==='hermes'?{type:'hermes',permission:'default',model:'hermes-model',modeId:'',remoteRuntimeDir:'~/hermes-runtime'}:{type:'claude',permission:'plan',model:'claude-model',modeId:'plan',remoteRuntimeDir:'~/claude-runtime'};
    const state={id:'source-acp',sessionId:'remote-source',agent,remotePath:'/remote',configuredRemotePath:'/remote',agentPath,status:'error',closedAt:1};
    const append=(id,seq,type,data={})=>store.appendEvent(id,{eventVersion:1,generation:'g',sessionId:'remote-'+id,seq,type,...data});
    append('source-acp',1,'user_message',{text:'remember the frozen source',turnId:'t1',requestId:'r1',delivery:'accepted'});
    const sourceHandle=await root.agents.create({sessionId:'source-native',meta:{cwd,agentPreset:'fixture'}}),native=sourceHandle.agent.session;
    await nativeWorkspace.attachSession(native.id);
    const resolved={sessionId:native.id,remote:true,archived:true,workspace,backend,binding:state,cwd,remoteCwd:'/remote',agentPath};
    const sessionBackend=async id=>{if(id===native.id)return resolved;const selected=await bindings.get(id);if(!selected)throw Error('unknown child');return{sessionId:id,remote:true,workspace,backend:selected.backend,binding:{id:'child-acp',sessionId:'remote-child',agent,remotePath:'/remote',configuredRemotePath:'/remote',status:'ready'},cwd,remoteCwd:'/remote',agentPath:selected.agentPath,contextCopy:selected.contextCopy};};
    const calls={uploads:[],verifies:0,directReads:0};let permit=true,missing=true,direct=null,stopped=false;
    const files={
      verifyAttachment:async()=>{calls.verifies++;throw Object.assign(Error('legacy pre-query must not run'),{code:'file_not_found'});},
      uploadAttachment:async(input,bytes,{beforeWrite})=>{await beforeWrite();if(!permit)throw Object.assign(Error('revoked'),{code:'remote_access_denied'});calls.uploads.push({input,bytes});return{attachment:{type:'remote_file',uploadId:input.uploadId,name:input.name,version:'sha256:'+(await import('node:crypto')).createHash('sha256').update(bytes).digest('hex'),size:bytes.length,remotePath:'/remote/.dsh-attachments/'+input.uploadId+'/'+input.name}};}
    };
    const ssh={run:async()=>{calls.directReads++;if(direct)return{stdout:JSON.stringify(direct)};throw Object.assign(Error('offline'),{code:'ssh_connection_failed'});}};
    const createPluginContext=async()=>{let child;await root.plugin({inject:['sessions','sessionQuery','sessionPersistence','workspaceRegistry','agents'],apply:ctx=>{child=ctx;}});return child;},pluginCtx=await createPluginContext();
    const options={ctx:pluginCtx,stateDir:directory,store:actions,runtime:{store,get:()=>undefined},bindings,configuration,workspaces:{assertAvailable(){}},sessionBackend,files,ssh,preload,active(){if(stopped)throw Object.assign(Error('stopped'),{code:'host_stopped'});},track:task=>task};
    let service=createSessionCopyActions(options);
    t.after(async()=>{await service.dispose();await options.ctx.fiber.dispose();await sourceHandle.dispose();await root.fiber.dispose();await rm(directory,{recursive:true,force:true});});
    return{directory,root,store,actions,bindings,native,resolved,backend,calls,options,append,get service(){return service},set service(value){service=value},setPermit(value){permit=value},createService:()=>createSessionCopyActions(options),createPluginContext,setDirect(value){direct=value},setStopped(value){stopped=value},sourceHandle};
  }
  test('cold failed archived source creates one blank child with zero history pre-read or snapshot',async t=>{
    const f=await fixture(t);f.setDirect({ok:true,sourceKind:'claude-session',ndjson:'must not be read'});await rm(f.store.historyPath('source-acp'),{force:true});
    const first=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-one'});
    assert.equal(first.ok,true);assert.equal(first.context.sourceKind,'source-reference');assert.equal(first.context.records,0);assert.equal(f.calls.directReads,0);assert.equal(f.calls.uploads.length,0);
    await assert.rejects(stat(join(f.directory,'context-copies')),{code:'ENOENT'});
    const child=f.root.sessions.get(first.sessionId);assert.ok(child);assert.equal(child.header.isSeeded,false);assert.equal(child.snapshotEvents().length,0);
    const selected=await f.bindings.get(child.id);assert.equal(selected.backend.permission,'plan');assert.equal(selected.agentPath,'/custom/claude');assert.equal(selected.contextCopy.operationId,'copy-one');
    assert.equal((await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-one'})).sessionId,child.id);
    const actionPath=join(f.directory,'session-actions.json'),raw=JSON.parse(await readFile(actionPath,'utf8'));
    raw.copies.legacy={operationId:'legacy',phase:'snapshotCreated',sourceDshSessionId:'old',childDshSessionId:'old-child',createdAt:1};await writeFile(actionPath,JSON.stringify(raw));
    const diskActions=new SessionActionStore(actionPath);await diskActions.load();assert.equal(diskActions.copy('copy-one').phase,'completed');assert.equal(diskActions.copy('legacy'),null,'legacy snapshot metadata is ignored, not recovered');
    const restarted=createSessionCopyActions({...f.options,store:diskActions});assert.equal((await restarted.copyToNew({sessionId:f.native.id,operationId:'copy-one'})).sessionId,child.id);await restarted.dispose();
    await assert.rejects(f.service.copyToNew({sessionId:'another',operationId:'copy-one'}),{code:'copy_operation_conflict'});
  });
  for(const agent of Object.keys(ACP_AGENTS))test(`every registered remote Agent gets an on-demand source reference without Host pre-read: ${agent}`,async t=>{
    const f=await fixture(t,{agent}),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-'+agent});
    assert.equal(created.context.sourceKind,'source-reference');assert.equal(f.calls.directReads,0);
    const child=f.root.sessions.get(created.sessionId),selected=await f.bindings.get(child.id),resolved=await f.options.sessionBackend(child.id);
    assert.equal(child.snapshotEvents().length,0);assert.deepEqual(selected.backend,f.backend);assert.equal(selected.agentPath,'/custom/'+agent);
    const launch=runtimeOptions(resolved,f.options.configuration.profile());assert.equal(launch.agent,agent);assert.equal(launch.permission,f.backend.permission);assert.equal(launch.model,f.backend.model);assert.equal(launch.modeId,f.backend.modeId);assert.equal(launch.remoteRuntimeDir,f.backend.remoteRuntimeDir);assert.equal(launch.agentPath,'/custom/'+agent);
    const attachments=await f.service.promptAttachments({session:{generation:'g'},resolved,args:{requestId:'prompt-'+agent,text:'continue'},attachments:[],permitted:()=>true});
    assert.equal(attachments.length,1);assert.match(attachments[0].text,/remote-source/);assert.match(attachments[0].text,new RegExp(agent==='claude'?'\\.claude':agent==='codex'?'\\.codex':agent==='pi'?'\\.pi':agent==='hermes'?'\\.hermes':'configured session storage'));
    assert.equal(attachments[0].remotePath.endsWith(contextAttachmentName('copy-'+agent)),true);assert.equal(attachments[0].size,Buffer.byteLength(attachments[0].text));
    const prepared=AcpSession.prototype.preparePrompt.call({capabilities:{agentCapabilities:{promptCapabilities:{image:false,embeddedContext:false}}}},'continue',{attachments});
    assert.equal(prepared.prompt.length,2);assert.equal(prepared.prompt[1].type,'text');assert.equal(prepared.attachments[0].remotePath,attachments[0].remotePath);assert.equal(f.calls.uploads.length,1);assert.equal(f.calls.verifies,0);
  });
  test('native publication failure recovers the same child without source reads',async t=>{
    const f=await fixture(t),original=f.bindings.bindCopy.bind(f.bindings);let fail=true;
    f.bindings.bindCopy=async record=>{if(fail)throw Object.assign(Error('injected'),{code:'binding_failed'});return original(record);};
    await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-recover'}),{code:'binding_failed'});
    const op=f.actions.copy('copy-recover');assert.equal(op.phase,'nativeCreated');const childId=op.childDshSessionId;fail=false;
    const result=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-recover'});assert.equal(result.sessionId,childId);assert.equal(f.calls.directReads,0);
  });
  test('AgentPreset policy metadata does not make a fresh native child conversational',async t=>{
    const f=await fixture(t),original=f.bindings.bindCopy.bind(f.bindings);f.bindings.bindCopy=async()=>{throw Object.assign(Error('injected'),{code:'binding_failed'});};
    await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-preset-metadata'}),{code:'binding_failed'});
    const op=f.actions.copy('copy-preset-metadata'),child=f.root.sessions.get(op.childDshSessionId);
    child.append('permission/preset',{preset:'fixture'});child.append('sandbox/mode',{mode:'workspace'});child.append('approval/policy',{policy:'default'});
    f.bindings.bindCopy=original;const recovered=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-preset-metadata'});
    assert.equal(recovered.sessionId,child.id);assert.deepEqual(child.snapshotEvents().map(event=>event.type),['permission/preset','sandbox/mode','approval/policy']);
  });
  test('recovery rejects an orphan developer message even without a Turn',async t=>{
    const f=await fixture(t),original=f.bindings.bindCopy.bind(f.bindings);f.bindings.bindCopy=async()=>{throw Object.assign(Error('injected'),{code:'binding_failed'});};
    await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-orphan-message'}),{code:'binding_failed'});
    const op=f.actions.copy('copy-orphan-message'),child=f.root.sessions.get(op.childDshSessionId);
    child.append('developer/message',{turn:1,step:1,message:{id:'orphan',role:'developer',source:{kind:'fixture'},content:[{type:'text',text:'orphan model-visible history'}]}},{surfaceOp:'append'});
    f.bindings.bindCopy=original;await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-orphan-message'}),{code:'context_native_mismatch'});
  });
  test('recovery rejects an adopted child that acquired native Turn events before binding',async t=>{
    const f=await fixture(t),original=f.bindings.bindCopy.bind(f.bindings);f.bindings.bindCopy=async()=>{throw Object.assign(Error('injected'),{code:'binding_failed'});};
    await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-not-blank'}),{code:'binding_failed'});
    const op=f.actions.copy('copy-not-blank'),child=f.root.sessions.get(op.childDshSessionId);child.append('turn/start',{turn:1});
    f.bindings.bindCopy=original;await assert.rejects(f.service.copyToNew({sessionId:f.native.id,operationId:'copy-not-blank'}),{code:'context_native_mismatch'});assert.equal(await f.bindings.get(child.id),null);
  });
  test('a late native create is disposed after service teardown',async t=>{
    const f=await fixture(t),gate=deferred(),started=deferred(),create=f.root.agents.create.bind(f.root.agents);
    f.root.agents.create=async(...args)=>{started.resolve();await gate.promise;return create(...args);};
    const task=f.service.copyToNew({sessionId:f.native.id,operationId:'copy-late-create'});await started.promise;
    const childId=f.actions.copy('copy-late-create').childDshSessionId;f.setStopped(true);await f.service.dispose();gate.resolve();
    await assert.rejects(task,{code:'host_stopped'});assert.equal(f.root.sessions.get(childId),undefined);
  });
  test('completed copied Agents survive copy-service disposal and plugin-fiber reinstall',async t=>{
    const f=await fixture(t),controlCtx=await f.createPluginContext();await controlCtx.agents.create({sessionId:'plugin-owned-control',meta:{cwd:f.native.header.cwd}});await controlCtx.fiber.dispose();
    assert.equal(f.root.sessions.get('plugin-owned-control'),undefined,'control proves ordinary plugin-owned Agents are structurally removed');
    const first=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-reinstall-one'}),second=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-reinstall-two'});
    const agentCount=f.root.agents.list().length;await f.service.dispose();await f.options.ctx.fiber.dispose();
    for(const id of [first.sessionId,second.sessionId]){assert.ok(f.root.sessions.get(id),'native Session remains listed after bundle reinstall');assert.ok(f.root.agents.get(id),'root retains the independent native Agent');}
    assert.equal(f.root.agents.list().length,agentCount);
    f.options.ctx=await f.createPluginContext();f.service=createSessionCopyActions(f.options);
    assert.equal((await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-reinstall-one'})).recovered,true);
    assert.equal((await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-reinstall-two'})).recovered,true);assert.equal(f.root.agents.list().length,agentCount,'completed recovery never duplicates native Agents');
    await f.root.workspaceRegistry.deleteSession(first.sessionId);
    assert.equal(f.root.sessions.get(first.sessionId),undefined,'permanent deletion releases the root-owned copy after plugin reinstall');
    assert.ok(f.root.sessions.get(second.sessionId),'other copies stay live');
  });
  test('creation warms one TXT upload and an early first prompt joins it without duplication',async t=>{
    const f=await fixture(t,{preload:true}),original=f.options.files.uploadAttachment,entered=deferred();let release;
    const gate=new Promise(resolve=>{release=resolve;});f.options.files.uploadAttachment=async(...args)=>{entered.resolve();await gate;return original(...args);};
    const created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-preload'});await entered.promise;
    const resolved=await f.options.sessionBackend(created.sessionId),prompt=f.service.promptAttachments({session:{generation:'g'},resolved,args:{requestId:'r',text:'continue'},attachments:[],permitted:()=>true});
    await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.uploads.length,0,'first prompt waits on the warm upload');
    release();const attachments=await prompt;assert.equal(attachments.length,1);assert.equal(f.calls.uploads.length,1);assert.equal(f.calls.uploads[0].input.name,contextAttachmentName('copy-preload'));assert.equal(f.calls.verifies,0);
    assert.match(attachments[0].remotePath,/session-context-copy-preload\.txt$/);assert.equal(attachments[0].text,f.calls.uploads[0].bytes.toString('utf8'),'preview file and Agent text are identical');
  });
  test('first prompt marker dedupes, retries preserve bytes, clear rearms and restart remains idempotent',async t=>{
    const f=await fixture(t),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-prompt'}),resolved=await f.options.sessionBackend(created.sessionId);
    const session={generation:'g',nativeContentFor:()=>undefined},args={requestId:'request-one',text:'continue'},attachments=await f.service.promptAttachments({session,resolved,args,attachments:[],permitted:()=>true});
    assert.equal(attachments.length,1);assert.match(attachments[0].text,/remote-source/);assert.equal(attachments[0].mimeType,'text/plain');assert.equal(f.calls.uploads.length,1);
    const marker=contextAttachmentName('copy-prompt'),text=attachments[0].text;
    assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'slash',text:'/status'},attachments:[],permitted:()=>true})).length,0);
    f.append('child-acp',1,'user_message',{text:'continue',requestId:'request-one',turnId:'t1',attachments:[{name:marker}]});
    assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'second',text:'next'},attachments:[],permitted:()=>true})).length,1,'admission alone does not prove submission');
    f.append('child-acp',2,'turn_start',{requestId:'request-one',turnId:'t1',submitted:true});
    assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'second',text:'next'},attachments:[],permitted:()=>true})).length,0);
    const admitted={...session,nativeContentFor:({requestId})=>requestId==='request-one'?[{type:'text',text:'admitted'}]:undefined};
    const retry=await f.service.promptAttachments({session:admitted,resolved,args,attachments:[],permitted:()=>true});assert.equal(retry[0].text,text);
    f.append('child-acp',3,'user_message',{text:'/clear',requestId:'clear',turnId:'clear'});assert.equal((await f.service.promptAttachments({session,resolved,args:{requestId:'after-clear',text:'new question'},attachments:[],permitted:()=>true})).length,1);
    const uploads=f.calls.uploads.length,restarted=f.createService();await restarted.promptAttachments({session,resolved,args:{requestId:'after-clear-2',text:'again'},attachments:[],permitted:()=>true});
    assert.equal(f.calls.uploads.length,uploads+1);assert.equal(f.calls.verifies,0);await restarted.dispose();
  });
  test('cold native source metadata is read through SessionQuery without restoring its Agent',async t=>{
    const f=await fixture(t),sourceId=f.native.id;await f.root.sessions.flush(f.native);await f.sourceHandle.dispose();assert.equal(f.root.sessions.get(sourceId),undefined);
    const result=await f.service.copyToNew({sessionId:sourceId,operationId:'copy-cold-header'});assert.ok(f.root.sessions.get(result.sessionId));assert.equal(f.root.sessions.get(sourceId),undefined);
  });
  test('copy-of-copy references the child remote Session and has no ancestor package dependency',async t=>{
    const f=await fixture(t),first=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-parent'}),second=await f.service.copyToNew({sessionId:first.sessionId,operationId:'copy-child'});
    assert.deepEqual(second.context.ancestors,[]);const resolved=await f.options.sessionBackend(second.sessionId),attachments=await f.service.promptAttachments({session:{generation:'g'},resolved,args:{requestId:'r',text:'continue'},attachments:[],permitted:()=>true});
    assert.match(attachments[0].text,/remote-child/);assert.equal(f.calls.directReads,0);assert.equal(f.calls.uploads.length,1);
  });
  test('the source-reference bootstrap has explicit attachment count and text-byte boundaries',async t=>{
    const f=await fixture(t),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-limits'}),resolved=await f.options.sessionBackend(created.sessionId),session={generation:'g'};
    await assert.rejects(f.service.promptAttachments({session,resolved,args:{requestId:'r',text:'go'},attachments:Array.from({length:16},()=>({type:'text',text:'x'})),permitted:()=>true}),{code:'attachment_limit_with_context'});assert.equal(f.calls.uploads.length,0);
    await assert.rejects(f.service.promptAttachments({session,resolved,args:{requestId:'r2',text:'go'},attachments:[{type:'text',text:'x'.repeat(1024*1024)}],permitted:()=>true}),{code:'attachment_text_limit_with_context'});
  });
  test('revocation before the source-reference write fails without publication',async t=>{
    const f=await fixture(t),created=await f.service.copyToNew({sessionId:f.native.id,operationId:'copy-access'}),resolved=await f.options.sessionBackend(created.sessionId);f.setPermit(false);
    await assert.rejects(f.service.promptAttachments({session:{generation:'g'},resolved,args:{requestId:'r',text:'go'},attachments:[],permitted:()=>false}),{code:'remote_access_denied'});assert.equal(f.calls.uploads.length,0);
  });
}
