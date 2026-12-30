import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initialState,reduceEvent} from '../src/client/events.js';
import {formatTurnTime,turnMessageMeta,normalizeTurnUsage,normalizeAcpTokenUsage,emptyAcpTokenUsage,accumulateAcpTokenUsage,summarizeAcpTokenUsage,turnUsageRows,turnUsageText} from '../src/client/message-meta-model.js';
import {formatPercentage} from '../src/client/usage-model.js';

const event=(seq,type,extra={})=>({generation:'g',seq,type,sessionId:'root',turnId:'turn-1',...extra});
const usage={inputTokens:31158,cachedReadTokens:19803008,cachedWriteTokens:0,outputTokens:17282,totalTokens:19851448};

test('turn footer snapshots per-turn token usage at stop and reuses it during history projection', () => {
  let state=initialState();
  state=reduceEvent(state,event(1,'config',{config:{models:{currentValue:'deepseek-account/deepseek-flash'}}}));
  state=reduceEvent(state,event(2,'turn_start',{ts:1000}));
  state=reduceEvent(state,event(3,'stop',{stopReason:'end_turn',busy:false,ts:new Date(2026,10,26,17,10,5).getTime(),
    response:{usage}}));
  const turn=state.turns[JSON.stringify(['root','turn-1'])];
  const meta=turnMessageMeta(turn);
  assert.equal(meta.tokens,'19.9M');
  assert.equal(turnMessageMeta({tokens:{total:140673677}}).tokens,'141M','the per-turn pill uses the native K/M rounding');
  assert.equal(meta.usage.total,19851448);
  assert.equal(meta.usage.model,'deepseek-account/deepseek-flash');
  assert.match(String(meta.usage.cacheHit),/^99\.8/);
  assert.equal(meta.time,'17:10');
  assert.equal(meta.dateTime,new Date(turn.endedAt).toISOString());
  assert.equal(turnUsageText(meta.usage),'19,851,448 tok');
});

test('quota counters are accepted when the adapter exposes only token_count/model_usage', () => {
  const normalized=normalizeTurnUsage({_meta:{quota:{token_count:{inputTokens:10,cachedInputTokens:90,cachedWriteTokens:0,outputTokens:5,totalTokens:105},
    model_usage:[{model:'provider/model'}]}}});
  assert.deepEqual(normalized,{total:105,input:10,cacheRead:90,cacheWrite:0,output:5,cacheHit:90,model:'provider/model'});
  const rows=turnUsageRows(normalized,{model:'Model',cacheHit:'Cache',input:'Input',cacheRead:'Read',cacheWrite:'Write',output:'Output'});
  assert.deepEqual(rows.map(row=>row[0]),['Model','Cache','Input','Read','Output'],'a zero cache write is omitted, as the native DeepSeek dialog shows no such row');
  assert.equal(rows.find(row=>row[0]==='Read')[1],'90 tok');
});

test('missing usage or completion time stays explicit instead of being invented', () => {
  assert.deepEqual(turnMessageMeta({}),{usage:null,tokens:null,endedAt:null,time:null,dateTime:null});
  assert.equal(formatTurnTime(null),null);assert.equal(formatTurnTime(0),null);assert.equal(formatTurnTime(NaN),null);
  assert.equal(turnMessageMeta({tokens:{total:-1},endedAt:-1}).tokens,null);
  assert.equal(turnMessageMeta({tokens:{total:0},endedAt:new Date(2026,10,26,9,5).getTime()}).tokens,'0');
  assert.equal(normalizeTurnUsage(null),null);
  assert.deepEqual(turnUsageRows(null,{}),[]);
});

test('the usage dialog gives a row to a reported field only: no dash stands in for one the Agent did not report', () => {
  const labels={model:'Model',cacheHit:'Cache hit',input:'Input',cacheRead:'Cache read',cacheWrite:'Cache write',output:'Output'};
  // A Claude Code style report with no cache write and no model named.
  const partial=normalizeTurnUsage({usage:{input_tokens:900,cached_read_input_tokens:41000,output_tokens:1200,total_tokens:43100}});
  assert.deepEqual(turnUsageRows(partial,labels),[['Cache hit',formatPercentage(partial.cacheHit)],['Input','900 tok'],['Cache read','41,000 tok'],['Output','1,200 tok']]);
  // Only a total: the rows say nothing more than the headline does.
  assert.deepEqual(turnUsageRows(normalizeTurnUsage({usage:{total_tokens:500}}),labels),[]);
  // A reported zero input is a reported figure and keeps its row; a zero cache write is omitted like the dock; an empty model name is no model.
  assert.deepEqual(turnUsageRows({total:5,input:0,cacheRead:null,cacheWrite:0,output:5,cacheHit:null,model:''},labels),[['Input','0 tok'],['Output','5 tok']]);
  assert.deepEqual(turnUsageRows({total:5,input:null,cacheRead:null,cacheWrite:null,output:null,cacheHit:null,model:null},labels),[]);
});

