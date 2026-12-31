import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable, Writable } from 'node:stream'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, realpathSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import { spawnSync } from 'node:child_process'
import { AcpSession, AcpStore, createAcpRuntime, buildRemoteAcpLaunchSpec, remoteAcpPreparationPlan, prepareRemoteAcp, probeRemoteAcp, REMOTE_ACP_PACKAGES } from '../lib/acp.js'
import { indexPath, v4Root } from '../lib/metadata-store.js'

const profile={id:'remote',host:'example.invalid',user:'alice',authMethod:'kerberos',proxyJump:'jump.example',port:2222}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function temporary(t) {const dir=mkdtempSync(join(tmpdir(),'dsh-acp-remote-'));t.after(()=>{assert.equal(dirname(resolve(dir)),resolve(tmpdir()));rmSync(dir,{recursive:true,force:true})});return dir}
function fakeProcess() {const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{child.killed=true;return true};return child}

async function executeBootstrap({action='probe',nodeVersion='22.12.0',missing=false,versionMismatch=false,remotePath="~/project 'quote';$(not-a-command)",...rest}={}) {
  const launch=buildRemoteAcpLaunchSpec({profile,agent:'claude',agentPath:'/remote/bin/claude',remotePath,action,...rest})
  let stdout='',stderr='',cwd='',writes=0;const installations=[]
  const filesystem={constants:{X_OK:1},mkdirSync(){writes++},accessSync(){},existsSync:()=>true,statSync:()=>({isFile:()=>true,isDirectory:()=>true}),realpathSync:value=>value,
    readFileSync(file){if(missing)throw Error('missing');const key=Object.keys(REMOTE_ACP_PACKAGES).find(name=>file.endsWith('/'+name+'/package.json'));return JSON.stringify({version:versionMismatch?'0.0.0':REMOTE_ACP_PACKAGES[key]})}}
  const mockProcess={argv:['node',Buffer.from(JSON.stringify(launch.payload)).toString('base64')],versions:{node:nodeVersion},env:{PATH:'/remote/bin',CLAUDE_CODE_EXECUTABLE:'/wrong/local/wrapper'},stdout:{write:s=>{stdout+=s}},stderr:{write:s=>{stderr+=s}},chdir:value=>{cwd=value},exitCode:0}
  const require=name=>({
    'node:fs':filesystem,'node:path':posix,'node:os':{homedir:()=>'/home/alice'},'node:module':{createRequire:()=>({resolve:()=>'/remote/codex.js'})},
    'node:url':{pathToFileURL:value=>({href:'file://'+value})},'node:child_process':{spawnSync:(command,args,opts)=>{installations.push({command,args,opts});return {status:0}}}
  }[name])
  runInNewContext(launch.bootstrapSource,{require,Buffer,process:mockProcess})
  await tick()
  return {stdout,stderr,cwd,writes,installations,process:mockProcess,launch}
}

test('Pi launches the pinned adapter entry and GitHub install spec',()=>{
  const launch=buildRemoteAcpLaunchSpec({profile,agent:'pi'})
  assert.equal(launch.payload.agent,'pi')
  assert.equal(launch.payload.adapterPackage,'@wujiaming88/pi-agent-acp')
  assert.equal(launch.payload.adapterEntry,'src/index.js')
  assert.equal(launch.payload.installSpecs['@wujiaming88/pi-agent-acp'],'github:wujiaming88/pi-agent-acp#v0.6.0')
  const plan=remoteAcpPreparationPlan({profile,agent:'pi'})
  assert.ok(plan.packages.includes('@wujiaming88/pi-agent-acp@github:wujiaming88/pi-agent-acp#v0.6.0'))
})
test('remote launcher constructs strict SSH stdio command without embedding secrets', () => {
  const launch=buildRemoteAcpLaunchSpec({profile:{...profile,password:'not-exported'},agent:'codex',remotePath:"/work/quote';$(not-a-command)",remoteRuntimeDir:'~/.private runtime'})
  assert.equal(launch.command,'ssh');assert.equal(launch.runtimeTransport,'remote')
  assert.deepEqual(launch.args.slice(0,6),['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=accept-new','-o'])
  assert.equal(launch.args[launch.args.indexOf('-J')+1],'jump.example')
  assert.equal(launch.args.at(-2),'alice@example.invalid')
  assert.equal(Object.hasOwn(launch.payload,'password'),false)
  assert.equal(launch.payload.remotePath,"/work/quote';$(not-a-command)")
  const syntax=spawnSync('/bin/bash',['-n','-c',launch.remoteCommand],{encoding:'utf8'})
  assert.equal(syntax.status,0,syntax.stderr)
  assert.throws(()=>buildRemoteAcpLaunchSpec({profile:{...profile,authMethod:'password'}}),{code:'password_unsupported'})
  assert.throws(()=>buildRemoteAcpLaunchSpec({profile,remotePath:'relative/path'}),{code:'bad_remote_path'})
})

