import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
import {toolHeaderPresentation,locationLine} from '../src/client/tool-header-model.js';
import {toolFlowModel,processRowSummary} from '../src/client/tool-model.js';
const read=path=>readFileSync(new URL('../src/client/'+path,import.meta.url),'utf8');
const row=read('native-tool-row.js'),css=read('native-tool-row.css'),cards=read('cards.js'),disclosure=read('disclosure.js');
const ast=parse(row,{ecmaVersion:'latest',sourceType:'module'});
// Execute only standalone scalar/event-policy functions. No React, fake DOM,
// browser, component invocation or custom renderer participates in these tests.
function policy(name) {
  const node=ast.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.id?.name===name).declaration;
  return Function('return ('+row.slice(node.start,node.end)+')')();
}
const fileTarget=policy('nativeToolFileTarget'),rowKey=policy('nativeToolRowKeyDown'),fileKey=policy('nativeToolFileKeyDown');
function header(tool,compact=false) {
  const model=toolFlowModel(tool),presentation=toolHeaderPresentation({...model,rawInput:tool.rawInput});
  return {...presentation,summary:processRowSummary(presentation.summary,!compact,model.failed,model.error),failed:model.failed};
}

test('single structured path opens its unmodified value, not title or line label',()=>{
  const model=header({kind:'read',title:'Read /invented/from/title',locations:[{path:'/remote/a b.js',line:19}],status:'completed'});
  assert.equal(model.summary,'/remote/a b.js:19');
  assert.equal(fileTarget({...model,onOpenOutput:()=>{}}),'/remote/a b.js');
  assert.equal(fileTarget({...model,onOpenOutput:undefined}),undefined);
});
test('a structured location names the line its file opens at — a whole number from the first line on — and no line otherwise',()=>{
  assert.equal(header({kind:'read',locations:[{path:'/remote/a.js',line:19}]}).line,19,'the line shown is the line gone to');
  // Shown as a line of the label, as before; a file has no line 0, so none is gone to.
  const zero=header({kind:'read',locations:[{path:'/remote/a.js',line:0}]});
  assert.deepEqual([zero.summary,zero.line],['/remote/a.js:0',undefined]);
  for(const line of [undefined,null,-1,1.5,'4',NaN,Infinity])assert.equal(header({kind:'read',locations:[{path:'/remote/a.js',line}]}).line,undefined);
  // A location that names none: the file opens where it did, without a line.
  const plain=header({kind:'read',locations:[{path:'/remote/a.js'}]});
  assert.deepEqual([plain.path,plain.summary,plain.line],['/remote/a.js','/remote/a.js',undefined]);
  // Only the first location's line is the row's; each of the others keeps its own, for its own button.
  assert.equal(header({kind:'read',locations:[{path:'/b.js'},{path:'/remote/a.js',line:4}]}).line,undefined);
  assert.deepEqual([locationLine({path:'a.js',line:4}),locationLine({path:'a.js',line:0}),locationLine({path:'a.js'}),locationLine(null),locationLine('a.js')],[4,undefined,undefined,undefined,undefined]);
  assert.equal(header({kind:'read',locations:[{path:'/remote/a.js',line:19}]},{})?.pathLabel,'/remote/a.js:19');
});
test('multi-file summaries, failures, compact rows and unstructured titles are never first-file links',()=>{
  for(const tool of [
    {kind:'edit',locations:[{path:'a'},{path:'b'}]},
    {kind:'read',title:'Read /not-a-target'},
    {kind:'read',rawInput:{path:'/not-structured'}},
    {kind:'read',locations:[{path:'a'}],status:'failed',error:'a'},
  ])assert.equal(fileTarget({...header(tool),onOpenOutput:()=>{}}),undefined);
  assert.equal(fileTarget({...header({kind:'read',locations:[{path:'a'}]},true),onOpenOutput:()=>{}}),undefined);
});
test('failure summaries take precedence even when compact hides normal summaries',()=>{
  const tool={kind:'execute',title:'Long original command title',rawInput:{command:'printf full'},status:'failed',error:'Permission denied\nfull detail'};
  assert.equal(header(tool,true).summary,'Permission denied');
});
test('a failing command whose exit the Agent reported keeps its description as the summary; only a failure no reported exit explains shows the error',()=>{
  // bash-sample.tsx: `settlementLine` gives way to the error only when no exit label is drawn; terminalExitLabel draws one for a reported failing exit.
  const tool={kind:'execute',title:'List the files',rawInput:{command:'ls'},description:'List the files',status:'failed',error:'Permission denied\nfull detail',exitStatus:{exitCode:2}};
  const model=toolFlowModel(tool);
  assert.deepEqual([model.failed,model.failureExit],[true,{exitCode:2,signal:undefined,running:false}]);
  assert.equal(processRowSummary('List the files',true,true,model.error,'Exit code: 2'),'List the files','with the badge, the description stays');
  assert.equal(processRowSummary('List the files',true,true,model.error),'Permission denied','without one, the error\u2019s first line');
  assert.equal(processRowSummary('List the files',false,true,model.error,'Exit code: 2'),undefined,'a compact row still shows no ordinary summary');
  assert.equal(processRowSummary('List the files',true,false,''),'List the files');
  // A failure with a reported clean exit (the call failed for a reason the exit does not say) has no badge and shows the error.
  const clean=toolFlowModel({...tool,exitStatus:{exitCode:0}});
  assert.deepEqual([clean.failed,clean.failureExit.exitCode],[true,0]);
  // One failing terminal among several is the exit the badge names.
  const several=toolFlowModel({kind:'execute',title:'Two',rawInput:{command:'a'},status:'completed',terminals:[{command:'a',exitCode:0},{command:'b',exitCode:9}]});
  assert.equal(several.failureExit.exitCode,9);
  assert.equal(toolFlowModel({kind:'execute',title:'Two',status:'completed',terminals:[{command:'a',exitCode:0}]}).failureExit.exitCode,0);
});
test('row Enter/Space toggle once; child file keys do not reach row toggle',()=>{
  let toggles=0,prevented=0,stopped=0;
  for(const key of ['Enter',' ']) {
    rowKey({key,target:'row',currentTarget:'row',preventDefault(){prevented++;}},()=>toggles++);
    rowKey({key,target:'file',currentTarget:'row',preventDefault(){throw Error('child must not be prevented');}},()=>toggles++);
    fileKey({key,stopPropagation(){stopped++;}});
  }
  rowKey({key:'Escape',target:'row',currentTarget:'row',preventDefault(){throw Error('unexpected');}},()=>toggles++);
  assert.deepEqual([toggles,prevented,stopped],[2,2,2]);
});
test('copied native row uses role-button div and isolated real file button',()=>{
  assert.match(row,/h\('div',\{ref:trigger,className:'rssh-native-tool-row',role:'button',tabIndex:0/);
  assert.match(row,/'aria-expanded':open,'aria-controls':id/);
  assert.match(row,/!decoration&&target!==undefined\?h\('button'/);
  // The file button hands the row's line on with the path, where the location named one a file has.
  assert.match(row,/event\.stopPropagation\(\);onOpenOutput\(target,line\)/);
  assert.match(row,/name:'chevron-up',size:14/);
  assert.match(row,/name:'chevron-down',size:14/);
  // The decorative copy is inert in React 19's boolean form, the React DSH 0.3.0 ships (React 19 drops the empty-string form React 18 took).
  assert.match(row,/'aria-hidden':true,inert:true/);
  assert.doesNotMatch(row,/title\.(?:split|match)|dangerouslySetInnerHTML/);
});
test('native geometry stays intrinsic title + 2px separator + flexible summary',()=>{
  assert.match(css,/\.rssh-native-tool-leading \{[^}]*width: calc\(16px[^}]*margin-right: 6px/s);
  assert.match(css,/\.rssh-native-tool-title \{ flex: none;/);
  assert.match(css,/\.rssh-native-tool-sep \{ flex: none; width: 2px; height: 2px;[^}]*margin: 0 8px/);
  assert.match(css,/\.rssh-native-tool-summary \{ flex: 1 1 auto; min-width: 0;[^}]*text-overflow: ellipsis/);
  assert.match(css,/\.rssh-native-tool-file-link \{\s*flex: 0 1 auto;[^}]*text-decoration: underline dotted;/s);
  assert.doesNotMatch(read('tool-stream.css'),/flex: [^;}]*60%|flex: [^;}]*40%/);
  assert.match(css,/prefers-reduced-motion: reduce/);
  assert.match(css,/\.rssh-native-tool-row:focus-visible/);
});
test('the row and its card follow DSH 0.3.0-rc.1\'s own geometry, and nothing the Agent did not report is drawn',()=>{
  // DisclosureRow.module.css .row: one line of a fixed height on the app's font axis; a pointer where the row opens something.
  assert.match(css,/\.rssh-native-tool-row \{\s*flex: 1 1 auto; position: relative; overflow: hidden; display: flex; align-items: center;\s*height: calc\(24px \+ var\(--dsh-content-font-delta, 0px\)\); min-width: 0;\s*color: var\(--dsw-alias-label-tertiary\); transition: color 100ms ease;/);
  assert.match(css,/\.rssh-native-tool-row\[data-expandable\] \{ cursor: pointer; \}/);
  assert.match(css,/@media \(pointer: coarse\) \{ \.rssh-native-tool-row \{ height: 40px; \} \}/,'the plugin\'s own: a taller row for a coarse pointer');
  assert.doesNotMatch(css,/\.rssh-native-tool-row \{[^}]*min-height/);
  // The row carries the state the sheet keys its pointer on, as every row of the plugin opens (DisclosureRow.tsx: data-expandable).
  assert.match(row,/'data-disclosure-row':true,'data-expandable':true,'data-compact':compact\?'':undefined/);
  // ToolRow.module.css .ioCard / .ioSection: one grid, its label column shared by every section through subgrid.
  assert.match(css,/\.rssh-native-tool-io-card \{ display: grid; grid-template-columns: max-content minmax\(0, 1fr\); column-gap: 14px; min-width: 0; margin: 4px 0;/);
  assert.match(css,/\.rssh-native-tool-io-section \{ display: grid; grid-column: 1 \/ -1; grid-template-columns: subgrid; align-items: baseline; padding: 12px 16px; max-height: 150px; overflow-y: auto; \}/);
  assert.match(css,/\.rssh-native-tool-io-divider \{ grid-column: 1 \/ -1; height: \.5px; background: var\(--dsw-alias-border-l2\); \}/);
  // ToolRow draws a diff's +/− line counts, an interrupted row's warning colour and a trailing summary suffix; ACP reports
  // none of them (no line counts in a Diff, no interrupted status for a call), so the plugin draws none of them.
  const code=text=>text.replace(/\/\*[\s\S]*?\*\//g,'').replace(/^\s*\/\/.*$/gm,'');
  for(const pattern of [/diffStat|diff-stat|diffAdded|diffRemoved/, /stoppedSummary|stopped-summary/, /summarySuffix|summary-suffix/]) {
    assert.doesNotMatch(code(row),pattern);assert.doesNotMatch(code(css),pattern);
  }
  assert.match(row,/Not drawn, because the Agent reports none of it over ACP/);
});
test('native body views retain full commands, output, raw errors, sources and children',()=>{
  parse(cards,{ecmaVersion:'latest',sourceType:'module'});
  parse(disclosure,{ecmaVersion:'latest',sourceType:'module'});
  for(const name of ['DiffBlock','TerminalBlock','ReadBlock'])assert.match(cards,new RegExp('h\\(ui\\.'+name));
  assert.match(cards,/className:'rssh-native-tool-terminal-body',labels:labels\.terminal,maxLines:Number\.MAX_SAFE_INTEGER/);
  assert.match(cards,/originalTitles=toolDetailTitles\(tool,model,\{title,summary\}\)/);
  assert.match(read('tool-model.js'),/\[tool\.title,model\.title,model\.description\]/);
  assert.match(cards,/var exitLabel=model\.failed\?terminalStatusText\(model\.failureExit,props\.labels\.terminal\)\|\|null:null/);
  assert.match(cards,/compact,exitLabel\},/);
  // The app's conversation page caps a read at 8 lines and a diff at 9 (read-card-model.ts, diff-card-model.ts).
  assert.match(cards,/labels:labels\.diff,maxLines:9\}/);assert.match(cards,/labels:labels\.read,maxLines:8\}/);
  assert.match(cards,/CHAT_READ_MAX_LINES/);assert.match(cards,/CHAT_DIFF_MAX_LINES/);
  assert.match(cards,/\['title','name','command','errorMessage','error','exitStatus','exitCode'\]/);
  assert.match(cards,/h\(AcpMarkdown,\{text,labels:labels\.markdown\}\)/);
  assert.doesNotMatch(cards,/lines\.slice\(0,20\)/);
  assert.match(cards,/h\(AcpNativeDetails,\{t,payload:tool\}\),nested\(props,item\)/);
  assert.match(cards,/h\(AcpSourceFallback,\{item,t,fallback:props\.sourceFallback\}\)/);
  assert.match(css,/max-height: 150px; overflow-y: auto/);
  assert.match(css,/--rssh-native-terminal-output-max-height: 224px/);
  // bash-sample.module.css .terminal (DSH 0.3.0-rc.1): the command's seat gives the terminal the small code-block font, an 18px line and a wrapped command.
  assert.match(css,/\.rssh-tool-flow \.rssh-native-tool-terminal-body \{ --rssh-native-terminal-font: var\(--dsw-font-markdown-code-block-small\); --rssh-native-terminal-line-height: 18px; --rssh-native-terminal-command-whitespace: pre-wrap; --rssh-native-terminal-output-max-height: 224px; border: \.5px solid var\(--dsw-alias-border-l1\); \}/);
  // ExitCodeBadge.module.css: a neutral tag with a 4px failure dot at the end of the row.
  assert.match(css,/\.rssh-native-tool-exit-badge \{ flex: none; margin-left: 8px; gap: 5px; \}/);
  assert.match(css,/\.rssh-native-tool-exit-dot \{ flex: none; width: 4px; height: 4px; border-radius: 50%; corner-shape: round; background: var\(--dsw-alias-state-error-primary\); \}/);
  // ExitCodeBadge.tsx: the badge is a Tag of the neutral tone with an aria-hidden dot before the label, drawn once (not in the shimmering copy).
  assert.match(row,/!decoration&&exitLabel\?h\(ui\.Tag,\{tone:'neutral',className:'rssh-native-tool-exit-badge'\},\s*h\('span',\{className:'rssh-native-tool-exit-dot','aria-hidden':true\}\),exitLabel\):null/);
  assert.match(row,/failed&&!exitLabel\?' rssh-native-tool-error-summary':''/,'the summary is red only when no badge says how the command ended');
  assert.match(row,/ExitCodeBadge\.tsx \(cd3285d1d3caab3cf463ed64827e3aeebca3374ec54030e3f3d87a14d0e551b5\)/);
});
test('the exit badge is drawn as the app draws it, once, from a reported failing exit only',()=>{
  // Drawn with just enough React to hold the tree, as the text controls' tests are: the row's own source, with its free names handed to it.
  const React={Fragment:'Fragment',createElement:(type,props,...children)=>{const drawn={...(props||{}),children:children.flat(Infinity).filter(child=>child!==null&&child!==undefined&&child!==false)};return typeof type==='function'?type(drawn):{type,props:drawn};}};
  const h=React.createElement,ui={Tag:'Tag'};
  const node=ast.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.id?.name==='NativeToolRow').declaration;
  const NativeToolRow=new Function('h','React','NativeIcon','ui','nativeToolFileTarget','nativeToolFileKeyDown','nativeToolRowKeyDown','return ('+row.slice(node.start,node.end)+')')(h,React,()=>null,ui,fileTarget,fileKey,rowKey);
  const flat=tree=>typeof tree!=='object'||!tree?[]:[tree,...(tree.props?.children||[]).flatMap(flat)];
  const badges=tree=>flat(tree).filter(node=>node.type==='Tag');
  const summaries=tree=>flat(tree).filter(node=>node.type==='span'&&node.props.className.split(' ').includes('rssh-native-tool-summary'));
  const draw=props=>NativeToolRow({title:'运行命令',summary:'List the files',icon:'icon',open:false,id:'id',trigger:()=>{},toggle:()=>{},...props});
  const failed=draw({failed:true,exitLabel:'退出码 2'});
  assert.deepEqual(badges(failed).map(node=>[node.props.tone,node.props.className,node.props.children.map(child=>typeof child==='object'?[child.type,child.props.className,child.props['aria-hidden']]:child)]),
    [['neutral','rssh-native-tool-exit-badge',[['span','rssh-native-tool-exit-dot',true],'退出码 2']]],'a neutral tag: a hidden dot, then the words');
  assert.deepEqual(summaries(failed).map(node=>[node.props.className,node.props.children]),[['rssh-native-tool-summary',['List the files']]],'the description stays, not in the error colour');
  assert.deepEqual(summaries(draw({failed:true})).map(node=>node.props.className),['rssh-native-tool-summary rssh-native-tool-error-summary'],'a failure no badge explains keeps the red error line');
  assert.deepEqual(badges(draw({failed:true})),[],'no reported exit, no badge');
  // The row draws the label it is given; the card gives one for a failure only (cards.js: `model.failed?…||null:null`, client-command-display.test.mjs).
  assert.equal(badges(draw({exitLabel:'退出码 2'})).length,1);
  assert.deepEqual(badges(draw({running:true})),[]);
  assert.equal(badges(draw({failed:true,summary:'',exitLabel:'信号 SIGTERM'})).length,1,'without a summary the badge follows the title alone');
  assert.equal(flat(draw({failed:true,exitLabel:'退出码 2',running:true})).filter(node=>node.type==='Tag').length,1,'the shimmering copy of the row carries no second badge');
});
test('native CSS parses without warnings and bounded process owns the scrollport',async()=>{
  assert.equal((await transform(css,{loader:'css'})).warnings.length,0);
  assert.match(css,/\.rssh-process-disclosure\[data-scroll-body\] :is\([^}]+\) \{ max-height: none; overflow-y: visible;/);
});
test('owned disclosure retains lazy-mounted state and reading anchors around native header',()=>{
  assert.match(disclosure,/nativeTool\?h\(NativeToolRow,\{\.\.\.nativeTool,title,summary,icon,running,failed,status,open,id,trigger,toggle,hidden:flat\|\|hideTrigger\}\)/);
  assert.match(disclosure,/requestReadingIntent\(event\.currentTarget\)/);
  assert.match(disclosure,/open\|\|mounted\?\(typeof children==='function'\?children\(\):children\):null/);
  assert.match(disclosure,/boundedProcessScroll\(body/);
});
