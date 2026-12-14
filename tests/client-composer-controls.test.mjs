import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {composerControls} from '../src/client/composer-controls-model.js';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';
const get=overrides=>composerControls({running:false,draft:'',attachments:[],sending:false,busy:'',status:'ready',...overrides});

test('idle empty composer offers a disabled Send, not Stop',()=>{
  const value=get();assert.equal(value.primaryStops,false);assert.equal(value.primaryDisabled,true);assert.equal(value.independentStop,false);assert.equal(value.label,'acp.send');
});
test('running empty composer replaces the primary Send with Stop',()=>{
  for(const draft of ['', ' \n ']){const value=get({running:true,draft});assert.equal(value.primaryStops,true);assert.equal(value.primaryDisabled,false);assert.equal(value.independentStop,false);assert.equal(value.label,'acp.stop');}
});
test('running draft or attachment follows Queue default and explicit Steer preference',()=>{
  for(const patch of [{draft:'next instruction'},{attachments:[{path:'test.txt'}]}])for(const mode of ['queue','steer']){const value=get({running:true,mode,...patch});assert.equal(value.primaryStops,false);assert.equal(value.primaryDisabled,false);assert.equal(value.label,`acp.${mode}`);assert.equal(value.independentStop,false);}
  assert.equal(get({running:true,draft:'hello'}).label,'acp.queue');
});
test('unknown submission gets an explicit retry label, and offline actions stay disabled',()=>{
  for(const pendingKind of ['prompt','queue','steer'])assert.equal(get({running:true,draft:'hello',pendingKind}).label,'acp.retrySubmission');
  assert.equal(get({running:true,disabled:true}).primaryDisabled,true);
  assert.equal(get({draft:'hello',disabled:true}).primaryDisabled,true);
});
test('unacknowledged Send retains an independent Stop without enabling resubmission',()=>{
  const value=get({running:true,draft:'message',sending:true});assert.equal(value.primaryStops,false);assert.equal(value.primaryDisabled,true);assert.equal(value.independentStop,true);assert.equal(value.label,'acp.sending');
});
test('cancellation feedback disables duplicate Stop and updates its accessible label',()=>{
  const value=get({running:true,busy:'acpCancel'});assert.equal(value.primaryStops,true);assert.equal(value.stopping,true);assert.equal(value.primaryDisabled,true);assert.equal(value.label,'acp.stopping');
  assert.equal(zh['acp.stopping'],'正在停止…');assert.equal(en['acp.stopping'],'Stopping…');
});
test('Stop and an explicit recovery Send are not gated on runtime error; attachment reads still wait',()=>{
  assert.equal(get({running:true,status:'error'}).primaryDisabled,false);
  assert.equal(get({draft:'hello',status:'error'}).primaryDisabled,false);
  assert.equal(get({draft:'hello',readingFiles:true}).primaryDisabled,true);
  assert.equal(get({draft:'hello',busy:'acpSetConfig'}).primaryDisabled,true);
});
test('icon buttons use native geometry, accessibility and cancel wiring without text or draft mutation',()=>{
  const controls=readFileSync(new URL('../src/client/composer-controls.js',import.meta.url),'utf8');
  const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../src/client/native-composer-view.css',import.meta.url),'utf8');
  parse(controls,{ecmaVersion:'latest',sourceType:'module'});
  const native=readFileSync(new URL('../src/client/native-icons.js',import.meta.url),'utf8');

  assert.match(controls,/h\(NativeIcon,\{name:'composer-stop',size:16\}\)/);
  assert.match(controls,/h\(NativeIcon,\{name:'composer-send',size:16\}\)/);
  assert.match(native,/"stop":\s*\{\s*"key": "stop-fill"/);
  assert.match(native,/M12\.5 2\.5H3\.5C2\.94772 2\.5 2\.5 2\.94772 2\.5 3\.5/);
  assert.match(native,/M7\.97571 14\.5732L8\.02421 2\.34139/);
  assert.match(controls,/name:'composer-sending',size:16,className:'rssh-native-composer-sendingSpinner'/);
  assert.match(controls,/'aria-label':t\(controls.label\)/);assert.match(controls,/'aria-busy':/);assert.match(controls,/onMouseDown:keepFocus/);
  assert.match(controls,/onClick:controls.primaryStops\?props.onStop:props.onSend/);
  assert.doesNotMatch(controls,/setDraft|setAttachments|dangerouslySetInnerHTML|@deepseek-ai/);
  assert.match(chat,/onStop:\(\)=>action\('acpCancel'\),onSend:\(\)=>send\(\)/);
  assert.doesNotMatch(chat,/state.running \? h\(ui.Button[^\n]+acpCancel/);
  // The send circle has the add control's diameter and shares its centre line (DSH 0.3.0-rc.1, InputBar.module.css .primary): no seat of its own.
  assert.match(css,/\.rssh-native-composer-primary\s*\{[^}]*width: 32px;[^}]*height: 32px;/);
  assert.doesNotMatch(css,/\.rssh-native-composer-primary\s*\{[^}]*transform/);
  assert.match(css,/background: var\(--dsw-alias-button-info-fill\)/);
  assert.match(css,/animation: rssh-native-input-sending 800ms linear infinite/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation-duration: 2400ms/);
});
test('while only a turn the Agent began runs the composer keeps Stop and offers a draft as a prompt, never as queued or steered',()=>{
  for(const mode of ['queue','steer']){
    const empty=get({running:true,personRunning:false,mode}),draft=get({running:true,personRunning:false,mode,draft:'next'});
    assert.equal(empty.primaryStops,true,mode);assert.equal(empty.label,'acp.stop');assert.equal(empty.primaryDisabled,false,'the Session runs, so it can be stopped');
    assert.equal(draft.primaryStops,false);assert.equal(draft.label,'acp.send',mode+': nothing can be queued behind that turn or steered into it');
  }
  assert.equal(get({running:true,draft:'next'}).label,'acp.queue','a turn of the person’s, as before when personRunning is not given');
});
