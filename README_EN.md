# dsh-remote-ssh

English | [中文](./README.md)

Remote Claude Code / Codex / Pi / TRAE CLI / Hermes conversations over SSH, integrated with DSH workspaces. **3.0.0-rc.83** implements one current DSH contract and a complete remote ACP runtime, without backward-compatibility layers.

> Offline tests are not GUI acceptance; dark/light theme, focus and pixel-level appearance still need manual verification in a browser.

## Current capabilities

- **Remote Claude Code / Codex / Pi / TRAE CLI / Hermes**: connect over SSH or Kerberos/GSSAPI and execute in the actual remote working directory, without taking over local DSH conversations.
- **Native-style conversations**: message, tool-row, composer and attachment views are local copies of DSH's own interface source. Since 3.0.0-rc.145 the composer's bottom row and the basic controls (checkbox, state dot, input) follow the source of the installed DSH 0.3.0-rc.1, and the focus ring seen with the keyboard comes from the installed theme; since 3.0.0-rc.146 the buttons, tags, menus, dialogs, message actions, running line and tool rows are re-read from the same source, since 3.0.0-rc.147 the text views, the queued-message editor, the attachments and the per-turn summary are re-read from the same source too, and since 3.0.0-rc.148 so are a command's terminal block, the exit-code badge of a failing command and the per-turn summary row (the connection status bar and the side-chat styles excepted). Action names sit next to paths, and only the final reply of each authoritatively completed turn has a message-copy icon. Copy controls appear on hover or keyboard focus on hover-capable devices and stay visible on devices without hover support.
- **Conversation controls**: streaming, permission and form requests, model/mode selection, send/stop, history loading, reconnect, and remote-session rename, pin and fork.
- **Attachments and files**: text, images and ordinary files; ordinary files upload on Send and provide verified remote-path references. Remote file browsing, editing, upload/download and optional Git worktrees are also supported.
- **Durable execution and message delivery**: newly created durable tasks keep their remote owner across local network loss or Host exit, with native steering and removable queued input. When “Prevent system sleep while running” is enabled, the Host continuously holds a local sleep assertion (macOS `caffeinate -i -m -s`, Linux `systemd-inhibit`) whether or not any remote turn is running. A locked screen on power can keep working; turning the switch off releases it. It may use more power while enabled. Lid-close sleep, power loss or forced system sleep can still stop the local Host, but never cancel the remote task. Finish legacy tasks before upgrading; see [recovery and upgrade boundaries](<docs/DURABLE_EXECUTION.md>) and [delivery contracts](<docs/MESSAGE_DELIVERY.md>).
- **Opt-in Kerberos maintenance**: an independent Host runtime switch, off by default, checks the local default cache at startup, periodically and before every Kerberos SSH launch. macOS system Heimdal prefers noninteractive renewal and can use an existing Keychain entry; the plugin never reads or stores passwords. Valid, authentication-required, failed and unsupported states remain distinct. See [mechanism, bootstrap and platform boundaries](docs/KERBEROS.md).
- **Factual status**: turn status and elapsed time, context occupancy and unread-completion indicators, without inventing statistics absent from the protocol.

Version **3.0.0-rc.148** passes **2058 automated tests** (196 files, including the tests on the real host, none skipped), the **127-module client build** and the **14-module remote worker build**. The changed source lines are **114/114 (100%)** covered. Page tests render, with the real components, a command in a terminal block reporting exit code 0, a non-zero code, a signal, no exit at all or still running — with its state dot, pill, directory prompt and word-alone copy control — a failing command's row with its exit badge and a body that does not repeat the row's title, a command that overflows and one that does not, a table that fills and one that scrolls, a table inside a quote, saving, breaking a line and cancelling while rewriting a queued message, a menu's destructive row, a dialog's header next to its body, the hairline above the running line and a tool row with its IN/OUT card. Real GUI visual and interaction acceptance remains pending.

[Changelog](./CHANGELOG.md) · [Native UI sources and adaptation boundaries](./docs/NATIVE_UI.md)

## Principles

