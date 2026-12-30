import React from 'react';
import {followsTranscriptTail,anchoredScrollTop,mayRestoreTranscriptAnchor} from './transcript-model.js';
import {HistoryPager,scrollBoxConsumesUpward} from './history-pager.js';
import {historyAnchorAdjustment} from './history-anchor.js';

// Pure restore decision: opaque viewport/content identities and measured numbers,
// not DOM nodes or React state. null means leave the reader's position untouched.
export function readingAnchorScrollTop(saved,current) {
  if(!saved||!current||current.following||!current.visible||
    !mayRestoreTranscriptAnchor({startedAtGeneration:saved.interaction,currentGeneration:current.interaction,
      sameViewport:saved.viewport===current.viewport&&saved.content===current.content&&saved.lifetime===current.lifetime,live:current.live}))return null;
  if(![saved.offset,current.offset,current.scrollTop].every(Number.isFinite))return null;
  return anchoredScrollTop({currentTop:current.scrollTop,previousOffset:saved.offset,nextOffset:current.offset});
}

// One owned scrollport. History loads on reader intent near its top, never on a timer.
export function useTranscriptScroll(identity,items,ready=true,history) {
  const viewportRef=React.useRef(null),contentRef=React.useRef(null);
  const follow=React.useRef(true),frame=React.useRef(null),live=React.useRef(false);
  const interaction=React.useRef(0),expectedScroll=React.useRef(null),pendingPrepend=React.useRef(null);
  const scrollIntent=React.useRef(false),touchPoint=React.useRef(null),pointerScroll=React.useRef(false);
  const pointerDirection=React.useRef(0),pointerY=React.useRef(null);
  const wheelDirection=React.useRef(0),lastWheelTime=React.useRef(-Infinity);
  const lastScrollTop=React.useRef(0),pendingRestore=React.useRef(null),lifetime=React.useRef(0);
  const readingAnchor=React.useRef(null);
  const historyRef=React.useRef(history);historyRef.current=history;
  const [following,setFollowing]=React.useState(true);
  const [showLatest,setShowLatest]=React.useState(false),[historyStatus,setHistoryStatus]=React.useState({loading:false,error:null});
  const historyStatusTimer=React.useRef(null);
  const pagerRef=React.useRef(null);
  if(!pagerRef.current)pagerRef.current=new HistoryPager({
    getPage:()=>historyRef.current?.getPage(),
    load:page=>prepend((beforeApply,canApply)=>historyRef.current.load(page,beforeApply,canApply)),
    changed:state=>{
      if(!live.current)return;
      // A fast page should not flash a loading label or repaint the transcript
      // shell twice. Show it only after the request is genuinely slow.
      if(state.loading){
        if(historyStatusTimer.current===null)historyStatusTimer.current=globalThis.setTimeout(()=>{
          historyStatusTimer.current=null;
          if(live.current)setHistoryStatus(previous=>previous.loading?previous:{loading:true,error:null});
        },180);
      }else{
        if(historyStatusTimer.current!==null){globalThis.clearTimeout(historyStatusTimer.current);historyStatusTimer.current=null;}
        setHistoryStatus(previous=>previous.loading===false&&!previous.error&&!state.error?previous:{loading:false,error:state.error});
      }
      schedule();
    },
  });
  const setFollow=value=>{follow.current=value;setFollowing(value);};
  const requestHistory=options=>pagerRef.current.check(viewportRef.current,options);
  const measureTail=viewport=>{
    const atTail=followsTranscriptTail(viewport);
    setShowLatest(!atTail);
    return atTail;
  };
  const writeScroll=(viewport,top)=>{
    expectedScroll.current=Math.max(0,Math.min(top,Math.max(0,viewport.scrollHeight-viewport.clientHeight)));
    viewport.scrollTop=expectedScroll.current;lastScrollTop.current=viewport.scrollTop;
    measureTail(viewport);
  };
  function pauseReading() {
    interaction.current++;scrollIntent.current=false;pointerScroll.current=false;pointerDirection.current=0;pointerY.current=null;
    wheelDirection.current=0;lastWheelTime.current=-Infinity;pagerRef.current.pause();setFollow(false);
  }
  function captureReading(anchor) {
    const viewport=viewportRef.current,content=contentRef.current;
    if(!live.current||!viewport||!content||anchor?.nodeType!==1||!content.contains(anchor))return;
    pauseReading();
    readingAnchor.current={anchor,viewport,content,lifetime:lifetime.current,interaction:interaction.current,
      offset:anchor.getBoundingClientRect().top-viewport.getBoundingClientRect().top};
    schedule();
  }
  function restoreReadingAnchor() {
    const saved=readingAnchor.current;if(!saved)return;
    readingAnchor.current=null;
    if(!mayRestoreTranscriptAnchor({startedAtGeneration:saved.interaction,currentGeneration:interaction.current,
      sameViewport:viewportRef.current===saved.viewport&&contentRef.current===saved.content&&lifetime.current===saved.lifetime,live:live.current})||follow.current)return;
    if(!saved.anchor.isConnected||!saved.content.contains(saved.anchor)||!saved.anchor.getClientRects().length)return;
    const offset=saved.anchor.getBoundingClientRect().top-saved.viewport.getBoundingClientRect().top;
    const top=readingAnchorScrollTop(saved,{viewport:viewportRef.current,content:contentRef.current,lifetime:lifetime.current,
      interaction:interaction.current,live:live.current,following:follow.current,visible:true,offset,scrollTop:saved.viewport.scrollTop});
    if(top!==null)writeScroll(saved.viewport,top);
  }
  function onReadingIntent(event) {
    if(event.detail?.afterLayout) {
      if(readingAnchor.current?.anchor===event.detail.anchor)restoreReadingAnchor();
    } else captureReading(event.detail?.anchor);
  }
  function onReadingClick(event) {
    // Capture keyboard activation and native <summary> before their default action.
    const target=event.target?.closest?.('button,summary,[role="button"]');
    if(event.isTrusted&&target)captureReading(target);
  }
  function onPointerMove(event){
    if(!pointerScroll.current)return;
    const y=event.clientY,previous=pointerY.current;
    if(Number.isFinite(y)&&Number.isFinite(previous)&&y!==previous)pointerDirection.current=Math.sign(y-previous);
    if(Number.isFinite(y))pointerY.current=y;
  }
  function onPointerEnd(){pointerScroll.current=false;pointerDirection.current=0;pointerY.current=null;}
  const schedule=()=>{
    if(!live.current||frame.current!==null)return;
    frame.current=requestAnimationFrame(()=>{
      frame.current=null;
      const viewport=viewportRef.current;
      if(!live.current||!viewport)return;
      if(follow.current)writeScroll(viewport,viewport.scrollHeight);
      else {restoreReadingAnchor();measureTail(viewport);requestHistory();}
    });
  };
  function measurements(viewport,content,limit=12) {
    const edge=viewport.getBoundingClientRect().top,rows=[];
    for(const node of content.querySelectorAll('[data-transcript-anchor]')){
      if(!node.getClientRects().length)continue;
      const bounds=node.getBoundingClientRect();if(bounds.bottom-edge<=0)continue;
      rows.push({key:node.dataset.transcriptAnchor,top:bounds.top-edge,bottom:bounds.bottom-edge,
        members:JSON.parse(node.dataset.historyMembers||'[]'),ranges:JSON.parse(node.dataset.historyRanges||'[]'),versions:JSON.parse(node.dataset.historyVersions||'{}')});
      if(rows.length>=limit)break;
    }
    return rows;
  }
  function restorePrepend() {
    const saved=pendingRestore.current;if(!saved)return;
    pendingRestore.current=null;
    if(!mayRestoreTranscriptAnchor({startedAtGeneration:saved.interaction,currentGeneration:interaction.current,
      sameViewport:viewportRef.current===saved.viewport&&contentRef.current===saved.content&&lifetime.current===saved.lifetime,live:live.current})||follow.current)return;
    const native=typeof CSS!=='undefined'&&CSS.supports?.('overflow-anchor','auto')===true;
    // Native anchoring is a layout landing, not a downward reader gesture. Mark
    // its actual position before the scroll event so it cannot pause a page
    // budget armed by a later upward gesture while the request was in flight.
    if(native){expectedScroll.current=saved.viewport.scrollTop;lastScrollTop.current=saved.viewport.scrollTop;}
    // Native anchoring may fail when pagination splits a process run or moves
    // a settled Turn summary owner and hides the old row. Validate the semantic
    // member anchor after native layout: successful native compensation has
    // delta zero; a missed/replaced native anchor gets one explicit correction.
    const adjustment=historyAnchorAdjustment(saved.anchors,measurements(saved.viewport,saved.content,200));
    if(adjustment)writeScroll(saved.viewport,anchoredScrollTop({currentTop:saved.viewport.scrollTop,...adjustment}));
    else if(Number.isFinite(saved.scrollTop)&&Number.isFinite(saved.scrollHeight)&&
      (!native||saved.viewport.scrollTop===saved.scrollTop)){
      // Unchanged scrollTop proves native anchoring did not compensate. Any
      // native movement is left untouched, preventing a second height write.
      const inserted=saved.viewport.scrollHeight-saved.scrollHeight;
      if(inserted!==0)writeScroll(saved.viewport,saved.scrollTop+inserted);
    }
  }
  React.useLayoutEffect(()=>{
    lifetime.current++;live.current=true;setFollow(true);setShowLatest(false);
    if(historyStatusTimer.current!==null){globalThis.clearTimeout(historyStatusTimer.current);historyStatusTimer.current=null;}
    interaction.current++;expectedScroll.current=null;pendingRestore.current=null;pendingPrepend.current=null;readingAnchor.current=null;scrollIntent.current=false;touchPoint.current=null;pointerScroll.current=false;pointerDirection.current=0;pointerY.current=null;wheelDirection.current=0;lastWheelTime.current=-Infinity;
    const viewport=viewportRef.current,content=contentRef.current;
    lastScrollTop.current=viewport?.scrollTop||0;
    pagerRef.current.activate(ready,identity);
    const observer=viewport&&content?new ResizeObserver(schedule):null;
    if(observer){observer.observe(viewport);observer.observe(content);}
    viewport?.addEventListener('rssh:reading-intent',onReadingIntent);
    viewport?.addEventListener('click',onReadingClick,true);
    const document=viewport?.ownerDocument;
    document?.addEventListener('pointermove',onPointerMove,true);
    document?.addEventListener('pointerup',onPointerEnd,true);document?.addEventListener('pointercancel',onPointerEnd,true);
    schedule();
    return()=>{
      live.current=false;lifetime.current++;pendingRestore.current=null;pendingPrepend.current=null;readingAnchor.current=null;
      if(historyStatusTimer.current!==null){globalThis.clearTimeout(historyStatusTimer.current);historyStatusTimer.current=null;}
      viewport?.removeEventListener('rssh:reading-intent',onReadingIntent);
      viewport?.removeEventListener('click',onReadingClick,true);
      document?.removeEventListener('pointermove',onPointerMove,true);
      document?.removeEventListener('pointerup',onPointerEnd,true);document?.removeEventListener('pointercancel',onPointerEnd,true);
      pagerRef.current.activate(false,identity);observer?.disconnect();
      if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null;
    };
  },[identity,ready]);
  // Compensate at the commit that prepends, before a later live tail update can resize it.
  React.useLayoutEffect(()=>{restorePrepend();schedule();},[items]);
  const isNestedScroll=(event,upwards=null)=>{
    if(!event.currentTarget||!event.target)return false;
    let node=event.target.nodeType===1?event.target:event.target.parentElement;
    for(;node&&node!==event.currentTarget;node=node.parentElement){
      if(node.matches('input,textarea,select,[contenteditable="true"]'))return true;
      const style=getComputedStyle(node);
      if(scrollBoxConsumesUpward({scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,scrollTop:upwards===null?1:upwards?node.scrollTop:node.scrollHeight-node.clientHeight-node.scrollTop,
        overflowY:style.overflowY,overscrollBehaviorY:style.overscrollBehaviorY}))return true;
    }
    return false;
  };
  const onScroll=event=>{
    if(event&&event.target!==event.currentTarget)return;
    const viewport=viewportRef.current;if(!viewport)return;
    // Layout/scroll anchoring caused by expansion is not a new reader gesture.
    if(readingAnchor.current?.interaction===interaction.current) {measureTail(viewport);return;}
    const user=expectedScroll.current===null||Math.abs(viewport.scrollTop-expectedScroll.current)>1;
    const upwards=viewport.scrollTop<lastScrollTop.current;
    const downwards=viewport.scrollTop>lastScrollTop.current;
    expectedScroll.current=null;lastScrollTop.current=viewport.scrollTop;
    if(user){
      readingAnchor.current=null;const atTail=measureTail(viewport);
      if(upwards){
        // A finished Turn folds its process rows, and the browser clamps a following
        // reader to the new floor. That landing is layout, not an upward gesture;
        // the queued frame re-pins the reply that grows below it.
        const atFloor=viewport.scrollHeight-viewport.clientHeight-viewport.scrollTop<=1;
        if(follow.current&&!scrollIntent.current&&atFloor)schedule();
        else {setFollow(false);if(scrollIntent.current)requestHistory();}
      }
      else {
        const now=Number.isFinite(event?.timeStamp)?event.timeStamp:Date.now();
        const downwardInput=wheelDirection.current>0&&now-lastWheelTime.current<=500||pointerScroll.current&&pointerDirection.current>0&&downwards;
        if(downwardInput&&(downwards||atTail&&!scrollIntent.current)){setFollow(atTail);scrollIntent.current=false;pagerRef.current.pause();}
      }
    } else measureTail(viewport);
    pointerDirection.current=0;
  };
  const onWheel=event=>{
    if(event.defaultPrevented||!event.deltaY||event.ctrlKey||isNestedScroll(event,event.deltaY<0))return;
    const direction=Math.sign(event.deltaY),now=Number.isFinite(event.timeStamp)?event.timeStamp:Date.now();
    const fresh=direction!==wheelDirection.current||now-lastWheelTime.current>=180;
    wheelDirection.current=direction;lastWheelTime.current=now;readingAnchor.current=null;pointerScroll.current=false;pointerDirection.current=0;pointerY.current=null;
    const viewport=viewportRef.current,short=viewport&&viewport.clientHeight>0&&viewport.scrollHeight<=viewport.clientHeight;
    if(direction<0){scrollIntent.current=true;setFollow(false);requestHistory(fresh||short?{gesture:true}:{});}
    else {scrollIntent.current=false;pagerRef.current.pause();if(viewport&&followsTranscriptTail(viewport))setFollow(true);}
  };
  const onKeyDown=event=>{
    const upwards=['ArrowUp','PageUp','Home'].includes(event.key)||event.key===' '&&event.shiftKey;
    const downwards=['ArrowDown','PageDown','End'].includes(event.key)||event.key===' '&&!event.shiftKey;
    if(event.defaultPrevented||event.altKey||isNestedScroll(event,upwards))return;
    pointerScroll.current=false;pointerDirection.current=0;pointerY.current=null;wheelDirection.current=0;
    lastWheelTime.current=upwards||downwards?(Number.isFinite(event.timeStamp)?event.timeStamp:Date.now()):-Infinity;
    if(event.currentTarget)lastScrollTop.current=event.currentTarget.scrollTop;
    const viewport=viewportRef.current,short=viewport&&viewport.clientHeight>0&&viewport.scrollHeight<=viewport.clientHeight;
    if(upwards){
      wheelDirection.current=-1;readingAnchor.current=null;scrollIntent.current=true;setFollow(false);requestHistory(event.repeat&&!short?{}:{gesture:true});
    } else if(downwards){
      wheelDirection.current=1;readingAnchor.current=null;scrollIntent.current=false;pagerRef.current.pause();
      if(event.currentTarget)setFollow(measureTail(event.currentTarget));
    }
  };
  const onPointerDown=event=>{
    if(event.button!==0||isNestedScroll(event))return;
    const control=event.target.closest('button,summary,[role="button"]');
    if(control){captureReading(control);return;}
    if(event.target.closest('a,input,select,textarea'))return;
    interaction.current++;readingAnchor.current=null;scrollIntent.current=event.target===event.currentTarget;
    pointerScroll.current=scrollIntent.current;pointerDirection.current=0;pointerY.current=scrollIntent.current&&Number.isFinite(event.clientY)?event.clientY:null;
    wheelDirection.current=0;lastWheelTime.current=-Infinity;setFollow(false);
    if(scrollIntent.current)requestHistory({gesture:true});else pagerRef.current.pause();
  };
  const onTouchStart=event=>{
    const touch=event.touches.length===1?event.touches[0]:null;
    touchPoint.current=touch?{x:touch.clientX,y:touch.clientY}:null;scrollIntent.current=false;pointerScroll.current=false;pointerDirection.current=0;pointerY.current=null;wheelDirection.current=0;lastWheelTime.current=-Infinity;
    if(!touch)pagerRef.current.pause();
  };
  const onTouchMove=event=>{
    const previous=touchPoint.current,touch=event.touches.length===1?event.touches[0]:null;
    if(!previous||!touch){touchPoint.current=null;return;}
    const dx=touch.clientX-previous.x,dy=touch.clientY-previous.y;
    touchPoint.current={x:touch.clientX,y:touch.clientY};
    if(event.defaultPrevented||Math.abs(dy)<=Math.abs(dx)||isNestedScroll(event,dy>0))return;
    readingAnchor.current=null;lastWheelTime.current=Number.isFinite(event.timeStamp)?event.timeStamp:Date.now();
    const viewport=viewportRef.current,short=viewport&&viewport.clientHeight>0&&viewport.scrollHeight<=viewport.clientHeight;
    if(dy>0){const fresh=!scrollIntent.current;wheelDirection.current=-1;scrollIntent.current=true;setFollow(false);requestHistory(fresh||short?{gesture:true}:{});}
    else {wheelDirection.current=1;scrollIntent.current=false;pagerRef.current.pause();if(viewport&&followsTranscriptTail(viewport))setFollow(true);}
  };
  // Keep upward intent after release so native touch inertia can reach the edge.
  const onTouchEnd=()=>{touchPoint.current=null;};
  const latest=()=>{interaction.current++;readingAnchor.current=null;scrollIntent.current=false;pointerScroll.current=false;pointerDirection.current=0;pointerY.current=null;wheelDirection.current=0;lastWheelTime.current=-Infinity;pagerRef.current.pause();setFollow(true);schedule();};
  // Asked for by the history button, to load what came before or, after a failure, to try again: one reader gesture from the top.
  const loadEarlier=()=>{viewportRef.current?.focus({preventScroll:true});setFollow(false);requestHistory({retry:true});};
  function prepend(load) {
    if(pendingPrepend.current)return pendingPrepend.current;
    const viewport=viewportRef.current,content=contentRef.current;if(!viewport||!content)return Promise.resolve();
    const epoch=lifetime.current;
    setFollow(false);
    const beforeApply=()=>{
      if(!live.current||lifetime.current!==epoch||follow.current||viewportRef.current!==viewport||contentRef.current!==content)return;
      // Capture the CURRENT reader position after network latency, not where the wheel began.
      pendingRestore.current={task,viewport,content,lifetime:epoch,interaction:interaction.current,
        scrollTop:viewport.scrollTop,scrollHeight:viewport.scrollHeight,
        anchors:measurements(viewport,content).filter(anchor=>anchor.bottom>0)};
    };
    const canApply=()=>live.current&&lifetime.current===epoch&&viewportRef.current===viewport&&contentRef.current===content;
    const task=Promise.resolve().then(()=>load(beforeApply,canApply)).then(async()=>{
      if(!live.current||lifetime.current!==epoch)return;
      await new Promise(resolve=>requestAnimationFrame(resolve));
      if(pendingRestore.current?.task===task)restorePrepend();
    }).finally(()=>{
      if(pendingRestore.current?.task===task)pendingRestore.current=null;
      if(pendingPrepend.current===task)pendingPrepend.current=null;
    });
    pendingPrepend.current=task;
    return task;
  }
  return {viewportRef,contentRef,following,showLatest,history:historyStatus,loadEarlier,
    onScroll,onWheel,onKeyDown,onPointerDown,onTouchStart,onTouchMove,onTouchEnd,latest,prepend};
}
