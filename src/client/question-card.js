// COPY: DSH 0.3.0-rc.2 dsh-client-ui-user-questions/src/client/QuestionComposer.tsx:143-870 (MIT;
// SHA-256 d262a5b3abcedac0602fcc6cfdf8247b9591e02cc896a9f00bc48fe1a1bca284). The native question card: a header with
// the question's short title (eyebrow) and minimize / dismiss icon buttons; a body with the question as the title
// (with the expand toggle), the detail, the option rows (number or checkbox, label, 「推荐」 badge, description with
// its expand toggle) and the inline custom answer row (an auto-growing textarea over a hidden mirror); a footer
// with the pager (previous, `1 / N`, next), the feedback line and 「跳过」 / 「下一题」 or 「提交」.
// ADAPT: the questions come from an ACP elicitation (src/client/question-model.js, never from a native pending
// question), the component is the plugin's h(...) without the app's clsx/Tooltip/Icon components (the same SVG
// shapes from native-icons.js), and there is no countdown strip or pending-question focus hold — an ACP request
// has no deadline and the Host owns the pending state. question-model.js normalizes each Agent's schema into
// the native header / heading / detail triple; an optionless Codex question uses the native framed block field. The schema's paired custom field is a field of its own, so
// it is shown as the inline row and submitted under its key; choosing an option keeps typed custom text and typing
// custom text keeps a single-select option (both are real fields of the Agent's schema, unlike the app's question
// where the two are one answer). 「跳过」 and the dismiss button decline the whole request, the ACP action the Host
// knows; there is no per-question skip that would send content the schema's `required` refuses.
import React from 'react';
import {h, ui, NativeIcon} from './shared.js';
import {initialQuestionDrafts, questionAnswered, questionContent, questionFlowValid, firstIncompleteQuestion} from './question-model.js';

// QuestionComposer.tsx:172-189: the free-text answer grows with a hidden mirror (the mirror alone sizes the grid
// row, the textarea shares its cell and stretches; past the mirror's cap the textarea scrolls).
function QuestionAnswerField({value, disabled, placeholder, ariaLabel, onChange, onKeyDown, variant = 'inline'}) {
  return h('div', {className: 'rssh-question-field ' + (variant === 'block' ? 'rssh-question-customBlock' : 'rssh-question-customInline')},
    h('div', {'aria-hidden': true, className: 'rssh-question-fieldMirror'}, String(value) + '\n'),
    h('textarea', {className: 'rssh-question-fieldInput', value: String(value), disabled, rows: 1, placeholder,
      'aria-label': ariaLabel, onChange, onKeyDown}));
}

// QuestionComposer.tsx:192-233: the custom answer row of a question with options — its selection marker beside the
// free-text field: the checkbox for a multi-select, the edit glyph in the number seat for a single-select.
function QuestionCustomRow(props) {
  const {value, multiSelect, selectedCount, disabled, t, onChange, onKeyDown} = props;
  const active = String(value) !== '';
  const className = ['rssh-question-customRow', active && 'rssh-question-customRowActive',
    !multiSelect && selectedCount > 0 && !active && 'rssh-question-customRowYielded'].filter(Boolean).join(' ');
  return h('div', {className},
    multiSelect
      ? h('span', {className: 'rssh-question-checkbox' + (active ? ' rssh-question-checkboxChecked' : ''), 'aria-hidden': 'true'},
        active ? h(NativeIcon, {name: 'check-outline', size: 12}) : null)
      : h('span', {className: 'rssh-question-number', 'aria-hidden': 'true'}, h(NativeIcon, {name: 'edit-outline', size: 12})),
    h(QuestionAnswerField, {value, disabled, placeholder: t('acp.questionCustomPlaceholder'), ariaLabel: t('acp.questionCustomAnswer'),
      onChange, onKeyDown}));
}

/**
 * The native-looking card for an ACP elicitation that `questionFlowModel` read as questions.
 * @param props - `request`, `t`, `busy`, `pending`, `flow`, `onAnswer(request, {action, content})`.
 */