- The ACP adapter, CLI, cwd, skills and MCP run together on the remote host.
- Workspaces store connections and directories, not Agent defaults. Explicitly choose an Agent and permissions in each new Session; the selection is immutable. Claude and Codex Sessions can share a workspace without changing existing bindings.
- Local Sessions keep native Chat. Unknown metadata and unrelated remote failures cannot seize it. No filesystem/file-reference monkeypatches, terminal overrides, global fetch replacement or cross-plugin DOM mutation.
- Actual remote turns produce legitimate paired native `turn/start`, `user/message`, and `turn/end` records. Queuing is not execution. Native New Session can therefore distinguish a used remote Session from an eligible blank without placeholder events.
- The only model tool, `remote_session_status`, reads the executing Session's status. It cannot start an Agent, approve permissions, answer forms or change a backend.
- There are no local adapter wrappers, TUI/Shell panels, sync/write-back paths, old sidebar adapters, schema migrations or older-DSH fallbacks.
- The text of an assistant reply and its code blocks are drawn by the app's own Markdown, with a fallback. Controls and icons are still copied from the installed DSH release and no Harness Client package is imported; only a reply's body asks the app's module table, by name while the page runs, for the app's own `MarkdownText` (syntax highlighting, formulas, tables). When the running DSH gives none, lacks a component, or the component throws while drawn, the plugin's own safe Markdown renderer draws the reply and the page stays usable. See [native UI adaptation](./docs/NATIVE_UI.md).

## Requirements

- DSH `0.3.0-rc.1` (`engines.dsh` is `^0.3.0-rc.1`, which is what DSH checks compatibility against), local Node.js 22+.
- SSH key/ssh-agent or Kerberos/GSSAPI. Obtain a valid Kerberos ticket first when needed.
- Remote Node.js 22+, npm and bash; Python 3 for files/worktrees and Git for worktrees.
- Valid remote CLI authentication, proxy/model gateway and quota. Detecting an executable does not verify model access.

Pinned remote dependencies: ACP SDK `2.9.1`, Claude adapter `0.109.1`, Codex adapter `2.9.0`, Pi adapter `pi-agent-acp 0.2.0` (pinned from a GitHub tag). Pi requires Pi 1.6.1+ on the remote host. TRAE CLI speaks ACP itself (`traecli acp serve`), so no adapter is installed for it: it must be installed and logged in on the remote host (`~/.local/bin` by default), and preparing it only creates the runtime directory. Its services must bypass the company proxy, or every request fails (996); see CHANGELOG 3.0.0-rc.111. Preparing them requires an explicit installation-plan confirmation. The default remote prefix is `~/.local/share/dsh-remote-acp/v1`; preparation uses no sudo, changes no shell configuration and does not install system Node.

## Use

1. In **Settings → Remote SSH**, create a key/Kerberos profile or select SSH config data and explicitly save it. Test the connection.
2. In **Add workspace → Remote workspace**, select only a connection, directory and optional owned worktree, without choosing an Agent.
3. Use the workspace's native **New Session** action. Choose **Claude Code / Codex / Pi / TRAE / Hermes** and permissions in the main conversation, then click **Start session**. Accept edits is the default permission (Pi and TRAE CLI keep their own policy); Bypass requires explicit confirmation. Hermes' three permissions map to its own three modes, which cover file edits only: whether a terminal command asks first is set in Hermes' own configuration. Hermes takes no message into a running turn (queue only), takes no remote file attached by path (its content can be sent as text), reports no cost, and refuses a side conversation while it is answering — it can be opened once the turn has ended. Hermes' first start on a host can take a few minutes. No remote Agent starts or workspace default binds before selection.
4. When dependencies are missing, inspect and confirm **Prepare remote runtime**. Errors remain explicit; the plugin does not intentionally switch a confirmed remote conversation to a local execution backend.

After selecting an Agent, **New session** in the conversation header creates an independent session in the same workspace and lets you choose another Agent, preserving the current session. Unlike the native workspace entry, it does not reuse an already-selected blank that has not sent its first message.

Local directories use native DSH and its native directory picker. Remote workspaces do not offer a misleading DSH option that would merely operate on an empty local anchor.

### Chat

