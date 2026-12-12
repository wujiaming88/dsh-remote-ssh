// Mirrors the native ordinary-session composer posture: empty + running uses
// the primary Stop; a draft follows Queue/Steer; unacknowledged Send retains an
// independent interrupt control. While only a turn of the Agent's own runs
// (`personRunning`, events.js) nothing can be queued behind it or steered into
// it: Stop is still there, and a draft is a prompt, as when nothing runs.
export function composerControls({running,personRunning=running,draft='',quotes=[],attachments=[],references=[],sending=false,readingFiles=false,busy='',status,mode='queue',pendingKind,disabled=false}) {
  // A draft that refers to conversations is not empty, as one that quotes text or carries files is not.
  const empty=!draft.trim()&&!quotes.length&&!attachments.length&&!references.length;
  const primaryStops=!!running&&!sending&&empty;
  return {
    primaryStops,
    independentStop:!!running&&!!sending,
    stopping:busy==='acpCancel',
    primaryDisabled:disabled||(primaryStops?!!busy:sending||readingFiles||!!busy||empty),
    label:primaryStops?(busy==='acpCancel'?'acp.stopping':'acp.stop'):sending?'acp.sending':pendingKind?'acp.retrySubmission':personRunning?(mode==='steer'?'acp.steer':'acp.queue'):'acp.send',
  };
}
