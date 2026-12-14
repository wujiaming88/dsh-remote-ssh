import React from 'react';
import {h,NativeIcon} from './shared.js';
import {thoughtSummary} from './thought-model.js';
import {DisclosureLeading,RunningText,requestReadingIntent} from './disclosure.js';

export function AcpThought({item,t,running=false,showPreview=true,renderFactorySlot}) {
  const [open,setOpen]=React.useState(false),[mounted,setMounted]=React.useState(false);
  const id=React.useId(),trigger=React.useRef(null);
  React.useLayoutEffect(()=>{if(open)setMounted(true);requestReadingIntent(trigger.current,true);},[open]);
  const summary=thoughtSummary(item.text,running);
  const label=t('acp.thought');
  // DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/ReasoningRow.tsx:68-77,94: while the thought runs its summary is swept by the app's
  // TextShimmer (RunningText here, styles.css) and the word 「运行中」 is given to screen readers only, in a hidden span outside the row's
  // button — the row's own accessible name comes from its aria-label, so a hidden word inside it would not be read.
  return h('section',{className:'rssh-thought','data-running':running?'':undefined,'data-open':open?'':undefined},
    running?h('span',{className:'rssh-flow-sr'},t('acp.running')):null,
    h('button',{ref:trigger,type:'button',className:'rssh-thought-toggle','aria-expanded':open,'aria-controls':id,
      'aria-label':`${label} · ${t(open?'acp.hide':'acp.show')}`,onClick:event=>{requestReadingIntent(event.currentTarget);setOpen(value=>!value);}},
      h(DisclosureLeading,{icon:h(NativeIcon,{name:'thought',size:14,className:'rssh-thought-icon'})}),
      h('span',{className:'rssh-thought-title'},label),
      !open&&summary&&(running||showPreview)?h(React.Fragment,null,h('span',{className:'rssh-thought-separator','aria-hidden':true}),
        h('span',{className:'rssh-thought-summary','data-streaming':running?'':undefined,title:summary},running?h(RunningText,{shimmer:true,pieces:summary}):summary)):null),
    // The body is drawn by the app's own view of reasoning. A surface that was not given that view — it is handed
    // to a component by the app, and a surface can forget to pass it on — shows the words as the Agent wrote them:
    // a thought that cannot be opened must not take the whole conversation down with it.
    h('div',{id,hidden:!open,className:'rssh-thought-body'},open||mounted?
      (typeof renderFactorySlot==='function'?renderFactorySlot('conversation.chat.reasoning.content',{text:item.text,running})
        :h('div',{className:'rssh-native-markdown rssh-thought-plain'},item.text)):null));
}
