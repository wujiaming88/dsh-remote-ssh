import React from 'react';
import {h,ui,useT,NativeIcon} from './shared.js';
import {usageDetails,formatTokens,formatPercentage,formatCost,sessionStats,formatElapsed,activityReading,usageReading,usageRollup,formatCacheHit} from './usage-model.js';

export const messages = {
  zh: {
    'usage.title':'上下文与用量','usage.context':'上下文','usage.usage':'用量',
    'usage.model':'模型','usage.reasoning':'思考级别','usage.mode':'权限模式',
    'stats.title':'会话统计','stats.turns':'轮','stats.elapsed':'会话时长','stats.running':'进行中',
    'usage.contextUsed':'当前上下文 token','usage.capacity':'上下文容量',
    // Dock pills, worded after the native StatsPills (counts · speed / total · cache hit).
    'stats.turnsLabel':'{count} 轮','stats.cancelled':'{count} 取消','stats.turnsCount':'{count} 轮',
    'stats.completed':'已完成','stats.cancelledLabel':'已取消','stats.interrupted':'中断','stats.elapsedLabel':'会话时长',
    'stats.ttftLabel':'首 token 平均（TTFT）','stats.tpsLabel':'输出速度（TPS）',
    'stats.tokens':'{value} tok','stats.cacheHit':'缓存命中 {percent}%','stats.cacheHitLabel':'缓存命中',
    'stats.usageTitle':'用量','stats.exactTokens':'共 {value} tok',
    'stats.input':'输入','stats.cacheRead':'缓存读取','stats.cacheWrite':'缓存写入','stats.output':'输出',
    'stats.sessionCost':'本会话累计花费','stats.reportedTurns':'已报告的轮次',
  },
  en: {
    'usage.title':'Context & usage','usage.context':'Context','usage.usage':'Usage',
    'usage.model':'Model','usage.reasoning':'Reasoning','usage.mode':'Permission mode',
    'stats.title':'Session statistics','stats.turns':'turns','stats.elapsed':'Session age','stats.running':'Running',
    'usage.contextUsed':'Current context tokens','usage.capacity':'Context capacity',
    'stats.turnsLabel':'{count} turns','stats.cancelled':'{count} cancelled','stats.turnsCount':'{count} turns',
    'stats.completed':'Completed','stats.cancelledLabel':'Cancelled','stats.interrupted':'Interrupted','stats.elapsedLabel':'Session age',
    'stats.ttftLabel':'Average first token (TTFT)','stats.tpsLabel':'Output speed (TPS)',
    'stats.tokens':'{value} tok','stats.cacheHit':'cache hit {percent}%','stats.cacheHitLabel':'Cache hit',
    'stats.usageTitle':'Usage','stats.exactTokens':'{value} tok in total',
    'stats.input':'Input','stats.cacheRead':'Cache read','stats.cacheWrite':'Cache write','stats.output':'Output',
    'stats.sessionCost':'Session cost so far','stats.reportedTurns':'Turns reporting tokens',
  },
};

export function dismissUsagePopover(event, open, close) {
  if (!open || event.key !== 'Escape') return;
  event.preventDefault(); event.stopPropagation(); close();
}

// Native ring geometry: 14px viewBox, 2px stroke.
const RADIUS = 5.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function UsageMeter({state}) {
  const t=useT(), details=usageDetails(state);
  const [open,setOpen]=React.useState(false);
  React.useEffect(()=>{if(details.percent===null)setOpen(false);},[details.percent]);
  // Native ContextMeter renders nothing until both pressure and capacity exist.
  if (details.percent === null) return null;
  const reading=formatPercentage(details.percent);
  // A row for what was reported only: the model, the reasoning level and the mode are each the Agent's to say, and one it did not name has no row.
  const row=(key,value)=>value?h('div',{className:'rssh-meter-row',key},h('dt',null,t(key)),h('dd',null,value)):null;
  return h(ui.Menu, {open,onClose:()=>setOpen(false),autoFocus:false,role:'dialog',align:'end',
    className:'rssh-meter-panel','aria-label':t('usage.title'),
    anchor:h('button',{type:'button',className:'rssh-meter-trigger','data-tone':details.tone,
      'aria-label':`${t('usage.context')} ${reading}`,
      onKeyDown:event=>dismissUsagePopover(event,open,()=>setOpen(false)),onClick:()=>setOpen(value=>!value)},
      h('svg',{viewBox:'0 0 14 14',width:14,height:14,'aria-hidden':true},
        h('circle',{className:'rssh-meter-track',cx:7,cy:7,r:RADIUS}),
        h('circle',{className:'rssh-meter-fill',cx:7,cy:7,r:RADIUS,
          strokeDasharray:`${CIRCUMFERENCE * details.barPercent / 100} ${CIRCUMFERENCE}`,
          transform:'rotate(-90 7 7)'})),
      h('span',{className:'rssh-meter-reading'},reading))},
    h('section',{className:'rssh-meter-card','data-tone':details.tone},
      h('div',{className:'rssh-meter-header'},
        h('span',{className:'rssh-meter-headline'},t('usage.context')),
        h('span',{className:'rssh-meter-percent'},reading),
        h('span',{className:'rssh-meter-figures'},`~${formatTokens(details.used)} / ${formatTokens(details.capacity)}`)),
      h('div',{className:'rssh-meter-bar'},h('div',{className:'rssh-meter-segment',style:{width:`${details.barPercent}%`}})),
      h('dl',{className:'rssh-meter-rows'},
        row('usage.model',details.model),row('usage.reasoning',details.reasoning),row('usage.mode',details.mode))));
}

