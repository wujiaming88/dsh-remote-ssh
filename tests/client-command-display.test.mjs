import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import * as model from '../src/client/tool-model.js';
import {toolHeaderPresentation} from '../src/client/tool-header-model.js';
import {acpContentText, acpMcpToolArguments} from '../src/client/presentation.js';
import {createNativeTextControls, terminalStatusText} from '../src/client/native-text-controls.js';
import {initialState,reduceEvent,replay} from '../src/client/events.js';
const script="python3 - <<'PY'\nfrom pathlib import Path\n\nif True:\n    value = '<script>not HTML</script>'\n\tprint(value)\nPY\n";
const h=(type,props,...children)=>({type,props:{...props,...(children.length?{children}:{} )}});
const React={createElement:h,Fragment:'Fragment',useState:value=>[value,()=>{}],useId:()=>':test:'};
const ui=createNativeTextControls(React,{Button:'Button',Icon:'Icon',CopyButton:'CopyButton',StateDot:'StateDot'});
const source=readFileSync(new URL('../src/client/cards.js',import.meta.url),'utf8');
const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
function component(name,dependencies){
  const declaration=ast.body.map(node=>node.declaration||node).find(node=>node.type==='FunctionDeclaration'&&node.id.name===name);
  return new Function(...Object.keys(dependencies),`return (${source.slice(declaration.start,declaration.end)});`)(...Object.values(dependencies));
}
const dependencies={h,React,ui,...model,toolHeaderPresentation,acpContentText,acpMcpToolArguments,terminalStatusText,AcpResultText:'Result'};
const AcpToolBody=component('AcpToolBody',dependencies);
const AcpToolCard=component('AcpToolCard',{...dependencies,AcpToolBody,payloadItem:(_props,type,tool)=>({type,tool}),nested:()=>null,
  Disclosure:'Disclosure',FlowIcon:'FlowIcon',UiButton:'Button',AcpSubagentMeta:'Subagent',AcpNativeDetails:'Raw',AcpSourceFallback:'Fallback'});
function nodes(value,result=[]){
  if(Array.isArray(value)){value.forEach(child=>nodes(child,result));return result;}
  if(!value||typeof value!=='object')return result;
  result.push(value);nodes(value.props?.children,result);return result;
}
function row(tool){return nodes(AcpToolCard({tool,t:key=>key,labels:{terminal:{},read:{},diff:{},markdown:{}}})).find(node=>node.type==='Disclosure').props;}
function body(tool){return row(tool).children();}

test('heredoc repeated as ACP title appears only in the native terminal, never as ordinary prose',()=>{
  const tool={kind:'execute',title:script,rawInput:{command:script},status:'in_progress'};
  const before=JSON.stringify(tool),expanded=body(tool),elements=nodes(expanded);
  assert.equal(elements.some(node=>node.props?.className==='rssh-flow-text'),false);
  const terminal=nodes(AcpToolBody(elements.find(node=>node.type===AcpToolBody).props)).find(node=>node.type===ui.TerminalBlock);
  assert.equal(terminal.props.command,script);assert.equal(terminal.props.maxLines,Number.MAX_SAFE_INTEGER);
  assert.equal(terminal.props.className,'rssh-native-tool-terminal-body');assert.equal(JSON.stringify(tool),before);
  assert.equal(elements.find(node=>node.type==='Raw').props.payload.title,script);
});

test('independent action descriptions remain visible and different terminal commands are not collapsed',()=>{
  const tool={kind:'execute',title:script,rawInput:{command:script,description:'Update the patch'},terminals:[{command:script},{command:'git diff'}]};
  const value=model.toolFlowModel(tool);
  assert.deepEqual(model.toolDetailTitles(tool,value),['Update the patch']);
  assert.deepEqual(model.toolBodyParts(value).filter(part=>part.kind==='terminal').map(part=>part.command),[script,'git diff']);
  assert.deepEqual(model.toolDetailTitles({title:'Check resulting patch'},value),['Check resulting patch','Update the patch']);
  // What the step row already shows — its title and its summary — is not said again in the body (the app draws a description once, in the row: bash-sample.tsx).
  assert.deepEqual(model.toolDetailTitles(tool,value,{title:'运行命令',summary:'Update the patch'}),[],'a description that is the row\u2019s summary is not repeated');
  assert.deepEqual(model.toolDetailTitles({title:'Check resulting patch'},value,{title:'运行命令',summary:'Update the patch'}),['Check resulting patch'],'a title that differs from both stays once');
  assert.deepEqual(model.toolDetailTitles({title:'Bash'},model.toolFlowModel({title:'Bash'}),{title:'运行命令',summary:''}),['Bash'],'an original tool name whose row was given a localized title stays once');
  assert.deepEqual(model.toolDetailTitles({title:'运行命令',description:'Bash'},model.toolFlowModel({title:'运行命令',description:'Bash'}),{title:'运行命令',summary:'Bash'}),[]);
  assert.deepEqual(model.toolDetailTitles({title:' Bash '},model.toolFlowModel({title:' Bash '}),{title:'Bash',summary:undefined}),[],'compared trimmed');
});