test('Host Runtime bootstrap keeps loopback MCP traffic off the proxy and stops its server when stdin closes', async () => {
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'traecli', remotePath: '/work', hostMcp: true });
  const stdin = new PassThrough();
  const exits = [], kills = [], spawned = [];
  const mockProcess = { argv: ['node', Buffer.from(JSON.stringify(launch.payload)).toString('base64')], versions: { node: '22.12.0' },
    env: { PATH: '/remote/bin', http_proxy: 'http://proxy.invalid', NO_PROXY: 'existing.invalid' }, stdout: { write() {} }, stderr: { write() {} }, chdir() {}, exitCode: 0,
    stdin, pid: 4242, on() {}, exit(code) { exits.push(code); }, kill(pid, signal) { kills.push([pid, signal]); } };
  const filesystem = { constants: { X_OK: 1 }, accessSync() {}, existsSync: () => true, statSync: () => ({ isFile: () => true, isDirectory: () => true }), realpathSync: value => value };
  let child;
  const require = name => ({
    'node:fs': filesystem, 'node:path': posix, 'node:os': { homedir: () => '/home/alice' }, 'node:module': { createRequire: () => ({ resolve: () => '/remote/x' }) },
    'node:url': { pathToFileURL: value => ({ href: 'file://' + value }) },
    'node:child_process': { spawn(command, args, opts) { spawned.push({ command, args, opts }); child = new EventEmitter(); child.stdin = new PassThrough(); child.pid = 99; child.kill = () => true; return child; } }
  }[name]);
  const running = runInNewContext(launch.bootstrapSource, { require, Buffer, process: mockProcess, setTimeout, clearTimeout });
  await tick();
  assert.equal(spawned.length, 1);
  assert.deepEqual(Array.from(spawned[0].opts.stdio), ['pipe', 'inherit', 'inherit']);
  assert.match(mockProcess.env.NO_PROXY, /existing\.invalid/);
  for (const host of ['127.0.0.1', 'localhost', '::1']) assert.match(mockProcess.env.NO_PROXY, new RegExp(host.replace(/\./g, '\\.')));
  assert.match(mockProcess.env.no_proxy, /127\.0\.0\.1/);
  stdin.end();
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.deepEqual(exits, [1], 'the watchdog exits the remote bootstrap after its grace period');
  child.emit('exit', 0);
  await running;
});

test('bootstrap resolves remote home/cwd and never probes the local mirror', async () => {
  const result=await executeBootstrap()
  const ready=JSON.parse(result.stdout)
  assert.equal(ready.ok,true);assert.equal(ready.cwd,"/home/alice/project 'quote';$(not-a-command)")
  assert.equal(result.cwd,ready.cwd);assert.equal(result.process.env.CLAUDE_CODE_EXECUTABLE,'/remote/bin/claude')
  assert.equal(result.writes,0);assert.equal(result.installations.length,0)
  assert.equal(ready.versions['@agentclientprotocol/claude-agent-acp'],'0.120.1')
})

