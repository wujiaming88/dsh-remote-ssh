// An ACP elicitation read as the app's own question flow (DSH 0.3.0-rc.2
// dsh-client-ui-user-questions/src/client/QuestionComposer.tsx). An ACP form is a JSON Schema; the native
// question card asks one question per page with a list of choices, an optional free-text answer, a pager and
// skip/submit. A form that fits that shape is read here into questions; anything else — numbers, booleans,
// arrays without choices, plain text-only forms without Codex's question metadata, mixed or unsupported fields —
// returns null and stays with the plugin's generic form, which supports every field the Host supports.
//
// The Claude Code `AskUserQuestion` elicitation is one shape this reads: for each question a choice field
// (`question_0`: oneOf consts with titles/descriptions, or a plain enum; an array of string choices is a
// multi-select) and, when the Agent offers one, a plain string `question_0_custom` field titled `Other`
// ("Type your own answer, or add a note to the option you chose above"). The custom field is a field of the
// schema like any other, so the card shows it as the native inline answer row and submits it under its own key.
import {acpQuestionField, acpQuestionAnswersValid} from './presentation.js';

// QuestionComposer.tsx:47-52 (MIT): a recommendation written into the option's label — `(Recommended)`,
// `(推荐)`, `（推荐）`, full-width parentheses — is shown as the native badge instead, stripped from the text.
const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
export function parseRecommendedLabel(label) {
  const text = String(label);
  return RECOMMENDED_SUFFIX.test(text)
    ? {label: text.replace(RECOMMENDED_SUFFIX, ''), recommended: true}
    : {label: text, recommended: false};
}

// The options a choice field offers, under the names the Agent gave them. Choices are always strings: the
// Host's elicitation schema subset accepts nothing else, and the native card submits the option's own value.
function choiceOf(field) {
  if (field.type === 'string' && Array.isArray(field.enum) && field.enum.length > 0 && field.enum.every(value => typeof value === 'string')) {
    return {multiSelect: false, options: optionsOf(field)};
  }
  if (field.type === 'array' && field.items && Array.isArray(field.items.enum) && field.items.enum.length > 0
    && field.items.enum.every(value => typeof value === 'string')) {
    return {multiSelect: true, options: optionsOf(field.items)};
  }
  return null;
}
function optionsOf(source) {
  return source.enum.map((value, index) => {
    const title = source.enumNames && source.enumNames[index] !== undefined ? source.enumNames[index] : value;
    const display = parseRecommendedLabel(title);
    return {value, label: display.label, recommended: display.recommended,
      description: source.enumDescriptions && source.enumDescriptions[index] !== undefined ? String(source.enumDescriptions[index]) : ''};
  });
}
// A free-text field, as opposed to a choice: a string with no enum of its own.
function plainText(field) {
  return field.type === 'string' && !(Array.isArray(field.enum) && field.enum.length > 0);
}
function codexMeta(field) {
  return field && field._meta && typeof field._meta === 'object' && field._meta.codex && typeof field._meta.codex === 'object'
    ? field._meta.codex : null;
}
function isCodexCustom(field) {
  const meta = field && field._meta;
  return !!(meta && typeof meta === 'object' && (meta._askUserQuestionCustomAnswer === true || (meta.codex && meta.codex.role === 'user_note')));
}
function isCodexQuestion(field) {
  const codex = codexMeta(field);
  return !!(codex && codex.role !== 'user_note' && !isCodexCustom(field));
}

// The selection a draft starts with, as the app starts one (QuestionComposer.tsx:58-79): a schema default when
// the Agent gave one, otherwise the recommended choices — every one on a multi-select, the first option alone
// on a single-select. Nothing is preselected when no option is recommended.
function initialSelection(field, choice, options) {
  if (field.default !== undefined) {
    if (choice.multiSelect) {
      if (Array.isArray(field.default)) return options.filter(option => field.default.includes(option.value)).map(option => option.value);
    } else if (typeof field.default === 'string' && options.some(option => option.value === field.default)) {
      return [field.default];
    }
  }
  if (choice.multiSelect) return options.filter(option => option.recommended).map(option => option.value);
  return options.length > 0 && options[0].recommended ? [options[0].value] : [];
}

/**
 * Read an ACP elicitation request as a native question flow.
 * @param request - the pending elicitation (`requestedSchema` or `schema`, `message`).
 * @returns `{schema, questions}` when every field is a question (a choice, a Codex optionless text field, or a paired custom text field); otherwise null (the generic form).
 */
