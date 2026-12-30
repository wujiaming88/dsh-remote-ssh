import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {usageDetails,formatTokens,formatPercentage,formatCost,sessionStats,formatElapsed,formatCompactTokens,formatPillTokens,formatStatDuration,formatTokensPerSecond,usageSummary,usageRollup,usageReading,activityReading,formatCacheHit} from '../src/client/usage-model.js';
import { t } from './helpers/usage-locale.mjs';
import {initialState,reduceEvent} from '../src/client/events.js';
import {mapSessionUpdate} from '../lib/acp-events.js';

const fixture={usage:{used:18398,size:256000,cost:{amount:0.074216,currency:'USD'}},
  config:{model:'ark/deepseek-flash',models:{currentValue:'ark/deepseek-flash',options:[{value:'ark/deepseek-flash',name:'DeepSeek Flash'}]},
    reasoningEffort:'high',reasoning:{currentValue:'high',options:[{value:'high',name:'High'}]},
    modes:{currentModeId:'plan',availableModes:[{id:'plan',name:'Plan'}]}},
  binding:{agent:'claude',agentLabel:'Claude Code',sessionId:'remote-123',remotePath:'/remote/project',pendingTurns:0},connected:true};

test('context and cumulative cost keep their actual protocol meaning',()=>{
  const value=usageDetails(fixture);
  assert.equal(value.percent,18398/256000*100);assert.equal(value.remaining,237602);assert.equal(value.capacity,256000);
  assert.equal(value.model,'DeepSeek Flash');assert.equal(value.reasoning,'High');assert.equal(value.mode,'Plan');
  assert.deepEqual(value.cost,{amount:0.074216,currency:'USD'});assert.equal(value.status,'ready');assert.equal(value.connected,true);
});
// Every Claude Code Session in the real journals reports `model: "default"` and
// carries the resolved model under nativeMeta. Three Sessions, three models.
test('a Claude Code adapter names the model that is really answering, not its placeholder',()=>{
  const config={model:'default',models:{currentValue:'default',options:[{value:'default',name:'Default'}]}};
  for(const real of ['kimi-k3-1-pro-261024','deepseek-v4-1-flash-261017','glm-5-4-261123']){
    const state={config,usage:{used:1000,size:256000,model:'default',nativeMeta:{'_claude/model':real}},binding:{agent:'claude',agentLabel:'Claude Code'}};
    assert.equal(usageDetails(state).model,real,'the adapter must not report "Default" for '+real);
  }
  // Until the adapter reports, the selected config option is the honest answer:
  // the reader chose it and it is all anyone knows.
  assert.equal(usageDetails({config,usage:{model:'default'}}).model,'Default');
  // An adapter that reports a real name directly is believed as before.
  assert.equal(usageDetails({config,usage:{model:'ark/deepseek-flash'}}).model,'ark/deepseek-flash');
});
test('missing, zero and invalid values are distinguishable instead of inventing free usage',()=>{
  const empty=usageDetails({});assert.equal(empty.used,null);assert.equal(empty.capacity,null);assert.equal(empty.percent,null);assert.equal(empty.cost,null);
  const zero=usageDetails({usage:{used:0,size:256000,cost:{amount:0,currency:'USD'}}});assert.equal(zero.percent,0);assert.equal(zero.remaining,256000);assert.equal(zero.cost.amount,0);
  for(const value of [null,undefined,NaN,Infinity,-1,'12']){
    const state=usageDetails({usage:{used:value,size:0,cost:{amount:value}}});assert.equal(state.used,null);assert.equal(state.percent,null);assert.equal(state.cost,null);
  }
});
test('unusual context occupancy has an honest label and a bounded visual bar',()=>{
  const over=usageDetails({usage:{used:120,size:100}});assert.equal(over.percent,120);assert.equal(over.barPercent,100);assert.equal(over.remaining,0);assert.equal(over.tone,'error');
  assert.equal(usageDetails({usage:{used:95,size:100}}).tone,'warning');
  assert.equal(usageDetails({usage:{used:10,size:100}}).tone,'normal');
});
test('unknown selectors stay unreported and current option labels are used when present',()=>{
  const absent=usageDetails({config:{models:{currentValue:null,options:[]},reasoning:{currentValue:null,options:[]}}});assert.equal(absent.model,null);assert.equal(absent.reasoning,null);
  assert.equal(usageDetails({config:{model:'provider/model'}}).model,'provider/model');
  assert.equal(usageDetails({...fixture,permissions:[{requestId:'p'}],running:true}).status,'waiting');
});
test('formatting adds grouping, reads cost to cents without zeroing a sub-cent charge, and never displays NaN',()=>{
  assert.equal(formatTokens(null),'—');assert.equal(formatPercentage(null),'—');assert.equal(formatCost(null),'—');
  assert.equal(formatTokens(256000).replace(/[^0-9]/g,''),'256000');
  assert.match(formatPercentage(7.186),/^7[.,]2%$/);
  // Cost is money a reader compares against a price list: two decimals. These
  // are the real Session running totals from the journals and the dock.
  assert.match(formatCost({amount:19.443695,currency:'USD'}),/^19[.,]44 USD$/);
  assert.match(formatCost({amount:32.82188700000002,currency:'USD'}),/^32[.,]82 USD$/);
  assert.match(formatCost({amount:1234.5,currency:'USD'}),/^1[.,]234[.,]50 USD$/);
  assert.equal(formatCost({amount:0,currency:'USD'}).replace(/[.,]/g,'.'),'0.00 USD');
  // Below one cent the digits are kept down to the first significant one: a
  // real charge rounded to "0.00" would be a false reading.
  assert.equal(formatCost({amount:0.0000004,currency:'USD'}).replace(/[.,]/g,'.'),'0.0000004 USD');
  assert.doesNotMatch(formatCost({amount:0.0000004,currency:'USD'}),/^0[.,]0+ USD$/);
  assert.equal(formatCost({amount:0.004,currency:'USD'}).replace(/[.,]/g,'.'),'0.004 USD');
  assert.equal(formatCost({amount:0.01,currency:'USD'}).replace(/[.,]/g,'.'),'0.01 USD');
  // Invalid amounts are absent, not zero and not NaN.
  for(const amount of [NaN,Infinity,-1,'12'])assert.equal(formatCost({amount,currency:'USD'}),'—');
  assert.equal(formatCost({amount:19.443695}),'19.44','no currency: the figure alone');
});
test('root usage is not overwritten by subagents or inherited source-session billing',()=>{
  const root=reduceEvent(initialState(),{type:'usage',generation:'g',seq:1,sessionId:'root',used:20,size:100,cost:{amount:1,currency:'USD'}});
  const child=reduceEvent(root,{type:'usage',generation:'g',seq:2,sessionId:'child',rootSessionId:'root',used:99,size:100,cost:{amount:5,currency:'USD'}});
  assert.equal(child.usage,root.usage);
  const fork=reduceEvent(initialState(),{type:'usage',generation:'g',seq:1,sessionId:'root',inherited:true,used:20,size:100,cost:{amount:1,currency:'USD'}});
  assert.equal(fork.usage,null);
});
test('Host usage mapping validates amounts without converting absence to zero',()=>{
  const missing=mapSessionUpdate({sessionUpdate:'usage_update'});assert.deepEqual(missing,{type:'usage',used:null,size:null,cost:null,native:'usage_update'});
  const valid=mapSessionUpdate({sessionUpdate:'usage_update',used:0,size:100,cost:{amount:0,currency:'USD'}});assert.equal(valid.used,0);assert.equal(valid.cost.amount,0);
  assert.equal(mapSessionUpdate({sessionUpdate:'usage_update',used:Infinity,size:-1,cost:{amount:NaN}}).cost,null);
});
test('context meter is a click-open ring below the composer, not a hover icon',()=>{
  const ui=readFileSync(new URL('../src/client/native-overlays.js',import.meta.url),'utf8');
  const usage=readFileSync(new URL('../src/client/usage.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');
  assert.match(usage,/export function UsageMeter/);
  assert.match(usage,/if \(details.percent === null\) return null/);   // render nothing without data
  assert.match(usage,/viewBox:'0 0 14 14'/);assert.match(usage,/strokeDasharray/);assert.match(usage,/rotate\(-90 7 7\)/);
  assert.match(usage,/onClick:\(\)=>setOpen\(value=>!value\)/);         // click-open, not hover
  assert.doesNotMatch(usage,/onMouseEnter|onMouseLeave|onFocusCapture|onBlurCapture/);
  assert.match(usage,/role:'dialog',align:'end'/);
  assert.match(usage,/t\('usage.context'\)/);assert.doesNotMatch(usage,/'usage.cost'/);
  assert.match(usage,/~\$\{formatTokens\(details.used\)\} \/ \$\{formatTokens\(details.capacity\)\}/);
  assert.doesNotMatch(usage,/h\('details'|usage.details|usage.path|usage.sessionId/);
  assert.match(css,/\.rssh-meter-trigger\s*\{[^}]*border-radius: var\(--dsw-radius-sm\)/);
  // A step under the secondary size, as the app's own trigger reads (DSH 0.3.0-rc.1, ContextMeter.module.css .trigger).
  assert.match(css,/\.rssh-meter-trigger\s*\{[^}]*font-size: calc\(var\(--dsh-content-font-size-secondary, 13px\) - 1px\)/);
  assert.match(css,/\.rssh-meter-track[^}]*stroke: var\(--dsw-alias-border-l3\)/);
  assert.match(css,/\.rssh-meter-panel\s*\{[^}]*width: min\(264px/);
  assert.match(css,/\.rssh-meter-bar/);assert.match(css,/\.rssh-meter-segment/);
  assert.match(ui,/if \(current.current.role === 'dialog'\) return;/);
  // The Sidebar's own fill is the one token added for the session list: the disc under the status at the corner of an Agent's mark is the fill the row rests on (src/client/styles.css, .rssh-session-agent-dot).
  // The ring a control shows the keyboard is the app's own: its width and colour are the theme's (dsh-client-ui-theme/src/styles/focus.css).
  const vars=[...css.matchAll(/var\((--[\w-]+)/g)].map(match=>match[1]);
  assert.ok(vars.every(name=>['--dsw-alias-','--dsw-radius-','--dsw-focus-ring-','--dsw-specific-input-major','--dsw-specific-selector','--dsw-elevation-soft','--dsw-elevation-panel','--dsw-specific-bubble','--dsw-specific-menu','--dsw-specific-sidebar-fill','--dsw-menu-backdrop-filter','--dsw-elevation-prominent','--dsw-font-','--ds-font-','--dsh-'].some(prefix=>name.startsWith(prefix))));
});

test('session statistics count settled turns, running work and elapsed age from ACP facts',()=>{
  const base=initialState();
  const turns=JSON.stringify(['root','t1']);
  let state={...base,turns:{[turns]:{status:'completed',startedAt:1000,endedAt:5000}},binding:{...base.binding,startedAt:1000}};
  const stats=sessionStats(state);
  assert.equal(stats.completed,1);assert.equal(stats.running,0);assert.equal(stats.startedAt,1000);
  assert.equal(formatElapsed(4000),'4s');assert.equal(formatElapsed(140000),'2m 20s');assert.equal(formatElapsed(null),'—');
  assert.equal(sessionStats({}).completed,0);assert.equal(sessionStats({}).startedAt,null);
  assert.equal(sessionStats({turns:{[turns]:{status:'running'}},binding:{startedAt:0,createdAt:999}}).startedAt,999);
});
// The three tests below were rewritten with the dock. Each assertion keeps the
// intent of the one it replaces and says so; where an earlier test banned
// something that is now shown, the reason for the change is stated.
test('session statistics pill is a click-open dock entry beside the context meter, typed like the native dialog',()=>{
  const usage=readFileSync(new URL('../src/client/usage.js',import.meta.url),'utf8');
  const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');
  assert.match(usage,/export function SessionStatsPill/);
  // The native stats dialog is read from the Host's step ledger, not the page's
  // own age and turn status: the pill takes only the measured metrics.
  assert.doesNotMatch(usage,/setInterval|formatElapsed|sessionStats/);
  assert.match(usage,/const segments=activityReading\(metrics,t\);/);
  assert.match(usage,/if\(metrics&&metrics\.steps>0\)/);
  // Empty remains empty: no measured step renders no pill.
  assert.match(usage,/const available=segments\.length>0/);assert.match(usage,/if\(!available\)return null/);
  // Each pill carries its dock role the way a native pill does.
  assert.match(usage,/stat:\x27activity\x27/);assert.match(usage,/stat:\x27usage\x27/);
  assert.match(usage,/\x27data-composer-stat\x27:stat/);
  // Beside the context meter, in the dock.
  assert.match(chat,/dock: h\(React\.Fragment,null,h\(SessionStatsPill,\{metrics\}\),h\(UsagePill,\{state:dock\}\),h\(UsageMeter,\{state\}\)\)/);
  const view=readFileSync(new URL('../src/client/native-composer-view.js',import.meta.url),'utf8');
  assert.match(view,/h\(\x27div\x27, \{className: \x27rssh-native-composer-dock\x27, \x27data-composer-dock\x27: \x27\x27\}, dock\)/);
  // The dialog's body type is the native stat-dialog.module.css type (12/18),
  // not the composer type it used to inherit through the popover anchor.
  assert.match(css,/\.rssh-native-menu\.rssh-stat-panel\s*\{[^}]*font-size: 12px;[^}]*line-height: 18px;/);
  assert.match(css,/\.rssh-stat-title-label > svg\s*\{[^}]*width: 14px; height: 14px/);
});
test('compact context tokens remain visible; the native pill formatter is whole above 100 and one decimal below',()=>{
  assert.equal(formatCompactTokens(null),'—');assert.equal(formatCompactTokens(0),'0');
  assert.match(formatCompactTokens(28100),/^28[.,]1K$/);assert.equal(formatCompactTokens(1000000),'1M');
  assert.equal(formatPillTokens(null),'—');assert.equal(formatPillTokens(705),'705');assert.equal(formatPillTokens(28100),'28.1K');
  assert.equal(formatPillTokens(12200),'12.2K');assert.equal(formatPillTokens(140673),'141K');
  assert.equal(formatPillTokens(140673677),'141M','the native composer pill rounds 140.7M tokens to 141M');
  assert.equal(usageSummary(usageDetails({})),null);
  assert.deepEqual(usageSummary(usageDetails({usage:{used:0}})),{kind:'context',value:'0 tok'});
  assert.equal(usageSummary(usageDetails({usage:{used:28100}})).kind,'context');
  // A cost with no token detail still yields no pill: the usage pill is about
  // tokens, and the native one hides for a Session that never billed any.
  for (const amount of [0,0.42]) assert.equal(usageSummary(usageDetails({usage:{cost:{amount,currency:'USD'}}})),null);
  assert.deepEqual(usageReading(usageRollup({turns:{}}),t),[]);
  assert.deepEqual(usageReading(usageRollup({turns:{a:{tokens:{total:0}}}}),t),[]);
});
test('native duration and speed formatting use localised units and whole tok/s from ten up',()=>{
  assert.equal(formatStatDuration(null,t),'—');
  assert.equal(formatStatDuration(2000,t),'2秒');
  assert.equal(formatStatDuration(1500,t),'1.5秒');
  assert.equal(formatStatDuration(59990,t),'60秒');
  assert.equal(formatStatDuration(60000,t),'1分0秒');
  assert.equal(formatStatDuration(2708572,t),'45分9秒');
  assert.equal(formatStatDuration(2787882,t),'46分28秒');
  assert.equal(formatTokensPerSecond(null),'—');
  assert.equal(formatTokensPerSecond(7.54),'7.5');
  assert.equal(formatTokensPerSecond(42.25),'42');
  assert.equal(formatTokensPerSecond(227.8),'228');
});
test('activity readings follow the native turns/steps and TPS pill; no observed step means no reading',()=>{
  assert.deepEqual(activityReading(null,t),[]);
  assert.deepEqual(activityReading({turns:3,steps:0,tps:5},t),[]);
  assert.deepEqual(activityReading({turns:3,steps:9,tps:null},t),['3 轮 9 步']);
  assert.deepEqual(activityReading({turns:13,steps:605,tps:227.8},t),['13 轮 605 步','228 tok/s']);
  assert.deepEqual(activityReading({turns:13,steps:605,tps:0},t),['13 轮 605 步','0 tok/s']);
});
test('usage and activity use the native pills icons, labels and rows, with no cost or reported-turn row',()=>{
  const source=readFileSync(new URL('../src/client/usage.js',import.meta.url),'utf8');
  assert.match(source,/export function UsagePill/);assert.match(source,/export function SessionStatsPill/);
  const icons=readFileSync(new URL('../src/client/native-icons.js',import.meta.url),'utf8');
  const iconAst=parse(icons,{ecmaVersion:'latest',sourceType:'module'});
  const map=iconAst.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.declarations?.[0]?.id.name==='NATIVE_ICON_SOURCES').declaration.declarations[0].init.arguments[0];
  const key=name=>map.properties.find(property=>property.key.value===name).value.properties.find(property=>property.key.value==='key').value.value;
  assert.equal(key('activity'),'gauge-outline');assert.equal(key('usage'),'database-outline');
  assert.equal(key('stats'),'data-outline','the per-message usage widget keeps the chart glyph');
  assert.notEqual(key('activity'),key('usage'));
  assert.match(source,/function ActivityIcon\(\)\{return h\(NativeIcon,\{name:\x27activity\x27,size:14/);
  assert.match(source,/function UsageIcon\(\)\{return h\(NativeIcon,\{name:\x27usage\x27,size:14/);
  assert.doesNotMatch(source,/usage\.contextNote|rssh-meter-note|这是当前上下文占用|并非累计输入|Current context occupancy, not cumulative/);
  assert.doesNotMatch(source,/usage\.costNote|不代表最终账单|not a final invoice/);
  assert.match(source,/row\(\x27usage\.model\x27,details\.model\)/);
  assert.match(source,/formatTokens\(details\.used\)\} \/ \$\{formatTokens\(details\.capacity\)/);
  assert.doesNotMatch(source,/row\(\x27usage\.capacity\x27/);
  // Session statistics dialog: native rows from the Host's step ledger, only
  // where measured; no elapsed age, completed/cancelled counts or running word.
  assert.match(source,/if\(metrics&&metrics\.steps>0\)\{/);
  assert.match(source,/if\(metrics\.llmMs>0\)rows\.push\(\[t\(\x27stats\.llmTime\x27\),formatStatDuration\(metrics\.llmMs,t\)\]\)/);
  assert.match(source,/if\(metrics\.toolMs>0\)rows\.push\(\[t\(\x27stats\.toolTime\x27\),formatStatDuration\(metrics\.toolMs,t\)\]\)/);
  assert.match(source,/if\(metrics\.ttft\)rows\.push\(\[t\(\x27stats\.ttftLabel\x27\),formatStatDuration\(metrics\.ttft\.averageMs,t\)\]\)/);
  assert.match(source,/if\(metrics\.tps!=null\)rows\.push\(\[t\(\x27stats\.tpsLabel\x27\),t\(\x27stats\.tokensPerSecond\x27,\{tps:formatTokensPerSecond\(metrics\.tps\)\}\)\]\)/);
  assert.doesNotMatch(source,/formatElapsed|formatCost|stats\.running|stats\.completed|stats\.cancelled|stats\.interrupted|stats\.elapsed|stats\.sessionCost|stats\.reportedTurns/);
  assert.doesNotMatch(source,/decodeSpeed/);
  // Usage dialog: native title, exact total and the reported buckets only.
  assert.match(source,/rollup\.cacheHit/);
  assert.match(source,/t\(\x27stats\.input\x27\),formatTokens\(rollup\.input\)/);
  assert.match(source,/headline:rollup\.total!==null\?t\(\x27stats\.exactTokens\x27,\{value:formatTokens\(rollup\.total\)\}\):null,rows/);
  assert.doesNotMatch(source,/t\(\x27stats\.(sessionCost|reportedTurns)\x27\)/);
  assert.match(source,/if\(details\.percent===null\)setOpen\(false\)/);
  // Every zh string has an en twin, in the same order, and the labels are the
  // native DSH 0.4.0-rc.2 ones this dock is read beside.
  const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
  const messages=ast.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.declarations?.[0]?.id.name==='messages').declaration.declarations[0].init;
  const keysOf=lang=>messages.properties.find(p=>p.key.name===lang).value.properties.map(p=>p.key.value);
  const dictOf=lang=>Object.fromEntries(messages.properties.find(p=>p.key.name===lang).value.properties.map(p=>[p.key.value,p.value.value]));
  assert.deepEqual(keysOf('en'),keysOf('zh'),'every message key exists in both locales, in the same order');
  const zh=dictOf('zh'),en=dictOf('en');
  assert.equal(zh['stats.title'],'会话统计');assert.equal(zh['stats.counts'],'{turns} 轮 {steps} 步');
  assert.equal(zh['stats.llmTime'],'模型用时');assert.equal(zh['stats.toolTime'],'工具调用用时');
  assert.equal(zh['stats.ttftLabel'],'首 token 平均（TTFT）');assert.equal(zh['stats.tpsLabel'],'输出速度（TPS）');
  assert.equal(zh['stats.usageTitle'],'Token 用量');assert.equal(zh['stats.exactTokens'],'{value} tok');
  assert.equal(zh['stats.input'],'未缓存输入');assert.equal(zh['stats.cacheRead'],'缓存读取');
  assert.equal(zh['stats.cacheWrite'],'缓存写入');assert.equal(zh['stats.output'],'输出');
  assert.equal(en['stats.title'],'Session statistics');assert.equal(en['stats.counts'],'{turns} turns {steps} steps');
  assert.equal(en['stats.llmTime'],'LLM time');assert.equal(en['stats.toolTime'],'Tool time');
  assert.equal(en['stats.ttftLabel'],'Avg time to first token (TTFT)');assert.equal(en['stats.tpsLabel'],'Tokens per second (TPS)');
  assert.equal(en['stats.usageTitle'],'Token usage');assert.equal(en['stats.exactTokens'],'{value} tok');
  assert.equal(en['stats.input'],'Uncached input');assert.equal(en['stats.cacheRead'],'Cached input');
  assert.equal(en['stats.cacheWrite'],'Cache write');assert.equal(en['stats.output'],'Output');
  for(const key of keysOf('zh'))assert.ok(!/累计费用|Cumulative cost/.test(key));
  for(const gone of ['stats.completed','stats.cancelled','stats.cancelledLabel','stats.interrupted','stats.elapsed','stats.elapsedLabel','stats.running','stats.turnsLabel','stats.turnsCount','stats.sessionCost','stats.reportedTurns']){
    assert.equal(gone in zh,false,gone+' is not native');
  }
});
test('Escape closes every dock popover from its trigger without swallowing Tab or closed Escape',()=>{
  const source=readFileSync(new URL('../src/client/usage.js',import.meta.url),'utf8');
  const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
  const node=ast.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.id?.name==='dismissUsagePopover').declaration;
  const dismiss=new Function(source.slice(node.start,node.end)+';return dismissUsagePopover;')();
  const calls=[];
  const event=key=>({key,preventDefault:()=>calls.push('prevent'),stopPropagation:()=>calls.push('stop')});
  dismiss(event('Tab'),true,()=>calls.push('close'));dismiss(event('Escape'),false,()=>calls.push('close'));assert.deepEqual(calls,[]);
  dismiss(event('Escape'),true,()=>calls.push('close'));assert.deepEqual(calls,['prevent','stop','close']);
  // There were three call sites when each pill wired its own; now the context
  // meter wires one and the shared StatPill wires one for both statistics
  // pills. Three popovers, two call sites — count the triggers instead.
  assert.equal([...source.matchAll(/onKeyDown:event=>dismissUsagePopover/g)].length,2);
  assert.match(source,/anchor:h\(\x27button\x27,\{\.\.\.pillProps,\x27aria-haspopup\x27:\x27dialog\x27,\x27aria-expanded\x27:open,onClick:/);
  assert.match(source,/\x27aria-haspopup\x27:\x27dialog\x27/);
  // Both statistics pills go through the one component, so neither can regress alone.
  assert.equal([...source.matchAll(/return h\(StatPill,\{stat:/g)].length,2);
});