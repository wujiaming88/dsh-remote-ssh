import {createRemoteAttachmentPreview} from './attachments-model.js';

// Native HistoricalImageCache semantics, scoped to one SessionClient/DSH Session.
// The exact authorized message route is the key: never infer ownership
// across messages from a digest. Every consumer shares one Promise and URL.
export function createSentImageLoader({load=createRemoteAttachmentPreview}={}) {
  const entries=new Map(),controller=new AbortController();let disposed=false;
  function invalidate(src) {
    const entry=entries.get(src);if(!entry)return;
    entries.delete(src);entry.resource?.dispose();
  }
  function resolve(src) {
    if(disposed)return Promise.reject(new Error('Sent image loader is disposed'));
    const cached=entries.get(src);if(cached)return cached.pending;
    const entry={current:undefined,resource:null,pending:null};entries.set(src,entry);
    entry.pending=(async()=>{
      try {
        const resource=await load(src,{signal:controller.signal});
        if(disposed||entries.get(src)!==entry){resource.dispose();throw new Error('Sent image scope was released');}
        if(resource.status!=='ready'){resource.dispose();throw new Error('Sent image is unavailable');}
        entry.resource=resource;entry.current=resource.url;return resource.url;
      } catch(error) {
        if(entries.get(src)===entry)entries.delete(src);
        throw error;
      }
    })();
    return entry.pending;
  }
  const loadImage=src=>resolve(src);
  loadImage.peek=src=>disposed?undefined:entries.get(src)?.current;
  loadImage.invalidate=invalidate;
  loadImage.dispose=()=>{
    if(disposed)return;disposed=true;controller.abort();
    for(const entry of entries.values())entry.resource?.dispose();
    entries.clear();
  };
  return loadImage;
}
