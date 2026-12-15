import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
import {turnSummaryText,turnEndBadge} from '../src/client/turn-summary-model.js';
const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
const adapter=read('transcript.js'),view=read('turn-summary-view.js'),css=read('turn-summary-view.css');
// Static source contracts and the real CSS compiler, not simulated browser acceptance.
test('settled turn view has factual duration, no false arrow, and accessible whole-turn controls',()=>{
  for(const source of [adapter,view])parse(source,{sourceType:'module',ecmaVersion:'latest'});
  assert.match(view,/h\(collapsible\?'button':'div'/);
  assert.match(view,/'aria-expanded':collapsible\?open:undefined,'aria-controls':collapsible\?controls:undefined/);
  assert.match(view,/collapsible\?h\(NativeIcon,\{name:'chevron-down'/);
  assert.match(view,/h\('time',\{dateTime:`PT\$\{summary.seconds\}S`\}/);
  // DSH 0.3.0-rc.1 TurnProcessNodeView.tsx:27-30: the row has no count of failed steps; a failed step is its own red row in the group beneath.
  assert.doesNotMatch(view,/failedCount|hadFailures|turn-summary-warning/);
  assert.doesNotMatch(css,/turn-summary-warning/);
  assert.doesNotMatch(view,/Date\.now|setInterval|aria-live|useSessions|useChat/);
});
test('the summary is read from DSH 0.3.0-rc.1\u2019s own TurnProcessNodeView sheet, with the plugin\u2019s two recorded differences',()=>{
  // Re-read against dsh-client-ui-chat/src/client/chat/TurnProcessNodeView.module.css in 3.0.0-rc.147: the chevron, the label and the reduced-motion
  // rules are the app's; the root keeps the app's declarations except for a fixed height, which is a min-height here because a row without a process
  // is a static line, and the cursor is the button's own (0.3.0 keeps a disabled button, whose cursor is default).
  for(const source of [view,css])assert.match(source,/0\.3\.0-rc\.1[\s\S]*TurnProcessNodeView/);
  assert.doesNotMatch(css,/0\.2\.2-rc\.5/);
  const root=css.match(/\.rssh-turn-summary \{([^}]*)\}/)[1];
  for(const rule of ['box-sizing: border-box;','display: flex;','align-items: center;','width: 100%;','min-width: 0;','padding: 0 0 8px;','border: none;',
    'border-bottom: 0.5px solid var(--dsw-alias-border-l2);','background: none;','color: var(--dsw-alias-label-tertiary);','font: inherit;',
    'font-size: var(--dsh-content-font-size, 14px);','text-align: left;','transition: color 100ms ease;'])assert.ok(root.includes(rule),rule);
  assert.match(root,/min-height: calc\(33px \+ var\(--dsh-content-font-delta, 0px\)\)/);assert.doesNotMatch(root,/(?<!-)height:/,'not the app\u2019s fixed height');
  assert.match(css,/button\.rssh-turn-summary \{ cursor: pointer; \}/);
  assert.match(css,/\.rssh-turn-summary-chevron \{ flex: none; width: 14px; height: 14px; margin-left: 4px; color: inherit; transition: transform 100ms ease; \}/);
  assert.match(css,/\.rssh-turn-summary-label \{ min-width: 0; overflow: hidden; font-size: inherit; line-height: calc\(24px \+ var\(--dsh-content-font-delta, 0px\)\); text-overflow: ellipsis; white-space: nowrap; \}/);
  assert.match(css,/\.rssh-turn-summary-number \{ font-family: var\(--ds-font-family-code\); font-variant-numeric: tabular-nums; \}/);
});
test('a settled summary says how the Turn ended and how long it took, and never repeats what it did or how many steps failed — the app\u2019s row has neither',()=>{
  // TurnProcessNodeView.tsx (DSH 0.3.0-rc.1:27-30) draws the status word and the duration only; the step group\u2019s own heading says what was
  // done, and a failed step is drawn as a red row of its own beneath, so the summary repeats neither.
  assert.doesNotMatch(adapter,/activityTitle/);
  assert.doesNotMatch(view,/activityTitle|rssh-turn-summary-activity/);
  const executable=view.replace(/^import .*;\n/gm,'').replace('export function NativeTurnSummary','function NativeTurnSummary');
  const NativeTurnSummary=new Function('h','NativeIcon','turnSummaryText',`${executable};return NativeTurnSummary;`)(
    (type,props,...children)=>({type,props:{...props,children}}),()=>null,turnSummaryText);
  const t=key=>({'flow.turnCompleted':'已完成','flow.turnTook':'已完成，用时 ','flow.second':'秒','flow.hadFailures':'含失败记录','flow.turnProcessToggle':'展开或收起本轮执行过程','flow.elapsedHint':'实际用时'}[key]||key);
  const flat=node=>Array.isArray(node)?node.flatMap(flat):typeof node!=='object'||!node?[]:[node,...(node.props?.children||[]).flatMap(flat)];
  for(const collapsible of [true,false]){
    const tree=NativeTurnSummary({summary:{status:'completed',seconds:12},t,collapsible,open:false,controls:'process'});
    assert.equal(tree.type,collapsible?'button':'div');
    const serialized=JSON.stringify(tree);
    assert.match(serialized,/已完成，用时 /);
    assert.doesNotMatch(serialized,/执行了命令|已读取文件|含失败记录/,'no activity title and no count of failed steps follows the duration');
    assert.deepEqual(flat(tree).filter(node=>node.type==='span'&&typeof node.props.className==='string').map(node=>node.props.className.split(' ')[0]),['rssh-turn-summary-label','rssh-turn-summary-number'],'the label and the digits only; no activity span and no failure count');
    assert.equal(tree.props.title,'已完成，用时 12秒 · 实际用时');
    if(collapsible)assert.equal(tree.props['aria-label'],'已完成，用时 12秒 · 展开或收起本轮执行过程');
    // A row of a Turn that did not complete says how it ended, and that is all it says.
    const stopped=NativeTurnSummary({summary:{status:'cancelled',seconds:null,stopReason:'cancelled'},t,collapsible,open:false,controls:'process'});
    assert.equal(stopped.props.title,'flow.stopped');assert.doesNotMatch(JSON.stringify(stopped),/含失败记录/);
  }
});

test('each settled turn summary controls processes and only evidence-backed intermediate replies fold',()=>{
  assert.match(adapter,/summary.ownerKey!==entry.key/);
  assert.match(adapter,/controls:summary.processKeys.map\(processRegionId\).join\(' '\)/);
  assert.match(adapter,/const processRegionId=key=>`\$\{turnRegionPrefix\}-\$\{encodeURIComponent\(key\)\}`/);
  assert.match(adapter,/summary\?\.afterOwner|turnData\?\.afterOwner/);
  const render=adapter.split('return entries.map(entry=>{')[1];
  const prose=render.split('const facts=processTreeSummary')[0];
  assert.match(prose,/render\(entry.item,entry\)/);
  assert.match(prose,/hidden:hidden&&!turnSummary/);
  assert.doesNotMatch(prose,/hidden:turnHidden/);
  assert.match(render,/hidden:turnHidden&&!turnSummary/);
  assert.match(render,/key:'process-part',id:processRegionId\(entry.key\),className:'rssh-turn-process-part',hidden:turnHidden/);
  assert.match(render,/h\(Disclosure,\{className:'rssh-process-disclosure'/);
  assert.doesNotMatch(render,/!turnHidden\s*&&|turnHidden\?null/);
});
test('a reply cut off by its Turn is marked with one word, stopped or interrupted; the Host\u2019s reason for an interruption is the badge\u2019s hover text',()=>{
  // DSH 0.3.0-rc.1 AssistantMarkdown.tsx:153-155 marks a reply a stopped Turn cut off with 「已停止」 alone; the plugin\u2019s badge keeps to one
  // word as well, and what the Host recorded beyond the status — no end reported by the Agent, or a new message taking the Turn over — goes to its title.
  const t=key=>({'flow.stopped':'已停止','flow.interrupted':'已中断','flow.turnEndedUnreported':'已结束，Agent 未报告结束原因','flow.turnSuperseded':'已结束，由新的消息接替'}[key]||key);
  assert.deepEqual(turnEndBadge({status:'cancelled'},t),{text:'已停止',hint:null});
  assert.deepEqual(turnEndBadge({status:'interrupted'},t),{text:'已中断',hint:null});
  assert.deepEqual(turnEndBadge({status:'interrupted',stopReason:'idle_unreported'},t),{text:'已中断',hint:'已结束，Agent 未报告结束原因'});
  assert.deepEqual(turnEndBadge({status:'interrupted',stopReason:'superseded'},t),{text:'已中断',hint:'已结束，由新的消息接替'});
  // The row of the same Turn keeps saying how it ended, in the Host's words.
  assert.equal(turnSummaryText({status:'interrupted',stopReason:'superseded',seconds:null},t).label,'已结束，由新的消息接替');
  const model=read('turn-summary-model.js'),adapterTree=read('native-message-view.js');
  assert.match(adapterTree,/interrupted\?h\('span',\{className:'rssh-native-assistant-stopped',title:interrupted\.hint\|\|undefined\},interrupted\.text\):null/);
  assert.match(adapter,/\?turnEndBadge\(turn,t\):null/);
  assert.doesNotMatch(adapter,/turnEndText\(turn,t\)/);
  assert.match(model,/turnEndBadge\(turn,t\) \{\s*const text=t\(turn\.status==='cancelled'\?'flow\.stopped':'flow\.interrupted'\),words=turnEndText\(turn,t\);\s*return \{text,hint:words===text\?null:words\};/);
});
test('standalone assistant prose keeps metadata and settled turns coordinate disclosure controls',()=>{
  const disclosure=read('disclosure.js');
  parse(disclosure,{sourceType:'module',ecmaVersion:'latest'});
  assert.match(adapter,/const entries=useTranscriptEntries\(top,turns,finalResponses\)/);
  const nested=adapter.split('function NestedTranscriptEntries')[1].split('\n}')[0];
  assert.match(nested,/const entries=useTranscriptEntries\(children,turns,finalResponses\)/);
  assert.doesNotMatch(adapter,/allItems|transcriptEntries\(top|transcriptEntries\(children/);
  assert.match(adapter,/render\(entry.item,entry,ancestors\)/);
  assert.match(adapter,/render\(item,entry.responses.get\(item.key\),ancestors\)/);
  assert.match(adapter,/children:\(\)=>entry.items.map\(item=>render\(item,entry.responses.get\(item.key\)\)\)/);
  assert.match(adapter,/const coordinated=turnPresentation\?\.collapsible===true/);
  assert.match(adapter,/hideTrigger:coordinated,open:coordinated\?turnPresentation.open:processRunOpen\(turnData,turnOpen\[entry.scope\],readingManual\[entry.key\],presentation.open\)/);
  assert.match(disclosure,/hideTrigger=false/);
  assert.match(disclosure,/hidden:flat\|\|hideTrigger/);
  assert.match(disclosure,/open\|\|mounted\?/);
  assert.doesNotMatch(adapter,/turnData\?h\(.*Disclosure|turnData\?null/);
});
test('completion preserves focused readers and explicit collapse focuses its visible trigger',()=>{
  assert.match(adapter,/focused\?\.scope===scope/);
  assert.match(adapter,/const focusProtection=processFocusProtection\(entries,policy,manual,focused\)/);
  assert.match(adapter,/const readingManual=focusProtection\?/);
  assert.match(adapter,/React.useLayoutEffect\(\(\)=>\{\s*if\(focusProtection\)/);
  assert.match(adapter,/focusedProcess.current=\{\.\.\.focused,wasFlat:false\}/);
  assert.match(adapter,/typeof previous\[scope\]!=='boolean'/);
  assert.match(adapter,/onFocusCapture:\(\)=>\{focusedProcess.current=\{scope:entry.scope,key:entry.key,wasFlat:presentation.flat\};\}/);
  assert.match(adapter,/!event.currentTarget.contains\(event.relatedTarget\)/);
  assert.match(adapter,/event.currentTarget.focus\(\{preventScroll:true\}\);\s*requestReadingIntent\(event.currentTarget\);\s*setTurnOpen/);
});
test('native summary geometry remains scoped and collapsed process wrappers leave no blank rows',async()=>{
  assert.equal((await transform(css,{loader:'css'})).warnings.length,0);
  assert.match(css,/min-height: calc\(33px \+ var\(--dsh-content-font-delta, 0px\)\)/);
  assert.match(css,/border-bottom: 0.5px solid var\(--dsw-alias-border-l2\)/);
  assert.match(css,/margin-left: 4px/);
  assert.match(css,/font-variant-numeric: tabular-nums/);
  assert.match(css,/\.rssh-turn-process-part\[hidden\], \.rssh-process-group\[hidden\] \{ display: none; \}/);
  assert.match(css,/:focus-visible/);assert.match(css,/prefers-reduced-motion: reduce/);
  const index=read('index.js');
  assert.equal(index.split("from './turn-summary-view.css'").length-1,1);
  assert.match(index,/\+ turnSummaryCss \+/);
});
