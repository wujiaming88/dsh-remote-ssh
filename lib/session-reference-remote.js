// The plugin's own remote conversations as conversations a message may refer to: a source for lib/session-reference.js — which of them may be
// referred to, and the words of one of them.
//
// A conversation's words are read from its journal backwards, from its end, and only as far as the limit needs. Trimming (lib/session-reference.js)
// leaves out whole messages from the oldest that is not the newest, so what is kept is decided by the newest messages alone: once those take
// more than the limit allows, every message older than they are is left out, and nothing older is read. The largest journal seen (326 MB) then
// costs in time and in memory what its last few messages cost, and not its size. What is not read is not counted: the record then gives lower
// bounds, written {atLeast: n}, for how many messages the conversation has, how many were left out and how many bytes were left out with
// them — never a number guessed at.
//
// Only words are read, as the page shows them: what the person wrote — each message the Host journalled for the person — and the assistant's
// text, with the pieces of one reply joined as the page joins them. A thought, a tool call or its result, a usage figure or an error is not a
// word of the conversation and is left out. A message is held whole in memory while it is read, so memory is bounded by the limit and by the
// length of the newest messages, never by the journal's; time is bounded by the distance in the journal between its end and the oldest message
// kept — a line that holds no words is known by its first bytes and is never parsed.
import { closeSync, openSync, readSync } from 'node:fs';
import { ACP_EVENT_VERSION } from './acp-store.js';
import { error } from './ssh.js';
import { messageRecordBytes, referenceTitle } from './session-reference.js';

/** How much of a journal's raw file is read at a time. */
const CHUNK_BYTES = 256 * 1024;
const TYPE_KEY = '"type":"';
const HEAD_BYTES = 256;
// What the page's transcript makes no row of, so what does not end a reply on the screen (src/client/events.js): the pieces of a reply are
// one message across them. Every other event is a row of its own there, and ends the reply.
const NOT_A_ROW = new Set(['queue_snapshot', 'commands', 'config', 'mode', 'session', 'session_info', 'usage', 'suggestions', 'request_ack', 'plan_removed']);
const refusal = (code, message) => Object.assign(new Error(message), { code });
const breathe = signal => new Promise((resolve, reject) => {
  if (signal?.aborted) reject(signal.reason instanceof Error ? signal.reason : new Error('The journal is no longer being read'));
  else setImmediate(resolve);
});

// The type an event's line names, read from its first bytes — the Host writes an event with its type first — and, failing that, from wherever
// the line names it in its head: null for a line that names none, the blank line between two events or a torn one. A type found off the first
// bytes is not trusted as it stands: the whole line is then parsed to see whether it is that event's own.
function typeOf(line) {
  const head = line.toString('latin1', 0, Math.min(line.length, HEAD_BYTES));
  const at = head.indexOf(TYPE_KEY);
  if (at < 0) return null;
  const end = head.indexOf('"', at + TYPE_KEY.length);
  return end < 0 ? null : head.slice(at + TYPE_KEY.length, end);
}
const ownType = (type, line) => { if (type === null || line.toString('latin1', 0, TYPE_KEY.length + 1) === '{' + TYPE_KEY) return type; try { return JSON.parse(line.toString('utf8'))?.type ?? null; } catch { return null; } };
const firstKeyIsType = line => line.toString('latin1', 0, TYPE_KEY.length + 1) === '{' + TYPE_KEY;

// The lines of a raw journal file from its end, in bounded reads: nothing of the file is held but the chunk last read and the first bytes of
// the line that chunk cut in the middle.
async function* rawLines(fd, size, signal) {
  let position = size, pending = Buffer.alloc(0);
  while (position > 0) {
    const step = Math.min(CHUNK_BYTES, position);
    position -= step;
    const chunk = Buffer.allocUnsafe(step);
    let got = 0;
    while (got < step) { const count = readSync(fd, chunk, got, step - got, position + got); if (!count) break; got += count; }
    const read = chunk.subarray(0, got);
    pending = pending.length ? Buffer.concat([read, pending]) : read;
    let end = pending.length;
    for (let newline; end > 0 && (newline = pending.lastIndexOf(0x0a, end - 1)) >= 0; end = newline) yield pending.subarray(newline + 1, end);
    pending = pending.subarray(0, end);
    await breathe(signal);
  }
  if (pending.length) yield pending;
}

