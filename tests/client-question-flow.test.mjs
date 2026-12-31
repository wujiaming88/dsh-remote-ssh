// The ACP elicitation read as the app's own question flow (src/client/question-model.js) and the source shape of the native
// question card: which schemas become questions (and which stay with the generic form), the recommended-label rule, the
// draft/content/validation rules the card submits with, and the copied CSS/component provenance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseRecommendedLabel, questionFlowModel, initialQuestionDrafts, questionAnswered, questionContent, questionFlowValid, firstIncompleteQuestion}
  from '../src/client/question-model.js';

const source = name => readFileSync(new URL('../src/client/' + name, import.meta.url), 'utf8');
const flowOf = (properties, required, more = {}) => questionFlowModel({requestedSchema: {type: 'object', properties, ...(required ? {required} : {}), ...more}});

test('a label that ends in the app\u2019s recommendation wording is badged and shown without it', () => {
  assert.deepEqual(parseRecommendedLabel('飞书新文档 (Recommended)'), {label: '飞书新文档', recommended: true});
  assert.deepEqual(parseRecommendedLabel('地铁线路图风 （推荐）'), {label: '地铁线路图风', recommended: true});
  assert.deepEqual(parseRecommendedLabel('plan (recommended)'), {label: 'plan', recommended: true});
  assert.deepEqual(parseRecommendedLabel('option（Recommended）'), {label: 'option', recommended: true});
  assert.deepEqual(parseRecommendedLabel('plain'), {label: 'plain', recommended: false});
  assert.deepEqual(parseRecommendedLabel('Recommended plan'), {label: 'Recommended plan', recommended: false}, 'only a trailing recommendation is a badge');
  assert.deepEqual(parseRecommendedLabel('a (推荐) suffix'), {label: 'a (推荐) suffix', recommended: false});
  assert.deepEqual(parseRecommendedLabel(undefined), {label: 'undefined', recommended: false});
});

test('an elicitation is a native question flow only when every field is a choice or its paired custom text', () => {
  for (const request of [undefined, null, {}, {requestedSchema: null}, {requestedSchema: []}, {requestedSchema: {}},
    {requestedSchema: {properties: {}}}, {requestedSchema: {properties: []}},
    {requestedSchema: {properties: {name: {type: 'string'}}}}, {requestedSchema: {properties: {n: {type: 'number'}}}},
    {requestedSchema: {properties: {flag: {type: 'boolean'}}}}, {requestedSchema: {properties: {when: {type: 'object'}}}},
    {requestedSchema: {properties: {tags: {type: 'array', items: {type: 'string'}}}}},
    {requestedSchema: {properties: {tags: {type: 'array', items: {type: 'string', enum: [1, 2]}}}}},
    {requestedSchema: {properties: {pick: {type: 'string', enum: [1, 2]}}}}]) {
    assert.equal(questionFlowModel(request), null, JSON.stringify(request));
  }
  assert.equal(flowOf({pick: {type: 'string', enum: ['a', 'b']}, n: {type: 'number'}}), null, 'a number is a form field, not an option');
  assert.equal(flowOf({pick: {type: 'string', enum: ['a', 'b']}, note: {type: 'string', title: 'Note'}}), null, 'an unpaired plain text field is not a custom answer');
  assert.equal(flowOf({pick: {type: 'string', enum: ['a', 'b']}, pick_custom: {type: 'number'}}), null, 'a non-text companion is not a custom answer');
  assert.equal(flowOf({one: {type: 'string', enum: ['a']}, two: {type: 'string', enum: ['b']}, other: {type: 'string', title: 'Other'}}), null,
    'an "Other" text field beside two choices is ambiguous and stays with the generic form');
  assert.equal(flowOf({q: {type: 'string', enum: []}, other: {type: 'string', title: 'Other'}}), null, 'an empty enum offers no choices');
  const legacy = questionFlowModel({schema: {properties: {pick: {type: 'string', enum: ['a', 'b']}}}});
  assert.equal(legacy.questions[0].key, 'pick', 'the legacy schema key is read too');
});