- Enter / the primary send button use DSH's native `busyEnter` preference: Queue by default while running. Ctrl/Cmd+Enter uses the other mode (Steer by default); Shift+Enter adds a newline. Drafts clear after Host acknowledgement.
- While running, the primary button becomes an icon Stop instead of the text button; a non-empty draft keeps Send/Steer.
- Model, reasoning and mode controls follow actual adapter capabilities and update after confirmation.
- Explicit Queue uses the durable remote owner's FIFO; native Steer reaches Codex `turn/steer`, Claude Code streaming input or TRAE CLI `_session/steering` without cancel-and-resend. The native-style queue supports viewing/removing unsubmitted messages. Unsupported or expired steering retains the draft rather than silently queueing; unknown outcomes retry the original ID/mode. See [delivery contracts](<docs/MESSAGE_DELIVERY.md>).
- Stop cancels execution/queued work without deleting history.
- The remote file sidebar shows VS Code-style language/config/image glyphs. Code and config files open in a syntax-highlighted read-only preview, Markdown renders, JSON is formatted, common raster images preview inline, and every text file can switch back to source editing.
- Permission requests and form elicitation support choices, multiple selection and custom answers, including AskUserQuestion. Unsupported schemas decline explicitly; URL/OAuth elicitation is not advertised.
- `/` opens actual commands/skills; arrows select, Enter/Tab insert and Escape dismisses. The command roster is restored from the session snapshot, so it survives long/resumed sessions.
- `@` browses workspace files. Text/image references use a bounded snapshot both for actual ACP input and native durable recording. This snapshot picker does not read archives or other binary content; for an ordinary file already on the remote host, include its path in the message.
- Select with “+”, drop, or paste files. Text/images retain their existing input flow and image capability checks. Other ordinary files (ZIP, PDF, Office, audio/video, etc.) upload only when Send is clicked, then contribute a remote-path text reference—not binary/base64 model input.
- Up to 16 attachments per message: 1 MiB total text, 2 MiB total images (beyond that they are uploaded to the remote workspace and sent as files); an image attached by its path in the workspace may be up to 5 MiB; other files are limited to 64 MiB each and 256 MiB combined. Uploaded files live under the remote workspace's `.dsh-attachments/<session scope>/<upload ID>/<safe filename>` without overwriting same-name files. Transfer support does not guarantee the remote parsing tools are installed.
- Cards show pending/uploading/uploaded/failed states. Failures retain drafts; retry reuses upload IDs and confirmed receipts. Queue and Steer share attachment authorization/admission checks. Native steering accepts only validated supported content; unsupported content is explicitly rejected and the draft remains available for queued send. Selecting does not upload; the plugin never automatically extracts or executes files. Removing a card does not delete remote files already uploaded.
- Unsent files and upload receipts remain in page-process memory across session switches, not in localStorage. Refreshing or closing the application does not restore local File objects; text drafts remain persisted. References are checked by size and SHA-256 before admission: moved/modified files cause explicit failure, not overwrite. If an earlier submission had an unknown outcome, check history first; a reference-validation failure does not establish that the earlier message was never delivered.
- The transcript uses native presentation: user messages are right-aligned bubbles, assistant text is full-width; thoughts, tool calls, subagents, plans, terminals, session messages, notices and compaction are lightweight disclosure rows with turn/parent identity.

### Native stream and composer

- Visible rows retain canonical event order. Only consecutive reasoning, tool, plan and related records from the same Session/Turn form a process run; assistant prose (including intermediate updates), inputs and notices remain standalone. Steering separates pre-input and post-input runs instead of moving earlier work across the new input. Each Turn still has one completion summary controlling all of its runs. Run headers derive native-style activity titles such as “Read files, searched code, edited files, etc.” from actual tool records, without a redundant “Ended” status on success. Only the authoritative final reply offers whole-turn copy, and cancelled/interrupted Turns do not fabricate one. Streaming follows the tail, scrolling up pauses following, and history prepends retain identity for complete contiguous runs and preserve the reading position. Expanded runs use bounded scrolling.
- Compact tool rows place the native action icon and name next to the path/summary without repeating the path, and the expanded body no longer repeats the title or summary the row already shows. Assistant text keeps only the icon that copies the current segment.
- A command's step follows the app: when the Agent reports an exit code, the terminal block draws a state dot at the head of the first command line (green for 0, red for anything else, the app's turning loader while it runs), a failing exit adds an 「exit code N」 badge at the row's end and a red pill in the terminal block, and the summary stays the description. When no exit code is reported none of this is drawn — there is no “no exit code” pill — and only then does a failure show the error's first line as its summary. A command a signal ended is shown by the number the Agent reported (Pi reports 143). The output does not wrap and scrolls sideways; the command itself wraps. The prompt label is the last segment of the reported directory, or `$` when none was reported — the session workspace is never used to fill it in. The copy control is the word 「复制」 alone. The per-turn summary row says only how the turn ended and how long it took, with no activity title; a read keeps 8 lines and a diff 9 when folded.
- Thinking renders as a "think icon + single-line summary + chevron" with a soft shimmer while streaming; expanding shows the full content without resetting on stream updates.
- Below the composer, a native ContextMeter-style context ring (click-open: percent, `~used / capacity` and a bar) plus a session-statistics pill (turn count, elapsed time); no hover icon and no session path/ID.
- Tool/subagent/plan rows show only a summary when collapsed and mount Diff/Read/Terminal or a structured result when expanded; raw payloads sit in a secondary "Raw details" disclosure.

