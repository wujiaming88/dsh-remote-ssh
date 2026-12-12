// UI attachment identities are not sent to the Agent. A retry reuses an id only
// when the complete immutable wire payload is unchanged.
export function wireAttachments(attachments) {
  return attachments.map(({ id, ...payload }) => structuredClone(payload));
}
export function submissionSignature(draft, attachments, quotes = [], references = []) {
  return JSON.stringify({ text: draft.trim(), attachments: wireAttachments(attachments), quotes: quotes.map(value => value.text),
    references: references.map(value => [value.sessionId, value.label]) });
}
// How a message that refers to conversations begins: `@` and the title of each, as the app writes a conversation chosen with `@` into the person's message.
export const referenceMentions = references => references.map(value => `@${value.label}`).join(' ');
export function prepareSubmission(draft, attachments, previous, makeId = () => crypto.randomUUID(), quotes = [], references = []) {
  const signature = submissionSignature(draft, attachments, quotes, references);
  if (previous?.signature === signature) return previous;
  const quoted = quotes.map(value => String(value.text || '').replace(/\r\n?/g, '\n').trim()).filter(Boolean)
    .map(value => value.split('\n').map(line => `> ${line}`).join('\n')).join('\n\n');
  const text = [referenceMentions(references), quoted, draft.trim()].filter(Boolean).join('\n\n');
  return { requestId: makeId(), signature, draft, text,
    attachments: wireAttachments(attachments), attachmentIds: attachments.map(file => file.id),
    references: references.map(({ sessionId, label }) => ({ sessionId, label })) };
}
export function acknowledgeSubmission(currentDraft, currentAttachments, submitted, currentQuotes = [], currentReferences = []) {
  const unchanged = currentDraft === submitted.draft && submissionSignature(currentDraft, currentAttachments, currentQuotes, currentReferences) === submitted.signature;
  const ids = new Set(submitted.attachmentIds);
  // The conversations the message referred to leave with it; the draft keeps the rest.
  const referenced = new Set((submitted.references || []).map(value => value.sessionId));
  return { draft: unchanged ? '' : currentDraft, attachments: currentAttachments.filter(file => !ids.has(file.id)),
    references: currentReferences.filter(value => !referenced.has(value.sessionId)) };
}
