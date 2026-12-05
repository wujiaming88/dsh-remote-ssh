// An ACP agent over stdio, standing in for the remote adapter in the end-to-end
// tests. It speaks the same JSON-RPC as a real agent and is a real process: it
// can be slow, busy, refuse to resume, or die. What it does is read from a JSON
// file at every request, so a test can change it while the agent is running.
//
//   { resumeDelayMs, resumeFails, chunkCount, chunkDelayMs, busy, dieOnPrompt }
//
// The transport waits for a ready line on stderr before it sends anything.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';

// Read again at every request, so that a test can change what a running agent does.
const behavior = () => { try { return JSON.parse(readFileSync(process.env.E2E_AGENT_BEHAVIOR, 'utf8')); } catch { return {}; } };
process.stderr.write(`[dsh-acp-runtime] ${JSON.stringify({ type: 'ready', cwd: process.env.E2E_AGENT_CWD || process.cwd() })}\n`);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const turns = new Map();
let created = 0;
const send = value => { if (value) process.stdout.write(JSON.stringify(value) + '\n'); };
const update = (sessionId, value) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: value } });

async function prompt({ sessionId }) {
  const turn = { cancelled: false };
  turns.set(sessionId, turn);
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on it: ' } });
  if (behavior().dieOnPrompt) { await sleep(30); process.exit(3); }
  if (behavior().busy) {
    // A turn that does not end until it is cancelled: the owner is busy for as long as the test wants.
    for (let n = 1; !turn.cancelled; n++) { await sleep(100); update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `part ${n} ` } }); }
    return { stopReason: 'cancelled' };
  }
  for (let n = 1; n <= (behavior().chunkCount ?? 3); n++) {
    if (turn.cancelled) return { stopReason: 'cancelled' };
    await sleep(behavior().chunkDelayMs ?? 20);
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `answer ${n} ` } });
  }
  return { stopReason: 'end_turn' };
}

async function handle({ method, params = {} }) {
  switch (method) {
    case 'initialize':
      return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: {}, sessionCapabilities: { resume: true } }, authMethods: [] };
    case 'session/new':
      created++;
      return { sessionId: `e2e-${created}`, modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] } };
    case 'session/resume':
      await sleep(behavior().resumeDelayMs ?? 0);
      if (behavior().resumeFails) throw new Error('The agent cannot resume this Session');
      return { sessionId: params.sessionId, modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }] } };
    case 'session/prompt':
      return await prompt(params);
    default:
      return {};
  }
}

createInterface({ input: process.stdin }).on('line', async line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'session/cancel') { const turn = turns.get(message.params?.sessionId); if (turn) turn.cancelled = true; }
  let result;
  try { result = await handle(message); }
  catch (error) { if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: String(error.message || error) } }); return; }
  if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: result ?? {} });
});
process.stdin.on('end', () => process.exit(0));