Terminal cards are output views, not interactive TTYs. Command and subagent controls are limited to what the adapters actually expose.

### Rename, pin and fork

The remote conversation header's native ellipsis menu provides **Rename / Pin (Unpin) / Fork**.

- Rename updates the same DSH Session and synchronizes the CLI using ACP `session/set_title`, using the returned normalized title. Native sidebar renames also synchronize; asynchronous failures produce a native notification that opens that session’s synchronization status. A remote failure does not pretend to roll back the committed DSH name; failed/unknown synchronization remains explicit. Cold/archived titles use a metadata-only connection, not new/resume/prompt.
- Pin uses the native WorkspaceRegistry's one persistent ordering; there is no second remote pin concept.
- Fork invokes the real remote `session/fork`, creates an independent remote identity/controller and then publishes a new inherited DSH conversation. It does not reconstruct context from a prompt or publish an empty shell. Actual model/reasoning/permissions are verified without escalation; pins and pending approvals are not copied.

Only the **latest whole context** is supported. The source must be idle, with no queued turns, approvals or configuration operations; unarchive it first if necessary. Forks share the working directory and do not copy files or create a worktree.

The native **Fork Session** row action and shortcut route remote Sessions through the ACP fork above, while local DSH Sessions retain their native fork. No duplicate remote-fork or terminate row action is registered. A running fork appears in the source row's trailing slot, never in `sidebar.session.row.leading`.

The dialog opens immediately with the current stage and total elapsed time. Copying shows real processed/total counts; later stages use indeterminate progress. Closing it does not cancel work, and repeated clicks reuse the same operation ID. Completion after dismissal or a Session switch notifies instead of stealing navigation. Reconnect snapshots, operation revisions, and request versions prevent stale Promises, metadata, or historical events from regressing newer state.

Persistent operation IDs, stage timings, and two-phase results distinguish remote completion from local publication. Recoverable failures reuse the same child rather than forking again. Only `remotePending` without a confirmed remote identity is unknown: it is not automatically retried, and a new attempt requires explicit acknowledgement. History is copied in one asynchronous streaming pass, bounded to 1,000 events and 8 MiB of actual serialized bytes per batch. Inherited events carry provenance and do not replay tools or create new native turns.

### Files and worktrees

The session sidebar provides remote browsing, text/image preview, editing, upload and download. Paths are resolved against the real Session workspace. Saves use SHA256 version checks and atomic publication; uploads need confirmation to overwrite. Uploads and downloads have no size limit: a file is streamed over ssh and the Host never holds it in memory as a whole. Each transfer is verified by SHA-256 when it ends; one that does not verify, or is interrupted, saves nothing on download, replaces nothing on upload and leaves no temporary file on the host. While a transfer runs the page shows the bytes transferred so far, as the browser reports them, and it can be stopped at any time. A download first asks where to save, then writes the file to that place as it arrives; the file is put there only after the Host's check passes, and a transfer that fails the check or is stopped leaves no half file behind and does not touch a file of that name. Where the browser cannot ask for a place first, the file is taken whole, checked, and then handed to the browser, and the page says so. Dirty editors block closure/navigation. Only PNG/JPEG/GIF/WebP are inlined as images, not HTML/SVG.

Workspace creation can explicitly create a Git worktree from a branch/base. The Host records ownership before exposing removal. Removal requires confirmation and no active Sessions; dirty worktrees are refused, with no force removal or branch deletion. Ordinary workspace unregistration preserves directories.

## Lifecycle and data

