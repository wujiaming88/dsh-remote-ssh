// COPY/ADAPTATION: DSH 0.2.2-rc.5 ui-chat MessageItem/UserContent,
// AssistantMarkdown and MessageIconActions. See docs/NATIVE_UI.md and MIT notice.
// These are props-only view seats, not imports of Host Session stores. The ACP
// adapter owns identity, streaming, attachments, source notices and copy text.
// Missing timestamps/fork capabilities are omitted, never synthesized. The
// existing safe Markdown/CopyButton implementations supply their content slots.
import React from 'react';
import {quotedParts} from './quote-bridge.js';
import {h,ui,NativeIcon} from './shared.js';
import {turnUsageRows,turnUsageText} from './message-meta-model.js';
import {dismissUsagePopover} from './usage.js';

export function NativeMessageActions({clock,children}) {
  return h('div',{className:'rssh-native-message-actions','data-clock':clock},children);
}
export function NativeMessageCopy({text,labels,iconOnly=true}) {
  return h(ui.CopyButton,{text,labels,iconOnly,
    className:iconOnly?'rssh-native-message-action':'rssh-native-message-extra'});
}
export function NativeMessageUsage({tokens,usage,label,title,hint,labels,t}) {
  const [open,setOpen]=React.useState(false);
  // The app draws its usage pill only for a Turn whose tokens it has (TurnTailNodeView.tsx:75-77) and its dialog lists a field only when it was
  // reported (TurnUsagePanel.tsx:68-94, message-meta-model.js turnUsageRows): with nothing reported there is no pill and no row with a dash.
  if(!usage||tokens===null)return null;
  const total=turnUsageText(usage);
  const content=[h(NativeIcon,{key:'icon',name:'usage',size:15,'aria-hidden':true}),h('span',{key:'text'},`${label} ${tokens} tok`)];
  const rows=turnUsageRows(usage,labels);
  // Only the total was reported: the reading stands as it is, with no dialog of details to open (as a dock pill without a timed figure is, usage.js).
  if(!rows.length)return h('span',{className:'rssh-native-message-meta rssh-native-message-usage',title:hint,'aria-label':`${title}: ${total}`},content);
  const trigger=h('button',{type:'button',className:'rssh-native-message-meta rssh-native-message-usage rssh-turn-usage-trigger',
    title:hint,'aria-label':`${title}: ${total}`,'aria-haspopup':'dialog','aria-expanded':open,
    onKeyDown:event=>dismissUsagePopover(event,open,()=>setOpen(false)),
    onClick:()=>setOpen(value=>!value)},content);
  return h(ui.Menu,{open,onClose:()=>setOpen(false),autoFocus:false,role:'dialog',align:'end',
    className:'rssh-turn-usage-panel','aria-label':title,anchor:trigger},
    h('section',{className:'rssh-turn-usage-card'},
      h('div',{className:'rssh-turn-usage-header'},
        h('span',{className:'rssh-turn-usage-icon'},h(NativeIcon,{name:'usage',size:14,'aria-hidden':true})),
        h('span',{className:'rssh-turn-usage-heading'},title),
        h('span',{className:'rssh-turn-usage-total'},total)),
      h('div',{className:'rssh-turn-usage-rule','aria-hidden':true}),
      h('dl',{className:'rssh-turn-usage-rows'},rows.map(([name,value],index)=>h('div',{className:'rssh-turn-usage-row',key:index},
        h('dt',null,name),h('dd',{className:name===labels.model?'rssh-turn-usage-route':undefined},value))))));
}
export function NativeMessageTime({time,dateTime,label}) {
  if(!time)return null;
  return h('time',{className:'rssh-native-message-meta rssh-native-message-time',dateTime,
    title:label,'aria-label':label?`${label} ${time}`:undefined},time);
}
// What a message quotes is drawn as a card above what its user wrote, as it stood above the composer when it was sent;
// the lines that mark it in the text, which the Agent reads as a quotation, are not shown.
function UserQuote({text,index}) {
  return h('blockquote',{key:'quote-'+index,className:'rssh-native-user-quote',title:text},
    h('span',{className:'rssh-native-user-quoteMark','aria-hidden':true},'“'),
    h('span',{className:'rssh-native-user-quoteText'},text));
}
// `references`: one line under the message for each conversation it referred to (session-reference.js).
// `delivery` is the line under the bubble (「已排队，下一轮发送」); `deliveryHint`, where there is one, is the sentence that says why, as its hover text.
export function NativeUserMessage({label,text,attachments,references,delivery,deliveryHint,source,actions,latest=false,pending=false}) {
  const quoted=quotedParts(text).filter(part=>part.quoted);
  // A message that quotes nothing is shown as it was, as every message was before.
  const own=quoted.length?quotedParts(text).filter(part=>!part.quoted).map(part=>part.text.trim()).join('\n\n'):text;
  return h('article',{className:'rssh-message rssh-native-user','aria-label':label,
    'data-actions-reveal':latest?'always':'hover','data-pending-steering':pending?'':undefined},
    source,
    h('div',{className:'rssh-native-user-stack'},
      attachments,
      quoted.map((part,index)=>UserQuote(part,index)),
      own?h('div',{className:'rssh-native-user-bubble','data-message-bubble':'','data-text-interaction-source':''},own):null,
      references,
      delivery?h('span',{className:'rssh-message-delivery',title:deliveryHint||undefined},delivery):null),
    actions);
}
// `latest`: the reply closes the last Turn, as the app's `endsWithResponse` has it (TurnTailNodeView.tsx:36-42) — then its row of actions is
// always in reach (`data-actions-reveal='always'`, :62); under any earlier reply the row waits for hover or focus, as before.
// `interrupted`, when the reply was cut off, is {text, hint} (turn-summary-model.js turnEndBadge): the badge shows the one word; the hint, if the
// Host recorded why, is its hover text.
export function NativeAssistantMessage({label,streaming=false,source,body,actions,interrupted,latest=false}) {
  return h('article',{className:'rssh-message rssh-native-assistant','aria-label':label,
    'data-streaming':streaming?'':undefined,'data-actions-reveal':latest?'always':'hover'},
    source,
    h('div',{className:'rssh-native-assistant-body'},body,
      interrupted?h('span',{className:'rssh-native-assistant-stopped',title:interrupted.hint||undefined},interrupted.text):null),
    actions?h('div',{className:'rssh-native-assistant-footer'},actions):null);
}
