import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
// A path the Agent writes in back ticks in the text of a reply is a way to the file only when the conversation itself reported
// exactly that path (src/client/path-mentions.js). What is decided without the page is decided here; the way as it is drawn and
// clicked in the text of a reply is tested in a real DOM by tests/coverage-client-views-i.test.mjs.
const source=readFileSync(new URL('../src/client/path-mentions.js',import.meta.url),'utf8');
const transcript=readFileSync(new URL('../src/client/transcript.js',import.meta.url),'utf8');
const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
// Only the standalone functions are run: no React, no DOM and no component takes part in these tests.
function policy(name){
  const node=ast.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.id?.name===name).declaration;
  return Function('return ('+source.slice(node.start,node.end)+')')();
}
const reportedToolPaths=policy('reportedToolPaths'),reportedPath=policy('reportedPath');

test('the paths a conversation reported are those its tools named in structured locations, each once and exactly as it was named',()=>{
  const items=[
    {type:'tool_call',tool:{locations:[{path:'/work/app/lib/b.js',line:12},{path:'notes.md'}]}},
    {type:'text',text:'the answer lies in /work/app/other.js'},
    {tool:{locations:[{path:'/work/app/lib/b.js'},{path:''},{line:3},'notes.md',null]}},
    {tool:{locations:'notes.md'}},{tool:null},null,
  ];
  const reported=reportedToolPaths(items);
  assert.deepEqual([...reported].sort(),['/work/app/lib/b.js','notes.md'],'wherever a tool named it, and not from the text of a reply');
  assert.deepEqual([reportedToolPaths(undefined),reportedToolPaths({}),reportedToolPaths('x'),reportedToolPaths([{tool:{locations:[{path:42}]}}])].map(set=>[...set]),[[],[],[],[]],'only a path that is a string is a path');
});

test('a span of code in back ticks names a file only when it is exactly a path the conversation reported: not by its end, not by its folder, not with a line or a space, and not when nothing reported it',()=>{
  const reported=reportedToolPaths([{tool:{locations:[{path:'/work/app/lib/b.js'},{path:'notes.md'}]}}]);
  assert.deepEqual([reportedPath('/work/app/lib/b.js',reported),reportedPath('notes.md',reported)],['/work/app/lib/b.js','notes.md']);
  assert.deepEqual([reportedPath('lib/b.js',reported),reportedPath('b.js',reported),reportedPath('/work/app/lib/',reported),reportedPath('/work/app',reported),reportedPath('/work/app/lib/b.js:12',reported),reportedPath(' /work/app/lib/b.js',reported),reportedPath('/work/app/lib/b.js ',reported),reportedPath('/WORK/app/lib/b.js',reported),reportedPath('other.js',reported),reportedPath('',reported),reportedPath(undefined,reported),reportedPath(null,reported)],
    Array(12).fill(undefined));
});

test('the text of a reply is given the way only from the paths the conversation\u2019s own items reported, and only a span of code that is one of them is drawn as a way; what a tool prints is not looked at for paths',()=>{
  // The conversation keeps no list of reported paths of its own: what it has is what its tools named, taken from its items again whenever they change.
  assert.match(transcript,/const reported=React\.useMemo\(\(\)=>reportedToolPaths\(items\),\[items\]\);/);
  // The way is handed to the text of a reply only where something was reported, and it draws a way only for a span of code that is exactly a reported path.
  assert.match(transcript,/\.\.\.reported\.size\?\{renderCode:\(token,index\)=>\{const path=reportedPath\(token\.text,reported\);\s*return path===undefined\?undefined:h\(PathMention,\{key:index,path,openFile,t\}\);\}\}:\{\}/);
  // It is handed in one place alone: the body of a reply. The body of a tool — what the tool printed — is not looked at.
  assert.equal((transcript.match(/renderCode/g)||[]).length,1);
  assert.equal((transcript.match(/PathMention/g)||[]).length,2,'taken from its module, and drawn in that one place');
  // Where the file lies outside the workspace, or the opening fails, that is said beside the path, where it was clicked.
  assert.match(source,/if \(outcome === 'outside'\) setUnopened\(true\);/);
  assert.match(source,/className: 'rssh-path-mention-note', role: 'status'\}, t\('acp\.pathOutsideWorkspace'\) \+ t\('acp\.pathOutsideWorkspaceWhy'\)\)/);
  assert.match(source,/catch \(error\) \{ setFailure\(String\(error\?\.message \|\| error\)\); return; \}/);
  assert.match(source,/className: 'rssh-path-mention-note', role: 'alert'\}, t\('acp\.openOutputFailed'\) \+ failure\)/);
});
