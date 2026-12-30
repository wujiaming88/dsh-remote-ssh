import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { runInThisContext } from 'node:vm';
import { followsTranscriptTail,anchoredScrollTop,mayRestoreTranscriptAnchor } from '../src/client/transcript-model.js';
import { historyAnchorAdjustment } from '../src/client/history-anchor.js';

const url=new URL('../src/client/transcript-scroll.js',import.meta.url),source = readFileSync(url, 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
const hook = ast.body.find(node => node.type === 'ExportNamedDeclaration' && node.declaration?.id?.name === 'useTranscriptScroll').declaration;
// Exercise the actual numeric scroll callbacks with a deterministic frame queue.
// This does not mount React or emulate/render a DOM or browser.
const names = ['setFollow', 'measureTail', 'writeScroll', 'schedule', 'measurements', 'restorePrepend', 'onScroll', 'onWheel', 'onKeyDown', 'onPointerDown', 'onPointerMove', 'onPointerEnd', 'latest', 'onTouchStart', 'onTouchMove', 'onTouchEnd', 'pauseReading', 'captureReading', 'restoreReadingAnchor', 'onReadingIntent', 'onReadingClick'];
const declarations = hook.body.body.filter(node =>
  node.type === 'VariableDeclaration' && node.declarations.some(value => names.includes(value.id.name)) ||
  node.type === 'FunctionDeclaration' && names.includes(node.id.name));
assert.equal(declarations.length, names.length);
const restoreNode=ast.body.find(node=>node.type==='ExportNamedDeclaration'&&node.declaration?.id?.name==='readingAnchorScrollTop').declaration;
const readingAnchorScrollTop=new Function('anchoredScrollTop','mayRestoreTranscriptAnchor',`${source.slice(restoreNode.start,restoreNode.end)};return readingAnchorScrollTop;`)(anchoredScrollTop,mayRestoreTranscriptAnchor);
const header=`(function(environment){
  const { follow, frame, live, viewportRef, contentRef, lifetime, readingAnchor, interaction, expectedScroll, pendingRestore, setFollowing, setShowLatest, requestAnimationFrame, followsTranscriptTail, anchoredScrollTop, mayRestoreTranscriptAnchor, readingAnchorScrollTop, lastScrollTop, requestHistory, pagerRef, isNestedScroll, scrollIntent, touchPoint, pointerScroll, pointerDirection, pointerY, wheelDirection, lastWheelTime, historyAnchorAdjustment } = environment;
`;
let callbackSource=header;
for(const node of declarations){if(node.start<callbackSource.length)throw Error('Scroll callback coverage offset overlap');callbackSource=callbackSource.padEnd(node.start,' ')+source.slice(node.start,node.end)+'\n';}
callbackSource+=`return { ${names.join(',')} };\n})`;
const callbacks=runInThisContext(callbackSource,{filename:url.href});
function fixture(metrics = { scrollHeight: 1000, scrollTop: 600, clientHeight: 400 }) {
  const frames = [], state = { following: true, showLatest: false, measurements: 0, historyRequests: [], paused: 0 };
  const environment = {
    touchPoint: { current: null }, pointerScroll:{current:false}, pointerDirection:{current:0},pointerY:{current:null}, scrollIntent: { current: false }, wheelDirection:{current:0},lastWheelTime:{current:-Infinity}, lastScrollTop: { current: metrics.scrollTop }, requestHistory: options => state.historyRequests.push(options),
    pagerRef: { current: { pause: () => state.paused++ } }, isNestedScroll: () => false,
    follow: { current: true }, frame: { current: null }, live: { current: true },
    viewportRef: { current: { ...metrics } }, contentRef: { current: Symbol('content') }, lifetime: { current: 1 }, readingAnchor: { current: null },
    interaction: { current: 0 }, expectedScroll: { current: null }, pendingRestore:{current:null}, historyAnchorAdjustment,
    setFollowing: value => { state.following = value; },
    setShowLatest: value => { state.showLatest = value; state.measurements++; },
    requestAnimationFrame: callback => { frames.push(callback); return frames.length; }, followsTranscriptTail,anchoredScrollTop,mayRestoreTranscriptAnchor,readingAnchorScrollTop,
  };
  return { ...callbacks(environment), state, environment, viewport: environment.viewportRef.current,
    flush() { for (const callback of frames.splice(0)) callback(); }, pendingFrames: () => frames.length };
}

test('history measurements stop at 12 visible candidates',()=>{
  const f=fixture();f.viewport.getBoundingClientRect=()=>({top:100});
  const nodes=Array.from({length:30},(_,index)=>({getClientRects:()=>[{}],getBoundingClientRect:()=>({top:50+index*10,bottom:60+index*10}),dataset:{transcriptAnchor:`anchor-${index}`,historyMembers:'[]',historyRanges:'[]',historyVersions:'{}'}}));
  const rows=f.measurements(f.viewport,{querySelectorAll:()=>nodes});
  assert.equal(rows.length,12);assert.equal(rows[0].key,'anchor-5');assert.equal(rows.at(-1).key,'anchor-16');
});
test('native history anchoring is never compensated a second time',()=>{
  const f=fixture(),previous=globalThis.CSS;globalThis.CSS={supports:()=>true};f.setFollow(false);f.viewport.getBoundingClientRect=()=>({top:0});
  try{
    const content={querySelectorAll:()=>[]};f.environment.contentRef.current=content;f.viewport.scrollTop=600;
    f.environment.pendingRestore.current={viewport:f.viewport,content,lifetime:1,interaction:0,scrollTop:100,scrollHeight:1000,anchors:[]};
    f.restorePrepend();assert.equal(f.viewport.scrollTop,600);assert.equal(f.environment.pendingRestore.current,null);
    assert.equal(f.environment.expectedScroll.current,600);f.onScroll();
    assert.equal(f.state.paused,0,'native compensation must not pause a later upward gesture page budget');
  }finally{if(previous===undefined)delete globalThis.CSS;else globalThis.CSS=previous;}
});
test('semantic members correct a missed native landing after process and summary rows split',()=>{
  const f=fixture(),previous=globalThis.CSS;globalThis.CSS={supports:()=>true};f.setFollow(false);f.viewport.getBoundingClientRect=()=>({top:0});
  const row=(key,top,members=[])=>({getClientRects:()=>[{}],getBoundingClientRect:()=>({top,bottom:top+100}),dataset:{transcriptAnchor:key,historyMembers:JSON.stringify(members),historyRanges:'[]',historyVersions:JSON.stringify(Object.fromEntries(members.map(member=>[member,1])))}});
  const newRows=Array.from({length:13},(_,index)=>row(`new-${index}`,index*20)),stable=row('stable',600,['g:1']);
  const content={querySelectorAll:()=>[...newRows,stable]};f.environment.contentRef.current=content;
  const anchors=[{key:'stable',top:100,bottom:200,members:['g:1'],ranges:[],versions:{'g:1':1}}];
  try{
    f.viewport.scrollTop=100;f.viewport.scrollHeight=1500;f.environment.pendingRestore.current={viewport:f.viewport,content,lifetime:1,interaction:0,scrollTop:100,scrollHeight:1000,anchors};
    f.restorePrepend();assert.equal(f.viewport.scrollTop,600,'native early return must not strand a reader when a process anchor splits');
    stable.getBoundingClientRect=()=>({top:100,bottom:200});f.environment.pendingRestore.current={viewport:f.viewport,content,lifetime:1,interaction:0,scrollTop:100,scrollHeight:1000,anchors};
    f.restorePrepend();assert.equal(f.viewport.scrollTop,600,'a stable semantic member proves native compensation and adds no delta');
  }finally{if(previous===undefined)delete globalThis.CSS;else globalThis.CSS=previous;}
});
test('unsupported native anchoring uses the inserted-height fallback once',()=>{
  const f=fixture(),previous=globalThis.CSS;delete globalThis.CSS;f.setFollow(false);f.viewport.getBoundingClientRect=()=>({top:0});
  try{
    const content={getBoundingClientRect:()=>({top:0}),querySelectorAll:()=>[]};f.environment.contentRef.current=content;f.viewport.scrollHeight=1500;f.viewport.scrollTop=0;
    f.environment.pendingRestore.current={viewport:f.viewport,content,lifetime:1,interaction:0,scrollTop:0,scrollHeight:1000,anchors:[]};
    f.restorePrepend();assert.equal(f.viewport.scrollTop,500);assert.equal(f.environment.pendingRestore.current,null);
  }finally{if(previous!==undefined)globalThis.CSS=previous;}
});

test('native top-edge fallback handles missed anchors without doubling an existing correction',()=>{
  const f=fixture(),previous=globalThis.CSS;globalThis.CSS={supports:()=>true};f.setFollow(false);f.viewport.getBoundingClientRect=()=>({top:0});
  try{
    const nodes=Array.from({length:13},(_,index)=>({getClientRects:()=>[{}],getBoundingClientRect:()=>({top:index*10,bottom:index*10+10}),dataset:{transcriptAnchor:`new-${index}`,historyMembers:'[]',historyRanges:'[]',historyVersions:'{}'}}));
    const content={getBoundingClientRect:()=>({top:0}),querySelectorAll:()=>nodes};f.environment.contentRef.current=content;f.viewport.scrollHeight=1500;f.viewport.scrollTop=0;
    const anchors=[{key:'old-visible',top:80,bottom:180,members:[],ranges:[],versions:{}}];
    f.environment.pendingRestore.current={viewport:f.viewport,content,lifetime:1,interaction:0,scrollTop:0,scrollHeight:1000,anchors};
    f.restorePrepend();assert.equal(f.viewport.scrollTop,500,'top prepend must not strand the reader on new history');
    f.environment.pendingRestore.current={viewport:f.viewport,content,lifetime:1,interaction:0,scrollTop:0,scrollHeight:1000,anchors};
    f.restorePrepend();assert.equal(f.viewport.scrollTop,500,'native movement away from zero already proves compensation');
  }finally{if(previous===undefined)delete globalThis.CSS;else globalThis.CSS=previous;}
});

test('the shared reading-intent pause stops outer follow and pagination before later stream growth',()=>{
  const f=fixture();f.latest();f.flush();
  f.environment.scrollIntent.current=true;
  f.pauseReading();
  assert.equal(f.state.following,false);assert.equal(f.environment.scrollIntent.current,false);
  assert.equal(f.state.historyRequests.length,0);assert.ok(f.state.paused>0);
  f.viewport.scrollHeight=1500;f.schedule();f.flush();
  assert.equal(f.viewport.scrollTop,600);assert.equal(f.state.following,false);
  assert.match(source,/function captureReading\(anchor\)[\s\S]*?pauseReading\(\)/);
});
test('pointer selection and upward wheel at the bottom pause following without showing a button', () => {
  const f = fixture();
  f.onPointerDown({ button: 0, target: { closest: () => null } });
  assert.equal(f.state.following, false); assert.equal(f.state.showLatest, false);
  f.schedule(); f.flush(); assert.equal(f.state.showLatest, false);
  f.latest(); f.flush(); f.onWheel({ deltaY: -1 });
  f.schedule(); f.flush(); assert.equal(f.state.following, false); assert.equal(f.state.showLatest, false);
});
test('continuous upward wheel keeps history anchors and does not pull the reader back within the tail threshold',()=>{
  const f=fixture();f.latest();f.flush();
  f.onWheel({deltaY:-1,timeStamp:1000});const generation=f.environment.interaction.current;
  f.onWheel({deltaY:-1,timeStamp:1100});
  assert.equal(f.environment.interaction.current,generation);
  assert.equal(f.state.historyRequests[0]?.gesture,true);assert.equal(f.state.historyRequests[1]?.gesture,undefined);
  f.viewport.scrollTop=590;f.onScroll();assert.equal(f.state.following,false);
  f.schedule();f.flush();assert.equal(f.viewport.scrollTop,590,'small upward wheel movement must not be pulled back to the floor');
  f.onWheel({deltaY:1,timeStamp:1200});f.viewport.scrollTop=600;f.onScroll();assert.equal(f.state.following,true,'only a downward return to the tail resumes following');
});
test('a coalesced scroll at the floor still honors the latest downward wheel intent',()=>{
  const f=fixture();f.onWheel({deltaY:-20,timeStamp:1000});assert.equal(f.state.following,false);
  f.onWheel({deltaY:20,timeStamp:1010});f.onScroll();
  assert.equal(f.state.following,true,'a zero net scroll delta must not erase the downward return intent');
});
test('continued upward input rearms bounded filling only while the viewport is non-scrollable',()=>{
  const f=fixture({scrollTop:0,scrollHeight:100,clientHeight:400}),touch=y=>({touches:[{clientX:100,clientY:y}],currentTarget:f.viewport});
  f.onWheel({deltaY:-20,timeStamp:1000});f.onWheel({deltaY:-20,timeStamp:1100});
  f.onKeyDown({key:'PageUp',repeat:true,currentTarget:f.viewport});
  f.onTouchStart(touch(100));f.onTouchMove(touch(150));f.onTouchMove(touch(180));
  assert.equal(f.state.historyRequests.length,5);assert.ok(f.state.historyRequests.every(options=>options?.gesture===true));
  f.onKeyDown({key:'PageDown',currentTarget:f.viewport});assert.equal(f.environment.wheelDirection.current,1);
  f.onTouchStart(touch(100));f.onTouchMove(touch(50));assert.ok(f.state.paused>0);
});
test('layout-only downward movement cannot reclaim tail following',()=>{
  const f=fixture({scrollTop:500,scrollHeight:1000,clientHeight:400});f.setFollow(false);
  f.viewport.scrollTop=600;f.onScroll();assert.equal(f.state.following,false);assert.equal(f.state.paused,0);
  f.viewport.scrollHeight=1200;f.schedule();f.flush();assert.equal(f.viewport.scrollTop,600,'layout and stream growth must not pull without downward reader input');
});
test('expired downward input and a stationary pointer cannot reclaim following on layout movement',()=>{
  const f=fixture({scrollTop:500,scrollHeight:1000,clientHeight:400});f.setFollow(false);f.onWheel({deltaY:20,timeStamp:1000});
  const paused=f.state.paused;f.viewport.scrollTop=600;f.onScroll({timeStamp:1600});assert.equal(f.state.following,false);assert.equal(f.state.paused,paused);
  f.viewport.closest=()=>null;f.viewport.scrollTop=500;f.environment.lastScrollTop.current=500;
  f.onPointerDown({button:0,target:f.viewport,currentTarget:f.viewport,clientY:100});f.viewport.scrollTop=600;f.onScroll();
  assert.equal(f.state.following,false,'holding a pointer is not downward movement');
  f.environment.lastScrollTop.current=500;f.viewport.scrollTop=500;f.onPointerMove({clientY:120});f.viewport.scrollTop=550;f.onScroll();
  assert.equal(f.state.following,false);f.viewport.scrollTop=600;f.onScroll();assert.equal(f.state.following,false,'a consumed pointer direction cannot affect later layout');
  f.environment.lastScrollTop.current=550;f.viewport.scrollTop=550;f.onPointerMove({clientY:130});f.viewport.scrollTop=600;f.onScroll();
  assert.equal(f.state.following,true,'an actual downward scrollbar drag retains follow ownership');
});
test('explicit downward input restores following even when the tail produces no scroll event',()=>{
  const f=fixture();f.pauseReading();f.onWheel({deltaY:20,timeStamp:1000});assert.equal(f.state.following,true);
  f.viewport.scrollHeight=1200;f.schedule();f.flush();assert.equal(f.viewport.scrollTop,800);
});
test('prevented wheel gestures neither pause following nor arm history',()=>{
  const f=fixture();f.onWheel({deltaY:-100,defaultPrevented:true,timeStamp:1000});
  assert.equal(f.state.following,true);assert.equal(f.state.historyRequests.length,0);
});
test('Shift Space owns upward history and scrollbar dragging retains downward attribution',()=>{
  const f=fixture({scrollTop:100,scrollHeight:1000,clientHeight:400});f.onKeyDown({key:' ',shiftKey:true,currentTarget:f.viewport});
  assert.equal(f.state.historyRequests.at(-1)?.gesture,true);f.viewport.scrollTop=0;f.onScroll();assert.equal(f.state.historyRequests.length,2);
  f.viewport.closest=()=>null;f.viewport.scrollTop=500;f.environment.lastScrollTop.current=500;
  f.onPointerDown({button:0,target:f.viewport,currentTarget:f.viewport,clientY:100});f.onPointerMove({clientY:120});f.viewport.scrollTop=600;f.onScroll();
  assert.equal(f.state.following,true);f.onPointerEnd();assert.equal(f.environment.pointerScroll.current,false);assert.equal(f.environment.pointerDirection.current,0);
});
test('only real scroll distance beyond 32px shows the button; returning to the tail hides it', () => {
  const f = fixture();f.environment.wheelDirection.current=1;f.environment.lastWheelTime.current=Date.now();
  for (const [scrollTop, showLatest, following] of [[600,false,true], [568,false,false], [567.5,true,false], [300,true,false], [590,false,true], [601,false,true]]) {
    f.viewport.scrollTop = scrollTop; f.onScroll();
    assert.equal(f.state.showLatest, showLatest); assert.equal(f.state.following, following);
  }
});
test('nonoverflowing content never shows jump-to-latest after a pause', () => {
  const f = fixture({ scrollHeight: 200, scrollTop: 0, clientHeight: 400 });
  f.onWheel({ deltaY: -100 }); f.schedule(); f.flush();
  assert.equal(f.state.showLatest, false); assert.equal(f.viewport.scrollTop, 0);
});
test('paused stream growth updates visibility without moving the reading position', () => {
  const f = fixture(); f.setFollow(false);
  f.viewport.scrollHeight = 1200; f.schedule(); f.flush();
  assert.equal(f.viewport.scrollTop, 600); assert.equal(f.state.showLatest, true); assert.equal(f.state.following, false);
});
test('resize and content collapse hide the button even when follow remains paused', () => {
  const f = fixture(); f.setFollow(false); f.viewport.scrollHeight = 1200; f.schedule(); f.flush();
  assert.equal(f.state.showLatest, true);
  f.viewport.clientHeight = 600; f.schedule(); f.flush(); assert.equal(f.state.showLatest, false);
  f.viewport.clientHeight = 400; f.viewport.scrollHeight = 900; f.schedule(); f.flush();
  assert.equal(f.state.showLatest, false); assert.equal(f.state.following, false);
});
test('following growth measures after scrolling and coalesces resize frames', () => {
  const f = fixture(); f.viewport.scrollHeight = 1200; f.schedule(); f.schedule();
  assert.equal(f.pendingFrames(), 1); f.flush();
  assert.equal(f.viewport.scrollTop, 800); assert.equal(f.state.showLatest, false); assert.equal(f.state.measurements, 1);
});
test('jump-to-latest and anchor writes update visibility immediately after their position changes', () => {
  const f = fixture(); f.viewport.scrollTop = 200; f.onScroll(); assert.equal(f.state.showLatest, true);
  f.latest(); f.flush(); assert.equal(f.state.following, true); assert.equal(f.state.showLatest, false); assert.equal(f.viewport.scrollTop, 600);
  f.writeScroll(f.viewport, 100); assert.equal(f.state.showLatest, true);
  f.writeScroll(f.viewport, 1000); assert.equal(f.state.showLatest, false);
});
test('queued frame measures pause intent at execution and cannot update after disposal', () => {
  const f = fixture(); f.viewport.scrollHeight = 1200; f.schedule(); f.setFollow(false); f.flush();
  assert.equal(f.viewport.scrollTop, 600); assert.equal(f.state.showLatest, true);
  const count = f.state.measurements; f.schedule(); f.environment.live.current = false; f.flush();
  assert.equal(f.state.measurements, count);
});
test('a turn finishing shrinks the transcript; a reader who was following stays at the new tail', () => {
  const f = fixture();
  f.writeScroll(f.viewport, 1000); // at the floor of the running Turn
  // Its process groups fold at completion: content shrinks and the browser clamps
  // the scrollport to the new floor, firing a scroll event of its own.
  f.viewport.scrollHeight = 800; f.viewport.scrollTop = 400;
  f.onScroll();
  assert.equal(f.state.following, true);
  assert.equal(f.state.showLatest, false);
  // The final reply grows below; the queued frame keeps the reader at the tail.
  f.viewport.scrollHeight = 950; f.schedule(); f.flush();
  assert.equal(f.viewport.scrollTop, 550);
});
test('a layout shrink under a following reader still yields to an explicit upward gesture', () => {
  const f = fixture();
  f.viewport.scrollHeight = 800; f.viewport.scrollTop = 400;
  f.onWheel({deltaY: -1, timeStamp: 1000});
  f.onScroll();
  assert.equal(f.state.following, false);
});
test('rendering uses measured visibility and observes resizes independent of follow intent', () => {
  const chat = readFileSync(new URL('../src/client/chat.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  // DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/ChatView.tsx:317-328 and ChatView.module.css .toBottom: one bare icon on a floating
  // 34px disc — no outline, the floating fill and the panel's elevation, 16px above the composer — named for what it does; not an outlined button.
  assert.match(chat, /scroll\.showLatest\?h\('button',\{type:'button',className:'rssh-jump-latest','aria-label':t\('flow\.latest'\),onClick:/);
  assert.doesNotMatch(chat, /h\(ui\.Button,\{variant:'outline',className:'rssh-jump-latest'/);
  const jump = css.match(/\.rssh-jump-latest \{([^}]*)\}/)[1];
  for (const rule of ['bottom: 16px;','width: 34px;','height: 34px;','padding: 0;','border: 0;','border-radius: 100px;',
    'background: var(--dsw-alias-button-floating-fill);','box-shadow: var(--dsw-elevation-panel);','color: var(--dsw-alias-label-primary);']) assert.ok(jump.includes(rule), rule);
  assert.match(jump, /right: max\(calc\(var\(--dsh-composer-side-clearance, 16px\) \+ 16px\), calc\(\(100% - var\(--dsh-chat-content-width, 748px\)\) \/ 2\)\)/);
  assert.match(css, /\.rssh-jump-latest:hover \{ background: var\(--dsw-alias-button-floating-hover\); \}/);
  assert.match(css, /COPY: DSH 0\.3\.0-rc\.1 dsh-client-ui-chat\/src\/client\/chat\/ChatView\.module\.css[^]*?\.toBottom/);
  assert.doesNotMatch(chat, /!scroll\.following\?h\(ui\.Button/);
  assert.match(source, /new ResizeObserver\(schedule\)/);
  assert.match(source, /observer\.observe\(viewport\);observer\.observe\(content\)/);
  assert.match(source, /React\.useLayoutEffect\(\(\)=>\{restorePrepend\(\);schedule\(\);\},\[items\]\)/);
  assert.match(source, /live.current=true;setFollow\(true\);setShowLatest\(false\)/);
});


test('outer upward scrolling and wheel-at-top arm history while downward browsing pauses it', () => {
  const f=fixture();f.onWheel({deltaY:-1});f.viewport.scrollTop=100;f.onScroll();
  assert.ok(f.state.historyRequests.some(options=>options?.gesture));
  const count=f.state.historyRequests.length;f.onWheel({deltaY:100});f.viewport.scrollTop=150;f.onScroll();
  assert.equal(f.state.historyRequests.length,count);assert.ok(f.state.paused>0);
  f.viewport.scrollTop=0;f.onWheel({deltaY:-100});
  assert.equal(f.state.historyRequests.at(-1).gesture,true,'direction changes start a new gesture');
  f.onWheel({deltaY:-100});assert.equal(f.state.historyRequests.at(-1).gesture,undefined,'one wheel sequence must not rearm the page budget');
  f.onWheel({deltaY:100});f.onWheel({deltaY:-100});
  assert.equal(f.state.historyRequests.at(-1).gesture,true);
});
test('programmatic anchor writes and nested scroll events do not create new reader intent', () => {
  const f=fixture();f.writeScroll(f.viewport,100);f.onScroll();
  assert.equal(f.state.historyRequests.length,0);
  f.onScroll({target:{},currentTarget:{}});assert.equal(f.state.historyRequests.length,0);
  f.onWheel({deltaY:-100,ctrlKey:true});assert.equal(f.state.historyRequests.length,0);
});

test('layout-generated upward scroll without a reader gesture does not arm history',()=>{
  const f=fixture();f.viewport.scrollTop=0;f.onScroll();
  assert.equal(f.state.historyRequests.length,0);
  f.onPointerDown({button:0,target:{closest:()=>null}});f.viewport.scrollTop=100;f.onScroll();
  f.viewport.scrollTop=0;f.onScroll();assert.equal(f.state.historyRequests.length,0);
});

test('scrollbar pointer ownership arms one history request before upward dragging',()=>{
  const f=fixture();f.viewport.closest=()=>null;
  f.onPointerDown({button:0,target:f.viewport,currentTarget:f.viewport});
  assert.equal(f.state.historyRequests.at(-1)?.gesture,true);
  f.viewport.scrollTop=0;f.onScroll();assert.equal(f.state.historyRequests.at(-1)?.gesture,undefined);
  assert.equal(f.state.historyRequests.length,2,'drag events must not rearm the page budget');
});
test('touch release preserves upward intent for native inertia reaching the history edge',()=>{
  const f=fixture({scrollTop:200,scrollHeight:1000,clientHeight:400}),touch=y=>({touches:[{clientX:100,clientY:y}]});
  f.onTouchStart(touch(100));f.onTouchMove(touch(150));f.onTouchEnd();
  assert.equal(f.environment.scrollIntent.current,true);
  f.viewport.scrollTop=0;f.onScroll();assert.equal(f.state.historyRequests.length,2);
  assert.equal(f.state.historyRequests[0]?.gesture,true);assert.equal(f.state.historyRequests[1]?.gesture,undefined);
});
test('touch can request history without an overflow scroll event and ignores taps or horizontal gestures',()=>{
  const f=fixture({scrollTop:0,scrollHeight:100,clientHeight:400});
  const touch=(x,y)=>({touches:[{clientX:x,clientY:y}]});
  f.onTouchStart(touch(100,100));assert.equal(f.state.historyRequests.length,0);
  f.onTouchMove(touch(140,101));assert.equal(f.state.historyRequests.length,0);
  f.onTouchMove(touch(140,151));assert.equal(f.state.historyRequests.at(-1).gesture,true);
  f.onTouchEnd();assert.equal(f.environment.touchPoint.current,null);
  const count=f.state.historyRequests.length;f.onTouchStart({touches:[{},{}]});
  f.onTouchMove(touch(150,200));assert.equal(f.state.historyRequests.length,count);
});


function readingSnapshot(f,offset=80) {
  return {viewport:f.viewport,content:f.environment.contentRef.current,lifetime:f.environment.lifetime.current,
    interaction:f.environment.interaction.current,offset};
}
function readingMeasurements(f,patch={}) {
  return {viewport:f.viewport,content:f.environment.contentRef.current,lifetime:f.environment.lifetime.current,
    interaction:f.environment.interaction.current,live:true,following:false,visible:true,
    scrollTop:f.viewport.scrollTop,offset:80,...patch};
}
test('actual pure reading restore preserves the trigger offset and applies bounded scroll writes',()=>{
  const f=fixture({scrollTop:200,scrollHeight:1400,clientHeight:400}),saved=readingSnapshot(f,80);
  const before={...saved};
  const top=readingAnchorScrollTop(saved,readingMeasurements(f,{offset:230}));
  assert.equal(top,350);f.writeScroll(f.viewport,top);
  assert.equal(f.viewport.scrollTop,350);assert.equal(f.state.showLatest,true);assert.deepEqual(saved,before);
  // A post-restore measurement at the original offset must not compensate twice.
  assert.equal(readingAnchorScrollTop(saved,readingMeasurements(f,{offset:80})),350);
  assert.equal(readingAnchorScrollTop(saved,readingMeasurements(f,{scrollTop:20,offset:-80})),0);
  f.writeScroll(f.viewport,readingAnchorScrollTop(saved,readingMeasurements(f,{offset:5000})));
  assert.equal(f.viewport.scrollTop,1000);
});
test('actual pure reading restore rejects stale lifetime, new intent, wrong identity and invisible targets',()=>{
  const f=fixture(),saved=readingSnapshot(f);
  assert.equal(readingAnchorScrollTop(saved,readingMeasurements(f)),600);
  for(const patch of [{lifetime:2},{interaction:1},{viewport:Symbol('other viewport')},{content:Symbol('other content')},
    {live:false},{following:true},{visible:false},{offset:NaN},{scrollTop:Infinity}]){
    assert.equal(readingAnchorScrollTop(saved,readingMeasurements(f,patch)),null);
  }
  assert.equal(readingAnchorScrollTop({...saved,offset:Infinity},readingMeasurements(f)),null);
  assert.equal(readingAnchorScrollTop(null,readingMeasurements(f)),null);
});
test('real restore callback consumes invalid anchors before attempting geometry access',()=>{
  for(const change of ['lifetime','interaction','viewport','content','disposed','following']){
    const f=fixture();f.setFollow(false);
    f.environment.readingAnchor.current={...readingSnapshot(f),anchor:Symbol('opaque retired anchor')};
    if(change==='lifetime')f.environment.lifetime.current++;
    if(change==='interaction')f.environment.interaction.current++;
    if(change==='viewport')f.environment.viewportRef.current={...f.viewport};
    if(change==='content')f.environment.contentRef.current=Symbol('replacement content');
    if(change==='disposed')f.environment.live.current=false;
    if(change==='following')f.setFollow(true);
    assert.doesNotThrow(()=>f.restoreReadingAnchor(),change);
    assert.equal(f.environment.readingAnchor.current,null);assert.equal(f.viewport.scrollTop,600);
  }
});
test('expansion layout scroll cannot restore follow or trigger history; a new key gesture cancels its anchor',()=>{
  const f=fixture();f.setFollow(false);
  f.environment.readingAnchor.current=readingSnapshot(f);
  f.viewport.scrollTop=590;f.onScroll();
  assert.equal(f.state.following,false);assert.equal(f.state.historyRequests.length,0);
  f.onKeyDown({key:'PageDown',currentTarget:f.viewport});
  assert.equal(f.environment.readingAnchor.current,null);assert.equal(f.environment.interaction.current,0,'ordinary scrolling must not invalidate an in-flight history anchor');
  f.viewport.scrollTop=595;f.onScroll();assert.equal(f.state.following,true);
});
test('return to latest cancels a pending reading restore instead of snapping back on the next frame',()=>{
  const f=fixture();f.setFollow(false);f.viewport.scrollTop=200;
  f.environment.readingAnchor.current={...readingSnapshot(f),anchor:Symbol('reading target')};
  f.latest();assert.equal(f.environment.readingAnchor.current,null);f.flush();
  assert.equal(f.viewport.scrollTop,600);assert.equal(f.state.following,true);
  assert.doesNotThrow(()=>f.restoreReadingAnchor());assert.equal(f.viewport.scrollTop,600);
});
test('only the matching after-layout event may consume a captured anchor',()=>{
  const f=fixture();f.setFollow(false);
  const anchor=Symbol('trigger'),saved={...readingSnapshot(f),anchor};f.environment.readingAnchor.current=saved;
  f.onReadingIntent({detail:{afterLayout:true,anchor:Symbol('another trigger')}});
  assert.equal(f.environment.readingAnchor.current,saved);
  // The original target no longer belongs to this lifetime: matching event consumes
  // the snapshot but cannot read its opaque geometry or mutate the retired viewport.
  f.environment.lifetime.current++;
  f.onReadingIntent({detail:{afterLayout:true,anchor}});
  assert.equal(f.environment.readingAnchor.current,null);assert.equal(f.viewport.scrollTop,600);
});
test('unrecognized reading candidates do not fabricate intent or require a DOM renderer',()=>{
  const f=fixture();
  for(const candidate of [null,undefined,Symbol('not an element'),{nodeType:3}])f.captureReading(candidate);
  assert.equal(f.environment.readingAnchor.current,null);assert.equal(f.environment.interaction.current,0);
  assert.equal(f.state.following,true);assert.equal(f.pendingFrames(),0);
});
