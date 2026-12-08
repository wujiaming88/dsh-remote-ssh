import React from 'react';
import {h,NativeIcon} from './shared.js';
import {thoughtSummary} from './thought-model.js';
import {DisclosureLeading,requestReadingIntent} from './disclosure.js';

export function AcpThought({item,t,running=false,showPreview=true,renderFactorySlot}) {
  const [open,setOpen]=React.useState(false),[mounted,setMounted]=React.useState(false);
  const id=React.useId(),trigger=React.useRef(null);
  React.useLayoutEffect(()=>{if(open)setMounted(true);requestReadingIntent(trigger.current,true);},[open]);
  const summary=thoughtSummary(item.text,running);
  const label=t('acp.thought');
  return h('section',{className:'rssh-thought','data-running':running?'':undefined,'data-open':open?'':undefined},
    h('button',{ref:trigger,type:'button',className:'rssh-thought-toggle','aria-expanded':open,'aria-controls':id,
      'aria-label':`${label} · ${t(open?'acp.hide':'acp.show')}`,onClick:event=>{requestReadingIntent(event.currentTarget);setOpen(value=>!value);}},
      h(DisclosureLeading,{icon:h(NativeIcon,{name:'thought',size:14,className:'rssh-thought-icon'})}),
      h('span',{className:'rssh-thought-title'},label),
      !open&&summary&&(running||showPreview)?h(React.Fragment,null,h('span',{className:'rssh-thought-separator','aria-hidden':true}),
        h('span',{className:'rssh-thought-summary',title:summary},summary)):null,
      running?h('span',{className:'rssh-flow-status','data-active':''},t('acp.running')):null),
    // The body is drawn by the app's own view of reasoning. A surface that was not given that view — it is handed
    // to a component by the app, and a surface can forget to pass it on — shows the words as the Agent wrote them:
    // a thought that cannot be opened must not take the whole conversation down with it.
    h('div',{id,hidden:!open,className:'rssh-thought-body'},open||mounted?
      (typeof renderFactorySlot==='function'?renderFactorySlot('conversation.chat.reasoning.content',{text:item.text,running})
        :h('div',{className:'rssh-native-markdown rssh-thought-plain'},item.text)):null));
}
