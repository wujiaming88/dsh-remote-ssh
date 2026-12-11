// The conversations a message refers to, where the app shows them (DSH 0.2.2-rc.5): as rows of the `@` picker under 「对话」
// (dsh-client-ui-reference, sessionCandidate: the conversation's icon, its title, and where and when), as a block above the composer for each
// one chosen (dsh-client-ui-conversation, SessionReference: the icon, the title, a way to remove it), and as one line under the sent message for
// each (dsh-client-ui-chat, RecallBody). MIT.
import React from 'react';
import {h,NativeIcon} from './shared.js';
import {sessionDescription,referenceLine,readSentReferences} from './session-reference-model.js';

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

/** Each conversation the draft refers to, as a block above the composer: its icon, its title, and a way to take it back. */
export function ComposerReferences({references,onRemove,t}) {
  return h('div',{className:'rssh-native-composer-references'},references.map(reference=>
    h('div',{key:reference.sessionId,className:'rssh-native-composer-reference'},
      h('span',{className:'rssh-native-composer-referenceIcon','aria-hidden':'true'},h(NativeIcon,{name:'message',size:16})),
      h('span',{className:'rssh-native-composer-referenceLabel'},reference.label),
      h('button',{type:'button',className:'rssh-native-composer-referenceRemove',
        'aria-label':`${t('acp.removeReference')}: ${reference.label}`,title:t('acp.removeReference'),
        onClick:()=>onRemove(reference.sessionId)},'×'))));
}

/** One line under a sent message for each conversation it referred to. */
export function SentReferences({value,t}) {
  const references=readSentReferences(value);
  return references.length?h('div',{className:'rssh-native-user-references'},references.map((reference,index)=>
    h('div',{key:index,className:'rssh-native-user-reference'},
      h('span',{className:'rssh-native-user-referenceIcon','aria-hidden':'true'},h(NativeIcon,{name:'message',size:14})),
      h('span',{className:'rssh-native-user-referenceLine'},referenceLine(reference,t))))):null;
}