export function NativeQuestionCard(props) {
  const {t, request, flow} = props;
  const questions = flow.questions;
  const busy = !!props.busy;
  const [index, setIndex] = React.useState(0);
  const [drafts, setDrafts] = React.useState(() => initialQuestionDrafts(flow));
  const [feedback, setFeedback] = React.useState('');
  const [minimized, setMinimized] = React.useState(false);
  const [expanded, setExpanded] = React.useState([]);
  const answerSurface = React.useRef(null);
  const idPrefix = React.useId();
  // Every navigation write stays in bounds and the drafts mirror the questions 1:1 (QuestionComposer.tsx:428-432).
  const at = Math.min(index, questions.length - 1);
  const question = questions[at];
  const draft = drafts[at] || {selected: [], custom: ''};
  const last = at === questions.length - 1;
  const titleId = `${idPrefix}-question-${at}`;
  const heading = String(question.heading || request.message || question.title || t('acp.question'));
  const eyebrow = question.header || '';
  const hasOptions = question.options.length > 0;
  const valid = questionFlowValid(flow, drafts);
  const answeredCurrent = questionAnswered(question, draft);

  const goTo = next => {
    setIndex(next);
    setExpanded([]);
    setFeedback('');
    if (answerSurface.current) answerSurface.current.scrollTop = 0;
  };
  const choose = option => {
    const multi = question.multiSelect === true;
    const nextDrafts = drafts.map((item, i) => i !== at ? item : multi
      ? {...item, selected: item.selected.includes(option.value) ? item.selected.filter(value => value !== option.value) : [...item.selected, option.value]}
      : {...item, selected: [option.value]});
    setDrafts(nextDrafts);
    setFeedback('');
    // QuestionComposer.tsx:533-543: a single-select choice moves on to the next question by itself.
    if (!multi && !last) goTo(at + 1);
  };
  const changeCustom = event => {
    const custom = event.target.value;
    setDrafts(current => current.map((item, i) => i === at ? {...item, custom} : item));
    setFeedback('');
  };
  const toggleExpanded = copy => {
    setExpanded(current => current.includes(copy) ? current.filter(value => value !== copy) : [...current, copy]);
  };
  const accept = () => {
    if (valid) {
      props.onAnswer(request, {action: 'accept', content: questionContent(flow, drafts)});
      return;
    }
    // QuestionComposer.tsx:552-562: an incomplete draft jumps to the first question still missing an answer.
    const missing = firstIncompleteQuestion(flow, drafts);
    if (missing >= 0 && missing !== at) goTo(missing);
    setFeedback(t('acp.questionIncomplete'));
  };
  const continueFlow = () => {
    if (!answeredCurrent) { setFeedback(t('acp.questionUnanswered')); return; }
    if (!last) { goTo(at + 1); return; }
    accept();
  };
  const decline = () => { props.onAnswer(request, {action: 'decline'}); };
  const onCustomKeyDown = event => {
    // Enter continues, Shift+Enter breaks a line; an IME composition's Enter is not an answer (QuestionComposer.tsx:613-617).
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent?.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    continueFlow();
  };
  const primaryDisabled = busy || !answeredCurrent || (last && !valid);

  return h('section', {className: 'rssh-question-card' + (minimized ? ' rssh-question-cardMinimized' : ''),
    'aria-labelledby': titleId, 'data-question-key': request.requestId || undefined},
    h('header', {className: 'rssh-question-header'},
      eyebrow || minimized ? h('div', {className: 'rssh-question-headingBlock'},
        eyebrow ? h('div', {className: 'rssh-question-eyebrow'}, eyebrow) : null,
        minimized ? h('h2', {className: 'rssh-question-title', id: titleId}, heading) : null) : null,
      h('div', {className: 'rssh-question-headerActions'},
        h('button', {type: 'button', className: 'rssh-question-iconButton', 'aria-label': t(minimized ? 'acp.questionMaximize' : 'acp.questionMinimize'),
          title: t(minimized ? 'acp.questionMaximize' : 'acp.questionMinimize'), 'aria-expanded': !minimized, disabled: busy,
          onClick: () => setMinimized(current => !current)}, h(NativeIcon, {name: minimized ? 'chevron-up-outline' : 'chevron-down-outline', size: 18})),
        h('button', {type: 'button', className: 'rssh-question-iconButton', 'aria-label': t('acp.questionCancel'), title: t('acp.questionCancel'),
          disabled: busy, onClick: decline}, h(NativeIcon, {name: 'close-outline', size: 15})))),
    minimized ? null : h(React.Fragment, null,
      h('div', {ref: answerSurface, className: 'rssh-question-body', 'data-question-scroll': ''},
        h('div', {className: 'rssh-question-questionTitle', 'data-expanded': expanded.includes('question') ? '' : undefined},
          h('h2', {className: 'rssh-question-title rssh-question-titlePreview', id: titleId}, heading),
          h('button', {type: 'button', className: 'rssh-question-iconButton rssh-question-copyToggle rssh-question-questionToggle',
            'aria-label': t(expanded.includes('question') ? 'acp.questionCollapse' : 'acp.questionExpand'),
            'aria-expanded': expanded.includes('question'), 'aria-controls': titleId, 'aria-describedby': titleId,
            onClick: () => toggleExpanded('question')},
          h(NativeIcon, {name: expanded.includes('question') ? 'chevron-up-outline' : 'chevron-down-outline', size: 16}))),
        question.detail ? h('div', {className: 'rssh-question-detail'}, question.detail) : null,
        h('div', {className: 'rssh-question-options', role: question.multiSelect === true ? 'group' : 'radiogroup', 'aria-labelledby': titleId},
          question.options.map((option, optionIndex) => {
            const selected = draft.selected.includes(option.value);
            const optionDescriptionId = `${idPrefix}-question-${at}-option-${optionIndex}-description`;
            const hasDescription = option.description.trim() !== '';
            const descriptionExpanded = expanded.includes(optionIndex);
            const optionClassName = ['rssh-question-optionRow', !busy && 'rssh-question-optionRowInteractive',
              selected && question.multiSelect !== true && 'rssh-question-optionSelected'].filter(Boolean).join(' ');
            return h('div', {key: `${option.value}-${optionIndex}`, className: optionClassName, 'data-option-row': '',
              'data-expanded': descriptionExpanded ? '' : undefined},
              h('button', {type: 'button', className: 'rssh-question-option',
                role: question.multiSelect === true ? 'checkbox' : 'radio', 'aria-checked': selected,
                'aria-label': option.label, 'aria-describedby': hasDescription ? optionDescriptionId : undefined,
                disabled: busy, onClick: () => choose(option)},
                question.multiSelect === true
                  ? h('span', {className: 'rssh-question-checkbox' + (selected ? ' rssh-question-checkboxChecked' : ''), 'aria-hidden': 'true'},
                    selected ? h(NativeIcon, {name: 'check-outline', size: 12}) : null)
                  : h('span', {className: 'rssh-question-number'}, optionIndex + 1),
                h('span', {className: 'rssh-question-optionCopy'},
                  h('span', {className: 'rssh-question-optionLine', 'data-option-line': ''},
                    h('span', {className: 'rssh-question-optionLabel'}, option.label),
                    option.recommended ? h('span', {className: 'rssh-question-badge'}, t('acp.questionRecommended')) : null),
                  hasDescription ? h('span', {id: optionDescriptionId, className: 'rssh-question-description', 'data-option-description': ''}, option.description) : null)),
              hasDescription ? h('button', {type: 'button', className: 'rssh-question-iconButton rssh-question-copyToggle rssh-question-descriptionToggle',
                'aria-label': t(descriptionExpanded ? 'acp.questionCollapse' : 'acp.questionExpand'), 'aria-expanded': descriptionExpanded,
                'aria-controls': optionDescriptionId, 'aria-describedby': optionDescriptionId,
                onClick: () => toggleExpanded(optionIndex)},
              h(NativeIcon, {name: descriptionExpanded ? 'chevron-up-outline' : 'chevron-down-outline', size: 16})) : null);
          }),
          question.custom ? (hasOptions
            ? h(QuestionCustomRow, {value: draft.custom, multiSelect: question.multiSelect === true,
              selectedCount: draft.selected.length, disabled: busy, t, onChange: changeCustom, onKeyDown: onCustomKeyDown})
            : h(QuestionAnswerField, {variant: 'block', value: draft.custom, disabled: busy,
              placeholder: t('acp.questionCustomPlaceholder'), ariaLabel: t('acp.questionCustomAnswer'),
              onChange: changeCustom, onKeyDown: onCustomKeyDown})) : null)),
      h('footer', {className: 'rssh-question-footer'},
        h('div', {className: 'rssh-question-pager'},
          h('button', {type: 'button', className: 'rssh-question-iconButton', 'aria-label': t('acp.questionPrev'),
            disabled: at === 0 || busy, onClick: () => goTo(at - 1)}, h(NativeIcon, {name: 'chevron-left-outline', size: 16})),
          h('span', {className: 'rssh-question-progress'}, `${at + 1} / ${questions.length}`),
          h('button', {type: 'button', className: 'rssh-question-iconButton', 'aria-label': t('acp.questionNext'),
            disabled: last || busy, onClick: () => goTo(at + 1)}, h(NativeIcon, {name: 'chevron-right-outline', size: 16}))),
        h('div', {className: 'rssh-question-feedback', role: 'status'}, feedback || null),
        h('div', {className: 'rssh-question-footerActions'},
          h(ui.Button, {variant: 'outline', disabled: busy, onClick: decline}, t('acp.questionSkip')),
          h(ui.Button, {variant: 'primary', disabled: primaryDisabled, onClick: continueFlow},
            props.pending ? t('acp.questionSubmitting') : last ? t('acp.questionSubmit') : t('acp.questionNextAction'))))));
}
