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
| Lives as long as | its DSH Session | until its tab is closed, or its main conversation ends; hidden, it is only released |
| Survives a Host restart | yes (durable owner) | its process does not; if its panel is still open, the record left behind is resumed |
| Recorded history | every event | only its own turns; the inherited turns are not copied |

A side chat is an ordinary plugin Session (`AcpSession`) in the ordinary store,
with one extra field:

```json
"side": { "sourceId": "<plugin session id of the main conversation>",
          "sourceSessionId": "<adapter session id of the main conversation>",
          "sourceDshSessionId": "<DSH Session id>", "rules": 1 }
```

Every rule below is enforced in one place.

## The panel

The panel has no heading of its own: its tab names it. Before the first
message it shows one invitation, in the middle of the space above the
composer: a line on what a side chat is for, the instructions in one sentence,
and three questions to start from — about the main conversation, or about text
offered to the side chat. A question offered is asked as written when it is
clicked. With the first message the invitation goes, and the conversation has
the whole height. Nothing is read from anywhere to write the questions: they
are the interface's own (`sideChatStarters`).

A panel that cannot be drawn says so. The panel is drawn behind a boundary of
its own: when a part of it throws while it is drawn, the panel says that some
of it could not be shown, gives the reason in the words of the error, and
offers a retry that draws it again — never a blank tab. What the app binds for
the panel follows the app's contract: a store is named under `hooks` and
reaches the panel as a hook (`remoteSessionStatuses` → `useRemoteSessionStatuses`).
From 3.0.0-rc.136 to 3.0.0-rc.164 the store was passed as the hook itself, the
panel threw in its first line and was left blank.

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
   **Before it has an Agent.** A side chat starts with its first message, and
   until then there is no Agent to report a mode or a model. Its composer
   still shows what the first message will be sent with: the modes and models
   its main conversation's Agent reported (`sideChatLookup` answers with them
   as `inherited`), with that conversation's current ones chosen — which is
   what the fork takes over. A choice made there is kept by the panel, shown
   in place of the inherited value, and applied the moment the side chat
   starts, after the fork's own inheritance and before the first message.
   It is shown from a report, never made up: an Agent that reports no
   permission modes has no seat for one before the start either (measured on
   one host: Codex 4 modes and 6 models, Claude Code 5 and 5, Pi 0 and 269).

4. **One main conversation has at most one side chat, and one side chat is
   running in the Host at a time.** Opening another ends the one before it,
   and nothing of it is kept.
5. **A side chat ends when its tab is closed, or with the main conversation —
   and at no other time.** Leaving the screen in any other way — another tab
   of the right sidebar, a folded sidebar, another Session — only releases
   its Agent: at once when it is idle, and when the answer is done when it is
   answering. What was said stays. When its panel comes back, the conversation
   is shown from its journal at once and resumed, without forking again. The
   app asks the plugin before it closes a tab (`registerCloseHandler`); the
   side chat is ended there, and only there. This is the owner's decision:
   *侧边聊天应该保留，只要我主动关闭侧边聊天时才关闭*. In 3.0.0-rc.118 a side
   chat ended whenever its panel left the screen, on the owner's decision of
   that time; switching to another Session unmounts the panel too, which is
   what the owner then found.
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
        │                          yes: a record left by a Host restart
        │                                     → resume it (session/resume), not fork again
        ▼
acpResume / acpAttach / acpPrompt … { id: <side chat>, dshSessionId: <main> }
        │  not running? → runtime.resume(id)  →  session/resume
        ▼
panel leaves the screen → sideChatRelease → Agent released (at once, or when the answer is done); record and journal kept
tab closed → sideChatEnd → turn cancelled, Agent released, record and journal removed
main conversation ended or archived → its side chat ended the same way
Host stops → every side chat process ends
```

## Beside the files

The side chat and the files of a conversation are two surfaces of the same
work, and a person reading one often needs the other: the file an answer names,
or a question about what a file says. The right sidebar has one column. Left
alone, opening one hides the other — and a side chat that is hidden is
released, and has to be resumed when its panel returns (rule 5).

So, when the sidebar has room for two columns — 720 px or more, two of
`SIDE_BY_SIDE_COLUMN` (360 px, the narrowest column in which either is still
worth reading) — a surface is opened **beside** the one that is showing. The
app is asked with `openTab(kind, { preferNewPane: true })`, which it honours
when it can split the sidebar and quietly ignores when it cannot:

- a file opened from the main conversation or from the side chat, while the
  side chat is showing;
- the side chat, asked for from the selection toolbar while the files are
  showing;
- the header's folder button, which now shows the files when something else is
  showing. It folds the sidebar only when the files are all it shows, as the
  app's own button does: with a side chat beside them, folding would end that
  side chat, so the files are removed by closing their tab.

Narrower than that, the app shows one at a time, as it does without this
plugin, and a side chat ends when it is hidden. A tab that already shares a
column with the other surface is only brought to the front, never moved: the
app leaves moving tabs to a person (dragging, ⌘\). These rules are in
`src/client/sidebar-placement.js`, and nowhere else.

## Memory

- **Remote host.** One running side chat is one more Agent. Measured on one
  host after a single turn: Pi 194 MB, TRAE 221 MB, Claude Code 424 MB,
  Codex 1519 MB (sum of the adapter's process tree). Rule 4 and rule 5 are
  what keep that cost to at most one Agent, and to none at all for a side
  chat that is not on screen once its answer is done.
- **Host.** A side chat's journal is bounded by the same event ceiling as any
  Session (`maxEvents`), and holds only its own turns. Nothing is read from
  the main conversation's journal to build a side chat. Nothing accumulates:
  a main conversation has at most one side chat, and an ended one leaves no
  record and no journal in the store.
- **Browser.** The panel owns one `SessionClient`, released when the panel is
  unmounted. It is not part of the session pool, so it never evicts a main
  conversation's client.

## Routes

| Route | Asked for | Answers |
|---|---|---|
| `sideChatOpen` | `{ id, dshSessionId }` | the running side chat of that main conversation |
| `sideChatLookup` | `{ dshSessionId }` | `{ sideChat }` or `{ sideChat: null }`, and `inherited`: what a side chat would start with; starts nothing |
| `sideChatRelease` | `{ id?, dshSessionId }` | its panel left the screen: the Agent is released, at once or when the answer is done; the record and the journal stay |
| `sideChatEnd` | `{ id?, dshSessionId }` | its tab was closed: the side chat ends — turn cancelled, Agent released, record and journal removed |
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
- Keeping a hidden side chat's Agent alive. Its conversation is kept; its
  Agent is not, and coming back costs a reconnection (measured on one host:
  2.3 s with Pi, 2.4 s with Codex), during which the conversation is already
  readable.
- Moving a tab into the column beside the other surface when both already share
  one; the app does that by hand.

## Hermes

Hermes refuses to fork a conversation that is answering (`session_busy`). With Hermes a side conversation can be opened once the main conversation has finished its turn; the page says so and keeps the question.
