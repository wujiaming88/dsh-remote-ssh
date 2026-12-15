import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createSessionCopyActions,contextAttachmentName} from '../lib/session-copy.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const settle=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const marker=contextAttachmentName('copy-1');
const message=(seq,text,extra={})=>({type:'user_message',seq,text,requestId:'r'+seq,turnId:'t'+seq,...extra});

// A journal read one event per page. While a page is held, the read in flight waits for the test;
// a journal may also fail, refuse to be released, or honour an abort the way the real store does.
function fixture({signal,events=[message(1,'continue',{attachments:[{name:marker}]}),{type:'turn_start',seq:2,submitted:true,requestId:'r1',turnId:'t1'}]}={}) {
  const calls={scans:0,pages:0,released:0,uploads:0,streamSignal:undefined,sinceSeq:[]};
  const hold={page:null,failAt:null,throwOnRelease:false,honourAbort:false};
  const runtime={store:{async *streamEvents(acpId,{sinceSeq,signal:passed}={}){
    calls.scans++;calls.streamSignal=passed;calls.sinceSeq.push(sinceSeq);
    try{
      for(const event of events.filter(event=>event.seq>sinceSeq)){
        calls.pages++;
        if(hold.page===calls.pages){await hold.waiter.promise;}
        if(hold.honourAbort&&passed?.aborted)throw passed.reason;
        if(hold.failAt===calls.pages)throw Object.assign(new Error('disk'),{code:'EIO'});
        yield event;
      }
    }finally{calls.released++;if(hold.throwOnRelease)throw new Error('stream would not close');}
  }}};
  const bindings={get:async()=>({contextCopy:{operationId:'copy-1',sourceKind:'source-reference'}})};
  const files={async uploadAttachment(input,bytes){calls.uploads++;return{attachment:{type:'remote_file',uploadId:input.uploadId,name:input.name,
    version:'sha256:'+createHash('sha256').update(bytes).digest('hex'),size:bytes.length,remotePath:'/remote/.dsh-attachments/'+input.name}};}};
  const options={ctx:{sessions:new Map(),logger:{warn(){}}},store:{load:async()=>{},copy:()=>({operationId:'copy-1',childDshSessionId:'child',context:{sourceKind:'source-reference'},source:{agent:'claude',sessionId:'remote-source',remotePath:'/remote'}}),saveCopy:async()=>{}},runtime,bindings,
    configuration:{snapshot:()=>({workspaces:[]})},workspaces:{assertAvailable(){}},sessionBackend:async()=>{throw new Error('not used');},files,
    active(){},preload:false,...(signal?{signal}:{})};
  const service=createSessionCopyActions(options);
  const resolved={sessionId:'child',binding:{id:'child-acp'}},session={generation:'g'},args={requestId:'prompt-1',text:'continue'};
  const prompt=()=>service.promptAttachments({session,resolved,args,attachments:[],permitted:()=>true});
  // Holds the page numbered `page` (1-based) of the next scan until released.
  const holdPage=page=>{hold.page=page;hold.waiter=deferred();};
  return {service,options,calls,hold,holdPage,prompt,release(){hold.waiter?.resolve();},dispose:()=>service.dispose()};
}

test('a delivery scan reads the journal to its end, keeps its cursor, and the next scan continues from there',async t=>{
  const f=fixture();t.after(()=>f.dispose());
  assert.deepEqual(await f.prompt(),[],'the marker was submitted, so the bootstrap is not attached again');
  assert.deepEqual(f.calls.sinceSeq,[0]);assert.equal(f.calls.pages,2);assert.equal(f.calls.uploads,0);assert.equal(f.calls.released,1);
  assert.equal((await f.prompt()).length,0);assert.equal(f.calls.scans,2);
  assert.deepEqual(f.calls.sinceSeq,[0,2],'the second scan starts after what the first read');assert.equal(f.calls.pages,2,'so it reads nothing more');
});

test('the Host lifetime signal is the one the journal stream is given',async t=>{
  const signal=new AbortController().signal,f=fixture({signal});t.after(()=>f.dispose());
  await f.prompt();
  assert.equal(f.calls.streamSignal,signal);
});

test('a scan stopped by the Host ends with the page in flight, reads no further page, releases the stream and reports cancelled',async t=>{
  const host=new AbortController(),events=[message(1,'continue',{attachments:[{name:marker}]}),{type:'turn_start',seq:2,submitted:true,requestId:'r1',turnId:'t1'},message(3,'later'),message(4,'later'),message(5,'later')];
  const f=fixture({signal:host.signal,events});t.after(()=>f.dispose());f.holdPage(3);
  const pending=f.prompt();let outcome=null;pending.then(value=>outcome={value},error=>outcome={error});
  await tick();assert.equal(f.calls.pages,3,'the third page is in flight');
  host.abort();await settle(20);
  assert.equal(outcome,null,'the scan is not abandoned: it ends with the page it is reading');
  f.release();await assert.rejects(pending,{code:'cancelled',message:/Host is stopping/});
  assert.equal(f.calls.pages,3,'no further page was asked for');assert.equal(f.calls.released,1,'the journal stream was released');
  assert.equal(f.calls.uploads,0);
});