test('the custom field pairs by the Agent\u2019s name first, then by an unambiguous "Other" title, and its own description and default are kept', () => {
  const named = flowOf({question_0: {type: 'string', title: '查看方式', oneOf: [{const: 'feishu', title: '飞书新文档 (Recommended)', description: '在线文档'}, {const: 'self', title: '我自己打开文件'}]},
    question_0_custom: {type: 'string', title: 'Other', description: 'Type your own answer, or add a note to the option you chose above (optional).', default: 'note'}});
  assert.ok(named); const question = named.questions[0];
  assert.equal(named.questions.length, 1, 'the custom field is not a question of its own');
  assert.deepEqual(question.options, [
    {value: 'feishu', label: '飞书新文档', recommended: true, description: '在线文档'},
    {value: 'self', label: '我自己打开文件', recommended: false, description: ''}]);
  assert.deepEqual(question.custom, {key: 'question_0_custom', required: false, initial: 'note', description: 'Type your own answer, or add a note to the option you chose above (optional).'});
  assert.equal(question.title, '查看方式'); assert.equal(question.description, ''); assert.equal(question.required, false);
  assert.deepEqual(question.initial, ['feishu'], 'the recommended first option is the starting answer');
  assert.deepEqual(initialQuestionDrafts(named), [{selected: ['feishu'], custom: 'note'}]);

  const suffixed = flowOf({q: {type: 'string', enum: ['x']}, q_other: {type: 'string'}});
  assert.equal(suffixed.questions[0].custom.key, 'q_other');
  const titled = flowOf({q: {type: 'string', title: 'Q', description: 'The question', enum: ['x', 'y']}, extra: {type: 'string', title: ' 其他 '}});
  assert.equal(titled.questions[0].custom.key, 'extra');
  assert.equal(titled.questions[0].description, 'The question');
  const english = flowOf({q: {type: 'string', enum: ['x']}, extra: {type: 'string', title: 'OTHER'}});
  assert.equal(english.questions[0].custom.key, 'extra');
  const noCustom = flowOf({q: {type: 'string', enum: ['x']}});
  assert.equal(noCustom.questions[0].custom, null);
  // An array of string choices is a multi-select question; its options come from the items.
  const multi = flowOf({pick: {type: 'array', title: 'Pick some', items: {anyOf: [{const: 'dark', title: '深色终端风'}, {const: 'metro', title: '地铁线路图风 （推荐）'}, {const: 'none', title: '都不要'}]}},
    pick_custom: {type: 'string', title: 'Other'}});
  assert.equal(multi.questions[0].multiSelect, true);
  assert.deepEqual(multi.questions[0].options.map(option => [option.value, option.label, option.recommended]), [['dark', '深色终端风', false], ['metro', '地铁线路图风', true], ['none', '都不要', false]]);
  assert.deepEqual(multi.questions[0].initial, ['metro'], 'every recommended multi-select option starts selected');
  assert.equal(multi.questions[0].custom.key, 'pick_custom');
});