test('a description the row already shows is drawn once, in the row, and a title that is the row\u2019s own is not repeated in the body',()=>{
  // Claude Code over ACP: the title is the description, so the row reads 「运行命令 · Update the patch」; the body used to say it again.
  const claude={kind:'execute',title:'Update the patch',rawInput:{command:script,description:'Update the patch'},status:'completed'};
  const disclosure=row(claude),elements=nodes(disclosure.children());
  assert.equal(disclosure.summary,'Update the patch','the row\u2019s summary is the description');
  assert.equal(elements.some(node=>node.props?.className==='rssh-flow-text'),false,'and the body does not say it again');
  assert.equal(elements.find(node=>node.type==='Raw').props.payload.title,'Update the patch','the raw details keep it');
});

test('structured top-level commands work, while a title that is the row\u2019s own is not repeated in the body and stays in the raw details',()=>{
  const supplied={kind:'execute',command:script,title:script};
  assert.equal(model.toolFlowModel(supplied).command,script);
  assert.deepEqual(model.toolDetailTitles(supplied,model.toolFlowModel(supplied)),[]);
  const unknown={title:script,name:'unknown-tool'};
  assert.equal(model.toolFlowModel(unknown).body,'generic');assert.equal(model.toolFlowModel(unknown).command,'');
  const expanded=nodes(body(unknown));
  assert.equal(expanded.some(node=>node.type===ui.TextBlock||node.props?.className==='rssh-flow-text'),false,'the body does not repeat the row\u2019s title, not even as a text block');
  assert.equal(expanded.find(node=>node.type==='Raw').props.payload.title,script,'the raw details keep the whole multi-line title');
});

test('native terminal keeps every command line, indentation, blanks and separate output copying',()=>{
  const long=script+'\n'+Array.from({length:300},(_,index)=>'    # '+index+' '+ 'x'.repeat(200)).join('\n');
  const tree=nodes(ui.TerminalBlock({command:long,output:'result\n',maxLines:Number.MAX_SAFE_INTEGER}));
  // Each line is given to the app's CommandText (DSH 0.3.0-rc.1) as its text; the element is not drawn further here.
  const commands=tree.filter(node=>node.type?.name==='CommandText'&&node.props.className==='rssh-native-terminal-command rssh-native-command-text');
  assert.equal(commands.map(node=>node.props.text).join('\n'),long);
  assert.equal(tree.find(node=>node.type==='CopyButton').props.text,'result\n');
  assert.equal(tree.some(node=>node.props?.dangerouslySetInnerHTML),false);
});

test('streaming updates and history replay retain exact command bytes and remove the same duplicate title',()=>{
  const events=[{generation:'g',seq:1,type:'tool_call',toolCallId:'cmd',kind:'execute',title:script,rawInput:{command:script},status:'in_progress'},
    {generation:'g',seq:2,type:'tool_call_update',toolCallId:'cmd',status:'completed',output:'done'}];
  const live=events.reduce(reduceEvent,initialState()),history=replay(events);
  for(const state of [live,history]){
    const tool=state.items[0].tool,value=model.toolFlowModel(tool);
    assert.equal(value.command,script);assert.deepEqual(model.toolDetailTitles(tool,value),[]);
  }
});

test('Bash-specific native wrapping and bounded command header do not cap or truncate original script data',()=>{
  const css=readFileSync(new URL('../src/client/native-tool-row.css',import.meta.url),'utf8');
  const textCss=readFileSync(new URL('../src/client/native-text-controls.css',import.meta.url),'utf8');
  assert.match(css,/\.rssh-tool-flow \.rssh-native-tool-terminal-body\s*\{[^}]*--rssh-native-terminal-command-whitespace: pre-wrap/);
  assert.match(textCss,/\.rssh-native-terminal-header\s*\{[^}]*max-height: 150px;[^}]*overflow-y: auto/);
  assert.match(textCss,/\.rssh-native-command-text\s*\{[^}]*min-width: 0;[^}]*overflow-x: auto/);
  assert.match(css,/rssh-process-disclosure\[data-scroll-body\][^{}]*\{ max-height: none; overflow-y: visible;/);
});

