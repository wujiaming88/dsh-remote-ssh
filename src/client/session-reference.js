// The conversations a message refers to, where the app shows them (DSH 0.2.2-rc.5): as rows of the `@` picker under 「对话」
// (dsh-client-ui-reference, sessionCandidate: the conversation's icon, its title, and where and when), as a block above the composer for each
// one chosen (dsh-client-ui-conversation, SessionReference: the icon, the title, a way to remove it), and as one line under the sent message for
// each (dsh-client-ui-chat, RecallBody). MIT.
import React from 'react';
import {h,NativeIcon} from './shared.js';
import {sessionDescription,recallParts,readSentReferences} from './session-reference-model.js';

/**
 * The 「对话」 rows of the `@` panel, after its files.
 * @param candidates  what readCandidates answered
 * @param offset      the flat index of the first row: the panel's files come first
 * @param active      the flat index of the highlighted row
 */
export function SessionRows({candidates,offset,active,onPick,onHover,now,home,t}) {
  return h(React.Fragment,null,
    h('div',{className:'rssh-cmd-section-title',role:'presentation'},t('acp.sectionSessions')),
    candidates.map((candidate,index)=>h('button',{key:candidate.sessionId,type:'button','data-index':offset+index,
      className:'ra-acp-cmd-sessionRow'+(offset+index===active?' ra-acp-command-selected':''),
      'aria-current':offset+index===active?'true':undefined,title:candidate.title,
      // mousedown, as the app's menu takes a pick, so that the composer keeps its focus; a click that comes without one — a
      // touch, a screen reader's activation — picks as well.
      onMouseDown:event=>{event.preventDefault();onPick(candidate);},onClick:()=>onPick(candidate),onMouseMove:()=>onHover(offset+index)},
      h('span',{className:'ra-acp-cmd-sessionIcon','aria-hidden':'true'},h(NativeIcon,{name:'message',size:14})),
      h('span',{className:'ra-acp-cmd-sessionName'},candidate.title),
      h('span',{className:'ra-acp-cmd-sessionDetail'},sessionDescription(candidate,{now,home},t)))));
}

/**
 * Each conversation the draft refers to, as a block above the composer: its icon, its title, and a way to take it back. One the Host said it could
 * not read when the message was sent (`failed`, by id — its own word, with the reason said where the message is written), or one it no longer
 * lists (`gone`, by id), is marked in the app's colour for a warning and says so in a note; it can be taken out as any other.
 */
export function ComposerReferences({references,gone=[],failed=[],onRemove,t}) {
  const note=reference=>failed.includes(reference.sessionId)?t('acp.referenceUnreadableNote'):gone.includes(reference.sessionId)?t('acp.referenceGone'):'';
  return h('div',{className:'rssh-native-composer-references'},references.map(reference=>{
    const said=note(reference);
    return h('div',{key:reference.sessionId,className:'rssh-native-composer-reference'+(said?' rssh-native-composer-referenceUnreadable':'')},
      h('span',{className:'rssh-native-composer-referenceIcon','aria-hidden':'true'},h(NativeIcon,{name:'message',size:16})),
      h('span',{className:'rssh-native-composer-referenceLabel'},reference.label),
      h('button',{type:'button',className:'rssh-native-composer-referenceRemove',
        'aria-label':`${t('acp.removeReference')}: ${reference.label}`,title:t('acp.removeReference'),
        onClick:()=>onRemove(reference.sessionId)},'×'),
      said?h('span',{className:'rssh-native-composer-referenceNote',role:'status'},said):null);
  }));
}

/**
 * Under a sent message, as the app draws what it recalled for one (dsh-client-ui-chat's ContextInjectionRow and RecallBody): one line that opens —
 * the conversation's mark, 「跨会话召回」 and the conversations' titles — and, opened, one line for each conversation. A line's parts are each a
 * whole — a title, a count — so that a narrow window wraps between them and never inside a number.
 */
export function SentReferences({value,t}) {
  const references=readSentReferences(value);
  const [open,setOpen]=React.useState(false),listId=React.useId();
  if(!references.length)return null;
  return h('div',{className:'rssh-native-user-references'+(open?' rssh-native-user-referenceOpen':'')},
    h('button',{type:'button',className:'rssh-native-user-referenceToggle','aria-expanded':open,'aria-controls':open?listId:undefined,
      onClick:()=>setOpen(value=>!value)},
      h('span',{className:'rssh-native-user-referenceIcon','aria-hidden':'true'},h(NativeIcon,{name:'message',size:14})),
      h('span',{className:'rssh-native-user-referenceTitle'},t('acp.sessionRecall')),
      h('span',{className:'rssh-native-user-referenceSep','aria-hidden':'true'},' · '),
      h('span',{className:'rssh-native-user-referenceLabels'},references.map(reference=>reference.label).join(', ')),
      h(NativeIcon,{name:'chevron-down',size:14,className:'rssh-native-user-referenceChevron'})),
    open?h('ul',{id:listId,className:'rssh-native-user-recalls'},references.map((reference,index)=>
      h('li',{key:index,className:'rssh-native-user-recall'},
        h('span',{className:'rssh-native-user-recallLabel'},reference.label),
        recallParts(reference,t).map((part,at)=>h('span',{key:at,className:'rssh-native-user-recallPart'},part))))):null);
}