test('Codex AskUserQuestion fields become native questions: full title, short header, options, notes and optionless text', () => {
  const request = {
    message: 'Codex needs your input to continue.',
    requestedSchema: { type: 'object', required: ['deliverable', 'perspective'], properties: {
      deliverable: { type: 'string', title: '你希望最终交付物是什么形式？', description: '交付形式',
        oneOf: [
          { const: '调研报告 (Recommended)', title: '调研报告 (Recommended)', description: '输出结构化中文报告' },
          { const: '演示文稿', title: '演示文稿', description: '按汇报节奏组织' } ],
        _meta: { codex: { isOther: true, isSecret: false } } },
      deliverable_note: { type: 'string', title: 'Additional answer or note',
        _meta: { codex: { questionId: 'deliverable', role: 'user_note', isSecret: false }, _askUserQuestionCustomAnswer: true } },
      perspective: { type: 'string', title: '这次调研更偏向哪种视角？', description: '调研视角',
        oneOf: [
          { const: '工程+产业全景 (Recommended)', title: '工程+产业全景 (Recommended)', description: '兼顾技术与产业' },
          { const: '技术流程深挖', title: '技术流程深挖', description: '拆解技术细节' } ],
        _meta: { codex: { isOther: true, isSecret: false } } },
      perspective_note: { type: 'string', title: 'Additional answer or note',
        _meta: { codex: { questionId: 'perspective', role: 'user_note', isSecret: false } } },
    } },
  };
  const flow = questionFlowModel(request);
  assert.ok(flow, 'Codex\u2019s fields are read as a native question flow');
  assert.equal(flow.questions.length, 2, 'the two note fields are not questions of their own');
  const first = flow.questions[0];
  assert.equal(first.heading, '你希望最终交付物是什么形式？', 'the field title is the full question, not the generic request message');
  assert.equal(first.header, '交付形式', 'the field description is the short header');
  assert.equal(first.detail, '', 'and not repeated as supporting detail');
  assert.deepEqual(first.options.map(option => [option.value, option.label, option.recommended]), [
    ['调研报告 (Recommended)', '调研报告', true], ['演示文稿', '演示文稿', false]]);
  assert.deepEqual(first.initial, ['调研报告 (Recommended)'], 'the recommended const value is preselected');
  assert.equal(first.custom.key, 'deliverable_note');
  assert.equal(first.custom.required, false);
  assert.equal(flow.questions[1].custom.key, 'perspective_note');
  assert.deepEqual(initialQuestionDrafts(flow), [
    { selected: ['调研报告 (Recommended)'], custom: '' },
    { selected: ['工程+产业全景 (Recommended)'], custom: '' },
  ]);
  assert.deepEqual(questionContent(flow, [
    { selected: ['调研报告 (Recommended)'], custom: '补充说明' },
    { selected: ['工程+产业全景 (Recommended)'], custom: '' },
  ]), { deliverable: '调研报告 (Recommended)', deliverable_note: '补充说明', perspective: '工程+产业全景 (Recommended)' },
  'the answer keeps the schema\u2019s const values and sends the note under its own key');
  assert.equal(questionFlowValid(flow, [{ selected: ['调研报告 (Recommended)'], custom: '' }, { selected: ['工程+产业全景 (Recommended)'], custom: '' }]), true);
  assert.equal(firstIncompleteQuestion(flow, [{ selected: [], custom: '' }, { selected: [], custom: '' }]), 0);

  // Codex names a note field by questionId even when its key has no _note suffix.
  const renamed = flowOf({
    q: { type: 'string', title: 'Q', oneOf: [{ const: 'a', title: 'A' }], _meta: { codex: { isOther: true } } },
    note: { type: 'string', title: 'Additional answer or note', _meta: { codex: { questionId: 'q', role: 'user_note' } } },
  }, ['q']);
  assert.equal(renamed.questions[0].custom.key, 'note');
  // A schema without Codex metadata still pairs an _note suffix by its title.
  const suffixed = flowOf({
    q: { type: 'string', title: 'Q', oneOf: [{ const: 'a', title: 'A' }] },
    q_note: { type: 'string', title: 'Additional answer or note' },
  }, ['q']);
  assert.equal(suffixed.questions[0].custom.key, 'q_note');

  const claudeAir = questionFlowModel({ message: 'Which?', requestedSchema: { properties: {
    q: { type: 'string', title: 'Header', oneOf: [{ const: 'a', title: 'A' }] },
    q_custom: { type: 'string', title: 'Other', _meta: { _askUserQuestionCustomAnswer: true } },
  } } });
  assert.equal(claudeAir.questions[0].heading, 'Which?', 'the legacy custom-answer key alone does not turn Claude into Codex');
  assert.equal(claudeAir.questions[0].header, 'Header');

  const free = flowOf({
    goal: { type: 'string', title: '你的目标是什么？', description: '目标', _meta: { codex: { isOther: true, isSecret: false } } },
  }, ['goal']);
  assert.ok(free, 'an optionless Codex question is still a native question');
  const open = free.questions[0];
  assert.equal(open.heading, '你的目标是什么？'); assert.equal(open.header, '目标');
  assert.deepEqual(open.options, []); assert.equal(open.multiSelect, false);
  assert.deepEqual(open.custom, { key: 'goal', required: true, initial: '', description: '' });
  assert.deepEqual(initialQuestionDrafts(free), [{ selected: [], custom: '' }]);
  assert.equal(questionFlowValid(free, [{ selected: [], custom: '' }]), false);
  assert.equal(questionFlowValid(free, [{ selected: [], custom: '做一份调研' }]), true);
  assert.deepEqual(questionContent(free, [{ selected: [], custom: '做一份调研' }]), { goal: '做一份调研' });
  assert.equal(firstIncompleteQuestion(free, [{ selected: [], custom: '' }]), 0);
  assert.equal(questionAnswered(open, { selected: [], custom: '做一份调研' }), true);
});