test('a failing command whose exit the Agent reported keeps its description and ends with the exit badge; a failure no reported exit explains shows the error instead',()=>{
  // Pi over ACP, as recorded on the real host: the final update says `failed` and carries rawOutput.structuredContent.exit_code, which mapToolCall brings as exitStatus.
  const events=[{generation:'g',seq:1,type:'tool_call',toolCallId:'c',kind:'execute',name:'bash',title:'bash: sh -c "exit 3"',status:'in_progress',rawInput:{command:'sh -c "exit 3"'}},
    {generation:'g',seq:2,type:'tool_call_update',toolCallId:'c',status:'failed',output:'Command exited with code 3',exitStatus:{exitCode:3}}];
  const tool=events.reduce(reduceEvent,initialState()).items[0].tool;
  const shown=row(tool),expanded=nodes(shown.children());
  assert.equal(shown.summary,'bash: sh -c "exit 3"','the summary stays what the call said it does, not the error\u2019s first line');
  assert.deepEqual([shown.failed,shown.nativeTool.exitLabel],[true,'Exit code: 3'],'and the row ends with how the command ended');
  const terminal=nodes(AcpToolBody(expanded.find(node=>node.type===AcpToolBody).props)).find(node=>node.type===ui.TerminalBlock);
  assert.equal(terminal.props.exitCode,3,'the terminal block is told the same exit');
  // A failure nothing reports an exit for keeps the error\u2019s first line as the summary and draws no badge.
  const failed=row({kind:'execute',title:'Check',rawInput:{command:'ls'},status:'failed',error:'Permission denied\nmore'});
  assert.deepEqual([failed.summary,failed.nativeTool.exitLabel],['Permission denied',null]);
  // A clean exit is the terminal block\u2019s green dot\u2019s to say: no badge.
  const clean=row({kind:'execute',title:'Check',rawInput:{command:'ls'},status:'completed',exitStatus:{exitCode:0}});
  assert.equal(clean.nativeTool.exitLabel,null);
  // One failing terminal among several: its exit is the badge\u2019s.
  const several=model.toolFlowModel({kind:'execute',title:'Two',rawInput:{command:'a'},status:'completed',terminals:[{command:'a',exitCode:0},{command:'b',exitCode:9}]});
  assert.deepEqual([several.failed,terminalStatusText(several.failureExit)],[true,'Exit code: 9']);
});

test('a read shows 8 lines and a diff 9 before the middle folds, as the app\u2019s conversation page does',()=>{
  // read-card-model.ts CHAT_READ_MAX_LINES = 8; diff-card-model.ts CHAT_DIFF_MAX_LINES = 9.
  const blocks=tool=>nodes(AcpToolBody(nodes(body(tool)).find(node=>node.type===AcpToolBody).props));
  const read=blocks({kind:'read',locations:[{path:'/a.js'}],output:'x\ny'}).find(node=>node.type===ui.ReadBlock);
  const diff=blocks({kind:'edit',title:'Edit',diffs:[{path:'/a.js',newText:'b'}]}).find(node=>node.type===ui.DiffBlock);
  assert.deepEqual([read.props.maxLines,diff.props.maxLines],[8,9]);
});

test('an MCP command shows its nested command, description and text result instead of an empty prompt',()=>{
  // Recorded Host Runtime shape (Codex): the MCP wrapper keeps the call in rawInput.arguments and the text in rawOutput.result.content.
  const rawInput={server:'dsh',tool:'bash',arguments:{command:'pwd && ls -la',description:'List workspace directory contents'}};
  const rawOutput={result:{content:[{type:'text',text:'/repo\nfile.txt'}],structuredContent:null,_meta:{}},error:null};
  const events=[{generation:'g',seq:1,type:'tool_call',toolCallId:'mcp',title:'dsh: bash',kind:'execute',status:'in_progress',rawInput},
    {generation:'g',seq:2,type:'tool_call_update',toolCallId:'mcp',status:'completed',rawOutput}];
  const tool=events.reduce(reduceEvent,initialState()).items[0].tool;
  const value=model.toolFlowModel(tool);
  assert.equal(value.command,'pwd && ls -la');
  assert.equal(value.description,'List workspace directory contents');
  assert.equal(value.output,'/repo\nfile.txt');
  const shown=row(tool),expanded=nodes(shown.children());
  assert.equal(shown.summary,'List workspace directory contents','the row says what the call does, not just the MCP tool name');
  const terminal=nodes(AcpToolBody(expanded.find(node=>node.type===AcpToolBody).props)).find(node=>node.type===ui.TerminalBlock);
  assert.equal(terminal.props.command,'pwd && ls -la');
  assert.equal(terminal.props.output,'/repo\nfile.txt');
  assert.deepEqual(expanded.find(node=>node.type==='Raw').props.payload.rawInput,rawInput,'raw details keep the complete wrapper');
  const titleLine=expanded.find(node=>node.props?.className==='rssh-flow-text');
  assert.deepEqual(titleLine.props.children,['dsh: bash'],'the original MCP tool name stays once in the body');
  const generic=body({kind:'other',title:'dsh: read',rawInput:{server:'dsh',tool:'read',arguments:{path:'/repo/a.txt'}}});
  const genericBody=nodes(generic).find(node=>node.type===AcpToolBody);
  const input=nodes(AcpToolBody(genericBody.props)).find(node=>node.props?.className==='rssh-native-tool-io-text');
  assert.match(String(input.props.children),/"path": "\/repo\/a.txt"/);
  assert.doesNotMatch(String(input.props.children),/"server"/,'generic MCP input shows its own arguments, not the transport wrapper');
  const truncated=model.toolFlowModel({kind:'execute',rawInput:{server:'dsh',tool:'bash',arguments:{command:'ls'}},rawOutput:{truncated:true,preview:'cut'}});
  assert.equal(truncated.output,'','a truncated raw result is not guessed');
  const malformed=model.toolFlowModel({kind:'execute',rawInput:{server:'dsh',tool:'bash',arguments:{command:'ls'}},rawOutput:{result:{content:[null,{type:'image'}]}}});
  assert.equal(malformed.output,'','only text result blocks become visible output');
});