test('bootstrap launches whole ESM adapter in target workspace, including skill and MCP filesystem', t => {
  const dir=temporary(t),root=join(dir,'runtime'),workspace=join(dir,"remote project 'quoted'"),adapter=join(root,'node_modules/@agentclientprotocol/claude-agent-acp')
  mkdirSync(join(adapter,'dist'),{recursive:true});mkdirSync(join(root,'node_modules/@agentclientprotocol/sdk'),{recursive:true})
  mkdirSync(join(workspace,'.claude/skills/example'),{recursive:true})
  writeFileSync(join(workspace,'.claude/skills/example/SKILL.md'),'REMOTE SKILL')
  writeFileSync(join(workspace,'.mcp.json'),JSON.stringify({mcpServers:{remote:{command:'/remote/mcp'}}}))
  writeFileSync(join(root,'node_modules/@agentclientprotocol/sdk/package.json'),JSON.stringify({version:'2.16.1'}))
  writeFileSync(join(adapter,'package.json'),JSON.stringify({version:'0.120.1',type:'module'}))
  writeFileSync(join(adapter,'dist/index.js'),`import {readFileSync} from 'node:fs';process.stdout.write(JSON.stringify({cwd:process.cwd(),skill:readFileSync('.claude/skills/example/SKILL.md','utf8'),mcp:JSON.parse(readFileSync('.mcp.json','utf8')),argv:process.argv,cli:process.env.CLAUDE_CODE_EXECUTABLE})+'\\n')`)
  const launch=buildRemoteAcpLaunchSpec({profile,agent:'claude',remotePath:workspace,remoteRuntimeDir:root,agentPath:process.execPath})
  const run=spawnSync(process.execPath,['-e',launch.bootstrapSource,Buffer.from(JSON.stringify(launch.payload)).toString('base64')],{encoding:'utf8'})
  assert.equal(run.status,0,run.stderr)
  const result=JSON.parse(run.stdout)
  assert.equal(result.cwd,realpathSync(workspace));assert.equal(result.skill,'REMOTE SKILL');assert.equal(result.mcp.mcpServers.remote.command,'/remote/mcp')
  assert.equal(result.argv[1],join(adapter,'dist/index.js'));assert.equal(result.cli,process.execPath)
})

test('missing/incorrect remote dependencies and old Node fail without implicit installation', async () => {
  for(const [options,code] of [[{missing:true},'remote_prepare_required'],[{versionMismatch:true},'remote_prepare_required'],[{nodeVersion:'20.10.0'},'remote_node_unsupported']]) {
    const result=await executeBootstrap(options),failure=JSON.parse(result.stdout)
    assert.equal(failure.ok,false);assert.equal(failure.error.code,code)
    assert.equal(result.writes,0);assert.equal(result.installations.length,0)
  }
})

test('prepare has explicit consent gate and installs fixed packages only in remote private prefix', async () => {
  const plan=remoteAcpPreparationPlan({profile,agent:'claude'})
  assert.equal(plan.requiresConfirmation,true);assert.equal(plan.installScripts,false);assert.equal(plan.nodeRequirement,'>=22')
  let spawned=0
  assert.throws(()=>prepareRemoteAcp({profile,spawn:()=>{spawned++}},{confirmed:false}),{code:'confirmation_required'})
  assert.equal(spawned,0)
  const result=await executeBootstrap({action:'prepare'})
  assert.equal(result.writes,1);assert.equal(result.installations.length,1)
  assert.deepEqual(Array.from(result.installations[0].args),['install','--prefix','/home/alice/.local/share/dsh-remote-acp/v1','--ignore-scripts','--include=optional','--no-audit','--no-fund','--save-exact','@agentclientprotocol/sdk@2.16.1','@agentclientprotocol/claude-agent-acp@0.120.1','@agentclientprotocol/codex-acp@2.18.0','@wujiaming88/pi-agent-acp@github:wujiaming88/pi-agent-acp#v0.6.0'])
  assert.equal(result.installations[0].opts.stdio[1],2)
})

test('remote probe and prepare report structured outcomes using injected SSH process', async () => {
  let calls=0
  const spawn=()=>{calls++;const child=fakeProcess();queueMicrotask(()=>{child.stdout.write(JSON.stringify({ok:true,cwd:'/remote/work'})+'\n');child.emit('close',0)});return child}
  assert.equal((await probeRemoteAcp({profile,spawn})).cwd,'/remote/work')
  assert.equal((await prepareRemoteAcp({profile,spawn},{confirmed:true})).ok,true);assert.equal(calls,2)
  const failing=()=>{const child=fakeProcess();queueMicrotask(()=>{child.stderr.write('[dsh-acp-runtime] '+JSON.stringify({type:'error',code:'remote_prepare_required',message:'prepare required',prepareRequired:true})+'\n');child.emit('close',2)});return child}
  await assert.rejects(probeRemoteAcp({profile,spawn:failing}),{code:'remote_prepare_required',prepareRequired:true})
})