test('assistant footer carries exactly copy, usage and completion time with a details popover', () => {
  const transcript=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
  const view=readFileSync(new URL('../src/client/native-message-view.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../src/client/native-message-view.css',import.meta.url),'utf8');
  assert.match(transcript,/h\(NativeMessageActions,\{clock:'end'\},[\s\S]*NativeMessageCopy[\s\S]*NativeMessageUsage[\s\S]*NativeMessageTime/);
  assert.match(transcript,/tokens:meta\.tokens,usage:meta\.usage/);
  assert.match(transcript,/labels:\{model:t\('flow\.usageModel'\),cacheHit:t\('flow\.cacheHit'\)/);
  assert.match(transcript,/time:meta\.time,dateTime:meta\.dateTime/);
  assert.match(view,/export function NativeMessageUsage/);
  assert.match(view,/export function NativeMessageTime/);
  assert.match(view,/h\(NativeIcon,\{name:'usage'/);
  assert.doesNotMatch(view,/h\(NativeIcon,\{name:'stats'/,'the native per-turn dialog uses the plain database glyph, not the stats glyph');
  assert.match(view,/rssh-turn-usage-rule/);
  assert.match(view,/rssh-turn-usage-route/);
  assert.match(view,/h\(ui\.Menu,\{open,onClose:\(\)=>setOpen\(false\),autoFocus:false,role:'dialog',align:'end'/);
  assert.match(view,/rssh-turn-usage-total/);
  assert.match(css,/\.rssh-native-message-meta/);
  assert.match(css,/font-variant-numeric: tabular-nums/);
  assert.match(css,/\.rssh-turn-usage-panel/);
  assert.match(css,/\.rssh-turn-usage-row/);
  // Native TurnUsagePanel geometry: 28px trigger with 8px side padding; 12px/18px
  // stat-dialog panel, 76px label column and 16px gap; header/rule spacing.
  assert.match(css,/\.rssh-turn-usage-trigger \{[^}]*height: calc\(28px \+ var\(--dsh-content-font-delta, 0px\)\);[^}]*padding: 6px 8px;[^}]*font-size: calc\(var\(--dsh-content-font-size-secondary, 13px\) - 1px\);/);
  assert.match(css,/\.rssh-native-menu\.rssh-turn-usage-panel \{[^}]*width: max-content;[^}]*min-width: min\(300px, calc\(100vw - 24px\)\);[^}]*max-width: min\(440px, calc\(100vw - 24px\)\);[^}]*padding: 16px;[^}]*font-size: 12px;[^}]*line-height: 18px;/);
  assert.match(css,/\.rssh-turn-usage-rows \{ display: grid; grid-template-columns: minmax\(76px, auto\) minmax\(0, 1fr\); gap: 6px 16px;/);
  assert.match(css,/\.rssh-turn-usage-header \{ display: flex; align-items: center; gap: 6px; margin-bottom: 8px;/);
  assert.match(css,/\.rssh-turn-usage-rule \{ margin-bottom: 10px; border-top: 0\.5px solid var\(--dsw-alias-border-l2\);/);
  assert.match(css,/\.rssh-turn-usage-row dd \{ color: var\(--dsw-alias-label-secondary\);/);
});

test('ACP v2 token_usage treats cached tokens as part of inputTokens and leaves missing counters unknown', () => {
  // A real Claude v2 call from the 2026-12-30 session: 24022 input includes 23040 cache read.
  assert.deepEqual(normalizeAcpTokenUsage({totalTokens:24109,inputTokens:24022,outputTokens:87,cachedReadTokens:23040,cachedWriteTokens:0},'m'),
    {total:24109,input:982,cacheRead:23040,cacheWrite:0,output:87,cacheHit:23040/24022*100,model:'m'});
  // A total the Agent omitted is still the sum of its reported input and output.
  assert.deepEqual(normalizeAcpTokenUsage({inputTokens:100,outputTokens:5,cachedReadTokens:10,cachedWriteTokens:0}),
    {total:105,input:90,cacheRead:10,cacheWrite:0,output:5,cacheHit:10,model:null});
  // Without the cache write count, uncached input and the cache-hit share are unknown, not zero.
  assert.deepEqual(normalizeAcpTokenUsage({totalTokens:105,inputTokens:100,outputTokens:5,cachedReadTokens:10}),
    {total:105,input:null,cacheRead:10,cacheWrite:null,output:5,cacheHit:null,model:null});
  assert.deepEqual(normalizeAcpTokenUsage({totalTokens:0,inputTokens:0,outputTokens:0,cachedReadTokens:0,cachedWriteTokens:0}),
    {total:0,input:0,cacheRead:0,cacheWrite:0,output:0,cacheHit:null,model:null});
  // A cached count larger than its input is inconsistent and contributes nothing.
  assert.equal(normalizeAcpTokenUsage({totalTokens:10,inputTokens:5,outputTokens:5,cachedReadTokens:10,cachedWriteTokens:0}),null);
  assert.equal(normalizeAcpTokenUsage(null),null);
});

test('ACP v2 usage accumulation sums calls and one incomplete call hides only its unknown fields', () => {
  let entry=accumulateAcpTokenUsage(undefined,{totalTokens:100,inputTokens:90,outputTokens:10,cachedReadTokens:40,cachedWriteTokens:0},'first');
  entry=accumulateAcpTokenUsage(entry,{totalTokens:120,inputTokens:100,outputTokens:20,cachedReadTokens:50,cachedWriteTokens:0},'second');
  assert.deepEqual(summarizeAcpTokenUsage(entry,'config/model'),
    {total:220,input:100,cacheRead:90,cacheWrite:0,output:30,cacheHit:90/(100+90)*100,model:'config/model'});
  assert.equal(summarizeAcpTokenUsage(entry).model,'first','without a configured label the first reported model is kept');
  const partial=accumulateAcpTokenUsage(entry,{totalTokens:1,inputTokens:1,outputTokens:0},'third');
  assert.deepEqual(summarizeAcpTokenUsage(partial),
    {total:221,input:null,cacheRead:null,cacheWrite:null,output:30,cacheHit:null,model:'first'});
  assert.equal(summarizeAcpTokenUsage(emptyAcpTokenUsage()),null);
  assert.equal(summarizeAcpTokenUsage(null),null);
  assert.equal(summarizeAcpTokenUsage(accumulateAcpTokenUsage(entry,{inputTokens:5},'x')),null,'an unusable call invalidates the turn total');
  assert.equal(summarizeAcpTokenUsage({calls:1,complete:{total:true},sums:{},model:null}),null);
});
