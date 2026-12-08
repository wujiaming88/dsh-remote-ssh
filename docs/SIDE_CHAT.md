# 侧边聊天（Side chat）

A side chat answers a question about the work of a main conversation without
interrupting it. It is the plugin's counterpart of Codex's `/side` and of the
Codex desktop app's side chat: a **fork of the main conversation that carries
standing instructions**, not a second main conversation.

## What it is

| Property | Main conversation | Side chat |
|---|---|---|
| Knows earlier turns | its own history | inherited by `session/fork` from the main conversation |
| Shown in the session list | yes | never: it has no DSH Session |
| Agent process | one per main conversation | at most **one** side chat is running in the whole Host |
| Authorization | its DSH Session | the DSH Session of the main conversation it belongs to |
| Survives a Host restart | yes (durable owner) | no: its process ends, its journal stays, it resumes when reopened |
| Recorded history | every event | only its own turns; the inherited turns are not copied |

A side chat is an ordinary plugin Session (`AcpSession`) in the ordinary store,
with one extra field:

```json
"side": { "sourceId": "<plugin session id of the main conversation>",
          "sourceSessionId": "<adapter session id of the main conversation>",
          "sourceDshSessionId": "<DSH Session id>", "rules": 1 }
```

Every rule below is enforced in one place.

## Rules that always hold

1. **A side chat never interrupts the main conversation.** It is a separate
   Agent process, forked by its identifier from a new connection. The main
   conversation may be idle or in a turn; nothing is sent to it
   (`lib/side-chats.js`, `open`).
2. **A side chat exists only for a main conversation that has started.**
   Forking needs the main conversation's adapter session identifier, which
   exists after its first `session/new` or `session/resume`, and a message in
   the main conversation: measured on one host, Pi and Codex both refuse to
   fork a conversation that has none, and nothing can be asked beside work
   that has not begun. The reason is given by the Host before the adapter is
   asked, as `side_chat_unstarted`.
3. **The standing instructions travel with the first prompt and with no
   other.** They are sent as a text block of their own, ahead of the user's
   message, and the user's message is recorded and sent unchanged
   (`AcpSession.prompt(text, { preamble })`). The model keeps reading them in
   the history of every later turn. The panel states the instructions in words
   of the interface language. Whether a message was sent is read at the start
   of the side chat's journal, where its first message is: an answer is many
   events, and would push that message out of any reading of the end.
   **What it runs with.** A fork begins with the permission mode and the model
   of the main conversation. Measured for Codex, Claude Code and TRAE on one
   host, each after the main conversation had been switched to a mode that is
   not the adapter's first: the fork reported that mode. Pi reports no
   permission modes, so its side chat shows no seat for one. The side chat's
   composer shows both the way the main conversation's does — they are built
   by one function, `composerSeats` — and a change made there is made to the
   side chat alone.

4. **One main conversation has at most one side chat, and one side chat is
   running in the Host at a time.** Opening another ends the process of the
   one before it. Its journal stays.
5. **Closing the panel ends the Agent process.** A side chat that is not on
   screen holds no process, no connection and no memory on the remote host. An
   answer that is being written when the panel closes is left to finish; the
   process ends by itself when that turn is over, and the answer is in the
   journal when the panel is opened again.
6. **The inherited turns are never copied into the side chat's journal.**
   The transcript starts at the side chat's own first message.
7. **A side chat is never a DSH Session.** It has no `dshSessionId`, so no
   session list, binding, copy, archive or workspace action can name it.
   Ending or archiving the main conversation ends its side chat for good.
8. **A request for a side chat is authorized by its main conversation.** The
   route resolves the side chat, then asks DSH about the main conversation's
   Session exactly as a request for that Session would (`sideRecord` in
   `lib/index.js`).

## Lifecycle

```
selection action, or a question typed in the panel
        │
        ▼
sideChatOpen { id: <main conversation>, dshSessionId }
        │  has a side chat already? ── no ──▶ end any other running side chat
        │                                     build Session { side, forkSessionId }
        │                                     start()  →  session/fork
        │                                     end any other running side chat (if resumed)
        ▼
acpResume / acpAttach / acpPrompt … { id: <side chat>, dshSessionId: <main> }
        │  not running? → runtime.resume(id)  →  session/resume
        ▼
panel closed → sideChatClose → process ended (after the answer, if one is being written), journal kept
main conversation ended or archived → side chat ended for good
Host stops → every side chat process ends
```

## Memory

- **Remote host.** One running side chat is one more Agent. Measured on one
  host after a single turn: Pi 194 MB, TRAE 221 MB, Claude Code 424 MB,
  Codex 1519 MB (sum of the adapter's process tree). Rule 4 and rule 5 are
  what keep that cost to at most one Agent, only while it is on screen.
- **Host.** A side chat's journal is bounded by the same event ceiling as any
  Session (`maxEvents`), and holds only its own turns. Nothing is read from
  the main conversation's journal to build a side chat.
- **Browser.** The panel owns one `SessionClient`, released when the panel is
  unmounted. It is not part of the session pool, so it never evicts a main
  conversation's client.

## Routes

| Route | Asked for | Answers |
|---|---|---|
| `sideChatOpen` | `{ id, dshSessionId }` | the running side chat of that main conversation |
| `sideChatLookup` | `{ dshSessionId }` | `{ sideChat }` or `{ sideChat: null }`; starts nothing |
| `sideChatClose` | `{ id, dshSessionId }` | ends the process; the journal stays |
| `acpResume`, `acpAttach`, `acpEvents`, `acpState`, `acpPrompt`, `acpCancel`, `acpPermission`, `acpSetMode` | `{ id: <side chat>, dshSessionId: <main> }` | the ordinary answers |

The ordinary routes recognize a side chat by its identifier; that is the only
branch they have (`record`, `ensureRunning`, `preparePrompt`).

## Not in this version

- Attachments, queued messages and steering in a side chat: it takes one text
  message at a time.
- A `/side` command in the main conversation's composer: the panel's own input
  is that entry.
- Keeping a side chat's process alive across a Host restart, and the per-Agent
  differences in what a fork inherits from a turn that is still running.