// The lines of a sealed block, which is whole in memory: it is no larger than the journal's sealing budget.
function* blockLines(data) {
  let end = data.length;
  for (let newline; end > 0 && (newline = data.lastIndexOf(0x0a, end - 1)) >= 0; end = newline) yield data.subarray(newline + 1, end);
  if (end > 0) yield data.subarray(0, end);
}

/**
 * The journal's events, newest first. A raw file is pinned — opened — before the loop yields to anything else, so that a journal which rolls while it is
 * read (its hot bytes sealed into a block and the hot file replaced) is read as it was at that moment; a sealed block is immutable, and is read
 * only when it is reached, one at a time, so that nothing is held of a journal but the block in hand.
 * A line is parsed only when its first bytes name a message; the others pass as their type alone.
 */
async function* journalEvents(store, id, signal) {
  const views = [];
  try {
    for (const segment of store.segmentsOf(id)) {
      if (segment.compressed) views.push({ segment });
      else if (segment.rawBytes > 0) views.push({ fd: openSync(segment.path, 'r'), size: segment.rawBytes });
    }
    for (const view of views.reverse()) {
      const lines = view.segment ? blockLines(store.readSegment(id, view.segment)) : rawLines(view.fd, view.size, signal);
      for await (const line of lines) {
        const type = typeOf(line);
        if (type === null) continue;
        if (type !== 'text' && type !== 'user_message') {
          // No more than the type is known of it, and the line it came in, for the one that is the journal's newest event.
          const own = ownType(type, line);
          if (own !== null) yield { type: own, line };
          continue;
        }
        let event;
        try { event = JSON.parse(line.toString('utf8')); } catch { continue; } // a write torn at the end of the journal
        if (event?.type === type) {
          // A journal written in a newer format of event is not read as if it were this one's.
          if (event.eventVersion !== ACP_EVENT_VERSION) throw Object.assign(new Error('Unsupported ACP event schema'), { code: 'history_schema_unsupported' });
          yield event;
        }
      }
      await breathe(signal);
    }
  } finally { for (const view of views) if (view.fd !== undefined) closeSync(view.fd); }
}

const sameReply = (reply, event) => ['sessionId', 'turnId', 'messageId', 'parentToolCallId', 'generation'].every(key => (reply[key] || '') === (event[key] || ''));
const asMessage = (role, event, replaced = false) => ({ role, text: typeof event.text === 'string' ? event.text : '', replaced, sessionId: event.sessionId, turnId: event.turnId,
  messageId: event.messageId, parentToolCallId: event.parentToolCallId, generation: event.generation });

/**
 * The words of one conversation, newest first, read backwards from the end of its journal as far as `maxBytes` needs.
 * @returns `messages`: whole messages, newest first, up to the one that makes them take more than `maxBytes`; `complete`: whether the journal
 *   was read to its beginning (else older messages may exist that were not read); `capturedThroughSeq`: the sequence number of its newest
 *   event, the point the words are a snapshot at.
 */
export async function readJournalWords(store, id, { maxBytes, signal } = {}) {
  const words = { id: String(id), messages: [], complete: true, capturedThroughSeq: 0 };
  let reply = null, total = 0;
  const keep = message => {
    if (message.text === '') return;
    words.messages.push(message);
    total += messageRecordBytes(message) + (words.messages.length > 1 ? 1 : 0);
  };
  const endReply = () => { if (reply) { keep(reply); reply = null; } };
  for await (const event of journalEvents(store, id, signal)) {
    if (words.capturedThroughSeq === 0) {
      // The newest event is where the words are a snapshot at. It is the first line read that is a whole event; one that a crash tore is passed over.
      let seq = event.seq;
      if (seq === undefined && event.line) { try { seq = JSON.parse(event.line.toString('utf8'))?.seq; } catch { /* torn */ } }
      if (Number.isSafeInteger(seq) && seq > 0) words.capturedThroughSeq = seq;
    }
    if (event.type === 'text') {
      // The words of another Agent — a sub-agent's, reported under this conversation — are not this assistant's.
      if (event.parentToolCallId || event.rootSessionId) continue;
      if (reply && sameReply(reply, event)) {
        // A whole message that follows its own pieces replaces them on the page, so the pieces written before it are not its words.
        if (reply.replaced) continue;
        if (event.append === false) { reply.replaced = true; reply.text = event.text + reply.text; }
        else reply.text = event.text + reply.text;
      } else { endReply(); reply = asMessage('assistant', event, event.append === false); }
    } else if (event.type === 'user_message') {
      endReply();
      // What the person wrote is what the Host journalled for the person's message; what an Agent reports as a user message is not that.
      if (typeof event.delivery === 'string' && typeof event.text === 'string') keep(asMessage('user', event));
    } else if (!NOT_A_ROW.has(event.type)) endReply();
    // The newest messages now take more than a record may: every message from here back is left out by the trimming, so none is read.
    if (total > maxBytes) { words.complete = false; break; }
  }
  endReply();
  return words;
}

