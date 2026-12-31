import {acpContentText,acpNormalizeExit,acpMcpToolArguments} from './presentation.js';

export function fullPayloadText(value) {
  if(typeof value==='string')return value;
  try {return JSON.stringify(value,null,2)??String(value);}catch {return String(value);}
}
export function rawDetailEntries(payload={}) {
  const entries=[];
  for(const key of ['rawInput','rawOutput','native','sessionUpdate','nativeMeta','content','diffs','terminals','attachments','event','summary','description']) {
    if(payload[key]!==undefined&&payload[key]!==null&&payload[key]!=='')entries.push({key,value:payload[key]});
  }
  if(payload.output!==undefined&&payload.output!==null&&payload.output!=='')entries.push({key:'output',value:payload.output});
  const identity=Object.fromEntries(['agentId','sessionId','taskId','toolUseId','toolCallId','turnId','parentToolCallId'].filter(key=>payload[key]!=null).map(key=>[key,payload[key]]));
  if(Object.keys(identity).length)entries.push({key:'identity',value:identity});
  if(payload.subagent)entries.push({key:'subagent',value:payload.subagent});
  return entries;
}
const firstLine=value=>String(value||'').split(/\r?\n/,1)[0].trim();
// The row's summary. A failed row whose command's exit the Agent reported keeps its description: the row's badge (the app's
// ExitCodeBadge) says how the command ended, as bash-sample.tsx keeps its description whenever an exit label is drawn. Only a
// failure that no reported exit explains shows the error's first line instead.
export function processRowSummary(summary,showProcessSummary,failed,error,exitLabel) {
  if(failed&&error&&!exitLabel)return firstLine(error);
  return showProcessSummary===false?undefined:firstLine(summary);
}
export function toolRowStatus(model,tool={}) {
  return model.failed?'acp.toolFailed':model.running?'acp.toolRunning':tool.status==='completed'?undefined:'acp.toolPending';
}
// ACP adapters may repeat the entire command in title. Keep it once in the
// native terminal surface, never once more as whitespace-collapsing prose.
// `row` is what the step row already shows, its title and its summary: the app draws a description once, in the row
// (bash-sample.tsx), so a title or description that says the same is not repeated in the body. What differs from both — an
// original tool name such as Read or Bash, whose row was given a localized title — stays once; every original field remains in raw details.
export function toolDetailTitles(tool,model,row={}) {
  const commands=new Set([model.command,...model.terminals.map(terminal=>terminal.command)]
    .filter(value=>typeof value==='string'&&value.trim()).map(value=>value.trim()));
  const shown=new Set([row.title,row.summary].filter(value=>typeof value==='string').map(value=>value.trim()));
  return [...new Set([tool.title,model.title,model.description]
    .filter(value=>typeof value==='string'&&value.trim()&&!commands.has(value.trim())&&!shown.has(value.trim())))];
}
function mcpContentText(content) {
  if(!Array.isArray(content))return '';
  return content.map(block=>{
    if(!block||typeof block!=='object')return '';
    return typeof block.text==='string'?block.text:'';
  }).filter(Boolean).join('\n\n');
}
function mcpResultText(rawOutput) {
  if(!rawOutput||typeof rawOutput!=='object'||rawOutput.truncated)return '';
  const result=rawOutput.result&&typeof rawOutput.result==='object'?rawOutput.result:null;
  return result?mcpContentText(result.content):'';
}
export function toolFlowModel(tool={}) {
  const content=Array.isArray(tool.content)?tool.content:[];
  const diffs=Array.isArray(tool.diffs)&&tool.diffs.length?tool.diffs:content.filter(block=>block?.type==='diff');
  const terminals=Array.isArray(tool.terminals)&&tool.terminals.length?tool.terminals:content.filter(block=>block?.type==='terminal');
  const locations=Array.isArray(tool.locations)?tool.locations:[];
  const raw=tool.rawInput;
  const mcp=acpMcpToolArguments(raw);
  const command=typeof tool.command==='string'?tool.command:typeof raw==='string'?raw:raw&&typeof raw==='object'&&!raw.truncated?String(raw.command||raw.cmd||raw.command_line||raw.commandLine||mcp?.command||mcp?.cmd||mcp?.command_line||mcp?.commandLine||''):'';
  const contentOutput=acpContentText(content.filter(block=>block?.type!=='diff'&&block?.type!=='terminal'));
  const suppliedOutput=typeof tool.output==='string'?tool.output:tool.output!=null?fullPayloadText(tool.output):'';
  const mcpOutput=mcpResultText(tool.rawOutput);
  const output=suppliedOutput||contentOutput||mcpOutput;
  const textOutputs=[...new Set([suppliedOutput,contentOutput,mcpOutput].filter(Boolean))];
  const name=String(tool.name||tool.title||''),kind=String(tool.kind||'').toLowerCase();
  // Retain a primary kind for compatibility; toolBodyParts exposes every supplied
  // result section, rather than silently hiding mixed output behind diagnostics.
  const body=diffs.length?'diff':terminals.length||kind==='execute'?'terminal':kind==='read'?'read':'generic';
  const terminal=terminals[0]||{};
  const explicitExit=terminal.exitStatus??tool.exitStatus??terminal.exitCode??tool.exitCode;
  const exit=explicitExit===undefined?{exitCode:undefined,signal:undefined,running:['pending','in_progress'].includes(tool.status)}:acpNormalizeExit(explicitExit);
  const terminalFailure=terminals.find(value=>{
    const status=value.exitStatus??value.exitCode;
    if(status==null)return false;
    const result=acpNormalizeExit(status);return result.exitCode!==undefined&&result.exitCode!==0||!!result.signal;
  });
  const failed=tool.status==='failed'||(exit.exitCode!==undefined&&exit.exitCode!==0)||!!exit.signal||!!terminalFailure;
  // The exit that explains a failure: that of the terminal that failed when one of several did, otherwise the call's own.
  const failureExit=terminalFailure?acpNormalizeExit(terminalFailure.exitStatus??terminalFailure.exitCode):exit;
  const running=!failed&&['pending','in_progress'].includes(tool.status);
  const resolvedCommand=String(terminal.command||command);
  const resolvedOutput=typeof terminal.output==='string'?terminal.output:output;
  const suppliedTitle=String(tool.title||tool.name||'');
  const description=typeof tool.description==='string'?tool.description:
    raw&&!raw.truncated&&typeof raw.description==='string'?raw.description:
    typeof mcp?.description==='string'?mcp.description:'';
  // Use an actual supplied description, never a guessed interpretation of shell text.
  const explicitTitle=String(tool.title||'').trim()?String(tool.title):'';
  const title=description.trim()&&(!explicitTitle||suppliedTitle.trim()===resolvedCommand.trim())?description:
    explicitTitle||(resolvedCommand.trim()?resolvedCommand:String(tool.name||''));
  // A row describes the action; commands and result prose belong in its details.
  // Only a short, supplied object/summary may accompany the primary title.
  const suppliedSummary=firstLine(locations[0]?.path||tool.summary);
  const preview=suppliedSummary.length<=96&&suppliedSummary!==firstLine(resolvedCommand)?suppliedSummary:'';
  // ACP adapters often use the command/path as the title too. Show it only once.
  const summary=preview===firstLine(title)?'':preview;
  return {title,summary,description,body,diffs,terminals,locations,command:resolvedCommand,cwd:String(terminal.cwd||tool.cwd||mcp?.cwd||mcp?.workdir||''),
    output:resolvedOutput,textOutput:output,textOutputs,kind,exit,failureExit,failed,running,name,toolName:String(tool.name||""),
    error:firstLine(tool.errorMessage||tool.error||terminalFailure?.output|| (failed?resolvedOutput:''))};
}

export function toolBodyParts(model) {
  const parts=[];
  if(model.diffs.length)parts.push({kind:'diff',diffs:model.diffs});
  if(model.terminals.length){
    model.terminals.forEach((terminal,index)=>{
      const supplied=terminal.exitStatus??terminal.exitCode;
      const exit=supplied==null?(index===0?model.exit:{exitCode:undefined,signal:undefined,running:model.running}):acpNormalizeExit(supplied);
      parts.push({kind:'terminal',command:String(terminal.command||(index===0?model.command:'')),cwd:String(terminal.cwd||(index===0?model.cwd:'')),
        output:typeof terminal.output==='string'?terminal.output:index===0?model.textOutput:'',...exit});
    });
  } else if(model.body==='terminal'||model.kind==='execute')parts.push({kind:'terminal',command:model.command,cwd:model.cwd,output:model.output,...model.exit});
  for(const text of model.textOutputs||[model.textOutput]){
    if(text&&!parts.some(part=>part.kind==='terminal'&&part.output===text))parts.push({kind:model.body==='read'?'read':'text',text,label:model.locations[0]?.path||model.name});
  }
  return parts;
}