// Composer statistics pills, mirroring the native ui-chat StatsPills: each is
// an icon plus one or two readings joined by the dock separator, and opens its
// own dialog with a title, an exact headline value, a rule, and a two-column
// list. The figures are the owner's facts (see usage-model.js); nothing is
// shown that the agent did not report.
function ActivityIcon(){return h(NativeIcon,{name:'activity',size:14,'aria-hidden':true});}
function UsageIcon(){return h(NativeIcon,{name:'usage',size:14,'aria-hidden':true});}

// One or two reading segments, visually joined by the native separator glyph.
function readingLabel(segments){
  const text=segments.join(' · ');
  const label=[];
  segments.forEach((segment,index)=>{
    if(index>0)label.push(h('span',{className:'rssh-stat-sep','aria-hidden':true,key:`sep-${index}`},'·'));
    label.push(h('span',{className:'rssh-stat-label-seg',key:`seg-${index}`},segment));
  });
  return {text,label};
}

/**
 * A pill button opening its own dialog. Each pill owns its open state and the
 * Menu closes it on Escape or an outside pointer, so at most one is open.
 * `detail` is a list of [name, value] rows; a pill without rows is still shown
 * as a plain reading, the way a native pill without a timed figure is.
 */
function StatPill({stat,icon,title,segments,headline,rows}){
  const t=useT();
  const [open,setOpen]=React.useState(false);
  const available=segments.length>0;
  React.useEffect(()=>{if(!available)setOpen(false);},[available]);
  if(!available)return null;
  const {text,label}=readingLabel(segments);
  const named=`${title}: ${text}`;
  const hasRows=rows.length>0;
  const pillProps={type:'button',className:'rssh-stat-pill','data-composer-stat':stat,title:named,'aria-label':named,
    onKeyDown:event=>dismissUsagePopover(event,open,()=>setOpen(false))};
  const content=[icon,h('span',{className:'rssh-stat-label',key:'label'},label)];
  if(!hasRows)return h('span',{className:'rssh-stat-anchor','data-composer-stat':stat},h('span',pillProps,content));
  return h(ui.Menu,{open,onClose:()=>setOpen(false),autoFocus:false,role:'dialog',align:'end',
    className:'rssh-stat-panel','aria-label':title,
    anchor:h('button',{...pillProps,'aria-haspopup':'dialog','aria-expanded':open,onClick:()=>setOpen(value=>!value)},content)},
    h('div',{className:'rssh-stat-title'},
      h('span',{className:'rssh-stat-title-label'},icon,title),
      headline!==null?h('span',{className:'rssh-stat-title-value'},headline):null),
    h('div',{className:'rssh-stat-rule','aria-hidden':true}),
    h('dl',{className:'rssh-stat-details'},rows.map(([name,value],index)=>
      h('div',{className:'rssh-stat-row',key:index},h('dt',null,name),h('dd',null,value)))));
}

// Turn counts with whole-Session age, opening the turn dialog.
export function SessionStatsPill({state,metrics}) {
  const t=useT();
  const [now,setNow]=React.useState(()=>Date.now());
  React.useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),30000);return()=>clearInterval(id);},[]);
  const stats=sessionStats(state);
  const segments=activityReading(stats,t);
  const elapsedMs=stats.startedAt==null?null:Math.max(0,now-stats.startedAt);
  const rows=[];
  rows.push([t('stats.completed'),t('stats.turnsCount',{count:stats.completed})]);
  if(stats.cancelled>0)rows.push([t('stats.cancelledLabel'),t('stats.turnsCount',{count:stats.cancelled})]);
  // An interrupted turn lost its stop event. It is stated, not folded into the
  // count: the reader did not choose it, and it explains a reply that looks cut.
  if(stats.interrupted>0)rows.push([t('stats.interrupted'),t('stats.turnsCount',{count:stats.interrupted})]);
  // Step-level readings from the Host; both stay out when nothing was measured.
  if(metrics?.ttft)rows.push([t('stats.ttftLabel'),formatElapsed(metrics.ttft.averageMs)]);
  if(metrics?.tps!=null)rows.push([t('stats.tpsLabel'),`${metrics.tps.toFixed(1)} tok/s`]);
  rows.push([t('stats.elapsed'),formatElapsed(elapsedMs)]);
  return h(StatPill,{stat:'activity',icon:h(ActivityIcon),title:t('stats.title'),segments,headline:null,rows});
}

// Whole-Session tokens and cache hit, opening the token breakdown.
export function UsagePill({state}) {
  const t=useT();
  const rollup=usageRollup(state);
  const details=usageDetails(state);
  const segments=usageReading(rollup,t);
  const rows=[];
  if(rollup.cacheHit!==null)rows.push([t('stats.cacheHitLabel'),`${formatCacheHit(rollup.cacheHit)}%`]);
  if(rollup.input!==null)rows.push([t('stats.input'),formatTokens(rollup.input)]);
  if(rollup.cacheRead!==null)rows.push([t('stats.cacheRead'),formatTokens(rollup.cacheRead)]);
  if(rollup.cacheWrite!==null&&rollup.cacheWrite>0)rows.push([t('stats.cacheWrite'),formatTokens(rollup.cacheWrite)]);
  if(rollup.output!==null)rows.push([t('stats.output'),formatTokens(rollup.output)]);
  // Only Claude Code reports money, as a running total for the whole Session.
  if(details.cost)rows.push([t('stats.sessionCost'),formatCost(details.cost)]);
  if(rollup.reportedTurns>0)rows.push([t('stats.reportedTurns'),t('stats.turnsCount',{count:rollup.reportedTurns})]);
  return h(StatPill,{stat:'usage',icon:h(UsageIcon),title:t('stats.usageTitle'),segments,
    headline:rollup.total!==null?t('stats.exactTokens',{value:formatTokens(rollup.total)}):null,rows});
}
