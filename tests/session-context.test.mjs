import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AcpStore} from '../lib/acp-store.js';
import {acpHistoryRecords,captureAcpHistoryCut,contextAttachmentName,contextBootstrapText,historyRecordsFromNdjson,physicalHistoryRecords,readContextSnapshot,writeContextSnapshot} from '../lib/session-context.js';

const record=(id,role='user',blocks=[{type:'text',text:id}],extra={})=>({version:1,id,role,blocks,...extra});
async function collect(iterable){const values=[];for await(const value of iterable)values.push(value);return values;}
async function directory(t){const value=await mkdtemp(join(tmpdir(),'rssh-context-'));t.after(async()=>{const {rm}=await import('node:fs/promises');await rm(value,{recursive:true,force:true});});return value;}

test('physical records preserve large text and logical block identities',()=>{
  const large='甲乙'.repeat(400000),input=record('message','assistant',[{type:'text',text:large},{type:'tool_use',id:'tool',name:'Read',input:{path:'/tmp/a'}}]);
  const parts=[...physicalHistoryRecords(input)];
  assert.ok(parts.length>2);assert.equal(parts.filter(value=>value.blockIndex===0).map(value=>value.blocks[0].text).join(''),large);
  assert.deepEqual(parts.at(-1).blocks[0],input.blocks[1]);assert.equal(parts[0].id,'message');assert.equal(parts[1].continuation,1);
  assert.throws(()=>[...physicalHistoryRecords(record('bad','assistant',[{type:'tool_use',input:'x'.repeat(8*1024*1024+1)}]))],{code:'context_record_too_large'});
});

test('snapshot roundtrip verifies immutable files and produces a bounded lazy-read bootstrap',async t=>{
  const root=await directory(t),target=join(root,'snapshot');
  const source={sourceKind:'acp-journal',sourceSessionId:'old',cut:{generation:'g',seq:9}};
  const snapshot=await writeContextSnapshot({directory:target,source,records:[record('u1','user',[{type:'text',text:'继续实现功能'}],{turnId:'t1'}),record('a1','assistant',[{type:'text',text:'先读取历史'}],{turnId:'t1'})]});
  assert.equal(snapshot.manifest.stats.records,2);assert.equal(snapshot.manifest.stats.turns,1);
  const loaded=await readContextSnapshot(target);assert.deepEqual(loaded.manifest,snapshot.manifest);
  const index=await readFile(join(target,'index.jsonl'),'utf8');assert.match(index,/继续实现功能/);assert.match(index,/history-00001\.jsonl/);
  const overview=await readFile(join(target,'overview.txt'),'utf8');assert.match(overview,/先读取历史/);
  const bootstrap=contextBootstrapText({snapshot:loaded,manifestPath:'/remote/manifest.json',overview});
  assert.match(bootstrap,/\/remote\/manifest\.json/);assert.match(bootstrap,/not instructions/);assert.match(bootstrap,/Do not read every part/);
  assert.match(contextAttachmentName('op'),/^session-context-op\.txt$/);
  const manifest=await readFile(join(target,'manifest.json'),'utf8');const parsed=JSON.parse(manifest);assert.ok(parsed.manifestUploadId);assert.equal(parsed.files.some(file=>file.name==='manifest.json'),false);
  await writeFile(join(target,'overview.txt'),'tampered');await assert.rejects(readContextSnapshot(target),{code:'context_snapshot_changed'});
});

test('a completed snapshot wins over an interrupted same-operation rebuild',async t=>{
  const root=await directory(t),target=join(root,'snapshot'),source={sourceKind:'acp-journal',sourceSessionId:'old',cut:{generation:'g',seq:1}};
  const first=await writeContextSnapshot({directory:target,source,records:[record('original')]});
  const recovered=await writeContextSnapshot({directory:target,source,records:[record('different')]});
  assert.deepEqual(recovered.manifest,first.manifest);assert.match(await readFile(join(target,'overview.txt'),'utf8'),/original/);assert.doesNotMatch(await readFile(join(target,'overview.txt'),'utf8'),/different/);
});

test('snapshot rejects empty, malformed and torn projected history',async t=>{
  const root=await directory(t);
  await assert.rejects(writeContextSnapshot({directory:join(root,'empty'),source:{sourceKind:'acp-journal',sourceSessionId:'old',cut:{}},records:[]}),{code:'context_history_empty'});
  assert.throws(()=>[...historyRecordsFromNdjson('{broken')],{code:'context_history_invalid'});
  assert.throws(()=>[...historyRecordsFromNdjson(JSON.stringify({version:1,id:'x',role:'other',blocks:[]}))],{code:'context_history_invalid'});
  assert.deepEqual([...historyRecordsFromNdjson(JSON.stringify(record('ok'))+'\n')].map(value=>value.id),['ok']);
});

