import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Focus handoff for the connection bar.
//
// First principles: once the bar's host div is removed, "was focus inside?" is
// unrecoverable — browsers fire no `blur` on a removed element, and React
// deletes the child before any effect of this still-mounted component runs.
// Two earlier attempts used effect cleanups (passive and layout) and BOTH were
// no-ops for exactly this reason. So the fact must be recorded while it is
// still true (onFocus/onBlur), and acted on at render time, which is earlier
// than any effect phase and needs no DOM-timing assumptions.
const source=readFileSync(new URL('../src/client/connection-status.js',import.meta.url),'utf8');

test('focus presence is recorded by the bar itself while it is still true',()=>{
  assert.match(source,/const holdsFocus=React\.useRef\(false\)/,'a ref, not state: recording focus must not re-render');
  const bar=source.slice(source.indexOf("className:'rssh-connection-bar'"));
  assert.match(bar.slice(0,200),/onFocus:\(\)=>\{holdsFocus\.current=true;\}/,'focus entering the bar sets the flag');
  assert.match(bar.slice(0,260),/onBlur:\(\)=>\{holdsFocus\.current=false;\}/,'focus leaving the bar clears it');
});

test('the recovery render hands focus off before returning null',()=>{
  const guard=source.match(/if\(!presentation\)\{([\s\S]*?)\n  \}/);
  assert.ok(guard,'the absent-presentation guard exists');
  const body=guard[1];
  assert.match(body,/if\(holdsFocus\.current\)\{holdsFocus\.current=false;returnFocusRef\.current\?\.\(\);\}/,'consumes the flag, then hands off exactly once');
  assert.match(body,/return null;/,'and still renders nothing');
  // The handoff must precede the early return; code after `return null` is dead.
  assert.ok(body.indexOf('holdsFocus.current')<body.indexOf('return null;'),'handoff is before the early return');
});

test('no effect-based handoff remains, because none can fire on recovery',()=>{
  assert.doesNotMatch(source,/useLayoutEffect/,'a layout-effect cleanup runs after the div is removed');
  assert.doesNotMatch(source,/barRef/,'the bar is not queried for focus after the fact');
  assert.doesNotMatch(source,/tabIndex/,'not a focus target itself');
  assert.doesNotMatch(source,/document\.activeElement/,'activeElement is already <body> by then; never consulted');
  assert.doesNotMatch(source,/addEventListener\('(focusin|focusout|blur|focus)'/,'no manual listeners; React props suffice');
});

test('the Retry click still hands off immediately and clears the flag first',()=>{
  // The handler has two paths. Arming a recreate (persistence failure, first
  // click) must NOT hand focus off: the bar stays and the reader clicks again.
  // Every other click clears the flag, returns focus, then retries — in that order.
  const handler=source.match(/onClick:\(\)=>\{\s*holdsFocus\.current=false;\s*if\(persistence&&!armed\)\{setArmed\(true\);return;\}\s*returnFocusRef\.current\?\.\(\);onRetry\(persistence\?'recreate':'retry'\);\s*\}\}/);
  assert.ok(handler,'click handler clears the flag, arms on the first recreate click, otherwise returns focus then retries');
  const body=handler[0];
  // Order matters: the flag is cleared first so the recovery render cannot hand
  // off a second time after a click. Focus is returned before the retry fires.
  assert.ok(body.indexOf('holdsFocus.current=false')<body.indexOf('returnFocusRef.current'));
  assert.ok(body.indexOf('returnFocusRef.current')<body.indexOf('onRetry('));
  // The arming return sits between the flag clear and the focus handoff.
  assert.ok(body.indexOf('setArmed(true);return')<body.indexOf('returnFocusRef.current'),'arming returns before any focus handoff');
  assert.match(source,/returnFocusRef\.current=onReturnFocus/,'always uses the latest target, never a stale closure');
});

test('chat injects the editor as the focus target and the editor is focusable offline',()=>{
  const chat=readFileSync(new URL('../src/client/chat.js',import.meta.url),'utf8');
  assert.match(chat,/onReturnFocus:\(\)=>editorRef\.current\?\.focus\(\{preventScroll:true\}\)/);
  // If the textarea were `disabled` offline, focus() would be a silent no-op
  // and the whole handoff would be void. It is only ever readOnly while sending.
  const composer=readFileSync(new URL('../src/client/native-composer-view.js',import.meta.url),'utf8');
  assert.match(composer,/h\('textarea', \{\.\.\.editor, ref: inputRef/,'the editor textarea carries the ref');
  assert.doesNotMatch(chat,/editor: \{[^}]*disabled/,'the editor is never disabled');
});