test('the starting selection follows a schema default when there is one, otherwise the recommended options as the app picks them', () => {
  assert.deepEqual(flowOf({q: {type: 'string', enum: ['a', 'b']}}).questions[0].initial, []);
  assert.deepEqual(flowOf({q: {type: 'string', enum: ['a', 'b']}, keep: {type: 'string', title: 'Other'}}).questions[0].initial, [], 'a recommended second option alone is not preselected');
  assert.deepEqual(flowOf({q: {type: 'string', title: 'Q', oneOf: [{const: 'a', title: 'A'}, {const: 'b', title: 'B (Recommended)'}]}}).questions[0].initial, []);
  assert.deepEqual(flowOf({q: {type: 'string', enum: ['a', 'b'], default: 'b'}}).questions[0].initial, ['b']);
  assert.deepEqual(flowOf({q: {type: 'string', title: 'Q', oneOf: [{const: 'a', title: 'A (Recommended)'}, {const: 'b', title: 'B'}], default: 'missing'}}).questions[0].initial, ['a'], 'an unknown default falls back to the recommendation');
  assert.deepEqual(flowOf({q: {type: 'array', items: {type: 'string', enum: ['a', 'b']}, default: ['b', 'missing']}}).questions[0].initial, ['b']);
  assert.deepEqual(flowOf({q: {type: 'array', items: {type: 'string', enum: ['a', 'b']}, default: 'b'}}).questions[0].initial, [], 'a non-list default on a multi-select is ignored');
  const customDefault = flowOf({q: {type: 'string', enum: ['a']}, q_custom: {type: 'string', default: '  keep me '}}).questions[0].custom;
  assert.equal(customDefault.initial, '  keep me ');
  assert.equal(flowOf({q: {type: 'string', enum: ['a']}, q_custom: {type: 'string', default: 7}}).questions[0].custom.initial, '', 'a non-text default is not an answer');
  const flow = flowOf({q: {type: 'string', enum: ['a']}, q_custom: {type: 'string'}});
  assert.deepEqual(initialQuestionDrafts(flow), [{selected: [], custom: ''}], 'nothing recommended: an empty draft');
});

