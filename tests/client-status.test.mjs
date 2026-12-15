import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import {parse} from 'acorn';

const status=readFileSync(new URL('../src/client/status.js',import.meta.url),'utf8');
const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
const index=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');

test('failure and loading states render a structured status card, not a bare dot and text',()=>{
  parse(status,{ecmaVersion:'latest',sourceType:'module'});
  assert.match(status,/export function ConversationStatus/);
  assert.match(status,/export function PrepareRuntimeDialog/);
  assert.match(status,/role:error\?'alert':'status'/);
  assert.match(status,/h\(NativeIcon,\{name:'warning',size:32,className:'rssh-status-icon'\}\)/);
  const icon=readFileSync(new URL('../src/client/native-icons.js',import.meta.url),'utf8');
  assert.match(icon,/"warning":\s*\{\s*"key": "warning-triangle-outline"/);
  assert.match(icon,/'aria-hidden': true, focusable: false/); // NativeIcon owns decorative SVG defaults
  assert.match(status,/h\(ui\.StateDot,\{state:'ongoing',size:28\}\)/);
  assert.match(status,/statusTitle\(code,t\)/);
  // A history the application could not load is final: the retry the page was given is not drawn for it.
  assert.match(status,/onRetry&&!unreadable\?h\(ui.Button,\{variant:needsPrepare\|\|rebuild\?'ghost':'primary'/);
  assert.match(status,/needsPrepare&&onPrepare/);
});
test('prepare dialog lists versions, directory and safety instead of dumping raw JSON',()=>{
  assert.doesNotMatch(status,/JSON\.stringify/);
  assert.match(status,/packages\.map\(pkg=>/);
  assert.match(status,/lastIndexOf\('@'\)/);
  assert.match(status,/t\('status.runtimeDir'\)/);assert.match(status,/t\('status.nodeRequirement'\)/);
  assert.match(status,/t\('status.safety'\)/);
});
test('chat pane routes both start failure and routing failure through the shared status UI',()=>{
  assert.match(chat,/h\(ConversationStatus, \{\n\s*kind: state.loading \? 'loading' : 'error'/);
  assert.match(chat,/code: state.failure\?\.code/);
  assert.match(chat,/needsPrepare: state.failure\?\.needsPrepare/);
  assert.match(chat,/nodeMissing: state.failure\?\.code === 'remote_node_missing'/);
  assert.match(chat,/h\(PrepareRuntimeDialog,/);
  assert.doesNotMatch(chat,/rssh-conversation-loading|acp.startFailed|acp.autoStarting|acp.prepareRuntime|acp.confirmPrepare/);
  assert.match(index,/h\(ConversationStatus, \{ kind: routing.phase === 'loading' \? 'loading' : 'error'/);
  assert.match(index,/onRetry: props.refreshBackend/);
});
test('restored approvals stay visible but cannot execute before resume attaches',()=>{
  assert.match(chat,/if \(!client \|\| state\.resuming \|\| !state\.connected \|\| pendingAnswers\.has\(request\.requestId\)\) return;/);
  // The permission card, the generic form and the native question card each hold their own answering controls while their answer is on its way.
  assert.equal(chat.split('busy: inputUnavailable || pendingAnswers.has(request.requestId)').length-1,3);
});
test('status styles are calm, centered and theme-token only',async()=>{
  assert.match(css,/\.rssh-status\s*\{[^}]*align-items: center;[^}]*justify-content: center;/);
  assert.match(css,/\.rssh-status-code[^}]*font-family: var\(--ds-font-family-code/);
  assert.match(css,/\.rssh-status-actions/);assert.match(css,/\.rssh-prepare-list/);
  assert.match(css,/prefers-reduced-motion: reduce/);
  assert.equal((await transform(css,{loader:'css'})).warnings.length,0);
  // The Sidebar's own fill is the one token added for the session list: the disc under the status at the corner of an Agent's mark is the fill the row rests on (src/client/styles.css, .rssh-session-agent-dot).
  // The ring a control shows the keyboard is the app's own: its width and colour are the theme's (dsh-client-ui-theme/src/styles/focus.css).
  const vars=[...css.matchAll(/var\((--[\w-]+)/g)].map(match=>match[1]);
  assert.ok(vars.every(name=>['--dsw-alias-','--dsw-radius-','--dsw-focus-ring-','--dsw-specific-input-major','--dsw-specific-selector','--dsw-elevation-soft','--dsw-elevation-panel','--dsw-specific-bubble','--dsw-specific-menu','--dsw-specific-sidebar-fill','--dsw-menu-backdrop-filter','--dsw-elevation-prominent','--dsw-font-','--ds-font-','--dsh-'].some(prefix=>name.startsWith(prefix))));
});

test('when the original remote owner is gone, the failure offers a separate rebuild that asks for confirmation',()=>{
  // Retrying only asks for the same owner again, which the Host refuses again.
  assert.match(status,/const rebuild=error&&code==='remote_broker_lost'&&!!onRecreate;/);
  assert.match(status,/if\(!armed\)\{setArmed\(true\);return;\}onRecreate\(\);\}/);
  assert.match(status,/t\(armed\?'status.recreateConfirm':'status.recreate'\)/);
  // The reason is said before the action, and Retry stays for a failure that may pass.
  assert.match(status,/rebuild\?h\('p',\{className:'rssh-status-note'\},t\('status.recreateHint'\)\):null/);
  assert.match(status,/variant:needsPrepare\|\|rebuild\?'ghost':'primary'/);
  assert.match(status,/'status.recreateConfirm':'确认放弃旧的远端状态并重建'/);
  assert.match(status,/'status.recreateConfirm':'Confirm: discard the lost remote state and rebuild'/);
  assert.match(chat,/onRecreate: \(\) => client\?\.connect\('recreate'\)/);
});
