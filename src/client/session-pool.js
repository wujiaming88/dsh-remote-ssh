import {SessionClient} from './session.js';
import {ComposerSession} from './composer-session.js';

// Use immutable Host identity, not mutable title/model/permission or object identity.
export function sessionClientKey(backend) {
  return JSON.stringify([backend.sessionId,backend.workspace?.id,backend.workspace?.profileId,
    backend.workspace?.mirrorPath,backend.workspace?.remotePath,backend.cwd,backend.remoteCwd,backend.backend?.type]);
}
const differs=(a,b)=>!!(a&&b&&a!==b);
function bindingIdentity(backend,key,binding=backend.binding) {
  return {key,id:binding?.id,remotePath:binding?.remotePath,canonicalRemotePath:backend.canonicalRemotePath};
}
function changedIdentity(a,b) {
  return a.key!==b.key||['id','remotePath','canonicalRemotePath'].some(key=>differs(a[key],b[key]));
}
function retainKnown(previous,next) {
  return {...previous,...Object.fromEntries(Object.entries(next).filter(([,value])=>value!=null&&value!==''))};
}
function compatible(client,backend) {
  if(client.disposed)return false;
  const id=client.state.binding?.id||client.backend.binding?.id;
  // An established ACP id is the authoritative Session identity. Host path
  // canonicalization may refine every configured path without replacing that
  // binding; treating those refinements as a new client strands a mounted view
  // behind its loading gate. Different ids still never share a transcript.
  if(id&&backend.binding?.id)return id===backend.binding.id&&client.backend.sessionId===backend.sessionId;
  if(sessionClientKey(client.backend)!==sessionClientKey(backend))return false;
  return !differs(client.backend.canonicalRemotePath,backend.canonicalRemotePath)&&!differs(client.state.binding?.remotePath,backend.binding?.remotePath);
}