test('whether a question is answered, what an accept sends, and which required field is still missing', () => {
  assert.equal(questionAnswered({multiSelect: false, custom: null}, {selected: ['a'], custom: ''}), true);
  assert.equal(questionAnswered({multiSelect: true, custom: null}, {selected: [], custom: '  '}), false);
  assert.equal(questionAnswered({multiSelect: false, custom: null}, {selected: [], custom: ' note '}), true);

  const flow = flowOf({
    question_0: {type: 'string', title: '查看方式', oneOf: [{const: 'feishu', title: '飞书新文档 (Recommended)'}, {const: 'self', title: '我自己打开文件'}]},
    question_0_custom: {type: 'string', title: 'Other'},
    question_1: {type: 'array', title: '还要什么', items: {type: 'string', enum: ['dark', 'metro']}},
    question_1_custom: {type: 'string', title: 'Other'},
  }, ['question_0', 'question_1']);
  assert.deepEqual(questionContent(flow, [
    {selected: ['feishu'], custom: '  add a note  '},
    {selected: [], custom: ''},
  ]), {question_0: 'feishu', question_0_custom: 'add a note'}, 'an unanswered multi-select is left out and custom text is trimmed under its own key');
  assert.deepEqual(questionContent(flow, [
    {selected: [], custom: ''},
    {selected: ['metro', 'dark'], custom: 'more'},
  ]), {question_1: ['metro', 'dark'], question_1_custom: 'more'});
  assert.deepEqual(questionContent(flow, [{selected: 'not-a-list', custom: ' '}]), {}, 'a malformed draft answers nothing');
  assert.deepEqual(questionContent(flow, []), {}, 'a missing draft answers nothing');
  const optional = flowOf({pick: {type: 'string', enum: ['a', 'b']}});
  assert.deepEqual(questionContent(optional, [{selected: [], custom: ''}]), {});
  assert.equal(questionFlowValid(optional, [{selected: [], custom: ''}]), true, 'an optional question may stay empty');
  assert.equal(questionFlowValid(flow, [{selected: ['feishu'], custom: ''}, {selected: [], custom: ''}]), false, 'a required field left empty is not valid');
  assert.equal(questionFlowValid(flow, [{selected: ['feishu'], custom: ''}, {selected: ['dark'], custom: ''}]), true);
  assert.equal(questionFlowValid(flow, [{selected: [], custom: 'my own'}, {selected: ['dark'], custom: ''}]), false, 'custom text alone does not satisfy the required choice field the Agent\u2019s schema names');
  assert.equal(firstIncompleteQuestion(optional, [{selected: [], custom: ''}]), -1, 'nothing is required');
  assert.equal(firstIncompleteQuestion(flow, [{selected: ['feishu'], custom: ''}, {selected: [], custom: ''}]), 1);
  assert.equal(firstIncompleteQuestion(flow, [{selected: [], custom: ''}, {selected: ['dark'], custom: ''}]), 0);
  assert.equal(firstIncompleteQuestion(flow, []), 0, 'a missing draft is an empty one');
  const requiredCustom = flowOf({pick: {type: 'string', enum: ['a']}, pick_custom: {type: 'string', title: 'Other'}}, ['pick', 'pick_custom']);
  assert.equal(questionFlowValid(requiredCustom, [{selected: ['a'], custom: ''}]), false, 'a required custom text is required too');
  assert.equal(questionFlowValid(requiredCustom, [{selected: ['a'], custom: 'why'}]), true);
  assert.equal(firstIncompleteQuestion(requiredCustom, [{selected: ['a'], custom: '  '}]), 0);
  const limited = flowOf({pick: {type: 'string', enum: ['a']}, pick_custom: {type: 'string', maxLength: 3}});
  assert.equal(questionFlowValid(limited, [{selected: ['a'], custom: 'longer'}]), false, 'the schema\u2019s own constraint is checked by the shared validator');
});