- Switching views or closing the browser does not cancel remote work. The plugin keeps two recent browser clients warm; inactive clients expire after 10 minutes or are evicted by LRU, while mounted readers remain protected.
- The side panel: 「文件」 is one tree of the workspace's folders that opens in place, marking the files Git reports as changed; 「搜索」 searches file names or contents; 「Git 改动」 is read-only, with unstaged and staged changes in one filterable list, uploaded attachments folded into one row, and the status read again at the end of each turn. The views keep the search results, the selected change and its diff when switched, and a file with unsaved edits no longer keeps the other views from being used. The remote terminal is opened from the header of the conversation; A right-click on a file, a search result or a change offers to download it, copy its path, refer to it in the composer or ask about it in the side chat (a change can also be opened in the editor), and a line number in a tool's row is carried into the file it opens.
a Session's actions (rename, pin, fork, end the remote session) are in the left sidebar's menu for it.
- Reference a conversation: typing `@` in a remote conversation's composer offers the app's local conversations and the plugin's own remote conversations on any host beside the files (at most three per message). When the message is sent, the Agent receives that conversation's words right after it — at most 64 KB per conversation, only what the person and the assistant wrote — and the line under the message says how many were kept and how many omitted.
- While a turn of a remote conversation runs, one line at the foot of the conversation, in the app's own style, says what the Agent last reported: the kind of a tool that is running (「正在运行命令」 and so on), 「等待审批」 or 「等待回答」 while something waits, and otherwise the app's own 「深度求索中，用时 X」. The words rest on events the Agent reported and never guess whether the model is generating.
- Connecting is quicker: once the plugin has loaded, the Host attaches in the background the four most recently used conversations (one new connection at a time per host, and nothing on a host is ever started by it), so that opening one of them does not wait for a connection; attaching to an existing owner runs the node path remembered when it was created instead of starting an interactive shell, and falls back to the shell when that path no longer works. Over a link the Host already holds, a 「正在连接」 shorter than 1.5 seconds is not shown, while the composer still cannot send.
- Unsequenced Host heartbeats arrive every 15 seconds. After 45 seconds without a frame the browser subscription reconnects from its cursor with 1–10-second backoff. Accepted HTTP backpressure waits for drain instead of manufacturing a reconnect; each subscription has a 64 MiB pending budget and a 10-second stalled-drain deadline. Delayed history/action snapshots cannot replace newer same-cursor control state. Message-stream reattachment/recovery is labelled separately from remote SSH recovery. Heartbeats do not prove remote Agent health; missing runtimes or denied access require explicit retry.
- Draft attachments and uncertain request metadata survive view changes and connection eviction within this client-plugin lifetime; only draft text is persisted. ACKs reconcile matching inputs without clearing later edits. Manual retries of uncertain sends retain the original request ID and operation. Plugin/page teardown loses in-memory attachments and pending metadata; identity changes or access revocation clear the corresponding cache.
- Scroll near the top to load earlier pages using wheel, scrollbar, keyboard or touch. There is no routine Load earlier button; errors expose an explicit retry. Anchors are captured just before history publication, rather than using total height growth from independent tail output. No-progress pages stop; short/invisible pages continue for at most three loads per renewed reading gesture.
- Permission/form activity participates in native archive checks. Plugin shutdown reclaims connections but keeps recovery data; profile/workspace removal stops related instances without deleting histories or directories.

New data has explicit schema/version under the current profile's `data/remote-acp/v3/`. Existing user data is not deleted, but old formats are not read or migrated. Old remote workspaces must be added again.

## Structure

- [Host entry](./lib/index.js): routes, authorization, lifecycle and the read-only status tool.
- [Configuration](./lib/config.js), [SSH](./lib/ssh.js), [workspaces](./lib/workspaces.js), [bindings](./lib/bindings.js), [files](./lib/files.js).
- [ACP orchestration](./lib/acp.js), with separate core/config/events/requests/store/transport modules.
- [Native turn recorder](./lib/remote-turn-recorder.js): legitimate Session events and a deduplicating projection.
- [Client entry](./src/client/index.js), with independent settings, creation, conversation, state, files, controls and CSS modules.

A Session's row shows, in the Sidebar's own leading cell (`sidebar.session.row.leading`), two things: the mark of the Agent the Host confirmed for that Session — only when that Agent has a known mark — and the plugin's status mark for the remote execution (running, waiting for approval or an answer, completed and not yet viewed, error). With both, the status sits at the corner of the mark, and the whole stays within the 16 px the app gives the cell. Both read one shared, session-authorized metadata stream by Session id: nothing per row starts or resumes an ACP session, and nothing in the page searches or watches the DOM of the app or of another plugin. A lost overview degrades to unknown; cold history never guesses success. Native reminders keep priority: while a row carries the app's own status dot (a pending interaction, a new message, live activity), the app owns that cell and does not mount the seat.