/**
 * What was read of a conversation, in the shape every source opens a conversation in: the messages read, oldest first, each as the app's own
 * event of it (dsh-session-query's SessionSurfaceSnapshot). A conversation not read to its beginning says so (`earlierUnread`): what it holds
 * is its newest part, and the totals made of it are lower bounds (lib/session-reference.js).
 */
export function journalSurface(words, { version, cwd }) {
  return { id: words.id, version, cwd, capturedThroughSeq: words.capturedThroughSeq, earlierUnread: !words.complete,
    events: words.messages.slice().reverse().map(message => message.role === 'user'
      ? { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: message.text }] } }
      : { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: message.text }] } } }) };
}

// Why a journal could not be read, in the reasons lib/session-reference.js gives (each what the page has words for).
function unreadable(failure, id) {
  if (['journal_corrupt', 'history_corrupt'].includes(failure?.code) || failure?.code === 'ENOENT') return refusal('corrupt', `The journal of ${id} is damaged: ${String(failure?.message || failure)}`);
  if (failure?.code === 'history_schema_unsupported') return refusal('newer', `The journal of ${id} was written in a newer format: ${String(failure?.message || failure)}`);
  return failure;
}

/**
 * The plugin's own remote conversations, as its registry keeps them (the ACP store's `sessions`).
 * @param hostLabelOf gives the name the owner gave the connection profile a record names, where there is one: the label of its host
 * @param maxBytes the most UTF-8 bytes of one conversation's record
 */
export function remoteConversations({ store, hostLabelOf = () => undefined, maxBytes = 65536 }) {
  const origin = record => ({ kind: 'remote', agent: record.agent,
    ...(typeof hostLabelOf(record.profileId) === 'string' && hostLabelOf(record.profileId).trim() !== '' ? { hostLabel: hostLabelOf(record.profileId) } : {}) });
  return {
    async list() {
      let records;
      try { records = store.list(); } catch (failure) {
        throw Object.assign(error('session_reference_list_failed', `The remote conversations could not be listed: ${String(failure?.message || failure)}. Nothing is shown; try again.`), { details: { reason: 'list_failed' } });
      }
      // A root conversation is a record without `side` (a side conversation is reached only through its main one), and the newest record of its
      // DSH Session: an older one that a newer record replaced for that Session is not shown as a conversation any more.
      const roots = new Map();
      for (const record of records) {
        if (record.side || typeof record.dshSessionId !== 'string' || !record.dshSessionId) continue;
        const known = roots.get(record.dshSessionId);
        if (!known || (record.createdAt || 0) > (known.createdAt || 0)) roots.set(record.dshSessionId, record);
      }
      // A conversation's directory is its Session's workspace on this machine, as the app knows that Session: the same directory, on the same
      // connection, stands for the same remote one — so it is told like a local conversation's, and ordered by it the same way.
      return [...roots.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map(record => {
        const label = referenceTitle(record.title) ?? record.id;
        return { sessionId: record.id, label, displayTitle: label, ...(typeof record.cwd === 'string' ? { cwd: record.cwd } : {}),
          createdAt: record.createdAt, updatedAt: record.updatedAt, origin: origin(record) };
      });
    },
    async open(sessionId, signal) {
      const record = store.get(sessionId);
      if (!record) throw refusal('not_found', `The remote conversation ${sessionId} is no longer in the registry`);
      const words = await readJournalWords(store, record.id, { maxBytes, signal }).catch(failure => { throw unreadable(failure, record.id); });
      // A journal that is not there while its record says events were written is a record damaged, not an empty conversation.
      if (words.capturedThroughSeq === 0 && (record.eventSeq || 0) > 0) throw refusal('corrupt', `The journal of ${record.id} holds no event, while its record says ${record.eventSeq} were written`);
      // Where the conversation's Agent worked is its remote directory, not the mirror of it on this machine.
      return journalSurface(words, { version: ACP_EVENT_VERSION, cwd: typeof record.remotePath === 'string' && record.remotePath ? record.remotePath : null });
    },
    origin: sessionId => { const record = store.get(sessionId); return record ? origin(record) : undefined; },
  };
}
