// Event-driven history admission; no DOM, polling or automatic prompt execution.
// Legacy fixed-pixel edge, kept for callers that pass no viewport height.
export const HISTORY_EDGE=160;
// Native DSH prefetches history once the reader is within two viewport heights
// of the top (use-chat-viewport confirmHistoryStart). A fixed 160px edge made
// the reader scroll almost a whole page back after every prepend before the
// next page could even be requested.
export const HISTORY_VIEWPORTS=2;
export const historyEdge=metrics=>metrics&&metrics.clientHeight>0?metrics.clientHeight*HISTORY_VIEWPORTS:HISTORY_EDGE;
export function scrollBoxConsumesUpward({scrollHeight,clientHeight,scrollTop,overflowY,overscrollBehaviorY}) {
  return /^(auto|scroll)$/.test(overflowY)&&
    (overscrollBehaviorY==='contain'||overscrollBehaviorY==='none'||scrollHeight>clientHeight&&scrollTop>0);
}


export class HistoryPager {
  constructor({getPage,load,changed,maxBurst=1,maxFill=3,maxChain=6}) {
    this.getPage=getPage;this.load=load;this.changed=changed;this.maxBurst=maxBurst;this.maxFill=maxFill;
    // Continuous paging is bounded per chain: one reader gesture may chain at
    // most `maxChain` pages (~18 turns) before the reader must gesture again.
    // Without this, a viewport whose content grows slower than pages arrive
    // would page forever inside the prefetch zone.
    this.maxChain=maxChain;this.chain=0;
    this.active=false;this.identity=null;this.epoch=0;this.pending=null;this.budget=0;this.fillBudget=0;
    this.state={loading:false,error:null};
  }
  publish(patch) {this.state={...this.state,...patch};this.changed(this.state);}
  activate(active,identity) {
    this.epoch++;this.active=active;this.identity=identity;this.pending=null;this.budget=0;this.fillBudget=0;this.chain=0;
    this.publish({loading:false,error:null});
  }
  pause() {this.budget=0;this.fillBudget=0;this.chain=0;}
  check(metrics,{gesture=false,retry=false}={}) {
    if(!this.active)return Promise.resolve();
    const page={...this.getPage()};
    if(!page?.ready||page.identity!==this.identity||!page.hasEarlier)return Promise.resolve();
    if(gesture||retry){this.budget=this.maxBurst;this.fillBudget=Math.max(0,this.maxFill-1);this.chain=0;}
    if(this.pending)return this.pending;
    const fill=!!metrics&&metrics.clientHeight>0&&metrics.scrollHeight<=metrics.clientHeight&&this.fillBudget>0;
    // `chain` is the single bound on pages per reader gesture. It must gate the
    // guard itself, not just the re-arm: otherwise the short-viewport `fill`
    // channel and the `budget` channel each admit pages and the chain runs to
    // maxChain + maxFill instead of maxChain.
    if(!metrics||metrics.clientHeight<=0||metrics.scrollTop>historyEdge(metrics)||this.chain>=this.maxChain||!this.budget&&!fill||this.state.error&&!retry)return Promise.resolve();
    if(!Number.isSafeInteger(page.beforeSeq)||page.beforeSeq<1){
      this.publish({error:{code:'history_no_progress'}});return Promise.resolve();
    }
    const epoch=this.epoch;if(this.budget)this.budget--;else this.fillBudget--;
    // Lock before any awaited work, including the anchor capture/load wrapper.
    const task=Promise.resolve().then(()=>{
      if(!this.active||epoch!==this.epoch)return;
      this.publish({loading:true,error:null});
      return this.load(page);
    }).then(()=>{
      if(!this.active||epoch!==this.epoch)return;
      const next=this.getPage();
      if(next?.identity===page.identity&&next.hasEarlier&&(!Number.isSafeInteger(next.beforeSeq)||next.beforeSeq>=page.beforeSeq)){
        this.publish({error:{code:'history_no_progress'}});return;
      }
      // Continuous paging. The prepend resizes the scrollport, which re-enters
      // check() through ResizeObserver. Re-arm exactly one page so that check
      // can load the next one while the reader is still inside the prefetch
      // zone — mirroring native DSH, where every content resize re-runs the
      // history check. The scrollTop guard below still ends the chain the
      // moment the reader has scrolled far enough from the top.
      this.chain++;
      if(next?.identity===page.identity&&next.hasEarlier&&this.chain<this.maxChain)this.budget=Math.max(this.budget,1);
    }).catch(error=>{
      if(this.active&&epoch===this.epoch)this.publish({error:{code:error.code||'history_failed',message:error.message}});
    }).finally(()=>{
      if(this.pending!==task)return;
      this.pending=null;
      if(this.active)this.publish({loading:false});
    });
    this.pending=task;return task;
  }
}