test('remote actions await Kerberos maintenance without replacing SSH authority', async () => {
  let release,calls=0
  const gate=new Promise(resolve=>{release=resolve})
  const spawn=()=>{calls++;const child=fakeProcess();queueMicrotask(()=>{child.stdout.write(JSON.stringify({ok:true,cwd:'/remote/work'})+'\n');child.emit('close',0)});return child}
  const pending=probeRemoteAcp({profile,spawn,beforeSsh:async()=>gate})
  await tick();assert.equal(calls,0);release();assert.equal((await pending).cwd,'/remote/work');assert.equal(calls,1)
  assert.equal((await probeRemoteAcp({profile,spawn,beforeSsh:async()=>{throw Object.assign(Error('helper'),{code:'kerberos_refresh_failed'})}})).ok,true)
  assert.equal((await probeRemoteAcp({profile:{...profile,authMethod:'key'},spawn,beforeSsh:async()=>{throw Error('key profile must not run')}})).ok,true)
  const controller=new AbortController()
  const cancelled=probeRemoteAcp({profile,spawn,signal:controller.signal,beforeSsh:async(_profile,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('cancelled'),{code:'ssh_cancelled'})),{once:true}))})
  controller.abort();await assert.rejects(cancelled,{code:'remote_cancelled'});assert.equal(calls,3)
})

test('AbortSignal and runtime shutdown terminate outstanding remote preparation', async t => {
  const children=[],spawn=()=>{const child=fakeProcess();children.push(child);return child}
  const abort=new AbortController(),probe=probeRemoteAcp({profile,spawn,signal:abort.signal})
  abort.abort();await assert.rejects(probe,{code:'remote_cancelled'});assert.equal(children[0].killed,true)
  const dir=temporary(t),runtime=createAcpRuntime({storePath:join(dir,'sessions.json'),spawn})
  const pending=runtime.prepareRemote({profile},{confirmed:true});await tick()
  const rejected=assert.rejects(pending,{code:'remote_cancelled'})
  await runtime.shutdown();await rejected;assert.equal(children[1].killed,true)
  await assert.rejects(runtime.probeRemote({profile}),{code:'runtime_shutdown'})
})

