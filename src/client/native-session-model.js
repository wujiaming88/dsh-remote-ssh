/** Turn Agent session/read frames into readable records without discarding the raw data. */
export const NATIVE_RECORD_LIMIT = 300;

const MESSAGE_TYPES = {
  user_message: { role: 'user', start: true },
  user_message_chunk: { role: 'user', start: false },
  agent_message: { role: 'assistant', start: true },
  agent_message_chunk: { role: 'assistant', start: false },
};
const THOUGHT_TYPES = { agent_thought: true, agent_thought_chunk: false };
const TOOL_TYPES = { tool_call: true, tool_call_update: false };
const SYSTEM_TYPES = new Set(['replay_complete', 'cursor_update', 'session_rewound', 'session_info_update',
  'current_mode_update', 'config_option_update', 'available_commands_update']);

function textOfContent(content) {
  if (typeof content === 'string') return content;
  const text = item => item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string' ? item.text : '';
  if (Array.isArray(content)) return content.map(text).join('');
  return text(content);
}

function textOfUpdate(update) {
  const content = textOfContent(update.content);
  if (content) return content;
  return typeof update.text === 'string' ? update.text : '';
}

function addFrame(entry, frame, type) {
  entry.frames.push(frame);
  if (!entry.types.includes(type)) entry.types.push(type);
  entry.type = type;
}

function appendText(entries, { kind, role, sessionId, messageId, start, frame, type, text }) {
  const last = entries[entries.length - 1];
  const same = last && last.kind === kind && last.sessionId === sessionId && (kind !== 'message' || last.role === role);
  const compatibleId = !messageId || !last?.messageId || last.messageId === messageId;
  if (same && compatibleId && (messageId || !start)) {
    last.text += text;
    if (!last.messageId && messageId) last.messageId = messageId;
    addFrame(last, frame, type);
    return;
  }
  entries.push({ key: entries.length, kind, ...(role ? { role } : {}), messageId, sessionId, text, types: [], frames: [], type: '' });
  addFrame(entries[entries.length - 1], frame, type);
}

function toolEntry(entries, byId, sessionId, update, frame, type) {
  const id = typeof update.toolCallId === 'string' ? update.toolCallId : '';
  const mapKey = id ? sessionId + '\u0000' + id : '';
  let entry = mapKey ? byId.get(mapKey) : null;
  if (!entry && !id && type === 'tool_call_update') {
    const last = entries[entries.length - 1];
    if (last?.kind === 'tool' && last.sessionId === sessionId) entry = last;
  }
  if (!entry) {
    entry = { key: entries.length, kind: 'tool', sessionId, toolCallId: id, title: '', toolKind: '', status: '', types: [], frames: [], type: '' };
    entries.push(entry);
    if (mapKey) byId.set(mapKey, entry);
  }
  if (typeof update.title === 'string' && update.title) entry.title = update.title;
  if (typeof update.kind === 'string' && update.kind) entry.toolKind = update.kind;
  if (typeof update.status === 'string' && update.status) entry.status = update.status;
  addFrame(entry, frame, type);
}

function systemSummary(type, update) {
  if (type === 'session_info_update') return typeof update.title === 'string' ? update.title : '';
  if (type === 'current_mode_update') return typeof update.currentModeId === 'string' ? update.currentModeId : '';
  if (type === 'cursor_update' || type === 'session_rewound') return typeof update.cursorId === 'string' ? update.cursorId : '';
  return '';
}

export function nativeRecordView(frames, limit = NATIVE_RECORD_LIMIT) {
  const list = Array.isArray(frames) ? frames.filter(frame => frame && typeof frame === 'object') : [];
  const shown = list.slice(0, Math.max(0, Number.isFinite(limit) ? limit : NATIVE_RECORD_LIMIT));
  const entries = [];
  const tools = new Map();
  for (const frame of shown) {
    const update = frame.update && typeof frame.update === 'object' ? frame.update : {};
    const type = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
    const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : '';
    const messageId = typeof update.messageId === 'string' ? update.messageId : '';
    if (MESSAGE_TYPES[type]) {
      const { role, start } = MESSAGE_TYPES[type];
      appendText(entries, { kind: 'message', role, sessionId, messageId, start, frame, type, text: textOfUpdate(update) });
      continue;
    }
    if (Object.hasOwn(THOUGHT_TYPES, type)) {
      appendText(entries, { kind: 'thought', sessionId, messageId, start: THOUGHT_TYPES[type], frame, type, text: textOfUpdate(update) });
      continue;
    }
    if (Object.hasOwn(TOOL_TYPES, type)) {
      toolEntry(entries, tools, sessionId, update, frame, type);
      continue;
    }
    // ACP v2 session_message frames carry a message between a root session and its native child (the
    // delegated prompt or a hand-back). Empty receipt frames are not messages and are left out.
    if (type === 'session_message') {
      const messageText = textOfUpdate(update);
      if (!messageText) continue;
      appendText(entries, { kind: 'message', role: 'message', sessionId, messageId, start: true, frame, type, text: messageText });
      continue;
    }
    if (type === 'plan') {
      const items = Array.isArray(update.entries) ? update.entries.filter(item => item && typeof item === 'object' && typeof item.content === 'string') : [];
      const last = entries[entries.length - 1];
      if (last?.kind === 'plan' && last.sessionId === sessionId) {
        if (Array.isArray(update.entries)) last.items = items;
        addFrame(last, frame, type);
      } else {
        const entry = { key: entries.length, kind: 'plan', sessionId, items, types: [], frames: [], type: '' };
        entries.push(entry);
        addFrame(entry, frame, type);
      }
      continue;
    }
    if (type === 'usage_update' || type === 'token_usage') {
      const entry = { key: entries.length, kind: 'usage', sessionId, usageType: type, used: null, size: null, cost: null, model: '', tokens: null, types: [], frames: [], type: '' };
      if (type === 'usage_update') {
        if (typeof update.used === 'number' && Number.isFinite(update.used)) entry.used = update.used;
        if (typeof update.size === 'number' && Number.isFinite(update.size)) entry.size = update.size;
        if (update.cost && typeof update.cost === 'object') entry.cost = update.cost;
      } else {
        if (typeof update.model === 'string') entry.model = update.model;
        if (update.usage && typeof update.usage === 'object') entry.tokens = update.usage;
      }
      entries.push(entry);
      addFrame(entry, frame, type);
      continue;
    }
    if (SYSTEM_TYPES.has(type)) {
      const entry = { key: entries.length, kind: 'system', systemType: type, summary: systemSummary(type, update), sessionId, types: [], frames: [], type: '' };
      entries.push(entry);
      addFrame(entry, frame, type);
      continue;
    }
    const entry = { key: entries.length, kind: 'other', sessionId, types: [], frames: [], type: '' };
    entries.push(entry);
    addFrame(entry, frame, type);
  }
  const counts = { messages: 0, thoughts: 0, tools: 0, plans: 0, usage: 0, system: 0, other: 0 };
  for (const entry of entries) {
    if (entry.kind === 'message') counts.messages++;
    else if (entry.kind === 'thought') counts.thoughts++;
    else if (entry.kind === 'tool') counts.tools++;
    else if (entry.kind === 'plan') counts.plans++;
    else if (entry.kind === 'usage') counts.usage++;
    else if (entry.kind === 'system') counts.system++;
    else counts.other++;
  }
  return { entries, total: list.length, shown: shown.length, truncated: list.length > shown.length, counts };
}
