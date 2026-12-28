import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
import {resolveDeliveryMode,composerEnterGesture,deliveryConflicts} from '../src/client/composer-delivery-model.js';
import {queueRows,queuePresentation,queueAttachment,queueSendNowFailureKey,queueSendNowShortKey} from '../src/client/native-queue-model.js';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';
const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');

test('busy Enter and Send use the shared Host preference; accelerated Enter complements it',()=>{
  for(const preferred of [undefined,'invalid','queue','steer']) {
    const expected=preferred==='steer'?'steer':'queue';
    assert.equal(resolveDeliveryMode(preferred,true),expected);
    assert.equal(resolveDeliveryMode(preferred,true,'accelerated'),expected==='queue'?'steer':'queue');
    assert.equal(resolveDeliveryMode(preferred,false,'accelerated'),'queue');
  }
});
test('Codex sessions default to steering on Enter, with the accelerated chord queueing',()=>{
  for(const preferred of [undefined,'queue','steer']) {
    assert.equal(resolveDeliveryMode(preferred,true,'enter',{codex:true}),'steer');
    assert.equal(resolveDeliveryMode(preferred,true,'accelerated',{codex:true}),'queue');
    assert.equal(resolveDeliveryMode(preferred,false,'enter',{codex:true}),'queue');
  }
});
test('only exact Enter or one accelerator submits; IME and unsupported chords stay untouched',()=>{
  const key=patch=>({key:'Enter',...patch});
  assert.equal(composerEnterGesture(key()),'enter');
  for(const mod of ['ctrlKey','metaKey'])assert.equal(composerEnterGesture(key({[mod]:true})),'accelerated');
  for(const patch of [{key:'Tab'},{shiftKey:true},{altKey:true},{ctrlKey:true,metaKey:true},{ctrlKey:true,shiftKey:true},{metaKey:true,shiftKey:true},{isComposing:true},{nativeEvent:{isComposing:true}},{keyCode:229},{nativeEvent:{keyCode:229}},{getModifierState:value=>value==='AltGraph'}])assert.equal(composerEnterGesture(key(patch)),null);
});
test('an uncertain matching payload cannot switch delivery intent',()=>{
  assert.equal(deliveryConflicts(null,'steer',true),false);
  assert.equal(deliveryConflicts('queue','steer',true),true);
  assert.equal(deliveryConflicts('steer','queue',true),true);
  assert.equal(deliveryConflicts('queue','queue',true),false);
  assert.equal(deliveryConflicts('prompt','queue',false),false);
  assert.equal(deliveryConflicts('prompt','queue',true),true);
  const chat=read('chat.js');
  assert.match(chat,/pendingKind&&gesture==='accelerated'&&deliveryConflicts/);
  assert.match(chat,/client.sendDraft\(pendingKind\?'retry':mode\)/);
  assert.match(chat,/pendingKind&&!sending\?t\('acp.pendingSubmissionNotice'\)/);
  // The notice is one short line; the sentence that says what Send will do about it is the line's hover text (native-composer-view.js noticeHint).
  assert.match(chat,/noticeHint: pendingKind&&!sending\?t\('acp.pendingSubmissionHint'\):undefined,/);
  const composer=read('native-composer-view.js');
  assert.match(composer,/notice \? h\('div', \{className: 'rssh-native-composer-notice', role: 'status', title: noticeHint \|\| undefined\}, notice\) : null/);
  assert.match(zh['acp.pendingSubmissionNotice'],/^上次提交结果尚未确认$/);assert.match(zh['acp.pendingSubmissionHint'],/^发送按钮或 Enter/);
});
test('queue 0/1/N layout defaults to collapsed multi-row; action keeps it expanded',()=>{
  assert.equal(queuePresentation(0).visible,false);
  assert.deepEqual(queuePresentation(1),{visible:true,header:false,expanded:false,listVisible:true});
  assert.equal(queuePresentation(3).listVisible,false);
  assert.equal(queuePresentation(3,false).listVisible,true);
  assert.equal(queuePresentation(3,true,'request').expanded,true);
});
test('queue preserves exact occurrence order and never mutates server snapshots',()=>{
  const a=Object.freeze({requestId:'a',text:'\n original \n',textTruncated:true}),b=Object.freeze({requestId:'b',text:'same'});
  const list=Object.freeze([a,b,a,null,{}]);
  assert.deepEqual(queueRows(list),[a,b]);assert.equal(queueRows(list)[0],a);
  assert.deepEqual(queueRows(null),[]);
});
test('queued attachment metadata cannot become an image URL; thumbnails only come from the authorized scoped route',()=>{
  const info=queueAttachment({type:'image',name:'image.png',size:1024,url:'https://evil.test/x',remotePath:'/secret',data:'abc'});
  assert.deepEqual(info,{name:'image.png',image:true,size:'1.0 KiB'});
  assert.equal(queueAttachment({name:'x',size:NaN}).size,'');
  assert.equal(queueAttachment({remotePath:'/a/b.txt',bytes:2}).name,'b.txt');
  const view=read('native-queue-view.js'),css=read('native-queue-view.css');
  assert.match(view,/import \{sentImageURL\} from '\.\/sent-attachments-model\.js'/);
  assert.match(view,/sentImageURL\(context,turnId,index\)/);
  assert.ok(view.includes('load?.peek?.(src)'));
  assert.doesNotMatch(view,/dangerouslySetInnerHTML|createObjectURL|file\.(?:url|previewUrl|remotePath|data)/);
  assert.match(css,/\.rssh-native-queue-thumb \{[^}]*width: 24px; height: 24px;[^}]*object-fit: cover;/s);
});
test('queue Edit and Send now are exact-target, pessimistic and never cancel the active turn',()=>{
  const view=read('native-queue-view.js'),chat=read('chat.js');
  assert.match(chat,/client\.action\('acpRemoveQueued',\{targetRequestId\}\)/);
  assert.match(chat,/client\.action\('acpUpdateQueued',\{targetRequestId,text\}\)/);
  assert.match(chat,/client\.action\('acpPromoteQueued',\{targetRequestId\}\)/);
  assert.match(chat,/canSendNow:state\.running===true&&state\.capabilities\?\.steering\?\.supported===true/);
  assert.match(chat,/sendNowReason:state\.running===true\?'':'acp\.queueSendNowNoTurn'/);
  assert.match(view,/await run\(requestId,'edit',\(\)=>onEdit\(requestId,text\)/);
  assert.match(view,/run\(requestId,'promote',\(\)=>onSendNow\(requestId\)/);
  assert.match(view,/await onRemove\(requestId\)|=>onRemove\(requestId\)/);
  assert.match(view,/inFlight\.current=true/);
  assert.match(view,/disabled:disabled\|\|!!busy\|\|!canSendNow/);
  assert.match(view,/disabled:disabled\|\|!!busy\|\|row\.textTruncated/);
  // A 「立即发送」 that cannot be used is named and explained in hover text by one sentence saying what becomes of the message (QueueDock.tsx:329 has one sentence too).
  assert.match(view,/queueSendNowShortKey\(sendNowReason\|\|'acp\.queueSendNowUnsupported'\)/);
  assert.match(view,/title:queueSendNowShortKey\(error\)!==error\?t\(error\):undefined\},t\(queueSendNowShortKey\(error\)\)\)/);
  for(const key of ['Unsupported','NoTurn','AlreadyStarted','Unknown','Busy','ContentUnsupported','Reference','Failed'])assert.equal(queueSendNowShortKey('acp.queueSendNow'+key),'acp.queueSendNow'+key+'Short');
  for(const key of ['acp.queueSendNow','acp.queueRemoveFailed','acp.queueEditFailed',''])assert.equal(queueSendNowShortKey(key),key,'no shorter form: shown as it is');
  assert.equal(queueSendNowFailureKey({code:'queue_awaiting_turn'}),'acp.queueSendNowNoTurn');
  assert.equal(queueSendNowFailureKey({code:'promptRequired'}),'acp.queueSendNowNoTurn');
  assert.equal(queueSendNowFailureKey({code:'queue_already_started'}),'acp.queueSendNowAlreadyStarted');
  assert.equal(queueSendNowFailureKey({code:'steering_unknown'}),'acp.queueSendNowUnknown');
  assert.equal(queueSendNowFailureKey({code:'steering_failed'}),'acp.queueSendNowFailed');
  assert.equal(queueSendNowFailureKey({code:'queue_promotion_in_progress'}),'acp.queueSendNowBusy');
  assert.equal(queueSendNowFailureKey({code:'steer_content_unsupported'}),'acp.queueSendNowContentUnsupported');
  assert.equal(queueSendNowFailureKey({code:'steering_unsupported'}),'acp.queueSendNowUnsupported');
  assert.equal(queueSendNowFailureKey({code:'unexpected'}),'acp.queueSendNowFailed');
  assert.doesNotMatch(view,/setItems|\.splice\(|acpSteer|steerQueue|useProjection|useSession|acpCancel/);
  assert.match(chat,/items:state\.queuedMessages,disabled:inputUnavailable/);
});
test('public Host settings hook and separate native queue dock share composer geometry',async()=>{
  const index=read('index.js'),chat=read('chat.js'),css=read('native-queue-view.css'),view=read('native-queue-view.js');
  assert.match(index,/conversationPreferences:ctx.configForms.get\('ui-conversation'\)/);
  assert.match(index,/useConversationPreferences\(snapshot=>snapshot.value\)/);
  assert.match(index,/busyEnter:conversationPreferences\?\.busyEnter/);
  assert.match(index,/queueCss/);
  assert.ok(chat.indexOf('h(NativeQueueView')<chat.indexOf('h(NativeComposerView'));
  assert.match(css,/max-height: 180px/);assert.match(css,/min-height: 36px/);
  assert.match(css,/width: 28px; height: 28px/);assert.match(css,/border-bottom: none/);
  assert.match(css,/--dsh-composer-stack-gap: 6px/);
  // Read from DSH 0.3.0-rc.1's own source (QueueDock.module.css and primitives' InlineEditor.module.css), no longer from the 0.2.2-rc.5 bundle.
  assert.doesNotMatch(css,/0\.2\.2-rc\.5/);assert.match(view,/QueueDock\.tsx/);assert.match(view,/InlineEditor\.tsx/);
  const editor=css.match(/\.rssh-native-queue-editor-input \{([^}]*)\}/)[1];
  for(const rule of ['min-height: 28px;','max-height: 127px;','margin: 0;','padding: 3px 8px;','border: 0.5px solid var(--dsw-alias-border-l4);','border-radius: var(--dsw-radius-sm);','outline: none;',
    'background: var(--dsw-alias-bg-base);','color: var(--dsw-alias-label-primary);','font: var(--dsw-font-xs-13);','font-family: Inter, var(--dsw-font-family);','overflow-y: auto;','resize: none;'])assert.ok(editor.includes(rule),rule);
  assert.match(css,/\.rssh-native-queue-editor-input:focus \{ border-color: var\(--dsw-alias-state-business-primary\); \}/);
  assert.doesNotMatch(css,/\.rssh-native-queue-row\[data-editing\]/,'a row keeps the app\u2019s centred alignment while its editor grows');
  // InlineEditor.tsx: it grows with its text, Enter saves, Shift+Enter breaks the line, an IME composition\u2019s Enter does nothing and Escape cancels.
  assert.match(view,/autoFocus:true,rows:1,/);assert.match(view,/node\.style\.height=`\$\{node\.scrollHeight\+node\.offsetHeight-node\.clientHeight\}px`/);
  assert.match(view,/if\(event\.key==='Escape'\)\{if\(!disabled\)onCancel\(\);return;\}/);
  assert.match(view,/event\.nativeEvent\.isComposing\|\|Reflect\.get\(event\.nativeEvent,'keyCode'\)===229/);
  assert.match(view,/if\(event\.key!=='Enter'\|\|event\.shiftKey\|\|composing\)return;/);
  assert.match(view,/event\.preventDefault\(\);onSave\(\);/);
  assert.doesNotMatch(view,/metaKey\|\|event\.ctrlKey/,'Cmd/Ctrl+Enter no longer saves: the app\u2019s editor saves on Enter');
  assert.equal((await transform(css,{loader:'css'})).warnings.length,0);
  for(const name of ['chat.js','index.js','native-queue-view.js','native-queue-model.js','composer-delivery-model.js'])parse(read(name),{ecmaVersion:'latest',sourceType:'module'});
});
test('new visible UI strings have both translations',()=>{
  for(const key of ['queue','queueMessages','queueRemove','queueRemoving','queueRemoveFailed','queueTruncated','queueImageMetadata','queueEdit','queueSave','queueSaving','queueCancelEdit','queueEditFailed','queueEditTruncatedUnsupported','queueSendNow','queueSendingNow','queueSendNowUnsupported','queueSendNowFailed','queueSendNowNoTurn','queueSendNowAlreadyStarted','queueSendNowUnknown','queueSendNowBusy','queueSendNowContentUnsupported','queueSendNowReference','queueSendNowUnsupportedShort','queueSendNowNoTurnShort','queueSendNowAlreadyStartedShort','queueSendNowUnknownShort','queueSendNowBusyShort','queueSendNowContentUnsupportedShort','queueSendNowReferenceShort','queueSendNowFailedShort','retrySubmission','pendingSubmissionNotice','pendingSubmissionHint','deliveryLocked','steerQueued','steerQueuedHint'])for(const locale of [zh,en])assert.ok(locale['acp.'+key],key);
});
