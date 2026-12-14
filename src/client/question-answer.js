// A question the Agent put — an ACP elicitation — once it is answered: the answer is drawn as the user's own message, in the user's own
// bubble, from what the person submitted and from nothing else. DSH 0.3.0-rc.1 dsh-client-ui-user-questions/src/client/QuestionReplyView.tsx:26-61
// draws an answered batch the same way — in the shared user-message surface, each question above its answer, a question left without one
// saying so — and its look is copied beside the user bubble's (native-message-view.css, `.rssh-question-answer-*`).
//
// The Host keeps no form answers in its journal (lib/acp.js, `_resolveElicitation`: they can hold credentials), so its record of an answer
// is the receipt alone. While the conversation is on screen, the page keeps what was submitted beside that receipt, and the receipt is drawn
// as this bubble in its place; read back from the journal, it is the line of the flow it always was. Declining and cancelling a question
// are recorded as lines of the flow too.
import {h} from './shared.js';
import {acpQuestionField} from './presentation.js';

const present=value=>value!==undefined&&value!==null&&value!==''&&!(Array.isArray(value)&&!value.length);
// A choice is said by the name the Agent gave it, where it gave one; several are joined; a checkbox says yes or no; a password is not shown.
const choiceName=(one,names,list)=>{const index=Array.isArray(list)?list.indexOf(one):-1;return index>=0&&names&&names[index]!==undefined?String(names[index]):String(one);};
export function answerText(field,value,t) {
  if(field.format==='password')return'••••••';
  if(field.type==='boolean')return t(value?'acp.answerYes':'acp.answerNo');
  if(Array.isArray(value))return value.map(one=>choiceName(one,field.items&&field.items.enumNames,field.items&&field.items.enum)).join(', ');
  return choiceName(value,field.enumNames,field.enum);
}
/** The rows of one submitted answer, in the form's own order: a field the person left empty is left out. */
export function answerRows(schema,content,t) {
  const properties=schema&&schema.properties||{};
  return Object.keys(properties).flatMap(key=>{
    const value=content?content[key]:undefined;if(!present(value))return[];
    const field=acpQuestionField(properties[key]);
    return[{key,title:String(field.title||key),text:answerText(field,value,t)}];
  });
}
/** The transcript with the receipt of each answered question replaced by the answer submitted for it, where the page has that answer. */
export function withQuestionAnswers(items,answers) {
  if(!answers||!answers.size)return items;
  return items.map(item=>item.type==='interaction_receipt'&&item.interaction==='question'&&item.decision==='answered'&&answers.has(item.requestId)
    ?{type:'question_answer',key:`answer:${item.requestId}`,requestId:item.requestId,sessionId:item.sessionId||'',turnId:item.turnId||'',
      parentToolCallId:item.parentToolCallId||'',seq:item.seq,lastSeq:item.lastSeq,...answers.get(item.requestId)}
    :item);
}
export function AcpQuestionAnswerBubble({item,t}) {
  const rows=answerRows(item.schema,item.content,t);
  return h('article',{className:'rssh-message rssh-native-user rssh-question-answer','aria-label':t('acp.answerLabel'),'data-question-answer':item.requestId},
    h('div',{className:'rssh-native-user-stack'},
      h('div',{className:'rssh-native-user-bubble rssh-question-answer-bubble','data-message-bubble':''},rows.length
        ?h('dl',{className:'rssh-question-answer-list'},rows.map(row=>h('div',{key:row.key},h('dt',null,row.title),h('dd',null,row.text))))
        :h('p',{className:'rssh-question-answer-list'},t('acp.answerSkipped')))));
}