export function questionFlowModel(request) {
  const schema = request && typeof request === 'object' ? request.requestedSchema || request.schema : null;
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return null;
  const properties = schema.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return null;
  const keys = Object.keys(properties);
  if (keys.length === 0) return null;
  const fields = new Map(keys.map(key => [key, acpQuestionField(properties[key])]));
  // Codex reports the full question as the field title and its short heading as the description; Claude
  // reports the full question as the request message and the short heading as the field title. Keep the
  // native header / question / detail triple apart so the card can show each in its own place.
  const codexStyle = keys.some(key => codexMeta(fields.get(key)));
  const questionKeys = keys.filter(key => {
    const field = fields.get(key);
    return choiceOf(field) !== null || (plainText(field) && isCodexQuestion(field));
  });
  if (questionKeys.length === 0) return null;
  const choiceKeys = questionKeys.filter(key => choiceOf(fields.get(key)) !== null);
  // Which plain text field, if any, belongs to a choice as its custom ("Other") answer: Codex names
  // the question in `_meta.codex.questionId`; Claude uses `_custom`; `_other` and an unambiguous
  // `Other` title are accepted too. An ambiguous form stays with the generic renderer.
  const customFor = new Map();
  const claimed = new Set(questionKeys);
  for (const key of keys) {
    if (claimed.has(key)) continue;
    const field = fields.get(key);
    if (!isCodexCustom(field) || !plainText(field)) continue;
    const qid = codexMeta(field) && codexMeta(field).questionId;
    if (typeof qid === 'string' && choiceKeys.includes(qid) && !customFor.has(qid)) {
      customFor.set(qid, key);
      claimed.add(key);
    }
  }
  for (const key of choiceKeys) {
    if (customFor.has(key)) continue;
    for (const suffix of ['_custom', '_other']) {
      const candidate = key + suffix;
      if (fields.has(candidate) && !claimed.has(candidate) && plainText(fields.get(candidate))) {
        customFor.set(key, candidate);
        claimed.add(candidate);
        break;
      }
    }
  }
  for (const key of choiceKeys) {
    if (customFor.has(key)) continue;
    for (const candidate of keys) {
      if (claimed.has(candidate)) continue;
      const field = fields.get(candidate);
      if (!plainText(field)) continue;
      if (candidate === key + '_note' || (candidate.startsWith(key + '_note') && isCodexCustom(field))) {
        if (isCodexCustom(field) || /^additional answer or note$/i.test(String(field.title || '').trim())) {
          customFor.set(key, candidate);
          claimed.add(candidate);
          break;
        }
      }
    }
  }
  for (const key of keys) {
    if (claimed.has(key)) continue;
    const field = fields.get(key);
    if (!plainText(field) || !/^(?:other|其他)$/i.test(String(field.title || '').trim())) return null;
    const open = choiceKeys.filter(choiceKey => !customFor.has(choiceKey));
    if (open.length !== 1) return null;
    customFor.set(open[0], key);
    claimed.add(key);
  }
  if (keys.some(key => !claimed.has(key))) return null;
  const required = Array.isArray(schema.required) ? schema.required.filter(key => typeof key === 'string') : [];
  const questions = questionKeys.map(key => {
    const field = fields.get(key);
    const choice = choiceOf(field);
    const customKey = customFor.get(key);
    const customField = customKey ? fields.get(customKey) : null;
    const title = String(field.title || key);
    const description = field.description ? String(field.description) : '';
    const heading = codexStyle ? title : String(request.message || title);
    const header = codexStyle ? description : (request.message && title ? title : '');
    const detail = codexStyle ? '' : description;
    return {
      key,
      title,
      description,
      heading,
      header,
      detail,
      required: required.includes(key),
      multiSelect: choice ? choice.multiSelect : false,
      options: choice ? choice.options : [],
      initial: choice ? initialSelection(field, choice, choice.options) : [],
      custom: choice ? (customField ? {
        key: customKey,
        required: required.includes(customKey),
        initial: typeof customField.default === 'string' ? customField.default : '',
        description: customField.description ? String(customField.description) : '',
      } : null) : {
        key,
        required: required.includes(key),
        initial: typeof field.default === 'string' ? field.default : '',
        description: '',
      },
    };
  });
  return {schema, questions};
}

/** The drafts a live native question card starts with: one per question, 1:1 with `flow.questions`. */
export function initialQuestionDrafts(flow) {
  return flow.questions.map(question => ({selected: question.initial.slice(), custom: question.custom ? question.custom.initial : ''}));
}

/** Whether a question has an answer of its own: a selected option, or typed custom text. */
export function questionAnswered(question, draft) {
  return (Array.isArray(draft.selected) && draft.selected.length > 0) || String(draft.custom || '').trim() !== '';
}

/**
 * The accept content of a draft, field by field, in the Agent's schema: a single-select choice under its
 * option value, a multi-select list of option values (left out when empty), the paired custom text under its
 * own key. What was not answered is left out — the schema's `required` and the Host decide whether that is valid.
 */
export function questionContent(flow, drafts) {
  const content = {};
  flow.questions.forEach((question, index) => {
    const draft = drafts[index] || {selected: [], custom: ''};
    const selected = Array.isArray(draft.selected) ? draft.selected : [];
    if (question.multiSelect) {
      if (selected.length > 0) content[question.key] = selected.slice();
    } else if (selected.length > 0) {
      content[question.key] = selected[0];
    }
    if (question.custom) {
      const custom = String(draft.custom || '').trim();
      if (custom !== '') content[question.custom.key] = custom;
    }
  });
  return content;
}

/** Whether the drafts answer everything the schema requires (the same validator the generic form uses). */
export function questionFlowValid(flow, drafts) {
  return acpQuestionAnswersValid(flow.schema, questionContent(flow, drafts));
}

/** The first question whose required field is still empty, or -1 when every required field has a value. */
export function firstIncompleteQuestion(flow, drafts) {
  return flow.questions.findIndex((question, index) => {
    const draft = drafts[index] || {selected: [], custom: ''};
    const selected = Array.isArray(draft.selected) ? draft.selected : [];
    if (question.required && selected.length === 0) return true;
    if (question.custom && question.custom.required && String(draft.custom || '').trim() === '') return true;
    return false;
  });
}