// At most `maxClients` warm subscriptions (HTTP/1.1 also needs room for prompt
// and metadata). Idle clients are suspended — their browser subscription closes
// but their projected transcript/binding is retained — so returning to a Session
// re-attaches from the cursor instead of re-running resume/history. Only the
// `maxSuspended` most recent suspended clients are kept; the Host always
// continues the remote task regardless of browser eviction.
// Bind Window timer defaults before storing them as pool instance methods.
export class SessionClientPool {
  constructor({maxClients=2,idleMs=10*60*1000,maxSuspended=32,maxSuspendedItems=60000,createClient=(backend,deps)=>new SessionClient(backend,deps),
    onTurnStart=()=>{},storage,setTimeout:later=globalThis.setTimeout.bind(globalThis),clearTimeout:cancel=globalThis.clearTimeout.bind(globalThis)}={}) {
    this.maxClients=maxClients;this.idleMs=idleMs;this.maxSuspended=maxSuspended;this.maxSuspendedItems=maxSuspendedItems;this.createClient=createClient;this.onTurnStart=onTurnStart;this.storage=storage;
    this.later=later;this.cancel=cancel;this.entries=new Map();this.suspended=new Map();this.drafts=new Map();this.identities=new Map();this.clock=0;this.disposed=false;this.listeners=new Set();this.denied=null;
  }
  /** Told when a Session's client comes to be or is retired: whoever shows something of a Session without holding it. */
  subscribe(listener){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
  notify(){for(const listener of this.listeners)listener();}
  peek(backend) {
    const entry=this.entries.get(backend.sessionId)||this.suspended.get(backend.sessionId);
    return entry&&compatible(entry.client,backend)?entry.client:null;
  }
  acquire(backend) {
    if(this.disposed)throw new Error('Remote client pool is disposed');
    let entry=this.entries.get(backend.sessionId);
    const key=sessionClientKey(backend);
    if(entry&&!compatible(entry.client,backend)){
      if(entry.leases)throw Object.assign(new Error('This Session identity changed while another view is using it. Reopen the conversation.'),{code:'binding_mismatch'});
      entry.client.composer.clear();this.drafts.delete(entry.key);
      this.evict(backend.sessionId,entry);entry=null;
    }
    if(!entry){
      // Restore a suspended client before creating a fresh one; its transcript
      // and binding are still valid, so only the HTTP subscription must resume.
      const suspended=this.suspended.get(backend.sessionId);
      if(suspended&&!compatible(suspended.client,backend)){
        suspended.client.composer.clear();this.drafts.delete(suspended.key);
        this.disposeEntry(backend.sessionId,suspended);
      }else if(suspended){
        this.suspended.delete(backend.sessionId);
        suspended.client.resume();
        entry=suspended;entry.leases=0;entry.used=0;entry.timer=null;
        this.entries.set(backend.sessionId,entry);
      }
    }
    if(!entry){
      let previous=this.identities.get(backend.sessionId);
      const identity=bindingIdentity(backend,key);
      if(previous&&changedIdentity(previous,identity)){
        this.drafts.get(previous.key)?.clear();this.drafts.delete(previous.key);previous=null;
      }
      this.identities.set(backend.sessionId,retainKnown(previous,identity));
      let composer=this.drafts.get(key);
      if(!composer){composer=new ComposerSession(backend.sessionId,this.storage);this.drafts.set(key,composer);}
      const client=this.createClient(backend,{composer,onAccessDenied:error=>this.invalidate(error),onAuthorized:()=>{this.denied=null;},
        onTurnStart:()=>this.onTurnStart(backend.sessionId),
        onBinding:snapshot=>{
          const previous=this.identities.get(backend.sessionId),next=bindingIdentity(backend,key,snapshot);
          const changed=previous&&changedIdentity(previous,next);
          if(changed)composer.clear();
          this.identities.set(backend.sessionId,retainKnown(changed?null:previous,next));
        }});
      if(this.denied)client.invalidate(this.denied);
      entry={client,key,leases:0,timer:null,used:0};this.entries.set(backend.sessionId,entry);
    }
    entry.client.backend={...backend,canonicalRemotePath:backend.canonicalRemotePath||entry.client.backend.canonicalRemotePath};entry.leases++;entry.used=++this.clock;
    this.cancel(entry.timer);entry.timer=null;this.trim();this.notify();
    let released=false;
    return {client:entry.client,release:()=>{
      if(released)return;released=true;entry.leases--;
      if(this.entries.get(backend.sessionId)!==entry||entry.leases)return;
      entry.timer=this.later(()=>this.suspend(backend.sessionId,entry),this.idleMs);
      this.trim();
    }};
  }
  trim() {
    while(this.entries.size>this.maxClients){
      const oldest=[...this.entries].filter(([,entry])=>!entry.leases).sort((a,b)=>a[1].used-b[1].used)[0];
      if(!oldest)break; // Never suspend a mounted reader; trim again when its lease ends.
      this.suspend(...oldest);
    }
  }
  // Close the subscription but keep the client (and transcript/binding) resumable.
  suspend(id,entry) {
    if(this.entries.get(id)!==entry)return;
    this.cancel(entry.timer);entry.timer=null;
    entry.client.suspend();
    this.entries.delete(id);
    this.suspended.set(id,entry);
    this.trimSuspended();
  }
  // Two budgets, because the thing actually retained is the projected
  // transcript, not a connection: a count ceiling (hard top) and an item
  // ceiling (real cost). A reader with many small Sessions keeps all of them
  // resumable; a few huge ones give way sooner. Over the item budget the
  // largest is evicted first — dropping the one that frees the most — rather
  // than the least recently used, which may be tiny.
  trimSuspended() {
    const total=()=>[...this.suspended.values()].reduce((sum,entry)=>sum+(entry.client.state.items?.length||0),0);
    const evict=([key,entry])=>{this.suspended.delete(key);this.disposeEntry(key,entry);};
    const idle=()=>[...this.suspended].filter(([,value])=>!value.leases);
    while(this.suspended.size>this.maxSuspended){
      const oldest=idle().sort((a,b)=>a[1].used-b[1].used)[0];
      if(!oldest)break; // All suspended readers are mounted; trim again when a lease ends.
      evict(oldest);
    }
    while(total()>this.maxSuspendedItems){
      const largest=idle().sort((a,b)=>(b[1].client.state.items?.length||0)-(a[1].client.state.items?.length||0))[0];
      if(!largest)break;
      evict(largest);
    }
  }
  evict(id,entry) {
    if(this.entries.get(id)!==entry)return;
    this.disposeEntry(id,entry);
  }
  disposeEntry(id,entry) {
    this.identities.set(id,retainKnown(this.identities.get(id),bindingIdentity(entry.client.backend,entry.key,entry.client.state.binding||entry.client.backend.binding)));
    this.entries.delete(id);this.suspended.delete(id);this.cancel(entry.timer);entry.client.dispose();
    // Keep only user-owned draft/uncertain-send data, never another transcript cache.
    if(!entry.client.composer.hasContent){this.drafts.delete(entry.key);this.identities.delete(id);}
    this.notify();
  }
  markClosed(sessionId,snapshot) {
    this.entries.get(sessionId)?.client.markClosed(snapshot);
    this.suspended.get(sessionId)?.client.markClosed(snapshot);
  }
  invalidate(error) {
    this.denied=error;
    for(const entry of this.entries.values())entry.client.invalidate(error);
    for(const entry of this.suspended.values())entry.client.invalidate(error);
    for(const draft of this.drafts.values())draft.clear();
  }
  // Forward a return-to-foreground to every live client. Suspended clients are
  // skipped: they have no stream to probe and resume() will reattach them.
  onVisible() {
    if(this.disposed)return;
    for(const entry of this.entries.values())entry.client.onVisible?.();
  }
  dispose() {
    if(this.disposed)return;this.disposed=true;
    for(const id of [...this.entries.keys()])this.disposeEntry(id,this.entries.get(id));
    for(const id of [...this.suspended.keys()])this.disposeEntry(id,this.suspended.get(id));
    this.drafts.clear();this.identities.clear();
  }
}
