import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
import {connectionRowKey} from '../src/client/settings-model.js';
const source=readFileSync(new URL('../src/client/settings.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../src/client/settings.css',import.meta.url),'utf8');
const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
const declarations=ast.body.flatMap(node=>node.type==='ExportNamedDeclaration'?[node.declaration]:[node]);
const declaration=name=>declarations.find(node=>node?.type==='FunctionDeclaration'&&node.id.name===name);
const functionSource=name=>{const node=declaration(name);assert.ok(node,name);return source.slice(node.start,node.end);};
const profile={id:'p',name:'Box',host:'box',user:'user',port:22,authMethod:'key',keyPath:'~/.ssh/key',proxyJump:''};

test('connection result identity changes with credentials/target but not a display rename',()=>{
  const before=connectionRowKey(profile);
  for(const patch of [{authMethod:'kerberos'},{keyPath:'~/.ssh/new-key'},{host:'other'},{user:'other'},{port:2222},{proxyJump:'jump'},{id:'another'}])assert.notEqual(connectionRowKey({...profile,...patch}),before);
  assert.equal(connectionRowKey({...profile,name:'Renamed'}),before);
  assert.equal(connectionRowKey({...profile,remoteRoot:'/new'}),before);
  assert.match(source,/h\(ConnectionRow,\{key:connectionRowKey\(profile\),profile/);
});
test('native density uses separator rows rather than framed cards and heavy titles',()=>{
  // The row is DSH 0.3.0-rc.1's own settings row (dsh-client-ui-settings-general/src/client/DeveloperToolsRow.module.css), re-read in 3.0.0-rc.147.
  assert.match(css,/0\.3\.0-rc\.1[\s\S]*DeveloperToolsRow\.module\.css/);assert.doesNotMatch(css,/0\.2\.2-rc\.5/);
  assert.match(css,/\.rssh-settings-row\s*\{[^}]*justify-content: space-between;[^}]*padding: 16px 0;[^}]*border-bottom: \.5px solid var\(--dsw-alias-border-l2\)/);
  const muted=css.match(/\.rssh-settings-muted\s*\{([^}]*)\}/)[1];assert.match(muted,/color: var\(--dsw-alias-label-secondary\); font-size: 12px; line-height: 18px/);
  const meta=css.match(/\.rssh-settings-meta\s*\{([^}]*)\}/)[1];assert.match(meta,/margin-top: 4px/);
  const list=css.match(/\.rssh-settings-list\s*\{([^}]+)\}/)[1];assert.doesNotMatch(list,/border|radius|overflow: hidden/);
  assert.match(css,/\.rssh-settings-row-title[^}]*font-size: 14px; line-height: 20px; font-weight: 400/);
  assert.match(css,/\.rssh-settings-muted[^}]*font-size: 12px; line-height: 18px/);
  assert.doesNotMatch(css,/font-family:monospace|font-weight:600|font-weight:700/);
});
test('layout responds to the actual settings container, not just the window size',async()=>{
  assert.match(css,/container: rssh-settings \/ inline-size/);
  assert.match(css,/@container rssh-settings \(max-width: 430px\)/);
  assert.match(css,/\.rssh-settings-row[^}]*flex-wrap: wrap/);
  assert.match(css,/\.rssh-settings-info[^}]*flex: 1 1 200px/);
  const result=await transform(css,{loader:'css'});assert.equal(result.warnings.length,0);
  assert.doesNotMatch(css,/position: fixed|--dsw-static|#[0-9a-fA-F]{3,8}/);
  const vars=[...css.matchAll(/var\((--[\w-]+)/g)].map(match=>match[1]);assert.ok(vars.every(name=>name.startsWith('--dsw-alias-')));
});
test('connection tests are explicit and their feedback stays in the owning row',()=>{
  const row=functionSource('ConnectionRow');
  assert.match(row,/const test=\(\)=>\{setResult\(''\);request.run\('testConnection',\{id:profile.id\}/);
  assert.match(row,/onClick:test/);assert.match(row,/'data-tone':'success',role:'status'/);
  assert.match(row,/'data-tone':'error',role:'alert'/);assert.match(row,/request.busy/);
  const lifetime=functionSource('useRequest');assert.match(lifetime,/live.current = false; pending.current = false; generation.current\+\+/);
  assert.match(lifetime,/if \(!live.current \|\| token !== generation.current\) return/);
  assert.doesNotMatch(functionSource('SettingsSection'),/testConnection/);
});
test('more menus capture the row, remain keyboard accessible and preserve confirmations',()=>{
  const menu=functionSource('SettingsMore');
  assert.match(menu,/h\(ui.Menu/);assert.match(menu,/'aria-label':label/);assert.match(menu,/onAction\(id\)/);
  assert.match(menu,/name/);assert.match(source,/onEdit:\(\)=>setDialog\(\{kind:'profile',target:profile\}\)/);
  assert.match(source,/onDelete:\(\)=>setDialog\(\{kind:'deleteProfile',target:profile\}\)/);
  // Deleting a connection is destructive: its row says so, as a destructive row of the app's own menu does (MenuRow.tsx, danger).
  assert.match(functionSource('ConnectionRow'),/\{id:'delete',label:t\('rssh\.settings\.delete'\),disabled:removeBlocked,danger:true\}/);
  const confirm=functionSource('DeleteDialog');assert.match(confirm,/if \(blocked \|\| worktree && !confirmed\) return/);
  assert.match(confirm,/confirm: true/);assert.match(source,/workspaces.some\(workspace => workspace.profileId === dialog.target.id\)/);
});
test('Host sleep inhibition is an explicit persisted switch in plugin settings',()=>{
  assert.match(source,/api\('getHostPreferences'/);
  assert.match(source,/api\('saveHostPreferences', \{ preventHostSleep: value \}\)/);
  // A boolean setting is the app's own row (DSH 0.3.0-rc.1 dsh-client-ui-settings-general/src/client/DeveloperToolsRow.tsx:29-37): the app's Switch at the right of the row, named by the title — not a box with a second word for "on".
  assert.match(source,/ui\.Switch,\{checked:preventHostSleep,disabled:loading\|\|sleepSaving,\s*onChange:togglePreventSleep,label:t\('rssh\.settings\.preventSleepTitle'\)\}/);
  assert.doesNotMatch(source,/ui\.Checkbox,\{checked:(preventHostSleep|kerberosAutoRefresh)/);
  assert.match(source,/setPreventHostSleep\(previous\)/);
  assert.match(source,/rssh\.settings\.preventSleepFailed/);
  for(const key of ['hostRuntime','hostDescription','preventSleepTitle','preventSleepDescription','preventSleepFailed'])assert.ok(source.includes(`rssh.settings.${key}`));
  assert.ok(!source.includes('rssh.settings.preventSleepEnable'),'the word 「开启」 beside a box is gone');
  assert.match(source,/'rssh\.settings\.preventSleepTitle': '运行时防止系统休眠'/);
  assert.match(source,/const \[preventHostSleep, setPreventHostSleep\] = React\.useState\(true\)/);
  assert.match(source,/setPreventHostSleep\(pref\.preventHostSleep !== false\)/);
});
test('Kerberos auto-refresh is a truthful sibling Host preference with independent persistence',()=>{
  assert.match(source,/api\('saveHostPreferences', \{ kerberosAutoRefresh: value \}\)/);
  assert.match(source,/ui\.Switch,\{checked:kerberosAutoRefresh,disabled:loading\|\|kerberosSaving,\s*onChange:toggleKerberos,label:t\('rssh\.settings\.kerberosTitle'\)\}/);
  assert.match(source,/const \[kerberosAutoRefresh, setKerberosAutoRefresh\] = React\.useState\(false\)/);
  assert.match(source,/setKerberosAutoRefresh\(pref\.kerberosAutoRefresh === true\)/);
  assert.match(source,/setKerberosAutoRefresh\(previous\)/);
  assert.match(source,/result\.kerberosAutoRefresh === true/);
  assert.match(source,/kerberosStatusText\(kerberos,t\)/);
  assert.match(source,/value\.credential === 'valid'/);
  for(const key of ['kerberosTitle','kerberosDescription','kerberosFailed','kerberosAuthRequired','kerberosAuthRequiredValid','kerberosValid','kerberosUnsupported'])assert.ok(source.includes(`rssh.settings.${key}`));
  assert.ok(!source.includes('rssh.settings.kerberosEnable'));
  assert.doesNotMatch(source,/saveHostPreferences[^\n]*password|type:'password'/i);
});
test('primary action and modal styling stay scoped to SSH settings',()=>{
  assert.match(source,/variant:'primary',onClick:\(\)=>setDialog\(\{kind:'profile',target:null\}\)/);
  assert.equal((source.match(/className:'rssh-settings-dialog'/g)||[]).length,3);
  const controls=readFileSync(new URL('../src/client/native-controls.css',import.meta.url),'utf8');
  assert.match(controls,/\.rssh-native-button-primary\s*\{[^}]*background: var\(--dsw-alias-button-primary-fill\);\s*color: var\(--dsw-alias-label-primary-foreground\)/);
  assert.doesNotMatch(css,/--dsw-alias-button-primary-fill/); // visual primary state belongs to the copied control, not a settings repaint
  assert.match(css,/\.rssh-settings-dialog \.rssh-native-button\.rssh-settings-destructive/);
  assert.match(source,/className:'rssh-settings-destructive'/);
  assert.doesNotMatch(source,/function BackendEditor|workspace\.backend|kind:'backend'/);
  assert.doesNotMatch(source,/require\(|@deepseek-ai\/dsh-client-ui-primitives|document\.querySelector|window\.fetch\s*=/);
});
test('remote subagents are a settings group with switches, permissions, a default workspace and numeric limits',()=>{
  for(const key of ['remoteSubagents','remoteSubagentsDescription','remoteDefaultWorkspace','remoteDefaultWorkspaceNone','remoteDefaultWorkspaceRemoved','remotePermission','remotePermissionPlan','remotePermissionAcceptEdits','remotePermissionBypass','remotePiPolicy','remoteMaxDuration','remoteMaxResult','remoteMaxConcurrent','remoteStartTimeout','remoteNumberInvalid','remoteSaveFailed','remoteBypassTitle','remoteBypassWarning','remoteBypassAck','remoteBypassConfirm']){
    assert.ok(source.includes(`rssh.settings.${key}`),key);
    assert.equal((source.match(new RegExp(`'rssh\\.settings\\.${key}':`,'g'))||[]).length,2,'Chinese and English text: '+key);
  }
  assert.match(source,/api\('saveRemoteSubagents'/);
  assert.match(source,/ui\.Switch,\s*\{ checked: remoteSubagents\[agent\]\.enabled/);
  assert.match(source,/type: 'number', min: minimum, step: 1/);
  assert.match(source,/ui\.Checkbox,\s*\{ checked: bypassAck/);
  assert.match(source,/dialog\?\.kind === 'remoteBypass'/);
  assert.match(css,/\.rssh-settings-numbers\s*\{[^}]*display: grid/);
});