test('once the Host has stopped no scan begins, and a prompt that asks for one is cancelled rather than failed',async t=>{
  const host=new AbortController();host.abort();
  const f=fixture({signal:host.signal});t.after(()=>f.dispose());
  await assert.rejects(f.prompt(),{code:'cancelled'});await assert.rejects(f.prompt(),{code:'cancelled'});
  assert.equal(f.calls.scans,0,'the journal was never opened');
});

test('the store aborting the page in flight itself is reported as cancelled, the same way',async t=>{
  const host=new AbortController(),f=fixture({signal:host.signal,events:[message(1,'continue',{attachments:[{name:marker}]}),message(2,'later'),message(3,'later')]});
  t.after(()=>f.dispose());f.hold.honourAbort=true;f.holdPage(2);
  const pending=f.prompt();await tick();host.abort();f.release();
  await assert.rejects(pending,{code:'cancelled'});
  assert.equal(f.calls.pages,2);assert.equal(f.calls.released,1);
});

test('dispose waits for the scan in flight; the scan then reports host_stopped and opens no further page',async t=>{
  const f=fixture({events:[message(1,'continue',{attachments:[{name:marker}]}),{type:'turn_start',seq:2,submitted:true,requestId:'r1',turnId:'t1'},message(3,'later'),message(4,'later')]});
  f.holdPage(3);const pending=f.prompt();await tick();
  let disposed=false;const disposing=f.dispose().then(()=>disposed=true);
  await settle(20);assert.equal(disposed,false,'dispose waits for the page in flight');
  f.release();await assert.rejects(pending,{code:'host_stopped'});await disposing;
  assert.equal(disposed,true);assert.equal(f.calls.pages,3);assert.equal(f.calls.released,1);
  await assert.rejects(f.prompt(),{code:'host_stopped'});await f.dispose();
});

test('a scan the Host cancelled during dispose is reported as cancelled, and dispose does not count it a failure',async t=>{
  const host=new AbortController(),f=fixture({signal:host.signal,events:[message(1,'continue',{attachments:[{name:marker}]}),message(2,'later'),message(3,'later')]});
  f.holdPage(2);const pending=f.prompt();await tick();
  host.abort();let disposed=false;const disposing=f.dispose().then(()=>disposed=true);
  await settle(20);assert.equal(disposed,false);f.release();
  await assert.rejects(pending,{code:'cancelled'});await disposing;assert.equal(disposed,true);
});

test('every prompt waiting on one scan is told the same cancellation',async t=>{
  const host=new AbortController(),f=fixture({signal:host.signal,events:[message(1,'continue',{attachments:[{name:marker}]}),message(2,'later')]});
  t.after(()=>f.dispose());f.holdPage(2);
  const first=f.prompt(),second=f.prompt();await tick();assert.equal(f.calls.scans,1,'one scan serves both');
  host.abort();f.release();
  await assert.rejects(first,{code:'cancelled'});await assert.rejects(second,{code:'cancelled'});
});

test('a journal that cannot be read is a failure of the prompt, not a cancellation, and dispose does not repeat it',async t=>{
  const f=fixture();t.after(()=>f.dispose());f.hold.failAt=1;
  await assert.rejects(f.prompt(),{code:'EIO'});
  assert.equal(f.calls.released,1,'a stream that threw is released all the same');
  await f.dispose();
});

test('a stream that will not close still ends its scan',async t=>{
  const host=new AbortController(),f=fixture({signal:host.signal,events:[message(1,'continue',{attachments:[{name:marker}]}),message(2,'later')]});
  t.after(()=>f.dispose());f.hold.throwOnRelease=true;f.holdPage(2);
  const pending=f.prompt();await tick();host.abort();f.release();
  await assert.rejects(pending,{code:'cancelled'});assert.equal(f.calls.released,1);
});

test('a scan that finished before the Host stopped keeps its answer, and nothing is read for a prompt that follows the stop',async t=>{
  const host=new AbortController(),f=fixture({signal:host.signal});t.after(()=>f.dispose());
  assert.deepEqual(await f.prompt(),[]);assert.equal(f.calls.pages,2);
  host.abort();await assert.rejects(f.prompt(),{code:'cancelled'});
  assert.equal(f.calls.scans,1,'the cursor was kept, and no scan began after the stop');
});

test('a clear command after the delivered marker re-arms the bootstrap through a publication, which is then reused',async t=>{
  const f=fixture({events:[message(1,'continue',{attachments:[{name:marker}]}),{type:'turn_start',seq:2,submitted:true,requestId:'r1',turnId:'t1'},message(3,'/clear'),message(4,'again')]});t.after(()=>f.dispose());
  const attachments=await f.prompt();
  assert.equal(attachments.length,1);assert.equal(attachments[0].name,marker);assert.match(attachments[0].text,/remote-source/);
  assert.equal(f.calls.uploads,1);assert.equal(f.calls.pages,4);
  assert.equal((await f.prompt()).length,1);assert.equal(f.calls.uploads,1,'the published reference is reused');assert.equal(f.calls.pages,4,'and nothing past the cursor is read again');
});