test('real SDK 2.16.1 carries remote cwd, permissions, child updates and serialized prompts over fake SSH', async t => {
  const sdk=await import('@agentclientprotocol/sdk')
  const calls=[],rpc=[],connections=[];let promptCount=0,maintenance=0
  const spawn=(command,args,opts)=>{
    calls.push({command,args,opts});const child=fakeProcess()
    const server=sdk.agent().onRequest('initialize',()=>({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}},_meta:{steering:{supported:false}}}))
      .onRequest('session/new',ctx=>{rpc.push({method:'session/new',params:ctx.params});return {sessionId:'remote-id',modes:{currentModeId:'default',availableModes:[{id:'default',name:'Default'},{id:'acceptEdits',name:'Accept Edits'}]}}})
      .onRequest('session/set_mode',ctx=>{rpc.push({method:'session/set_mode',params:ctx.params});return {}})
      .onRequest('session/prompt',async ctx=>{
        promptCount++;rpc.push({method:'session/prompt',params:ctx.params})
        await ctx.client.notify('session/update',{sessionId:'child-id',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'from remote child'}}})
        const permission=await ctx.client.request('session/request_permission',{sessionId:'remote-id',toolCall:{toolCallId:'tool',title:'Edit remote file',kind:'edit',status:'pending'},options:[{optionId:'allow',name:'Allow',kind:'allow_once'}]})
        assert.equal(permission.outcome.outcome,'selected')
        const answer=await ctx.client.request('elicitation/create',{sessionId:'remote-id',mode:'form',message:'Choose',requestedSchema:{type:'object',properties:{answer:{type:'string',enum:['yes','no']}},required:['answer']}})
        assert.deepEqual(answer,{action:'accept',content:{answer:'yes'}})
        return {stopReason:'end_turn'}
      })
    connections.push(server.connect(sdk.ndJsonStream(Writable.toWeb(child.stdout),Readable.toWeb(child.stdin))))
    queueMicrotask(()=>child.stderr.write('[dsh-acp-runtime] '+JSON.stringify({type:'ready',cwd:'/canonical/remote/project'})+'\n'))
    return child
  }
  t.after(()=>connections.forEach(connection=>connection.close()))
  const s=new AcpSession({profile,agent:'claude',remotePath:'~/project',cwd:'/does-not-exist-on-host',sdk,spawn,startTimeoutMs:1000,permission:'acceptEdits',protocol:1,beforeSsh:async value=>{assert.equal(value,profile);maintenance++}})
  await s.start()
  assert.equal(maintenance,1);assert.equal(calls[0].command,'ssh');assert.equal(calls[0].opts.cwd,undefined)
  assert.equal(rpc[0].params.cwd,'/canonical/remote/project');assert.deepEqual(rpc[0].params.mcpServers,[])
  assert.equal(s.state().executionBoundary,'remote-adapter-and-agent');assert.equal(s.remotePath,'/canonical/remote/project')
  s.subscribe(event=>{
    if(event.type==='permission')s.permission({requestId:event.requestId,optionId:'allow'})
    if(event.type==='elicitation')s.elicitation({requestId:event.requestId,action:'accept',content:{answer:'yes'}})
  },{replay:false})
  const [one,two]=await Promise.all([s.prompt('one'),s.prompt('two')])
  assert.equal(one.stopReason,'end_turn');assert.equal(two.stopReason,'end_turn');assert.equal(promptCount,2)
  assert.equal(s.bufferedEvents().find(event=>event.text==='from remote child').rootSessionId,'remote-id')
  assert.equal(rpc.filter(event=>event.method==='session/prompt')[0].params.prompt[0].text,'one')
  await s.dispose();assert.equal(calls.length,1)
})

test('remote startup failure never falls back to spawning local adapter', async t => {
  const sdk=await import('@agentclientprotocol/sdk'),calls=[]
  const spawn=(command,args)=>{calls.push({command,args});const child=fakeProcess();queueMicrotask(()=>{child.stderr.write('[dsh-acp-runtime] '+JSON.stringify({type:'error',code:'remote_prepare_required',message:'missing remote adapter',prepareRequired:true})+'\n');child.stdout.end();child.emit('exit',2,null)});return child}
  const s=new AcpSession({profile,agent:'claude',remotePath:'/remote',sdk,spawn,startTimeoutMs:1000,protocol:1})
  await assert.rejects(s.start(),{code:'remote_prepare_required'})
  assert.equal(calls.length,1);assert.equal(calls[0].command,'ssh');assert.equal(s.status,'error')
})