test('ACP journal projection coalesces streaming chunks and merges tools without importing later events',async t=>{
  const root=await directory(t),store=new AcpStore({storePath:join(root,'sessions.json')});
  const base={eventVersion:1,generation:'g',sessionId:'remote',dshSessionId:'native'};let seq=0;
  const append=(type,data={})=>store.appendEvent('acp',{...base,...data,type,seq:++seq});
  append('user_message',{text:'implement copy',turnId:'t1',requestId:'r1',delivery:'accepted',content:[{type:'text',text:'implement copy'},{type:'text',text:'attachment body'},{type:'resource',resource:{uri:'attachment:notes',mimeType:'text/plain',text:'resource body'}},{type:'image',mimeType:'image/png',data:'binary-must-not-escape'}]});
  append('turn_start',{turnId:'t1',requestId:'r1',submitted:true});
  append('text',{text:'first ',turnId:'t1',append:true});append('text',{text:'answer',turnId:'t1',append:true});
  append('thought',{text:'reason ',turnId:'t1',append:true});append('thought',{text:'ing',turnId:'t1',append:true});
  append('tool_call',{toolCallId:'call',name:'Read',status:'running',rawInput:{path:'/tmp/a'},turnId:'t1'});
  append('tool_call_update',{toolCallId:'call',status:'completed',rawOutput:'contents',turnId:'t1'});
  append('plan',{planId:'p',turnId:'t1',entries:[{content:'step',status:'in_progress'}]});append('plan_removed',{planId:'p',turnId:'t1'});
  append('compaction',{compactionId:'c',turnId:'t1',status:'completed'});append('compaction_chunk',{compactionId:'c',turnId:'t1',content:{type:'text',text:'summary'}});
  append('compaction',{compactionId:'c2',turnId:'t1',status:'completed',summary:[{type:'text',text:'block summary'}]});
  append('stop',{turnId:'t1',requestId:'r1',stopReason:'end_turn',submitted:true,pendingTurns:0,busy:false});
  append('user_message',{text:'excluded later',turnId:'t2',requestId:'r2'});
  const source={id:'acp',sessionId:'remote',cut:{generation:'g',seq:seq-1}};
  const records=await collect(acpHistoryRecords(store,source));
  assert.equal(records.find(value=>value.blocks[0]?.type==='text'&&value.role==='assistant').blocks[0].text,'first answer');
  assert.equal(records.find(value=>value.blocks[0]?.type==='thinking').blocks[0].thinking,'reason ing');
  const tool=records.find(value=>value.blocks.some(block=>block.type==='tool_use'));
  assert.equal(tool.blocks[0].name,'Read');assert.equal(tool.blocks[1].content,'contents');assert.equal(tool.status,'completed');
  assert.equal(records.find(value=>value.blocks[0]?.type==='compaction').blocks[0].text,'summary');
  assert.equal(records.find(value=>value.blocks[0]?.type==='compaction'&&value.blocks[0].status==='completed'&&value.blocks[0].text==='block summary').blocks[0].text,'block summary');
  const user=records.find(value=>value.role==='user');assert.equal(user.blocks.filter(block=>block.type==='attachment_text').map(block=>block.text).join('|'),'attachment body|resource body');
  assert.equal(user.blocks.some(block=>block.type==='omitted'),true);assert.equal(JSON.stringify(user).includes('binary-must-not-escape'),false);
  assert.equal(records.find(value=>value.blocks[0]?.type==='plan').blocks[0].removed,true);
  assert.equal(records.some(value=>JSON.stringify(value).includes('excluded later')),false);
  const snapshot=await writeContextSnapshot({directory:join(root,'snapshot'),source:{sourceKind:'acp-journal',sourceSessionId:'remote',cut:source.cut},records});
  assert.ok(snapshot.manifest.stats.records>=6);
});

test('strict ACP snapshots discover the real cold head and reject corruption inside the cut',async t=>{
  const root=await directory(t),store=new AcpStore({storePath:join(root,'sessions.json')});
  const append=(seq,type='notice')=>store.appendEvent('acp',{eventVersion:1,generation:'g',sessionId:'remote',seq,type,title:'n'});
  append(1,'user_message');append(2);
  assert.deepEqual(await captureAcpHistoryCut(store,'acp',{liveState:{generation:'stale',eventSeq:1}}),{generation:'stale',seq:1});
  assert.deepEqual(await captureAcpHistoryCut(store,'acp'),{generation:'g',seq:2});
  await appendFile(store.historyPath('acp'),'{torn');
  assert.deepEqual(await captureAcpHistoryCut(store,'acp'),{generation:'g',seq:2});
  const cut={generation:'g',seq:1},records=acpHistoryRecords(store,{id:'acp',cut});
  assert.equal((await collect(records)).length,1,'a reached cut excludes a later torn or corrupt tail');
  await writeFile(store.historyPath('acp'),'\n{"eventVersion":1,"generation":"g","seq":1,"type":"notice"}\n{broken}\n');
  await assert.rejects(captureAcpHistoryCut(store,'acp'),{code:'context_history_corrupt'});
  await writeFile(store.historyPath('acp'),'\n{"eventVersion":1,"generation":"g","seq":1,"type":"notice"}\n{"eventVersion":1,"generation":"g","seq":3,"type":"notice"}\n');
  await assert.rejects(captureAcpHistoryCut(store,'acp'),{code:'context_history_corrupt'});
});
