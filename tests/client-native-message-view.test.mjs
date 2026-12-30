import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
const view=read('native-message-view.js'),css=read('native-message-view.css'),adapter=read('transcript.js');
// Source/real CSS validation only: no React or DOM simulation.
test('copied user content places attachments, then what the message quotes, before the bubble, and actions outside the stack',()=>{
  parse(view,{ecmaVersion:'latest',sourceType:'module'});
  const user=view.split('export function NativeUserMessage')[1].split('export function NativeAssistantMessage')[0];
  // A quote is a card above the bubble; the marks of the text that make it one for the Agent are not shown in the bubble.
  assert.match(user,/h\('div',\{className:'rssh-native-user-stack'\},\s*attachments,\s*quoted\.map\(\(part,index\)=>UserQuote\(part,index\)\),\s*own\?h\('div'/);
  assert.match(user,/const own=quoted\.length\?/);
  assert.match(view,/function UserQuote\(\{text,index\}\) ?\{[\s\S]*?h\('blockquote',\{key:'quote-'\+index,className:'rssh-native-user-quote',title:text\}/);
  assert.match(user,/delivery\):null\),\s*actions\)/);
  assert.match(user,/'data-pending-steering':pending\?'':undefined/);
  assert.match(adapter,/text:String\(item.text\|\|''\).trim\(\)\?item.text:''/);
  assert.match(adapter,/latest:item===latestUser,pending:item.delivery==='queued'/);
  assert.match(adapter,/latestUser=entries.findLast\(entry=>entry.item\?\.type==='user'\)\?\.item/);
  assert.match(adapter,/!ancestors.length&&\(!item.rootSessionId\|\|item.rootSessionId===item.sessionId\)\?attachmentContext:null/);
});
test('assistant view keeps keyed streaming content and interrupted marker separate from actions',()=>{
  assert.match(adapter,/h\(NativeAssistantMessage,\{key:item.key\|\|id/);
  const assistant=adapter.split("case 'assistant': {")[1].split("case 'thought':")[0];
  assert.equal((assistant.match(/h\(NativeMessageCopy,/g)||[]).length,1);
  assert.match(assistant,/h\(NativeMessageCopy,\{text:copy.part,labels:\{\.\.\.copyLabels,copy:t\('flow.copyPart'\)\}\}\)/);
  assert.doesNotMatch(assistant,/copy\.turn|flow\.copyTurn|iconOnly:false/);
  assert.match(view,/h\('div',\{className:'rssh-native-assistant-body'\},body,/);
  assert.match(view,/interrupted\?h\('span',\{className:'rssh-native-assistant-stopped',title:interrupted\.hint\|\|undefined\},interrupted\.text\):null/);
  assert.match(css,/--dsh-assistant-block-gap: 16px/);
  assert.match(css,/rssh-native-assistant-footer \{ margin-top: 16px; margin-left: -6px/);
});
test('assistant copy actions use hover or keyboard focus under every reply but the one that closes the last Turn, without hiding touch controls',()=>{
  const assistant=view.split('export function NativeAssistantMessage')[1];
  // DSH 0.3.0-rc.1 TurnTailNodeView.tsx:62: data-actions-reveal={endsWithResponse ? 'always' : 'hover'} — the latest reply's row is always in reach.
  assert.match(assistant,/^\(\{label,streaming=false,source,body,actions,interrupted,latest=false\}\) \{/);
  assert.match(assistant,/'data-actions-reveal':latest\?'always':'hover'/);
  assert.doesNotMatch(assistant,/\btail\b|'data-actions-reveal':'always'/);
  // The transcript hands `latest` to the reply that closes the last Turn only (TurnTailNodeView.tsx:36-42, endsWithResponse).
  assert.match(adapter,/latestReply=lastEntry\?\.kind==='item'&&lastEntry\.item\?\.type==='assistant'&&copyableResponses\.has\(lastEntry\.item\.key\)\?lastEntry\.item\.key:null/);
  assert.match(adapter,/latest:item\.key===latestReply,/);
  assert.match(css,/@media \(hover: hover\)\s*\{\s*:is\(\.rssh-native-user,\.rssh-native-assistant\)\[data-actions-reveal='hover'\] \.rssh-native-message-actions \{ opacity: 0;/);
  assert.match(css,/\[data-actions-reveal='hover'\]:hover \.rssh-native-message-actions,/);
  assert.match(css,/\[data-actions-reveal='hover'\]:focus-within \.rssh-native-message-actions \{ opacity: 1;/);
  // Preserve layout and keyboard reachability: no display/visibility hiding or tabindex removal.
  // The one exception follows native TurnUsagePanel.module.css: at <=480px its label is hidden and the
  // icon-only usage control keeps its aria-label, while the assistant action rows stay untouched.
  const narrow = /@media \(max-width: 480px\) \{[\s\S]*?\n\}/;
  assert.match(css.match(narrow)?.[0] ?? '', /\.rssh-turn-usage-trigger > span \{ display: none; \}/);
  assert.doesNotMatch(css.replace(narrow, ''), /display:\s*none|visibility:\s*hidden/);
  assert.match(css,/\.rssh-turn-usage-panel > \.rssh-native-menu-material \{ background: transparent; backdrop-filter: none; \}/, 'the native panel surface owns its material without a second translucent layer');
  assert.doesNotMatch(assistant,/tabIndex|aria-hidden/);
});
test('message chrome uses native action geometry without invented clocks or capabilities',()=>{
  assert.match(view,/h\(ui.CopyButton,\{text,labels,iconOnly/);
  assert.doesNotMatch(view,/Date\.now|onBranch|useSessions|useChat|@deepseek-ai\//);
  assert.match(css,/width: calc\(28px \+ var\(--dsh-content-font-delta, 0px\)\)/);
  // DSH 0.3.0-rc.1, MessageIconActions.module.css: an action's glyph follows the content font delta — 15px, and 16px in the row whose clock is at the end.
  assert.match(css,/\.rssh-native-message-action svg \{ width: calc\(15px \+ var\(--dsh-content-font-delta, 0px\)\); height: calc\(15px \+ var\(--dsh-content-font-delta, 0px\)\); \}/);
  assert.match(css,/\[data-clock='end'\] \.rssh-native-message-action svg \{ flex: none; width: calc\(16px \+ var\(--dsh-content-font-delta, 0px\)\); height: calc\(16px \+ var\(--dsh-content-font-delta, 0px\)\); \}/);
  assert.doesNotMatch(css,/calc\(17px/,'the end-of-reply glyphs are 16px, as the app\u2019s are');
  // UserMessageBubble.module.css: the bubble wraps its words as the app's does; it carries no overflow-wrap of its own.
  const bubble=css.match(/\.rssh-native-user-bubble \{([^}]*)\}/)[1];
  assert.match(bubble,/white-space: pre-wrap; word-break: break-word;/);assert.doesNotMatch(bubble,/overflow-wrap/);
  assert.match(css,/@media \(hover: hover\)/);
  assert.match(css,/:focus-within \.rssh-native-message-actions \{ opacity: 1/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(css,/pointer-events:\s*none/);
  // The plugin's own: the row may wrap its facts in a narrow panel, where the app's is one fixed line.
  assert.match(css,/\.rssh-native-message-actions \{ display: flex; align-items: center; gap: 8px; min-height: calc\(28px \+ var\(--dsh-content-font-delta, 0px\)\); flex-wrap: wrap; \}/);
});
test('native view styles are loaded once after the previous shared layout and remain valid CSS',async()=>{
  const entry=read('index.js');
  for(const name of ['native-message-view','native-tool-row','native-composer-view','native-attachment-view']){
    assert.equal(entry.split(`from './${name}.css'`).length-1,1);
    const result=await transform(read(name+'.css'),{loader:'css'});
    assert.equal(result.warnings.length,0,name);
  }
  // The shared base layout and the Session-panel stylesheet come before the native
  // message view's own styles; the order, not one exact neighbour, is the contract.
  const baseLayout=entry.indexOf('+ css + "'),panelLayout=entry.indexOf('+ panelCss + "'),nativeStyles=entry.indexOf('+ nativeMessageCss');
  assert.ok(baseLayout>=0&&panelLayout>baseLayout&&nativeStyles>panelLayout,'native view styles load after the shared layouts');
});