test('the native question card and its stylesheet are copied from DSH 0.3.0-rc.2 with the source hash, and the old generic form stays the fallback', () => {
  const css = source('question-card.css'), card = source('question-card.js'), cards = source('cards.js'), chat = source('chat.js'), side = source('side-chat.js'), index = source('index.js');
  assert.match(css, /^\/\* COPY: DSH 0\.3\.0-rc\.2 dsh-client-ui-user-questions\/src\/client\/QuestionComposer\.module\.css/);
  assert.match(css, /SHA-256 1a808ff40073f01b7788444955279886ea8b150a0baf2c2073530a51a9fa5a75/);
  for (const rule of ['.rssh-question-seat', '.rssh-question-card', '.rssh-question-cardMinimized', '.rssh-question-header', '.rssh-question-eyebrow', '.rssh-question-title',
    '.rssh-question-questionTitle', '.rssh-question-body', '.rssh-question-options', '.rssh-question-optionRow', '.rssh-question-optionSelected', '.rssh-question-option',
    '.rssh-question-checkbox', '.rssh-question-checkboxChecked', '.rssh-question-badge', '.rssh-question-description', '.rssh-question-customRow', '.rssh-question-fieldMirror',
    '.rssh-question-fieldInput', '.rssh-question-footer', '.rssh-question-pager', '.rssh-question-feedback', '.rssh-question-footerActions', 'prefers-reduced-motion']) {
    assert.ok(css.includes(rule), rule + ' is copied');
  }
  assert.match(card, /COPY: DSH 0\.3\.0-rc\.2 dsh-client-ui-user-questions\/src\/client\/QuestionComposer\.tsx:143-870/);
  assert.match(card, /SHA-256 d262a5b3abcedac0602fcc6cfdf8247b9591e02cc896a9f00bc48fe1a1bca284/);
  for (const piece of ['rssh-question-fieldMirror', 'rssh-question-optionRow', 'rssh-question-descriptionToggle', 'rssh-question-pager', "role: question.multiSelect === true ? 'group' : 'radiogroup'",
    "'aria-checked': selected", "'aria-expanded': expanded.includes('question')", "props.onAnswer(request, {action: 'accept', content: questionContent(flow, drafts)})",
    "props.onAnswer(request, {action: 'decline'})"]) assert.ok(card.includes(piece), piece);
  assert.match(cards, /export function AcpElicitationForm\(props\)/);
  assert.match(cards, /questionFlowModel\(props\.request\)/);
  assert.match(cards, /return flow \? h\(NativeQuestionCard, \{\.\.\.props, flow\}\) : h\(AcpElicitationForm, props\)/);
  assert.match(chat, /const nativeQuestions = state\.elicitations\.filter\(request => questionFlowModel\(request\) !== null\)/);
  assert.match(chat, /h\('div', \{ className: 'rssh-question-seat' \}/);
  assert.match(chat, /hidden:!!\(state\.permissions\.length\|\|nativeQuestions\.length\)/, 'the composer stays mounted and hidden under the question card');
  assert.match(chat, /error: state\.permissions\.length \|\| nativeQuestions\.length \? '' : error/);
  assert.match(side, /pending: pendingAnswers\.has\(request\.requestId\), onAnswer: \(request, result\) => answer\(request, result, 'acpElicitation'\)/);
  assert.match(index, /import questionCardCss from '\.\/question-card\.css'/);
  assert.match(index, /questionCardCss/);
  const zh = source('zh.js'), en = source('en.js');
  for (const key of ['acp.questionPrev', 'acp.questionNext', 'acp.questionNextAction', 'acp.questionMinimize', 'acp.questionMaximize', 'acp.questionCancel', 'acp.questionExpand',
    'acp.questionCollapse', 'acp.questionRecommended', 'acp.questionCustomPlaceholder', 'acp.questionCustomAnswer', 'acp.questionSkip', 'acp.questionSubmit', 'acp.questionSubmitting',
    'acp.questionUnanswered', 'acp.questionIncomplete']) {
    assert.ok(zh.includes('"' + key + '"'), 'zh ' + key);
    assert.ok(en.includes('"' + key + '"'), 'en ' + key);
  }
});

test('the question and approval cards keep the plugin content width when the host width axis is absent', () => {
  for (const name of ['question-card.css', 'approval-card.css']) {
    const css = source(name);
    assert.match(css, /padding: 8px calc\(var\(--dsh-composer-side-clearance, 16px\) \+ 16px\) 12px;/);
    assert.match(css, /max-width: var\(--dsh-chat-content-width, 748px\);/);
    assert.doesNotMatch(css, /max-width: var\(--dsh-chat-content-width\);/);
    assert.doesNotMatch(css, /var\(--dsh-composer-side-clearance\)/);
  }
});