test('v3 snapshot is explicit and older records are rejected without changing their bytes', async t => {
  const dir=temporary(t),storePath=join(dir,'sessions-v3.json')
  const connectImpl=()=>({ready:Promise.resolve({sessionId:'remote-1',protocolCwd:'/home/alice/work',sessionResponse:{sessionId:'remote-1',modes:{currentModeId:'default',availableModes:[{id:'acceptEdits'}]}},initialize:{}}),setMode:async()=>({}),dispose:async()=>{},close:async()=>{}})
  const rt=createAcpRuntime({storePath,connectImpl,getProfile:()=>profile})
  const session=await rt.create({profile,agent:'claude',remotePath:'~/work',dshSessionId:'binding'})
  assert.equal((await rt.create({profile,agent:'claude',remotePath:'~/work',dshSessionId:'binding'})).id,session.id)
  await rt.shutdown()
  const snapshot=JSON.parse(readFileSync(indexPath(v4Root(storePath)),'utf8'))
  assert.equal(snapshot.schema,'dsh-remote-acp/v4');assert.equal(snapshot.version,4)
  const [stored]=new AcpStore({storePath,syncFile:()=>{}}).list()
  assert.equal(stored.recordVersion,3)
  assert.equal(Object.hasOwn(stored,'runtimeTransport'),false)
  const restored=createAcpRuntime({storePath,connectImpl,getProfile:()=>profile})
  assert.equal((await restored.resume(session.id)).sessionId,'remote-1')
  await restored.shutdown()
  const oldPath=join(dir,'old-sessions.json'),bytes=JSON.stringify({version:1,sessions:[{id:'old',sessionId:'old-session'}]})
  writeFileSync(oldPath,bytes)
  const unsupported=new AcpStore({storePath:oldPath})
  assert.throws(()=>unsupported.read(),{code:'store_schema_unsupported'})
  // The v4 index keeps its Sessions as a map keyed by id.
  // The v4 index keeps its Sessions as a map keyed by id; the full record is the one the store lists.
  assert.equal(Object.keys(snapshot.sessions).length,1)
  assert.throws(()=>unsupported.upsert(stored),{code:'store_schema_unsupported'});
  assert.throws(()=>unsupported.remove('old'),{code:'store_schema_unsupported'})
  assert.throws(()=>unsupported.appendEvent('old',{eventVersion:1,seq:1,generation:'g',type:'text'}),{code:'store_schema_unsupported'})
  assert.equal(readFileSync(oldPath,'utf8'),bytes);assert.equal(existsSync(oldPath+'.events'),false)
  assert.throws(()=>new AcpStore(),{code:'store_path_required'})
  assert.throws(()=>new AcpStore({storePath:'relative.json'}),{code:'store_path_required'})
})

test('a remote action waits for a connect place of its own, lets it go once the host has answered, and says what a timeout waited for', async () => {
  const profile = { host: 'h', user: 'u', port: 22, remotePath: '~' };
  const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
  const place = () => { const d = deferred(), given = deferred(); let released = 0; return { wait: d.promise, give() { const p = { release() { released++; } }; given.resolve(p); d.resolve(p); }, given: given.promise, releases: () => released }; };
  // The place is held until the host answers with a byte; the action does not connect before it has the place.
  {
    const g = place(); let spawned = 0;
    const spawn = () => { spawned++; const child = fakeProcess(); setTimeout(() => { child.stderr.write('chatter\n'); child.stdout.write(JSON.stringify({ ok: true, cwd: '/w' }) + '\n'); child.emit('close', 0); }, 5); return child; };
    const pending = probeRemoteAcp({ profile, spawn, connectGate: async () => g.wait });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(spawned, 0, 'no connection before the place is given');
    g.give(); assert.equal((await pending).cwd, '/w');
    assert.equal(g.releases(), 1, 'the place is let go once, when the host has answered');
  }
  // The signal ends the wait for a place: cancelled, and the place that comes anyway is let go at once.
  {
    const g = place(); const controller = new AbortController(); let spawned = 0;
    const pending = probeRemoteAcp({ profile, spawn: () => { spawned++; return fakeProcess(); }, connectGate: async () => g.wait, signal: controller.signal });
    controller.abort(); g.give();
    await assert.rejects(pending, { code: 'remote_cancelled' });
    assert.equal(spawned, 0); assert.equal(g.releases(), 1, 'a place given after the cancel is let go');
  }
  // A place that cannot be had is the action's failure, with the scheduler's reason unless the signal ended it.
  {
    const pending = probeRemoteAcp({ profile, spawn: () => fakeProcess(), connectGate: async () => { const error = new Error('No connect place within 20000 ms'); error.code = 'ssh_queue_timeout'; throw error; } });
    await assert.rejects(pending, { code: 'ssh_queue_timeout', message: 'No connect place within 20000 ms' });
  }
  // A timeout names what it waited for: a host that never answered, or one that answered and did not finish.
  {
    const silent = probeRemoteAcp({ profile, spawn: () => fakeProcess(), timeoutMs: 20 });
    await assert.rejects(silent, error => error.code === 'timeout' && /no byte from the host in that time/.test(error.message));
    const stalled = probeRemoteAcp({ profile, spawn: () => { const child = fakeProcess(); setTimeout(() => child.stderr.write('banner\n'), 1); return child; }, timeoutMs: 40 });
    await assert.rejects(stalled, error => error.code === 'timeout' && /the host answered after \d+ ms, but did not finish/.test(error.message));
  }
})
