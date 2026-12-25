import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {usageDetails,formatTokens,formatPercentage,formatCost,sessionStats,formatElapsed,formatCompactTokens,usageSummary,usageRollup,usageReading,activityReading,formatCacheHit} from '../src/client/usage-model.js';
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
test('session statistics pill is a click-open dock entry beside the context meter',()=>{
  const usage=readFileSync(new URL('../src/client/usage.js',import.meta.url),'utf8');
  const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
  assert.match(usage,/export function SessionStatsPill/);
  // Age still ticks so an idle Session's elapsed time does not freeze.
  assert.match(usage,/setInterval\(\(\)=>setNow\(Date\.now\(\)\),30000\)/);
  assert.match(usage,/formatElapsed\(elapsedMs\)/);
  // Empty remains empty: a Session with no turn at all renders nothing. The
  // test is on the reading, not on a hard-coded pair of fields, because the
  // reading now also knows about cancelled and interrupted turns.
  assert.match(usage,/const available=segments\.length>0/);assert.match(usage,/if\(!available\)return null/);
  // Each pill carries its dock role the way a native pill does.
  assert.match(usage,/stat:\x27activity\x27/);assert.match(usage,/stat:\x27usage\x27/);
  assert.match(usage,/\x27data-composer-stat\x27:stat/);
  // Beside the context meter, in the dock. The pills count the whole Session
  // (`dock`, from the journal's turn boundaries) and the meter reads now.
  assert.match(chat,/dock: h\(React\.Fragment,null,h\(SessionStatsPill,\{state:dock,metrics\}\),h\(UsagePill,\{state:dock\}\),h\(UsageMeter,\{state\}\)\)/);
  const view=readFileSync(new URL('../src/client/native-composer-view.js',import.meta.url),'utf8');
  assert.match(view,/h\(\x27div\x27, \{className: \x27rssh-native-composer-dock\x27, \x27data-composer-dock\x27: \x27\x27\}, dock\)/);
});
test('compact context tokens remain visible but cost-only readings are hidden',()=>{
  assert.equal(formatCompactTokens(null),'—');assert.equal(formatCompactTokens(0),'0');
  assert.match(formatCompactTokens(28100),/^28[.,]1K$/);assert.equal(formatCompactTokens(1000000),'1M');
  assert.equal(usageSummary(usageDetails({})),null);
  assert.deepEqual(usageSummary(usageDetails({usage:{used:0}})),{kind:'context',value:'0 tok'});
  assert.equal(usageSummary(usageDetails({usage:{used:28100}})).kind,'context');
  // A cost with no token detail still yields no pill: the usage pill is about
  // tokens, and the native one hides for a Session that never billed any.
  for (const amount of [0,0.42]) assert.equal(usageSummary(usageDetails({usage:{cost:{amount,currency:'USD'}}})),null);
  assert.deepEqual(usageReading(usageRollup({turns:{}}),t),[]);
  assert.deepEqual(usageReading(usageRollup({turns:{a:{tokens:{total:0}}}}),t),[]);
});
test('usage and activity use the native pills\x27 icons, honest labels, and independent availability',()=>{
  const source=readFileSync(new URL('../src/client/usage.js',import.meta.url),'utf8');
  assert.match(source,/export function UsagePill/);assert.match(source,/export function SessionStatsPill/);
  const icons=readFileSync(new URL('../src/client/native-icons.js',import.meta.url),'utf8');
  const iconAst=parse(icons,{ecmaVersion:'latest',sourceType:'module'});
  const map=iconAst.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.declarations?.[0]?.id.name==='NATIVE_ICON_SOURCES').declaration.declarations[0].init.arguments[0];
  const key=name=>map.properties.find(property=>property.key.value===name).value.properties.find(property=>property.key.value==='key').value.value;
  // The native StatsPills give the activity pill the gauge and the usage pill
  // the database. The earlier mapping here had both roles on the wrong glyph.
  assert.equal(key('activity'),'gauge-outline');assert.equal(key('usage'),'database-outline');
  assert.equal(key('stats'),'data-outline','the per-message usage widget keeps the chart glyph');
  assert.notEqual(key('activity'),key('usage'));
  assert.match(source,/function ActivityIcon\(\)\{return h\(NativeIcon,\{name:\x27activity\x27,size:14/);
  assert.match(source,/function UsageIcon\(\)\{return h\(NativeIcon,\{name:\x27usage\x27,size:14/);
  // The note that used to sit under a cost row is gone for good: a label that
  // needs a disclaimer is the wrong label.
  assert.doesNotMatch(source,/usage\.contextNote|rssh-meter-note|这是当前上下文占用|并非累计输入|Current context occupancy, not cumulative/);
  assert.doesNotMatch(source,/usage\.costNote|不代表最终账单|not a final invoice/);
  // The context meter still reports the model and its ~used / capacity figures,
  // and its reading is not confused with an execution duration. Capacity is no
  // longer a row of the usage dialog: it belongs to the context, not to tokens.
  assert.match(source,/row\(\x27usage\.model\x27,details\.model\)/);
  assert.match(source,/~\$\{formatTokens\(details\.used\)\} \/ \$\{formatTokens\(details\.capacity\)\}/);
  assert.doesNotMatch(source,/row\(\x27usage\.capacity\x27/);
  assert.doesNotMatch(source,/const reading=stats\.running>0/);
  // ACP has no provider speed. TTFT/TPS now come only from the Host's step
  // ledger, built from observed step boundaries; with no metrics neither row
  // is drawn. Cache hit is different: both codex and claude report the buckets
  // it is computed from, so it is shown — in the usage dialog.
  assert.match(source,/if\(metrics\?\.ttft\)rows\.push\(\[t\('stats\.ttftLabel'\),formatElapsed\(metrics\.ttft\.averageMs\)\]\)/);
  assert.match(source,/if\(metrics\?\.tps!=null\)rows\.push\(\[t\('stats\.tpsLabel'\),`\$\{metrics\.tps\.toFixed\(1\)\} tok\/s`\]\)/);
  assert.doesNotMatch(source,/decodeSpeed/);
  assert.match(source,/rollup\.cacheHit/);
  // Only Claude Code reports money, as a Session-running total. It is stated
  // as such and never as this turn\x27s cost or an invoice.
  assert.match(source,/t\(\x27stats\.sessionCost\x27\),formatCost\(details\.cost\)/);
  assert.doesNotMatch(source,/stats\.turnCost|本轮花费|最终账单/);
  assert.match(source,/if\(details\.percent===null\)setOpen\(false\)/);
  // Every zh string has an en twin, so neither locale falls back to a key.
  const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
  const messages=ast.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.declarations?.[0]?.id.name==='messages').declaration.declarations[0].init;
  // `zh`/`en` are identifiers (key.name); the message keys are string literals (key.value).
  const keysOf=lang=>messages.properties.find(p=>p.key.name===lang).value.properties.map(p=>p.key.value);
  assert.deepEqual(keysOf('en'),keysOf('zh'),'every message key exists in both locales, in the same order');
  for(const key of keysOf('zh'))assert.ok(!/累计费用|Cumulative cost/.test(key));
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