The client imports only Host React as a module; base controls and icons are copied from the installed DSH release and locally adapted with plugin-owned classes, and existing public native factories remain in use. The text of an assistant reply and its code blocks are drawn by the app's own `MarkdownText`, asked for by name from the app's module table while the page runs (never imported): it draws syntax highlighting, formulas, tables and footnotes, and a code block already drawn stays the same element while the reply streams. When it is not there, or it throws while drawn, the plugin's own safe Markdown renderer draws the reply instead. Either way no HTML is executed and pixel-identical rendering is not claimed. The text of a thought, a tool's output and a file preview keep the plugin's own Markdown subset. See [source, license and adaptation details](./docs/NATIVE_UI.md).

## Build and install

```bash
npm run build
npm test
```

`tests/real-host-rebuild.test.mjs` is skipped unless a real host is named. It then starts a Session on that host with the real Host, runtime, SSH and Agent, ends its owner, rebuilds it, and removes what it created:

```bash
DSH_REAL_HOST='{"name":"h","host":"10.0.0.1","user":"me","authMethod":"kerberos","remotePath":"~"}' DSH_REAL_AGENT=traecli node --test tests/real-host-rebuild.test.mjs
```

`lib/client.js` is generated with one module factory. Install a candidate using DSH **Plugins → Add plugin → Local directory**; Git commits and version tags do not imply an npm release; verify the actual package source and version before installation.

HTTP routes live under `/remote-ssh/v3/` and use one JSON envelope, current DSH authentication and resource authorization. The namespace is owner-only; old URLs, anonymous authorization and LiveShare fallbacks are not registered.

## Boundaries

- Journal pages currently use sequential disk scans, without automatic permanent-history deletion.
- SSH loss or a local Host restart does not cancel a durable remote owner. Remote machine reboot, owner/adapter crash, and login policies that kill an entire cgroup are different failures: an unknown owner is never replaced automatically; the reader can rebuild it as an explicit, confirmed action, which starts the Agent afresh and keeps the conversation kept here. Same-UID/root processes remain trusted; no user service or linger setting is enabled implicitly. See [execution, recovery and resource limits](<docs/DURABLE_EXECUTION.md>).
- No password authentication, native ACP audio content blocks, arbitrary URI attachments, old-data migration or automatic per-session worktree allocation. Audio/video files can upload as ordinary files, but remote parsing capabilities are not guaranteed.
- ACP reports only `used/size/cost`: no system/tools/messages context breakdown, per-turn input/output/cache tokens, tokens-per-second or LLM/tool timing. The UI shows current-context tokens, a single occupancy segment, turn count and running state; session age appears in statistics details, not as execution time. Cost data is not displayed, and missing native metrics are not fabricated.
- DSH publishes no general-purpose Markdown factory, and its plugin guide advises third-party plugins not to load `@deepseek-ai/dsh-client-ui-primitives`. By the owner's compromise a reply's text and code blocks use its `MarkdownText` directly, with a fallback to the plugin's own renderer when it is missing, incomplete or failing; the text of a thought, a tool's output and a file preview use the plugin's own safe Markdown subset (no HTML execution, no inline executable documents, no formulas or highlighting). What the app's component draws in its own place is the app's decision: a code block's copy action says nothing when the clipboard refuses, an image in a reply opens in the app's own preview (no zoom buttons, original download or failed-preview retry), and what is said of a path outside the workspace, or one that fails to open, is shown under the reply rather than beside the path.
- DSH has no verified composable early rejection hook for native prompts. Normal plugin UI keeps the remote backend, but Host-level prevention of an owner directly invoking native `session/prompt` is not claimed. No private patch or late fake guard is installed.
- The Agent mark and the status mark of a row show only on rows where the app mounts `sidebar.session.row.leading`: blank Sessions (no first message yet), archived Sessions and search-result rows show none, and while a row carries the app's own status dot the cell is the app's.
- Real GUI dark/light theme, focus, keyboard and pixel-level appearance have not been manually verified.

[MIT license](./LICENSE)
