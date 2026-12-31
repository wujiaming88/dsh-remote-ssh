import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// ChatPane needs the full React tree, so its wiring is pinned by source
// contract (the repo's existing pattern for chat.js). The rendering behaviour
// itself is covered by tests/client-connection-status.test.mjs.
const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
const body=chat.slice(chat.indexOf('function ConnectedChatPane'));
const index=readFileSync(new URL('../src/client/index.js',import.meta.url),'utf8');

test('ChatPane renders exactly one connection notice and no legacy retry controls',()=>{
  assert.equal(body.split('h(ConnectionStatusBar,').length-1,1,'one status bar');
  assert.doesNotMatch(body,/flow\.remoteOffline/,'legacy offline banner removed');
  assert.doesNotMatch(body,/rssh-output-retry/,'duplicate retry button removed');
  assert.doesNotMatch(body,/state\.binding\.lastTransportError\?h\('p'/,'raw SSH error is never rendered as a loose paragraph');
  assert.doesNotMatch(body,/state\.transportError\?h\('p'/,'the browser-stream error is folded into the bar, not a loose alert');
  // `error` is action/composer feedback, unrelated to the connection state. It
  // must NOT be gated on the bar, or mode/attachment failures vanish offline.
  assert.doesNotMatch(body,/error&&(!|\?)connection\?\.manual/,'action errors are never suppressed by the connection bar');
  // …and it is said by the composer, where it happened — not as a loose red
  // paragraph over the transcript, far from the file that was dropped.
  assert.doesNotMatch(body,/ra-acp-error|rssh-output-alert/,'no alert paragraph over the transcript');
  // (A listing of the conversations that failed is said after an intake notice, in the page's words by the Host's reason: coverage-client-views-t.test.mjs.)
  // While a permission request takes the composer's place (the composer kept mounted and hidden), the error is said once, in that place.
  assert.match(body,/h\(NativeComposerView, \{[\s\S]*?\n\s+\/\/[^\n]*\n\s+error: state\.permissions\.length \|\| nativeQuestions\.length \? '' : error,\n\s+notice: pendingKind&&!sending\?t\('acp\.pendingSubmissionNotice'\):intakeNotice\|\|listingSentence,\n\s+\/\/[^\n]*\n\s+noticeHint: pendingKind&&!sending\?t\('acp\.pendingSubmissionHint'\):undefined,/,
    'the composer is given the error, and the pending-submission notice ahead of an intake notice, which is ahead of a failed listing');
  assert.match(body,/state\.permissions\.length \? h\('div', \{ className: 'rssh-approval-seat' \},\n\s+\/\/[^\n]*\n\s+error \? h\('div', \{ className: 'rssh-native-composer-notice rssh-native-composer-noticeError', role: 'alert' \}, error\) : null,/,'the error is said in the composer\u2019s place while a permission request holds it');
  assert.match(body,/h\('div',\{className:'rssh-native-composer-stack',hidden:!!\(state\.permissions\.length\|\|nativeQuestions\.length\)\}/,'the composer stays mounted under the card or the question card, hidden');
  assert.match(body,/nativeQuestions\.length \? h\('div', \{ className: 'rssh-question-seat' \}/,'a question the schema reads as the app\u2019s own flow takes the composer\u2019s place too');
  const view=readFileSync(new URL('../src/client/native-composer-view.js',import.meta.url),'utf8');
  assert.match(view,/error \? h\('div', \{className: 'rssh-native-composer-notice rssh-native-composer-noticeError', role: 'alert'\}, error\) : null,\n\s+\/\/[^\n]*\n\s+notice \? h\('div', \{className: 'rssh-native-composer-notice', role: 'status', title: noticeHint \|\| undefined\}, notice\) : null,\n\s+h\('div', \{\.\.\.cardProps/,
    'an error stands above the notice, both directly above the card');
  assert.match(readFileSync(new URL('../src/client/native-composer-view.css',import.meta.url),'utf8'),/\.rssh-native-composer-noticeError \{[^}]*border-left: 3px solid var\(--dsw-alias-state-error-primary\);[^}]*color: var\(--dsw-alias-state-error-primary\);/);
  // A conversation is shown as soon as it has been read — the journal is local —
  // and not once its owner has answered: the transcript is gated on nothing
  // about the connection. The connection has its own bar.
  assert.match(body,/state\.loading \|\| !state\.binding \|\| state\.failure \? h\(ConversationStatus,/);
  assert.doesNotMatch(body,/state\.loading \|\| !state\.binding \|\| state\.failure \|\| !state\.connected/,'the transcript is never held back for the owner');
  // Nothing goes the other way: until the subscription is live the composer and
  // the cards are unavailable, so a conversation that can be read before its
  // owner has answered cannot be written to before it either.
  assert.match(body,/const inputUnavailable=remoteStatus\.offline\|\|remoteStatus\.closed\|\|!state\.connected;/);
  // The bar dispatches on the action mode: 'retry' re-acquires the existing owner,
  // 'recreate' is the explicit recovery for a persistence failure.
  assert.match(body,/h\(ConnectionStatusBar,\{presentation:connection,onRetry:mode=>client\.connect\(mode\),busy:state\.connecting,/);
  // Recreate is only ever sent for a binding that carries a persistenceError, or
  // after the Host answered remote_broker_lost (the owner is gone and a retry
  // would be refused again), and
  // it carries the explicit confirmation the Host requires.
  const sessionSource=readFileSync(new URL('../src/client/session.js',import.meta.url),'utf8');
  assert.match(sessionSource,/recreate=mode==='recreate'&&!!\(this\.state\.binding\?\.remoteExecution\?\.persistenceError\|\|this\.state\.failure\?\.code==='remote_broker_lost'\)/);
  assert.match(sessionSource,/this\.request\('acpRecreate',\s*\{\s*id,\s*dshSessionId:\s*this\.backend\.sessionId,\s*confirm:\s*true,\s*\.\.\.\(resumeSession \? \{resumeSession: true\} : \{\}\)\s*\}\)/);
  assert.match(body,/onReturnFocus:\(\)=>editorRef\.current\?\.focus\(\{preventScroll:true\}\)/,'focus returns to the editor when the bar unmounts');
});

test('the status bar sits in the composer area, not inside the transcript',()=>{
  const bar=body.indexOf('h(ConnectionStatusBar,');
  const stack=body.indexOf("className:'rssh-native-composer-stack'");
  const transcript=body.indexOf("className:'rssh-transcript-frame'");
  assert.ok(transcript<bar&&bar<stack,'bar is after the transcript and before the composer stack');
  // Closed sessions keep the bar (read-only notice) and drop the composer.
  assert.match(body,/remoteStatus\.closed\?null:h\('div',\{className:'rssh-native-composer-stack'/);
});

test('offline keeps transcript history and the true running state',()=>{
  assert.match(body,/h\(Transcript,\{guardItems:true,items:answeredItems,running:state\.running,turns,/);
  assert.doesNotMatch(body,/running:state\.running&&!remoteStatus\.offline/,'history is no longer hidden or frozen while offline');
});

test('the composer keeps its own placeholder while offline, connecting or waiting, and stays disabled',()=>{
  const status=readFileSync(new URL('../src/client/connection-status.js',import.meta.url),'utf8');
  const zh=status.slice(status.indexOf('zh:{'),status.indexOf('en:{')),en=status.slice(status.indexOf('en:{'));
  // Since 3.0.0-rc.151 (inventory 3.7) the placeholder does not take the connection's words: it is the composer's own
  // sentence while offline, connecting or waiting for the first frame, as the app keeps its placeholder and only pauses.
  // Until 2026-12-08 it read "when the connection is restored", then "once connected" while nothing could be sent.
  assert.match(body,/placeholder: t\('acp\.composerPlaceholder'\)/);
  for (const key of ['flow.composerOffline', 'flow.composerConnecting']) { assert.equal(zh.includes("'" + key + "'"), false, key + ' is gone from the Chinese table'); assert.equal(en.includes("'" + key + "'"), false, key + ' is gone from the English table'); }
  assert.match(body,/mode:primaryMode,pendingKind,disabled:inputUnavailable/,'composer stays disabled while offline');
});

test('every surface that shows a connection notice ends a silent grace window with the same clock',()=>{
  // The notice itself decides whether a wait is silent (stream-view-model.js). The page must be drawn again when that
  // silence lapses, or a stall would stay invisible until something else changed. One hook does it, and neither the
  // conversation pane nor the side conversation keeps a copy of the rule.
  const status=readFileSync(new URL('../src/client/connection-status.js',import.meta.url),'utf8');
  assert.match(status,/export function useConnectionGrace\(state\) \{[\s\S]*?const remaining=state\?connectionGraceRemaining\(state\):null;[\s\S]*?setTimeout\(\(\)=>setClock\(value=>value\+1\),remaining\);/);
  assert.doesNotMatch(status,/SYNC_GRACE_MS/,'the clock asks the model how long is left; it does not count the window itself');
  for(const [name,source] of [['chat.js',chat],['side-chat.js',readFileSync(new URL('../src/client/side-chat.js',import.meta.url),'utf8')]]){
    assert.match(source,/useConnectionGrace\(state\);/,name+' ends the silence with the shared clock');
    assert.doesNotMatch(source,/SYNC_GRACE_MS/,name+' has no window of its own');
  }
});

test('the bar, its styles and messages are registered once',()=>{
  assert.match(index,/import \{messages as connectionMessages\} from '\.\/connection-status\.js'/);
  assert.match(index,/import connectionCss from '\.\/connection-status\.css'/);
  assert.match(index,/\.\.\.connectionMessages\.zh/);assert.match(index,/\.\.\.connectionMessages\.en/);
  assert.match(index,/style\.textContent =[\s\S]*connectionCss; document\.head\.appendChild\(style\)/);
});

test('both locales define every connection key the bar can render',()=>{
  const source=readFileSync(new URL('../src/client/connection-status.js',import.meta.url),'utf8');
  const zh=source.slice(source.indexOf('zh:{'),source.indexOf('en:{')),en=source.slice(source.indexOf('en:{'));
  const keys=['flow.reconnectingTitle','flow.connectingTitle','flow.resumingTitle','flow.syncingTitle','flow.sleepingTitle','flow.wakingTitle','flow.failedTitle','flow.failedDetail','flow.agentFailedTitle','flow.agentFailedDetail','flow.connectionLostTitle','flow.connectionLostDetail','flow.adapterFailedTitle','flow.adapterFailedDetail','flow.viewDetails'];
  for(const key of keys){assert.match(zh,new RegExp("'"+key.replace(/\./g,'\\.')+"':"),key+' zh');assert.match(en,new RegExp("'"+key.replace(/\./g,'\\.')+"':"),key+' en');}
  assert.doesNotMatch(source,/hideDetails/,'collapsed details use the native disclosure, no toggle label');
  assert.doesNotMatch(source,/cancel/i.test('')?/never/:/onCancel|onAbort|stop\(/,'no cancel action by design');
});

test('the status bar uses only registered native icons and keeps fixed live-region roles',()=>{
  const icons=readFileSync(new URL('../src/client/native-icons.js',import.meta.url),'utf8');
  for(const name of ['warning','shield','refresh','pause'])assert.match(icons,new RegExp('"'+name+'"\\s*:'),name+' is registered');
  const bar=readFileSync(new URL('../src/client/connection-status.js',import.meta.url),'utf8');
  // A sleeping owner (the Host's `remoteExecution.sleeping`) is at rest: the pause mark, and it does not turn.
  assert.match(bar,/const icon=manual\?'warning':closed\?'shield':sleeping\?'pause':'refresh'/);
  // The in-progress glyph must visibly animate, otherwise the notice is a
  // frozen wall of text (the exact complaint that produced this PR). The spin
  // class is gated on "not manual, not closed and not sleeping" so settled states stay still (a wake in progress does turn),
  // and lands on the <svg> root because NativeIcon forwards its props.
  assert.match(bar,/const spinning=!manual&&!closed&&!sleeping;/,'only in-progress states spin');
  assert.match(bar,/className:spinning\?'rssh-connection-icon-spin':undefined/,'the class is conditional, never on warning/shield');
  const css=readFileSync(new URL('../src/client/connection-status.css',import.meta.url),'utf8');
  assert.match(css,/\.rssh-connection-icon-spin\s*\{[^}]*animation:\s*rssh-connection-spin/,'the spin class is actually animated');
  assert.match(css,/@keyframes rssh-connection-spin\s*\{\s*to\s*\{\s*transform:\s*rotate\(360deg\)/,'a full continuous rotation');
  assert.match(css,/\.rssh-connection-icon-spin\s*\{[^}]*transform-origin:\s*center/,'rotates about its own centre');
  // Accessibility: reduced-motion users must not get an infinite animation.
  const reduced=css.slice(css.indexOf('prefers-reduced-motion'));
  assert.match(reduced,/\.rssh-connection-icon-spin\s*\{\s*animation:\s*none/,'reduced motion disables the spin');
  // Only the spinning glyph animates; the bar itself never pulses or slides.
  // (`animation: none` above is the reduced-motion opt-out, not an animation.)
  const active=(css.match(/animation:(?!\s*none)[^;}]+/g)||[]);
  assert.deepEqual(active,['animation: rssh-connection-spin 1.1s linear infinite'],'exactly one real animation in the bar');
  // Roles are bound to two persistent regions, never mutated on a reused element.
  assert.match(bar,/role:'alert','aria-live':'assertive'/);assert.match(bar,/role:'status','aria-live':'polite'/);
  assert.equal(bar.split("role:'alert'").length-1,1);assert.equal(bar.split("role:'status'").length-1,1);
  assert.doesNotMatch(bar,/key:manual/,'no remount across manual/automatic: focus must survive');
  // Focus is handed off in the Retry click handler; no effect can do it on
  // recovery because the div is removed before any cleanup of this component.
  assert.doesNotMatch(bar,/tabIndex|barRef|useLayoutEffect/,'no effect-driven focus relocation');
});
