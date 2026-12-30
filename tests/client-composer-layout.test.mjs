import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
import {composerConfiguration} from '../src/client/native-composer-model.js';
import {normalizeSessionConfig} from '../lib/acp-config.js';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';
const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
const chat=read('chat.js'),seats=read('acp-model-select.js'),css=read('native-composer-view.css'),view=read('native-composer-view.js'),controls=read('composer-controls.js'),styles=read('styles.css');
const rule=name=>[...css.matchAll(new RegExp('\\.rssh-native-composer-'+name+' \\{([^}]+)\\}','g'))].map(match=>match[1]).join('\n');

test('InputBar and DraftEditor trees are copied as explicit props-only presentation seats',()=>{
  parse(view,{ecmaVersion:'latest',sourceType:'module'});parse(chat,{ecmaVersion:'latest',sourceType:'module'});
  for(const name of ['root','card','overlayAnchor','accessory','scroll','grow','input','placeholder','row','tools','modes','trailing','standardControls','activity','dock'])assert.ok(view.includes(`rssh-native-composer-${name}`),name);
  for(const marker of ['data-composer-card','data-composer-overlay','data-input-scroll','data-composer-placeholder','data-composer-dock'])assert.ok(view.includes(marker));
  assert.match(chat,/h\(NativeComposerView/);assert.match(chat,/editor: \{value: draft, readOnly: sending/);
  assert.match(chat,/overlay: commandMenuOpen/);assert.match(chat,/modes: permission, controls: advanced \? \[\.\.\.configs, advanced\] : configs/);
  assert.match(chat,/primary: h\(ComposerControls/);assert.match(chat,/dock: h\(React.Fragment/);
  assert.doesNotMatch(view,/useSession|useInput|useProjection|@deepseek-ai|querySelector|createRoot/);
  assert.doesNotMatch(chat,/className: 'ra-acp-composer'|className: 'ra-acp-compose-bar'/);
});
test('complete native geometry keeps card, sole draft scrollport and standard control wrappers',async()=>{
  assert.match(css,/InputBar\.module\.css/);
  assert.match(rule('card'),/border-radius: var\(--dsw-radius-panel\)/);assert.match(rule('card'),/gap: 12px/);
  assert.match(rule('card'),/padding-top: 8px/);assert.match(rule('card'),/box-shadow: var\(--dsw-elevation-soft\)/);
  assert.match(rule('scroll'),/max-height: var\(--dsh-composer-text-max-height, calc\(14/);assert.match(rule('scroll'),/margin-right: 4px/);
  assert.match(rule('input'),/min-height: 36px/);assert.match(rule('input'),/padding: 4px 8px 0 14px/);
  assert.match(css,/field-sizing: content; overflow: hidden/);
  assert.match(rule('row'),/flex-wrap: wrap/);assert.match(rule('row'),/container-type: inline-size/);
  assert.match(rule('trailing'),/flex: none/);assert.match(rule('standardControls'),/gap: 12px/);
  assert.match(css,/@container \(max-width: 560px\)/);
  assert.equal((await transform(css,{loader:'css'})).warnings.length,0);
});
test('scoping preserves SVG URLs, inherited Host width axes and narrow multi-selector control seats',()=>{
  assert.ok(css.includes("xmlns='http://www.w3.org/2000/svg'"));
  assert.doesNotMatch(css,/rssh-native-composer-w3|rssh-native-composer-org/);
  assert.doesNotMatch(css,/--dsh-composer-(side-clearance|card-max-width|text-max-height)\s*:/);
  assert.match(css,/var\(--dsh-composer-side-clearance, 16px\)/);
  assert.match(rule('trailing'),/max-width: 100%/);
  assert.match(rule('standardControls'),/flex: 1 1 auto; flex-wrap: wrap/);
  assert.match(css,/\.rssh-native-composer-row \.rssh-native-menu-anchor \{ min-width: 0; max-width: 100%/);
  assert.match(css,/max-width: min\(150px, 100%\)/);
});
test('pure selector adapter preserves advertised config IDs, values and mode without defaults',()=>{
  const config={models:{configId:'model',currentValue:'m',options:[{value:'m',name:'Actual model'}]},reasoning:{configId:'thought-level',currentValue:'high',options:[{value:'high',name:'High'}]},modes:{currentModeId:'plan',availableModes:[{id:'plan',name:'Plan'},{id:'bypass',name:'Full access'}]}};
  const {selectors,permission,modelSelection}=composerConfiguration(config,key=>key);
  assert.equal(selectors.length,0);assert.equal(modelSelection.value,'m');assert.equal(modelSelection.options[0].label,'Actual model');
  assert.equal(modelSelection.reasoning.configId,'thought-level');assert.equal(permission.value,'plan');
  assert.deepEqual(permission.options.map(value=>value.id),['plan','bypass']);
  assert.deepEqual(composerConfiguration({},key=>key),{selectors:[],permission:null,modelSelection:null});
  const locked=composerConfiguration(config,key=>key,true);
  assert.equal(locked.permission.disabled,true);assert.equal(locked.modelSelection.disabled,true);assert.equal(locked.modelSelection.reasoning.disabled,true);
  const reasoningOnly=composerConfiguration({reasoning:config.reasoning},key=>key);
  assert.equal(reasoningOnly.modelSelection,null);assert.equal(reasoningOnly.selectors[0].configId,'thought-level');
  // Both seats are built in one place for every composer of the plugin: the conversation's own and a side chat's.
  assert.match(chat,/composerSeats\(configuration, action\)/);
  assert.match(seats,/onChange:\(configId,value\)=>action\('acpSetConfig',\{configId,value\}\)/);
  assert.match(seats,/onChange:value=>action\('acpSetConfig',\{configId,value:boolean\?value==='true':value\}\)/);
  const extras=composerConfiguration({configOptions:[
    {id:'ultracode',name:'Ultracode',category:'model_config',type:'boolean',currentValue:true,description:'Dynamic workflows on every task, at any effort level'},
    {id:'collaboration_mode',name:'Collaboration mode',category:'collaboration_mode',type:'select',currentValue:'plan',description:'How Codex collaborates for subsequent turns',options:[{value:'plan',name:'Plan',description:'Plan before making changes'},{name:'More',options:[{value:'default',name:'Default'}]}]},
    {id:'unknown_type',name:'Unknown',type:'text',currentValue:'x'},
    {id:'mode',name:'Mode',category:'mode',type:'select',currentValue:'plan',options:[{value:'plan',name:'Plan'}]}
  ]},key=>key);
  assert.deepEqual(extras.selectors.map(value=>({key:value.key,configId:value.configId,label:value.label,value:value.value,boolean:value.boolean||false,advanced:value.advanced,note:value.note,options:value.options})),[
    {key:'config:ultracode',configId:'ultracode',label:'Ultracode',value:'true',boolean:true,advanced:true,note:'Dynamic workflows on every task, at any effort level',options:[{id:'true',label:'acp.on'},{id:'false',label:'acp.off'}]},
    {key:'config:collaboration_mode',configId:'collaboration_mode',label:'Collaboration mode',value:'plan',boolean:false,advanced:true,note:'How Codex collaborates for subsequent turns',options:[{id:'plan',label:'Plan',description:'Plan before making changes'},{id:'default',label:'Default'}]}
  ]);
  assert.match(seats,/onChange:modeId=>action\('acpSetMode',\{modeId\}\)/);
});
test('Codex effort and Claude thought_level normalize into the same combined model seat',()=>{
  const cases=[
    {model:'kimi-k3.1-pro (Volcano Engine)',effortId:'effort',effort:'xhigh'},
    {model:'Claude Sonnet',effortId:'thought_level',effort:'high'},
  ];
  for(const value of cases){
    const config=normalizeSessionConfig({sessionId:'s',configOptions:[
      {id:'model',category:'model',currentValue:value.model,options:[{value:value.model,name:value.model}]},
      {id:value.effortId,category:'thought_level',currentValue:value.effort,options:[{value:value.effort,name:value.effort}]},
    ]});
    const view=composerConfiguration(config,key=>key);
    assert.equal(view.selectors.length,0);assert.equal(view.modelSelection.value,value.model);
    assert.equal(view.modelSelection.reasoning.configId,value.effortId);assert.equal(view.modelSelection.reasoning.value,value.effort);
  }
});

test('combined model seat follows native width, effort priority and two-pane menu geometry',()=>{
  assert.match(seats,/controls\.unshift\(h\(AcpModelSelect/);
  assert.match(css,/\.rssh-native-composer-row \.rssh-model-select \{ gap: 4px; max-width: min\(360px, 100%\)/);
  assert.match(css,/\.rssh-model-select-effort \{[^}]*flex-shrink: 1000/s);
  assert.match(css,/\.rssh-model-select-menu \{ min-width: min\(240px, calc\(100vw - 24px\)\); max-width: min\(420px, calc\(100vw - 24px\)\)/);
  assert.match(css,/\.rssh-model-select-cellValue \{[^}]*text-overflow: ellipsis/s);
  assert.match(css,/data-model-compact.*rssh-model-select-model/s);
});

test('native plain buttons avoid generic Button padding and retain local file intake and focus',()=>{
  assert.match(controls,/h\('button',\{type:'button',className:'rssh-native-composer-add'/);
  assert.match(controls,/name:'composer-add',weight:'medium',size:14/);
  // Both controls are 32px and sit on one centre line (DSH 0.3.0-rc.1, InputBar.module.css .add and .primary).
  assert.match(rule('add'),/width: 32px/);assert.match(rule('add'),/height: 32px/);
  assert.match(rule('primary'),/width: 32px/);assert.match(rule('primary'),/height: 32px/);
  assert.doesNotMatch(rule('primary'),/transform/);
  // The control row takes the source's padding; the 2px the sheet once moved to its top pad belonged to the 28px/34px pair.
  assert.match(rule('row'),/padding: 4px 8px 8px/);
  assert.match(chat,/onClick:\(\)=>attachmentInput.current\?\.click\(\)/);
  assert.match(chat,/type:'file',hidden:true,multiple:true,disabled:sending\|\|readingFiles/);
  assert.match(chat,/event.target.value='';receiveFiles\(files\)/);
  assert.match(chat,/composer\.receiveFiles\(files,state\.capabilities/);assert.match(chat,/webkitGetAsEntry\?\.\(\)\?\.isDirectory/);
  assert.match(view,/event.currentTarget.contains\(target\)/);assert.match(view,/inputRef.current\?\.focus\(\{preventScroll: true\}\)/);
});
test('controlled draft, IME, picker and retained client ownership remain in the adapter',()=>{
  assert.match(chat,/event.isComposing \|\| event.nativeEvent.isComposing/);
  assert.match(chat,/const gesture=composerEnterGesture\(event\)/);
  assert.match(chat,/\['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'\]/);
  assert.match(chat,/pickerScrollTop\(/);assert.match(chat,/client.sendDraft\(pendingKind\?'retry':mode\)/);
  assert.match(chat,/React.useSyncExternalStore\(composer.subscribe,composer.getSnapshot,composer.getSnapshot\)/);
  assert.match(chat,/onPaste: event => \{ if \(event.clipboardData.files.length\)/);
  assert.doesNotMatch(view,/sendDraft|receiveFiles|setDraft|uploads\[/);
});
test('dock reserves a native row; no invented hero floor for a merely empty transcript',()=>{
  assert.match(rule('dock'),/justify-content: center/);assert.match(rule('dock'),/gap: 12px/);
  assert.match(css,/\.rssh-native-composer-root:not\(\.rssh-native-composer-hero\) > \.rssh-native-composer-dock/);
  assert.match(css,/min-height: calc\(22px/);
  // The two counting pills are given the whole-Session state (`dock`), the
  // context meter the live one: what it reads is a reading of now.
  assert.match(chat,/h\(SessionStatsPill,\{state:dock,metrics\}\),h\(UsagePill,\{state:dock\}\),h\(UsageMeter,\{state\}\)/);
  assert.doesNotMatch(chat,/data-empty/);
});
test('placeholder advertises only remote-supported commands and references',()=>{
  for(const locale of [zh,en]){assert.ok(locale['acp.addAttachment']);assert.match(locale['acp.composerPlaceholder'],/\//);assert.match(locale['acp.composerPlaceholder'],/@/);}
  // A conversation can be referenced since conversation references exist, so the hint names it; a remote conversation cannot create a task, so it never names one.
  assert.match(zh['acp.composerPlaceholder'],/对话/);assert.doesNotMatch(zh['acp.composerPlaceholder'],/创建任务/);
  assert.match(en['acp.composerPlaceholder'],/sessions/);assert.doesNotMatch(en['acp.composerPlaceholder'],/task/i);
  assert.match(css,/\.rssh-permission-select \.rssh-selector-label \{ max-width: 96px/);
});

test('composer quotes render the full quoted text across lines instead of a truncated chip',()=>{
  // Render the full text, never the 120-character summary, so the user can read what is being quoted.
  assert.match(chat,/className:'rssh-native-composer-quoteText'\},quote\.text\)/);
  assert.doesNotMatch(chat,/rssh-native-composer-quoteText[^}]*quote\.summary/);
  // Each quote is a block that wraps, so a long paragraph is readable rather than clipped to one line.
  assert.match(chat,/h\('div',\{key:quote\.id,className:'rssh-native-composer-quote'\}/);
  // Adapter quote rules are written compactly (no space before `{`), so extract each rule by its exact selector.
  const quoteRule=name=>{const match=css.match(new RegExp('\\.'+name+'\\{([^}]*)\\}'));assert.ok(match,name+' rule');return match[1];};
  assert.match(quoteRule('rssh-native-composer-quotes'),/flex-direction:\s*column/);
  assert.match(quoteRule('rssh-native-composer-quoteText'),/white-space:\s*pre-wrap/);
  assert.match(quoteRule('rssh-native-composer-quoteText'),/overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(quoteRule('rssh-native-composer-quoteText'),/white-space:\s*nowrap|text-overflow:\s*ellipsis/);
  // Very long quotes stay bounded so they cannot push the editor out of the composer.
  assert.match(quoteRule('rssh-native-composer-quoteText'),/max-height:\s*calc\(6 \* 1\.5em\)/);
  assert.match(quoteRule('rssh-native-composer-quoteText'),/overflow-y:\s*auto/);
});
test('follow-up suggestions are soft capsules without a leading icon',()=>{
  assert.match(chat,/variant:'ghost',size:'sm',className:'rssh-suggestion'/);
  assert.match(chat,/className:'rssh-suggestions-label'/);
  // The capsule itself is the affordance: no plus icon and no outline at rest.
  assert.doesNotMatch(chat,/icon:h\(NativeIcon, \{name:'plus', size:12\}\), title:value\.text/);
  assert.match(styles,/\.ra-acp-suggestions \.rssh-suggestion \{[^}]*border-radius: 999px;[^}]*background: var\(--dsw-alias-interactive-bg-hover\);[^}]*box-shadow: none;/);
  assert.match(styles,/\.ra-acp-suggestions \.rssh-suggestion:hover:not\(:disabled\) \{[^}]*background: var\(--dsw-alias-interactive-bg-active\);[^}]*color: var\(--dsw-alias-label-primary\);/);
  assert.match(styles,/\.ra-acp-suggestions \.rssh-suggestion:focus-visible \{[^}]*outline-offset: -2px;[^}]*background: var\(--dsw-alias-interactive-bg-active\)/);
  assert.doesNotMatch(styles,/\.ra-acp-suggestions \.rssh-suggestion \{[^}]*box-shadow: inset/);
  assert.doesNotMatch(styles,/\.ra-acp-suggestions \.rssh-suggestion svg/);
});
test('multiple follow-ups stay within two rows and long text ellipsizes inside the capsule',()=>{
  assert.match(styles,/\.ra-acp-suggestions \{[^}]*margin: 8px auto 12px;/);
  // More than two rows stay reachable by scrolling inside the tray instead of growing over the conversation.
  assert.match(styles,/\.rssh-suggestions-list \{[^}]*max-height: calc\(2 \* 28px \+ 6px\);[^}]*overflow-x: hidden;[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;/);
  assert.match(styles,/\.rssh-suggestion-text \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  assert.match(chat,/title:value\.text \+ '\\n' \+ t\('acp\.suggestionFill'\)/);
  assert.match(chat,/'aria-label':value\.text \+ ' · ' \+ t\('acp\.suggestionFill'\)/);
  // The overflow is explicit, and the revealed tray is still bounded before it scrolls.
  assert.match(chat,/suggestionsOverflow \|\| suggestionsExpanded \? h\('button', \{type:'button', className:'rssh-suggestions-toggle', 'aria-expanded':suggestionsExpanded/);
  assert.match(styles,/\.rssh-suggestions-lead \{[^}]*display: flex;[^}]*flex-direction: column;/);
  assert.match(styles,/\.rssh-suggestions-toggle \{[^}]*height: 28px;[^}]*background: transparent;/);
  assert.match(styles,/\.rssh-suggestions-list\[data-expanded="true"\] \{ max-height: min\(40vh, 260px\); \}/);
  assert.equal(zh['acp.suggestionsShowAll'], '展开全部'); assert.equal(zh['acp.suggestionsShowLess'], '收起');
  assert.equal(en['acp.suggestionsShowAll'], 'Show all'); assert.equal(en['acp.suggestionsShowLess'], 'Show less');
});
