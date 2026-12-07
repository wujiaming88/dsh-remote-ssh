# Changelog

## 3.0.0-rc.112 — a permission's confirmation names the mode as its Agent does

Enabling, on a TRAE Session, the permission under which the Agent's approvals are skipped opened a confirmation titled *确认启用 Bypass?* with the description *Bypass 将跳过工具审批，允许 Agent 执行高风险操作。仅对可信工作区使用。*, while the box to tick beside it read *我理解风险，确认启用 完全访问 · 跳过审批*. The title had two versions, one for Codex and one for every other Agent, and that one was Claude's; the description named *Bypass* for all of them. Only the box was worded as the Agent itself names the mode. Seen in the GUI by the owner.

- **The title is built from the Agent's own name for the permission**, the same the selector and the box already show: for TRAE *确认启用「完全访问 · 跳过审批」？*, for Codex *确认启用「完全权限」？*, for Claude Code *确认启用「Bypass · 跳过审批」？*. The message shown when the box is not ticked says the same.
- **The description names no Agent's mode.** It states what this plugin itself does under that permission, which is the same for every Agent: an approval request the Agent sends is allowed without asking. That is what the Host does when the permission is set (`handlePermissionRequest`, `permissionMode === "bypass"`), so the sentence is read from the code and not from any Agent. An Agent's own account of its modes is not reported before a Session exists, and none is written in its place.
- **Not verified.** The dialog was not seen rendered by me. Its texts are checked against the reader's own message tables, in Chinese and in English, for every Agent that offers the permission; the check fails on the wording above.
- Tests: 1501 passing (+1).

## 3.0.0-rc.111 — TRAE CLI as a remote Agent, and one list of Agents

TRAE CLI (`traecli`) was already installed on the remote host and speaks ACP itself — `traecli acp serve` — so nothing stands between it and this plugin. It still could not be run: an Agent could only be started through a Node adapter package installed into the remote runtime, and fourteen places in the Host and the reader each carried their own list of the three Agents. A fourth meant a special case in each of them. Measured on the devbox before any code, against 0.219.0: `initialize` reports session resume, fork, list and close, image prompts and native steering; `session/set_title` answers *Method not found*; and the executable lives in `~/.local/bin`, which the non-interactive shell does not put on PATH. In the reader it is listed as **TRAE**, the name of the product; TRAE CLI is the program.

- **One catalog, and everything else derives from it.** `lib/acp-agents.js` has no imports, so the reader's bundle ships it beside the Host. For each Agent it records how it starts, which permissions it can honour, its starting permission, whether steering is native, and where its own approval policy stays in charge. The fourteen lists are gone: the configuration schema, the store's record check, the steering gates, the probe loop, the reader's routing, status store, setup form, labels and icon table all read the catalog. An Agent added there is known everywhere at once, and nowhere else.
- **Two ways to start, recorded per Agent.** Through an adapter package, as before. Or by its own executable, which is started directly and owns the protocol streams while the bootstrap only follows it out, so a lost connection or a stop still ends the Agent. Nothing is installed for such an Agent. Its preparation creates the private runtime directory that durable Sessions keep their state in, and the plan says what it does: *nothing is downloaded or installed*. Its known location outside PATH is tried when the non-interactive login shell leaves it out.
- **A permission is offered only where the Agent has a real one.** TRAE CLI reports four modes of its own: Workspace Edit, Plan, Auto (a reviewer answers the requests) and Full Access. Three have a counterpart here and are offered — `default`, `plan`, `bypass` (mapped to `bypass_permissions`) — with wording of their own. Auto has none, and is not offered under another name; it stays reachable through the mode control, which lists what the Agent reports.
- **Found by measurement, and it decides the design: selecting a mode is itself a permission decision.** Until a client selects one of its modes, TRAE CLI asks before a change. After `session/set_mode` has been called — with `default` as with any other — it stops asking. Same repository, same request for a new file, four runs: no mode set, it asked (2 of 2); mode set explicitly, it did not (2 of 2). With the mode set it also changed a file outside the workspace and ran a command without asking (2 of 2). The Host applies a permission by setting a mode, so under it "Workspace Edit" would never have asked — while the reader was told it asks. So the `default` permission of such an Agent sets no mode and is labelled as the Agent's own policy (*asks before changes*). The catalog records where that holds (`ownPolicy`); it is the rule Pi already followed, now stated once instead of by name.
- **Only an announced tool gets a row.** After a plan is approved, TRAE CLI reports the outcome of an internal step as a `tool_call_update` for a call it never announced, and the reader drew an empty row for it. The Host now records an update only for a call the Agent announced with `tool_call`. The reader's own rule was not changed for this: a first attempt to hide unnamed rows there broke fourteen tests, and rightly — a page of history read from its middle holds updates whose calls are on an earlier page.
- **An approval shows what its call already reported.** TRAE CLI's request to edit names the tool and nothing else: *Editing files*. The call it is about carries the path and the diff. A request that names no location now takes the location, or the path named in the call's input, from the call the transcript already holds — read the same way the tool row above reads it. A request that states its own target is left as it is, and nothing is borrowed from another call.
- **Nothing is synthesized.** TRAE CLI's icon is the mark of its official site — the logo drawn inline on www.trae.cn, the same drawing as the site icon of www.trae.ai and www.trae.cn — shown in one colour like the other Agents' marks; no stand-in was drawn. An Agent without a mark shows no icon rather than a blank block. Titles written by the Agent are not available from it and, as before, are not invented.
- **The existing Agents: measured unchanged.** `main`'s remote bootstrap and this one, started against one fixture for Claude, Codex and Pi: the output of a probe and of a start is identical for each, byte for byte once the temporary path is masked. Three tests that pinned the three-Agent lists now read the catalog, with their intent unchanged; messages that list the Agents now name four. Every change in the transport is inside the remote bootstrap, the launch spec and the preparation plan; the local transport and the close sequence are not touched.
- **Real, end to end, on the devbox — through this plugin's own transport.** SSH with Kerberos, the remote bootstrap, the real `traecli`, a temporary repository. The probe finds the Agent outside PATH and reports that there is nothing to install. The Session records its permission as the Agent's own policy (none applied), and reads four modes, 15 models, native steering and no title support. A prompt is answered in 1.5 s with `PONG`; its usage is on the stop event (16,434 tokens that turn). Asked to create a file, the Agent asks first — *Editing files*, allow once or reject once — the Host answers the approval, the edit completes and the file is on the host. Closing takes 0.2 s and leaves no process behind. A Session created from the GUI takes the durable owner's path: after this build was installed and one was created, its run directory and its TRAE CLI process — started by the plugin, with the proxy exclusion in its environment — were seen on the host.
- **Not caused by this plugin, but it decides whether the Agent works there: the proxy.** The plugin starts the Agent in the owner's own shell environment, and there `https_proxy` is the company relay while `no_proxy` covers `.byted.org` only. TRAE CLI's services — `copilot-cn.bytedance.net`, `copilot.byteintl.net`, `copilot-sg.byteintl.net` — are not covered, and every request failed: *Request service failed, please check if you are in an intranet environment and try again. (996)*. `traecli exec` fails the same way in that shell, so it is neither ACP nor this plugin. With those hosts kept off the proxy the runs above succeed. **To use TRAE CLI under the plugin, the remote shell profile must keep its services off the proxy**, for example by adding `.byteintl.net,.bytedance.net` to `no_proxy`. This build changes nothing about it; the runs above were made with that exclusion added by a test wrapper, not by the plugin. The same was found on a second host, where `no_proxy` was empty altogether: there the failure showed at the creation of the Session instead, as *model `` is unavailable because its metadata could not be resolved*. A third host sets no proxy and needed nothing. On both hosts the exclusion was added to the owner's shell profile with a backup, at the owner's request.
- **Images depend on the model, as reported earlier.** The plugin's own image block reaches the Agent; whether the model sees it is the model's: with `gpt-6.2-sol` the answer was *Red*, with the default `Doubao-Seed-Code` the Agent said no image had arrived.
- **What the Agent said about a failure is shown.** An Agent often answers a call it could not carry out with no more than *Internal error* and keeps its reason elsewhere in the error. TRAE CLI does: the reader was shown *Internal error* followed by the bootstrap's own ready line, and nothing of *model `` is unavailable because its metadata could not be resolved* or *Request service failed … (996)*. The two reasons from the real hosts are now shown with it, as *Internal error · …*, taken as the Agent wrote them and interpreted by nothing. An error without a reason is shown as before, and one whose reason repeats its message is not shown twice.
- **An owner that is gone is an ending the reader can act on.** Found while bringing TRAE CLI up on the second host, and caused there by a process of the failed Session being stopped by hand. A remote owner that disappears without a record of how it ended — the host restarted, the process killed — leaves `remote_broker_lost`, *The original remote owner is unavailable; its outcome is unknown and no prompt was resent*. That refusal is right: nothing is resent to an owner whose outcome is unknown. But the only action offered was Retry, which asks for the same owner again and is refused again, so the Session could not be continued from the reader. The Host's rebuild already asked for nothing but an explicit confirmation; the reader now offers it for this failure as well, as a separate action with a reason and a second click (*重建远端执行* → *确认放弃旧的远端状态并重建*), and Retry stays beside it. For any other failure the action is not shown, and a rebuild asked of the reader's own motion remains an ordinary resume. The Host refused that rebuild as unnecessary (`recreate_not_needed`, *This Session has a recoverable remote owner; use retry instead of recreate*): it allowed one only after a persistence failure, on the belief that a persistence failure is the one state in which an owner is gone for good. When the remote host now reports the owner gone, the Host keeps that in the record (`outcome: unknown`) and allows the rebuild for it. That decision reads the record itself: what the runtime lists for the reader is a projection that leaves out why an owner was lost, and a first attempt that read it was refused exactly as before. The projection is now pinned with the real runtime, and the Host's test follows it. The refusal is kept on the Session the Host holds as well as in the record: a Session writes its own state over the record when the Host lets go, and a first attempt that wrote the record alone lost the refusal at the next restart. Found on the way, and left unfixed until now: on a rebuild the owner's identity carried a stale diagnosis with it — a persistence failure, or this refusal — and the new owner's first frame wrote it back over the Session, although the rebuild is meant to clear it. The identity is now the owner's id, token and binding and nothing of the kind; a test rebuilds a Session after each of the two and finds neither. A record without such a refusal is still refused, so a healthy Session is never rebuilt by accident; the launcher still refuses while the previous owner is alive.
- **Measured on a real host, the rebuild had never been able to work.** Asked for, a check with nothing faked was written — the real Host, runtime, SSH, remote bootstrap, durable owner and Agent on a real host, kept as an opt-in test (`DSH_REAL_HOST`, `DSH_REAL_AGENT`) — and it failed four times before it passed, each time on something no stand-in had shown. The Host called `runtime.detach`, which the real runtime did not have (*runtime.detach is not a function*); it has it now, and a contract test checks every method the Host calls on the runtime against the real one. The worker was sent to the host only for a first start and a recovery, never for a rebuild, so the host refused it (*Remote worker artifact failed integrity validation*). And the rebuilt owner asked the Agent to resume the session the lost owner had known, which TRAE CLI answered *Resource not found*.
- **A rebuild starts the Agent afresh, and says so.** Nothing can tell whether the Agent's earlier session survived an owner that ended without a record, and Agents do not report alike why a resume fails. So a rebuild no longer resumes it. The reader sees a notice in the conversation: *The remote execution was rebuilt and the Agent started a new session. It does not remember what came before; the conversation above is the record kept here.* The conversation kept here is not touched.
- **The check on the real host.** On the second host, with TRAE CLI: the Session starts; its owner is killed with no record; the Session the Host holds reports it 1.5 s later; the resume is refused (`remote_broker_lost`); the rebuild without its confirmation is refused, with it the owner is rebuilt with an epoch of its own; the Agent answers *PONG*; closed the normal way, the owner leaves its record. 11 s in all. What the check created on the host is removed; nothing else there is touched.
- **The same check for the Agents that were already here.** Run against the first host, with an added step for the everyday path — the app restarts, the owner keeps running, the next Host attaches to that same owner and the Agent answers through it — and with the owner then lost and rebuilt: Codex passed (26 s); Pi passed (52 s, its dependencies installed into a directory of the check's own, because that host's prepared runtime still has Pi adapter 0.1.5 where 0.2.0 is pinned, as it is on `main`). TRAE CLI passed on the second host (23 s, and 20 s on the final code, every step between 1 s and 4 s); one run overnight did not get as far as starting a Session, at a time when that host could not be reached from this machine.
  Claude Code did not answer alike from one run to the next. Ten runs with that step: six passed (49 s, 55 s, 31 s, 31 s, 47 s, 33 s) and four did not. One did not finish within four minutes, before each step was being reported. Once the rebuilt owner was reported not ready: an owner counts as ready once its Agent has started, the wait for that is 65 s, and Claude Code on that host occasionally takes longer under load. The owner itself was well and would have been attached to by a retry. That report is now true to what happened — *The remote owner is still starting its Agent; nothing was resent. Retry in a moment to attach to it* (`remote_owner_starting`), where it said the task had not been recreated — and a test starts an Agent slowly, sees that report, and attaches to the same owner once it is ready, with the Agent started once. The wait itself is unchanged. Once, overnight, every step through the owner being ended was reported and a later one was not, and the run took 25 minutes; the second host could not be reached from this machine around then, and in the morning every step of the same check took seconds (a start 5–6 s, a rebuild 3–4 s). Once the rebuilt turn ended in 2.6 s without the text that was asked for; in three runs after it did not happen again, and why it happened is not established. Each remote step of the check now reports how long it took and which step is pending, and the check ends a run of its own that hangs.
- **The existing Agents' launch is unchanged.** `main`'s remote bootstrap and this one, started against one fixture for Claude, Codex and Pi on the final code: the output of a probe and of a start is identical for each.
- **Observed and left alone.** After a Session closes, the local process keeps the child-process handle of its transport until it is collected; that is in the local close sequence, which is not touched here, and it was seen with this Agent only. TRAE CLI's own description of Workspace Edit promises an approval for changes outside the workspace; after a mode is selected it gives none, as recorded above.
- **Not verified.** The browser, beyond the Agent list seen in a screenshot: the icon and a conversation were not seen rendered; these runs end at the Host and the client's state. The durable owner above was looked at on the host, not driven: no prompt was sent to it by these checks. The rebuild was not clicked in the GUI by me; it was driven through the real Host's own API on a real host. The owner's own Session on the second host, the one that had been refused, was rebuilt from the reader afterwards: its record shows the rebuild (`owner-recreate`), a new owner, an Agent session and 26 events, the new owner was seen running on the host, and the owner said it works. The page itself, and the notice of the new Agent session, were not seen by me. The four runs of the check that Claude Code did not pass are as above: one is accounted for and fixed, and three are not accounted for. The `Auto` mode was not exercised through this plugin. Sessions made earlier by the TRAE CLI terminal were not resumed here. A login that has expired was not tried.
- Tests: 1500 passing (+30), and one more that runs only against a real host named in `DSH_REAL_HOST`; it passed there for each of the four Agents, as above.

## 3.0.0-rc.110 — a Session's history is read while its owner is being resumed

A Session opened after the app starts usually has no live handle on the Host, so resuming it goes to SSH, and the page of history — local, and 1–16 ms — was requested only after that returned. Until then the pane held its connection status and nothing else: a conversation that was all on disk waited for a process a world away. rc.109 left this as it was, saying it changes the connection's state machine.

- **The journal is the record of what happened; the owner's snapshot is of what is happening now.** The two answer different questions, so one no longer waits for the other: the page of history is asked for together with the resume. Reading it does not depend on the owner — on the Host it is a local read that resumes nothing and creates nothing, which a contract test now pins, with the resume held while the page is read.
- **The page speaks for the conversation only.** What the owner is doing — whether it is busy, what it asks permission for, its queue — and how far the connection has got are the resume's to say, whichever of the two lands first. A page read before the owner answered does not write its older word over the owner's.
- **An open turn is the owner's to declare finished or lost.** Found while going through the cases, not by a test that existed: a journal whose last turn has no `stop`, read before the owner answered, was reconciled against the record's stale *idle* and the turn was written off as interrupted — and an owner that then said it was busy could not take that back, since only an explicit *idle* rewrites a turn. The page now leaves an open turn open until the owner has answered; once it has, the owner's word stands, in either order.
- **A page is applied only by the attempt that asked for it.** Each connection attempt has a number. A retry or a recreate is not followed by a page still on its way from the attempt that ended — on a recreate that page could have shown, for a moment, the journal the reader had just asked to discard.
- **A response that is not a page, or that speaks for another Session, is refused** instead of merged into this one.
- **A recreate reads no journal until the owner has answered**, since it is about to discard one it cannot vouch for; a Session without a binding starts as before.
- **Nothing goes the other way.** A conversation that can be read before its owner answers cannot be written to before it either: the composer and the permission cards stay unavailable until the subscription is live, which a test now pins.
- **Measured end to end, with nothing faked but the network.** A real Host, the real ACP runtime and store, a journal on disk, the client's own transport over real HTTP, and a real agent process started on this machine where the runtime would start it over SSH. Reopened on a Host that has just started, with an owner that takes 800 ms to come back, the conversation is shown in 4–6 ms, while the owner is still being resumed. On a copy of the largest real ledger here (311 MiB, 246,953 events): 11–13 ms, the Host serving the page in 1 ms. The original is only read. Each guard was checked to fail without it.
- **Also measured, the same way:** an owner that refuses to come back (the conversation stays, the refusal is reported, a later attempt brings the owner back); the Host becoming unreachable between the page and the resume answer (`network_error`, the conversation stays, a later attempt succeeds); the owner dying while attached (recovered, the conversation never leaving the screen); the owner writing while its resume answer is on its way (15 parts, each once, in order, as a second reader saw them).
- **Not verified: the browser.** These runs end at the client and the Host's API, not the rendered page; what the reader sees is for the GUI to confirm. The remote owner is a stand-in process: the resume of a real remote owner over SSH was not exercised.
- Observed and left alone: when an owner refuses to resume, the error the reader sees carries the agent's raw JSON-RPC code (`-32000`) and its stderr, as before. After a reopen the journal's `lifecycle: detached` event is among the transcript's items and, as before, is not displayed.
- Tests: 1470 passing (+24).

## 3.0.0-rc.109 — a Session opened before is shown at once, and the loader waits before it appears

Opening a Session replaced the whole pane with a full-page spinner — 正在读取远端会话, 正在确认工作区与会话配置 — until the Host answered which workspace and Agent the Session belongs to. That answer is a local lookup on the Host: the Session header, two `realpath` calls and a binding table held in memory. It takes a few milliseconds, so what the reader saw was not a wait but a flash — on every switch to another Session.

- **When the loader stood, and what it waited for.** It is the first of four gates on the way to a conversation. It appears on the first open of a Session after the app starts, on every switch to another Session, and after a failed answer is retried; never on a refresh of the Session already shown. What each gate waits for:

  | Gate | Waits for | Measured here |
  |---|---|---|
  | routing — this loader | one local lookup on the Host | 1.6–1.9 ms for a request to reach the Host's gate and be answered |
  | resuming the remote owner (`acpResume`) | the Host, and SSH when it holds no live handle to the Session | not measured |
  | the page of history (`acpEvents`) | the local journal | 1–16 ms |
  | the event stream (`acpAttach`) | a long-lived connection | — |

- **The Host's last answer shows at once, and is asked for again.** The router keeps the answer the Host gave for each remote Session it has opened. Opening that Session again shows that answer immediately — the conversation, where the reader left it — and sends the same request all the same: what the Host answers now is what stands, so a Session archived meanwhile reads as archived within a round trip, and a failed request is shown as the failure it is. Nothing is remembered of a native Session, which never owned this surface. This extends what a refresh of the shown Session already did.
- **The loader waits 200 ms before it appears.** An answer that arrives within a few frames is no longer a spinner flashing in between. A reader who prefers no motion gets the loader at once.
- **Measured on copies of the three largest journals here (311, 211 and 209 MiB).** The page a Session opens with — its last three turns, at most 2,000 events — read in 15.9, 1.0 and 9.5 ms the first time, and in at most 7.5 ms again. For contrast, the newest 10,000 events read from the head of the largest took 614 ms. The local part of opening a Session is not where the time goes.
- **Not measured: the live request from the browser to the conversation.** The Host's API admits only a request carrying DSH's own session token, which a shell does not have, so the routing request was timed only as far as the gate. That it takes a few milliseconds rests on what its handler does — local file lookups and an in-memory table — not on an end-to-end measurement.
- **Left as it was: the history waits for the resume.** A Session opened after the app starts usually has no live handle on the Host, so its resume goes to SSH, and the page of history — local, and 1–16 ms — is requested only after that returns. Showing the journal first and resuming alongside would let the conversation be read while the remote owner is acquired; it changes the connection's state machine and is not part of this version.
- **Confirmed in the GUI by the owner:** the loader no longer appears.
- Tests: 1446 passing (+3).

## 3.0.0-rc.108 — the figures under the composer count the whole Session, and a text file too large to paste is attached as a file

The dock under the composer read `6 轮 · 33.5M tok · 缓存命中 97%` on a Session that had run 42 turns and 452.5M tokens, and the reading moved as the reader scrolled up. It counted over `state.turns`, and the browser holds one page of a long Session: rc.105 called the figure whole-Session, which held only for a Session short enough to fit in its window. And attaching a 2 MB log read `文本附件总计最多 1 MiB。` as a bare red sentence at the top of the transcript.

- **The journal is the record.** The Host keeps, per Session, the events that settle a turn and carry its token detail — `turn_start`, `stop`, `compaction` — and the client folds them with the reducer that settles live turns, so the whole-Session figure follows the loaded one's rules instead of a second implementation of them. On a copy of the real journal (1723 blocks, 429 MB inflated, 666,878 events) the boundaries are 95 lines. Folded, the last six turns read exactly the screenshot, and the whole reads `42 轮 · 1 中断 · 452.5M tok · 缓存命中 98%`, its totals equal to arithmetic over the raw stops: 452,535,613 tokens over 40 reporting turns.
- **A reconnect does not reset the count.** The reducer resets its whole view when the generation changes — right for a live replay, wrong for a whole-Session count. The generation is left out of what travels and of what is kept; a turn id already embeds its own. With two boundaries appended under a new generation, the fold keeps 43 turns where the live replay keeps 1 (`7 tok`). The devbox drops many times a day.
- **Withheld until the whole is known.** While the ledger loads, or if it fails, or if it does not say through which sequence it is complete, the two counting pills render nothing: a count of the loaded page is not a smaller truth, it is a wrong one. The context meter is not given this — current context is a reading of now. A Session that fits in its window is unchanged and asks for nothing.
- **Written as its boundaries are, not read from the journal when a Session opens.** The first build read the journal at open time: 1.3 s on the largest one here, and longer for every event it gained. Timed, the time was not where it was assumed to be. Decompressing 430 MB is 165 ms; opening its 1723 small files is 320–460 ms; and 1.16 s of the 1.3 s was testing each of 667,000 lines for three byte patterns. One search per block, as text, does the same in 64 ms, and is what reads a journal the one time it is read. After that nothing is derived at open time at all: every event passes through one store on its way to disk with its type already known, so a boundary is noted as it is written — one line in a file beside the journal, `{"through":666878,"event":{…}}`, 51 KB for 42 turns — and an open reads that file, however long the Session. Journals kept before the file existed are read once, in the background as the Host comes up, most recently used first.
- **Measured on a copy of this profile (51 journals).** The largest, once: 0.48–0.62 s. All 51, once: 1.8–3.5 s. All 51 after any restart: 16–22 ms, no journal read. A turn of 3,002 events appended, then asked: 0.46 ms. In the live profile 51 ledger files (605 KB) appeared within seconds of the Host's activation; the largest is 52,166 bytes, mode `0600`, and none contains a prompt, a reply, a compaction summary or a generation. Of a stop's `response` only what the token detail is read from is kept, so a reply put there by some agent would not travel either.
- **The journal remains the record.** A ledger is trusted only through the sequence it says it is complete to, and whatever the journal holds past that is read: a journal that grew under a build keeping no file is completed from where its file stopped, and a line that did not finish writing is cut away before more is written after it. A write that fails leaves the file behind, never wrong. A store without the means to keep a file still answers from the journal — the least a Host needs is `get`/`upsert`/`readEvents`, and a cache that cannot attach must not keep a Host from starting. The Host's contract tests run on exactly that little, and said so.
- **Found by the tests, not by the measurement.** The file was first written with a string where `writeSync` takes a buffer, so the offset was read as a position and every append landed at the head of the file. On the real journal nothing showed it: those figures were read from memory, and it is after a restart that the file is read — and after a restart the ledger would have held one boundary. The tests now run on a real store.
- **A text-like file too large to paste is attached as a file.** A file comes to a message one of three ways. An image is embedded. Any other file is uploaded to the workspace and referenced, up to 64 MiB each and 256 MiB a message. A text-like file was pasted into the prompt, all of it, with 1 MiB for the lot. That limit was never an upload limit — it is how much text a model can be expected to read in one go — and raising it would have been a slower failure: the browser would read 20 MB, and the Host refuses any one prompt block over 8 MiB. A text-like file is now pasted while it fits, in the order chosen, and attached as a file beyond it, where the agent reads it with its tools and it may be as large as any other. Said once, above the composer — `「app.log」19 MiB，超过直接贴入消息的上限（1 MiB），已改为上传到远端。` — and forgotten with the next change to the message. Nothing is rejected for being text and large any more. The Host is unchanged: 1 MiB remains the truth of what can be pasted, and the upload path already took 64 MiB.
- **Settled before anything is read.** Not one byte of a 20 MB file is read to learn it goes as a file. The budget is of decoded text and `file.text()` drops a leading byte order mark, so each file is estimated at three bytes less than it holds — two half-full files with a mark still paste, as they did — and one that turns out to use every byte is checked again on what was read.
- **The composer says what it could not do, where it happened.** Action and intake failures were a red paragraph over the transcript, far from the file that had been dropped. They are now said directly above the composer's card — `role="alert"`, red text behind a red edge on the notice's quiet ground — until the next attempt, offline included. A size failure carries what the message needs and says it: `「huge.log」有 67,108,865 B，超过单个文件 64 MiB 的上限，本次均未添加。` One byte past a limit would round to the limit's own label, so it says its bytes instead. Sixteen attachments is a count and is said as one. The two messages for a limit that no longer fails are gone.
- **Confirmed in the GUI by the owner:** the dock reads the whole Session and no longer changes on scroll, and the file that had been rejected attaches. What a reader feels on the first open was not timed in the GUI; the timings above are from the copy. **Still open from rc.107:** that a tool-row image displays.
- Observed and left alone: each event append costs about 110 µs of synchronous I/O in the Host. That is the journal's own write, older than this change.
- Tests: 1443 passing (+39).

## 3.0.0-rc.107 — an image the agent read opens from its tool row, and a path that cannot open says so beside the row

Clicking `读取 · /tmp/v2_card2.png` in a tool row raised a red banner at the top of the pane: 无法确认该文件属于当前远端工作区，请从侧边栏浏览。 Neither half of it held. A tool row's path could only open the sidebar's file tab, which reads inside the workspace and nowhere else, so an image the agent had just read could not be seen. And the advice could not be followed: the sidebar is bounded by the same rule and would have refused it too.

- **A tool call leaves a different proof from assistant text.** Inline images (`![](/tmp/x.png)`) were already shown, by proving the path from the assistant's own message. A tool row's path is proven from the recorded `tool_call` instead. The request names the event by `seq` and `toolCallId`; that id only **locates** it, since a caller may send any string. What is trusted is the journal. The event must exist in this ACP Session at that sequence, carry the claimed generation and source Session, declare `kind: "read"`, and list the path verbatim in its own `locations` (`proveToolRead`, `lib/output-images.js`). `rawInput` is never consulted: it is a bounded summary, and this package already rules that raw-input paths do not establish link targets.
- **Checked against the real journal, not only fixtures.** The recorded event is `tool_call`, `name: view_image`, `kind: read`, `seq 666513`, `locations: [{ path: "/tmp/v2_card2.png", line: null }]`, and it is proven. The same request one sequence either side — both `usage` events — is refused `event_gap`; the sibling `/tmp/v2_card1.png`, which that turn did not read, is refused `location_mismatch`.
- **Nothing else is widened.** The remote read is the output-image channel's own script (realpath, lstat, no symlink, regular file, bounded read), the limit its 8 MiB, the types its four (PNG, JPEG, GIF, WebP), authorized and then re-checked. Only an image is a target: a text file outside the workspace still does not open. Only the root Session's own read tools carry a proof, so a nested agent's read stays closed, and the subagent output button — not a tool call — carries none.
- **The new route needed no grant.** Probed against the running Host: a missing route is 404, `/tool-image` answers, and without credentials it is refused exactly as the known-good `/output-image` is, at admit (401 `unauthenticated`, not a policy 403). The policy service asks `decide()` only before a non-owner call and gives an owner a fixed baseline, so `remoteSsh/toolImage` is on no action list.
- **The failure is said where it happened.** When a path cannot be opened, the row that was clicked says so itself — the path as code, a neutral sentence, a warning glyph, `role="status"` — instead of the banner. The old copy is removed. It now tells the truth: the file is outside the remote workspace, and the sidebar can only browse inside it.
- **The sidebar path is unchanged, including its async lookup.** The client's copy of the workspace root arrives late (the pool calls the later values refinements), so "outside" is only ever decided from the server's answer and the row cannot know it in advance.
- **The viewer has its own source rule; the sent-image whitelist is untouched.** The first build handed the URL to the sent-image viewer and extended that viewer's whitelist to admit the route — the wrong layer, since `safeImagePreviewURL` admits this view's Blob URLs and the `message-image` route, and a tool-image URL is neither. It is unchanged from `main`, and a test pins that it keeps refusing a tool-image URL. `ToolImagePreview` reuses the native `ui.Modal` shell — Escape, focus and backdrop are the dialog's own — and admits a URL only through `isToolImageSource`, the exact inverse of the one the row builds: one route, seven fields once each and non-empty, a positive event sequence, an image path. This changes which URLs are admitted, not how the image is fetched: both viewers put a bare `<img>` on the route, as `output-image.js` does.
- **Two things the tests caught.** The client's rule and the server's disagreed on whether `0` is a sequence — an event `seq` starts at 1, unlike an attachment index; both now say so. And `openFile` already took a second argument before this change: the subagent output button passes the subagent's **title**, a string, which the old one-parameter signature ignored. Reusing that position for the proof would have let any truthy value reach the proof check. `openFile` now requires an object, and the model requires the fields.
- **Not yet confirmed: that the image displays in the GUI.** The first build opened the modal and said 无法预览, and the cause is not known — the browser's own request is the one thing not seen from outside. Every server-side precondition does hold on real data: the event's generation is still the Session's (the same at every block boundary, from the first event to `seq 666878`); the record's `sessionId` equals the event's; on the devbox the file is a 561,357-byte regular file under a real `/tmp`, with Python 3.11.2. The status and `error.code` of that request will say where it stops.
- Tests: 1404 passing (+18).

## 3.0.0-rc.106 — the `/` menu reads like the native one, and splits skills the way each agent does

Typing `/` under the composer opened a flat list: a name, the whole description wrapped under it, no icon, no grouping. The native menu (DSH 0.2.2-rc.5, `dsh-client-ui-input-trigger` `MenuView.tsx`) reads icon, name, grey alias, and the description right-aligned on one line, under section titles. The row, its metrics and two behaviours are now copied from it. What the native menu fills from its own catalog is not invented here: ACP `commands` carries only `name`, `description` and `input`, an agent reports no icon per row, so there is no Add section and no drill-down.

- **Which rows are skills follows each agent's own vocabulary**, not one rule imposed on all. Checked against 25 command lists from real Sessions (codex ×10, Claude Code ×9, Pi ×6), counted with the function the menu itself uses.
- **Codex: two sections, 命令 / 技能.** Bare names are built-ins and `$name` are skills. Every one of the 10 Sessions reported 11 and 99, with no exception. A skill shows as `agentkit-cli` with `$agentkit-cli` as its grey alias.
- **Pi: two sections, 命令 / 技能.** Pi files skills under `source: "skill"` and names them `skill:name`; its other sources arrive bare. Each of the 6 Sessions had 2 commands and the rest skills (235 rows in all).
- **Claude Code: one list, unsectioned, no icon.** Its own menu is one flat list, and on the wire a built-in, a `project`/`local`/`org` skill and a plugin sub-command look identical. Only `user`-scope skills are tagged, with an ASCII `(user)` at the end of the description (91 of 142 in a Session). Cutting on that one tag would show a section that is wrong by construction, so the list stays whole and nothing in it is altered.
- **What gets typed on pick is untouched.** `acpCommandName` still yields the exact command the agent will receive — `/$agentkit-cli ` for Codex, `/skill:lark-approval ` for Pi — and descriptions are never rewritten.
- **Row metrics, including the box model.** 34px row, 6px 8px padding, 6px gap, 13px/20px; section title 23px. The native shell sets `box-sizing: border-box` globally, so its `min-height` is the whole row. This stylesheet has no such reset, and without declaring it the same numbers rendered a 46px row — measured in the GUI as 92 screenshot px at 2x. The file panel's row has declared border-box for this reason since it was written; the command rows now do too, and a test pins the metrics together with the box model.
- **The gestures are the native ones.** A row handles mousedown and prevents the default so the composer keeps focus; the highlight follows mousemove, so a resting pointer does not steal it back during keyboard scrolling.
- **The command section's icon is the one open-source glyph in this package.** DSH ships no glyph for "a command" as such, and its terminal prompt (`>_`) read as part of the name in the GUI — `plan` looked like `>_plan`. The section now takes the lightning bolt from Radix Icons (MIT, Copyright © 2022 WorkOS), chosen from fifteen candidates rendered in the real row layout across Lucide, Radix, Tabler and Phosphor. Radix's 15px grid is the same design spec as DSH's own icons, so it sits at 14px without rescaling. Its path is reproduced verbatim and pinned character-exact; `THIRD_PARTY_NOTICES.md` carries the licence, diffed against upstream.
- **Also fixed on the way.** Codex's `/skills` was filed as a skill by the old rule, because its description says "skills". The keyboard scroll looked the active row up by child position, which a section title would have displaced; it now finds the row by `data-index`.
- Tests: 1386 passing (+10). The grouping is pinned on real command lists; the snapshot hash of the other 58 icon shapes is unchanged.

## 3.0.0-rc.105 — the figures under the composer are the owner's and the agents' own

The dock under the composer showed turns, context and usage. Each of the three could be wrong in a way the reader had no way to see, and two things the agents did report never reached the screen. Checked against the durable-run journals on the devbox (codex, Claude Code and Pi Sessions, 20k–200k events each) and against the running GUI, not from the code alone.

- **"Running" follows the owner, not the reader's last event.** The client only knows a turn started because a `turn_start` arrived; it cannot know the turn is still running now. One journal had `turn_start` ×11 against `stop` ×10 — the stream dropped and one stop never reached the reader — so the dock said Running on an idle Session, indefinitely. The owner's `busy` is carried on every snapshot and every stop (87 of 87 stops in the journals have it). An explicit `busy: false` now retires a stale running turn as `interrupted`; `busy: true`, or a snapshot with no opinion, leaves the turns untouched. Settled turns are never rewritten.
- **A new turn retires the previous turn of the same Session.** A Session runs one turn at a time, so a `turn_start` is itself proof the previous one ended whether or not its stop arrived. The Session is compared by parsing the scope key rather than by prefix: an id that is a prefix of another Session's id must not match. (The first version used a prefix test and matched nothing at all; it was caught before commit.)
- **Cancelled turns are shown, not dropped.** A real Session had `end_turn` ×4 and `cancelled` ×2; the dock said 4, as if two prompts had never been sent. It now reads `4 轮 · 2 取消`. The two are never summed — "6 轮 · 2 取消" reads as eight.
- **A usage pill: whole-Session tokens and the cache-hit share.** Per-turn detail is summed, not read off the last turn, because `stop.response.usage` is per turn and falls again (one Session went 3.7M, 31.6M, 2.6M). Cache hit is recomputed from the sums so a 30M-token turn outweighs a 20K one. What this surfaces: 105M tokens in a codex Session were 99% cache reads; 43M in a Claude Code Session, 98%.
- **The pill follows the data, not the agent's name.** All three agents have reported this detail — codex and Claude Code under a camelCase `usage` object, Pi under snake_case `_meta.quota.token_count` — and a Session whose stops carry none gets no pill. An earlier Pi Session reported nothing; this release first described that as "Pi never reports", which a newer Pi Session disproved. The code never branched on the name. Only the description was wrong, and it was corrected in its own commit.
- **Claude Code's model seat names the model that is answering.** Every Claude Code Session reports `model: "default"` and carries the resolved model under `nativeMeta._claude/model`, where it differs per Session (kimi-k3-1-pro, deepseek-v4-1-flash, glm-5-4). The native seat has no second line, so the resolved name rides the trigger's `title`; the visible label is still the option the reader chose.
- **Money, where it is reported.** Claude Code alone reports cost, as a running total for the whole Session (0.07 → 32.82 USD within one Session). It is shown in the usage dialog as 本会话累计花费, never as this turn's cost, and reads to cents: `19.44 USD`. Below one cent the digits are kept down to the first significant one, because rounding a real charge to `0.00` would be a false reading. An early Session reads coarser than before (`0.0669` is now `0.07`); that is what reading to cents means.
- **Compactions are counted once per id.** Agents emit `completed` twice for one compaction and the repeat can arrive without a timestamp, so a known one is kept rather than overwritten with null. (The count is kept for the dock's model; it is not yet shown — context fell from 22% to 3% after a compaction in one journal, and the bar does not yet say why.)
- **Native experience.** The two pills mirror `ui-chat/StatsPills.tsx` and `stat-dialog.module.css`: an icon plus one or two readings joined by the separator glyph, opening a dialog of title, exact headline value, rule and a two-column list, each carrying `data-composer-stat`. The activity pill takes the gauge and the usage pill the database, as the native ones do; both roles here were on the wrong glyph. `database-outline` was lifted from the same published bundle (SHA-256 unchanged); its five paths were verified byte-identical against it, and the snapshot hash of every other icon is unchanged. The stat panel wins on specificity over the Menu's own 4px padding, because `native-overlays.css` is bundled after `styles.css`.
- Not shown, on purpose: speed figures (tok/s, steps) are native DSH's own and ACP reports none of them.
- Tests: 1376 passing (+11). Real-journal figures are pinned: `4 轮 · 2 取消`; 105.3M tok / 99%; the Pi Session's snake_case detail reading `6.1K tok · 缓存命中 17%`; cost only where reported, to cents, and a sub-cent charge never zeroed. The dock was verified open and closed in the real GUI on all three agents. An earlier test banned cost and cache hit outright; it was written against a cost row inside the context panel that needed a disclaimer. Its intent — no invented figures, no label that needs a disclaimer — is kept and asserted.

## 3.0.0-rc.104 — every dropped connection explains itself, and a Session switch is silent

The status bar said "Connection lost, reconnecting" many times a day with no way to learn why. Investigating it with the real browser overturned the premise twice: the most frequent banner was not a drop at all, and the fix that mattered was not about connections.

- **Every drop now has a cause behind "View details"** (`stream-view-model.js`, `connection-status.js`). The client already recorded `subscriptionDiagnostic` for each drop, but a plain HTTP EOF — the Host closing the stream, which is normal — was deliberately never written into `transportError` (so it would not read as an SSH failure). The bar's disclosure keyed off `transportError` alone, so the single most common drop rendered a causeless spinner and offered nothing to expand. A new `streamDiagnostic()` surfaces the reason on its own terms, with a locale line per cause (`eof`, `heartbeat_timeout`, `attach_timeout`, `error`) plus the attempt number.
- **The SSH transport names its state too** (`transportDiagnostic`). The first version of the fix covered only the browser-stream branches and missed the two `remote.offline` branches — the ones that fire when the SSH link to the devbox drops, which is what the reporter actually hit. Those branches also read the wrong field: the SSH error lives in `binding.lastTransportError`, not in the browser stream's `transportError`.
- **Returning to the page reconnects at once** (`session.js`, `session-pool.js`, `index.js`). A hidden tab gets its timers throttled to about one tick a minute, which outlasts both the 45s heartbeat and the 30s standby probe. `visibilitychange` → `client.onVisible()` reuses the existing paths: an established stream gets the make-before-break probe; a client with no stream runs its overdue backoff retry. Fixed along the way: `startProbe` now retires a pending probe timer on entry, or a visibility-triggered takeover left an orphan that opened a redundant standby.
- **A first-ever connection says "Connecting", not "Connection lost"**. Captured from the real browser: a banner titled "Connection lost, reconnecting" carried `labelKey: flow.syncConnecting`, which is only produced when `everConnected` is false — a first-ever connection. Nothing had dropped. The title was a false claim shared by two different states, and the disabled composer under it promised "recovery" of a link that had never been up. Both now follow the truth: "Connecting" / "available once connected" for a first connection; "Connection lost" / "resumes when restored" only for a real reconnect.
- **Many small Sessions stay resumable instead of being rebuilt on every switch** (`session-pool.js`). The reader rotates through many Sessions (the reporter has ~19 live owners on one devbox). The suspended-client ceiling was 12, so returning to the 13th-most-recent one always built a brand-new client — a cold start rendered as "Connecting". What a suspended client retains is the projected transcript, not a connection, so the ceiling is now a count top (`maxSuspended` 12 → 32) AND an item budget (`maxSuspendedItems`, 60000). Over the item budget the largest transcript is evicted first — the one that frees the most — rather than the least recently used, which may be tiny. A reader with a lease is never evicted. `maxClients` stays 2: that one is a real HTTP/1.1 limit (six connections per origin, shared by every Session regardless of how many SSH hosts they target).
- **A Session switch re-attaches silently** (`stream-view-model.js`, `chat.js`, `transcript.js`). Switching back still showed a bar, a spinner and a locked composer for the few hundred milliseconds its subscription took to re-attach. Nothing was wrong: the transcript was on screen, the owner was reachable. A re-attach down for less than `SYNC_GRACE_MS` (1.5s) now renders nothing; the bar appears exactly as before once the window lapses. Only the browser-stream path is silenced — an SSH outage, a closed Session and a first-ever connection are never hidden. The client stamps `disconnectedAt` in `publish()` (one place, not six) and clears it on recovery; a state without a valid stamp is shown immediately, so the bar can never hide a stall.
- The persistence wording is unchanged. Manual recovery, retry and recreate behave exactly as in rc.103.
- Tests: every drop reason surfaces a cause without a transport message and stays automatic; the SSH branches name their state with the Host message as detail; a first-ever connection is "Connecting" and a reconnect after a real one is "Connection lost"; 20 small Sessions are all retained and the first resumes as the same client; the item budget evicts the largest first; a re-attach is silent inside the grace window and shown 1ms after it with its cause intact, while an SSH outage is never silenced; the client stamps on EOF and on suspend and clears on recovery. 1365 passing. Visual behaviour was verified in the real browser; the grace window is an estimate, not a measurement.


## 3.0.0-rc.103 — a persistence failure is an error you can recover from, not a dead end

A long remote Session stopped with a red notice, *"Broker persistence unavailable; task outcome is unknown"*, and then turned read-only as if it had been ended. Retrying always answered `remote_broker_lost`. Investigated on the affected devbox: the owner was launched before PR #2 landed and still ran the pre-compression worker bundle, so a 397,554-event journal grew to 255.9 MiB of uncompressed text and hit the 256 MiB budget. (The same journal compresses to 8.0 MiB — 3.1% of the budget — under the current bundle.) The full journal was only the trigger; three defects turned it into a dead end.

- **A persistence failure no longer reports itself as a user close** (`durable-broker.js`). The forged snapshot used to say `status: "closed"` once the owner finished failing closed. `closed` means "ended by the user with a durable terminal receipt"; the Host refuses to resume such records, so a full disk or an exhausted journal budget locked the conversation permanently. It now reports `status: "error"` with `outcome: "unknown"`, and still never mints a terminal receipt. The owner still fails closed; only the reported status differs.
- **The cause reaches the reader** (`durable-session.js`, `stream-view-model.js`, `connection-status.js`). The broker already reported `persistenceError` as a machine code, but the public-snapshot allowlist dropped it, so the bar could only say "unavailable". `persistenceError` and `outcome` now travel to the client, and the status bar names the cause (`journal_limit`, `ENOSPC`, `EACCES`, `EROFS`, `EIO`) in the reader's language. The bar offers the right action for this state: the ordinary Retry wording promises "reattaches to the session", which was false here.
- **Explicit recreate for a lost owner** (`acpRecreate`, `durable-launch.js`). The start-once tombstone model is deliberate: an owner is never silently replaced. But it left no exit — `create = !remoteExecution.epoch`, so any Session that had ever had an owner could never get a new one. `acpRecreate` is the explicit exit. It requires `confirm: true`, is refused (`recreate_not_needed`) unless the record carries a persistence failure, and the remote launcher — the only side that can see the real process — refuses to archive a live owner (`remote_owner_alive`) or a directory belonging to another owner (`remote_binding_mismatch`). The lost directory is archived as `.recreated-<ts>`, never deleted. The dead epoch is dropped before launch so the link adopts the new one; the Agent's own rollout restores the conversation.
- **Ordinary retry is unchanged.** `acpResume` does not recreate. "Missing active owner without terminal evidence is never recreated" still passes, so the default stays as conservative as before; recreate happens only when the reader asks for it. The bar asks twice: the first click arms it, the second confirms.
- The recreate flag is forwarded only when explicitly set, and cannot be combined with terminal recovery or a first start.
- Tests: the broker reports `error` with its cause before and after the owner closes and never mints a terminal receipt; the launcher archives a dead owner in lock → archive → unlock → create order, refuses a live owner, a foreign directory and a missing owner file, and rejects contradictory flags; the recreate flag reaches the launcher only when requested; the bar wires recreate only for a binding carrying a `persistenceError` and sends the explicit confirmation. Visual behaviour of the new status bar still needs manual verification.

## 3.0.0-rc.102 — history paging aligned to turns, like native DSH

Scrolling back through a long Session used to feel like only the latest turn was reachable and to stutter on every page. Measured against the native DSH chat implementation (`dsh-api-session-controller/src/history.ts` `paginate`, `use-chat-viewport.ts` `confirmHistoryStart`), three things differed.

- **Pages are cut on turn boundaries.** A page now ends on a `turn_start` once it holds at least `3` whole turns, with a hard ceiling of 2000 events. Previously a flat 250-event page covered about two turns and sliced the last one in half, so the reader could scroll for a long time without ever reaching a different turn. Implemented in the journal store (`acp-store.js`), the in-memory store (`durable-broker.js`) and forwarded through `acp.js` and `acpEvents`; both stores page identically. Without a `turnWindow` the legacy fixed-count behaviour is unchanged.
- **`hasEarlier` is reported from the stop rule, not from `>= limit`.** A turn-aligned page is usually far below the event ceiling, so the old test would have declared "no earlier history" after the first page and stranded the reader. This was the latent second half of the "only one turn" bug.
- **Prefetch starts two viewport heights from the top** (was a fixed 160 px), matching native `confirmHistoryStart`.
- **Pages chain while the reader stays in the zone.** A successful page re-arms exactly one more, so the `ResizeObserver` that fires after a prepend loads the next page without a new gesture. One gesture chains at most `6` pages (~18 turns); leaving the zone, a downward gesture, or `pause()` ends the chain. The chain is the single bound, so the short-viewport fill channel and the burst channel no longer stack.
- **Off-screen rows skip layout and paint** via `content-visibility: auto` with `contain-intrinsic-size: auto 120px`, so the scrollbar reuses each row's real height once measured. Rows inside the viewport — the only ones the history-anchor compensation reads — are laid out normally, so prepend compensation is unchanged. Native DSH also keeps every row mounted; this keeps the DOM but stops paying for invisible rows.
- Not the bottleneck, measured: full `replay` of 2,460 events costs 20 ms cumulative, and `parseMarkdown` 15 ms per 1,500 rows and memoised per text. The stutter was layout and paint, not JavaScript.
- Tests: turn-aligned paging against a real journal (boundary alignment, whole-turn walk to seq 1, ceiling, legacy fallback, the stranding case, first-event page), the same contract for the in-memory store, a two-viewport prefetch zone, chained paging bounded by the chain, leaving the zone and pausing, and an end-to-end run of the client request through the real store. Manual verification in the browser is still required for the visual result.

## 3.0.0-rc.101 — one clear connection notice instead of contradictory walls of text

- Replace the disconnect UX that rendered two conflicting notices at once ("远端连接已中断…" banner plus a "正在连接会话消息流" tail row). `connectionPresentation(state)` is now the single source of truth and resolves to exactly one state at a time: closed, resuming, reconnecting, failed, or syncing.
- A compact `ConnectionStatusBar` sits above the composer with a leading icon, a 500-weight title, and a one-line secondary detail. It is the only place the UI explains connection health; `RunningTail` defers to it and no longer renders its own connection row. Automatic states (reconnecting, resuming, syncing) carry **no detail line** — the title plus the rotating glyph already say what is happening, so the old "远端任务不会因此取消…" caption is gone. Only the two manual failures keep a detail, because they tell the user what to do. While recovery is in progress the `refresh` glyph rotates (1.1 s linear, continuous), so the notice visibly reads as "working on it" rather than frozen text; the `warning` (needs the user) and `shield` (closed) glyphs stay still. `prefers-reduced-motion` turns the rotation off.
- Recovery in flight (automatic or a Retry the user just clicked) never shows a Retry button and offers no cancel action. Retry appears only for a real failure, and `connecting:true` now outranks the manual-failure branch so "failed" and "reconnecting" can never be shown together.
- The raw SSH error is collapsed by default behind **View details / 查看详情** using a native `<details>`, force-closed whenever the connection state changes.
- While offline the transcript keeps its history and true running state instead of being hidden or frozen, and the disabled composer explains itself in place with "连接恢复后即可发送".
- Remove the duplicate `rssh-output-retry` button and dead `flow.remoteOffline` copy. Every raw diagnostic — the SSH transport error **and** the browser-stream `transportError` — now lives inside the bar behind **View details**; neither is rendered as a loose alert beside it.
- Preserve the one Retry affordance that a healthy link still needs: a **fatal Agent error over a connected SSH link** is a manual failure titled "远端 Agent 已停止" (it does not blame the network) and keeps its Retry. Action/composer errors (mode change, attachment validation, directory drop) stay visible while offline — they are unrelated to the connection bar and are never suppressed by it.
- Accessibility: two persistent fixed-role live regions (`alert`/assertive and `status`/polite) are always mounted and only one holds content, so a failure is announced by inserting content rather than by mutating `role` on a reused element. Only the short headline and action sit inside the atomic region; the collapsible diagnostic is a **sibling outside both regions**, so expanding 查看详情 never re-announces the region (the SSH stderr can be kilobytes long). The bar never remounts across the manual/automatic boundary, so the live regions are stable. Focus is returned on **both** paths that remove the focused element. Clicking 重试连接 hands off in the click handler, while the button still exists, so the retry feels immediate. If focus is instead parked on 查看详情 or on Retry and the connection recovers **by itself**, the recovery render hands off: the bar records "focus is inside" via `onFocus`/`onBlur` while it is still true, because that fact is unrecoverable afterwards — browsers fire no `blur` on a removed element, and React deletes the child before any effect of this still-mounted component runs (two earlier effect-based attempts were no-ops for exactly this reason). The flag is a ref, consumed exactly once, and cleared on click so the two paths cannot double-fire. The editor is only ever `readOnly` while sending, never `disabled`, so it can receive focus offline. Both regions are `aria-atomic`, with no per-second announcements.
- `flow.syncingDetail` no longer asserts the remote task is running, which was false for an idle session.
- Tests render the real bar (auto/failure/closed/busy/healthy, fixed roles with exactly one populated region, details outside the live regions, stream error folded, fatal-Agent-on-healthy-link keeps Retry, details collapse on state change) and pin the chat wiring, locale keys and icon legality. Focus is covered as real behaviour, not just contract: Retry click returns focus before retrying; focus parked inside the bar is returned exactly once when the connection recovers with no click; focus never inside the bar is left alone; focus that entered and left is not handed off; a state change that keeps the bar does not interfere. Contract tests forbid any effect-based handoff and require the editor to stay focusable offline.
- Also carries `fork/main` ae7e1ff (PR #2, compressed ACP event journals), which was merged upstream without a version bump; see `docs/DURABLE_EXECUTION.md`.

## 3.0.0-rc.100 — preserve copied native Agents across bundle reinstall

- Fix the actual reinstall-specific disappearance: the copy service previously disposed every tracked `AgentHandle` on shutdown. Handle disposal unregisters the Agent **and removes its Session from the live SessionStore**, so only copied Sessions vanished while durable logs, bindings, and workspace membership stayed valid. Caller-fiber ownership would also dispose them structurally even without the explicit loop.
- Create copied native Agents through the application root Context. Until the completed operation is durable, the copy service still owns rollback and late-create cleanup. After `completed` commits, it removes the handle only from its cleanup registry; the root fiber retains the independent native Agent across bundle replacement.
- Existing late-creation teardown remains covered. A real installed-DSH test now unloads an independent plugin fiber after creating two copied Sessions, proves both native Sessions and Agents survive with a stable Agent count, and verifies completed-operation recovery creates no duplicates.
- On Client plugin initialization, perform one public Session-list refresh so persisted copies already removed by an older bundle can re-enter the catalog without resuming a native model or rewriting any Session/workspace data.

- Verification: real installed-DSH copy/reinstall subtests **16/16**, full suite **1280/1280**, incremental changed executable lines **373/390 (95.64%)**. Independent lifecycle review found no blocker for the completed-copy reinstall bug and confirmed root ownership preserves required unfinished/late rollback semantics.

## 3.0.0-rc.99 — keep copied Sessions visible in the Workspace sidebar

- Fix the stale Client catalog/blank state that could hide a successfully copied Session after navigating away. Host-owned `AgentFactory.create()` and custom remote ACP prompts do not pass through the native Client create/fork facade or native sender engagement transition.
- Reconcile through the public `ctx.sessions.refresh()` after copy completion. Automatic and explicit navigation await bounded catalog admission and verify the child row before `openSession()`, because native retain rejects unknown IDs. At most two sequential 3-second refresh attempts cover a refresh that joined an older pre-copy in-flight baseline; there is no polling.
- A real root `turn_start` triggers one additional refresh only when the DSH Session row is missing or still marked blank; nonblank rows cause no RPC.
- Refresh rejection or timeout cannot fail the already-created child. It preserves a success notification with an explicit Open action that retries the same bounded admission; auto-navigation is skipped until listed. Catalog errors cannot break transcript projection. Subagent and inherited/replayed Turn events do not trigger reconciliation.
- Regression coverage executes missing/blank/nonblank list policy, contained refresh failures, root-only Turn notification, durable DSH Session ID forwarding through the pool, and successful copy/open despite list refresh failure.

- Verification: focused lifecycle tests **105/105**, full suite **1279/1279**, incremental changed executable lines **353/369 (95.66%)**. Independent review's unknown-catalog/single-flight blocker was fixed and final re-review found no concrete blocker.

## 3.0.0-rc.98 — readable source-history preview instead of a raw log wall

- Replace the full `session-context-<uuid>.txt` Modal title with localized **Source session history / 源会话历史说明**. The filename remains on the attachment card and tooltip, not as the dominant preview heading.
- Widen the text preview to a responsive maximum of 1080px and cap only the scrolling body at 62dvh/620px. Narrow screens use a 24px viewport gutter and single-column metadata.
- Render source-reference prose as normal-reading paragraphs rather than a monospaced code wall. Source Agent, Session ID, and working directory become a structured definition list with localized labels, subtle grouping, wrapping, and selectable values. Ordinary text files retain their literal `<pre>` presentation and filename title.
- Shorten the actual source-reference TXT sent to the Agent, removing repeated rationale while preserving on-demand relevant reading, provider location hints, unavailable-history fallback, untrusted-data handling, and prohibition on historical tool/queue/approval execution.
- Component tests execute the short title, paragraph/metadata hierarchy, localized labels, selectable values, ordinary-text fallback, loading/error/retry, and close behavior.

- Verification: preview/component tests **5/5**, full suite **1272/1272**, incremental changed executable lines **280/294 (95.24%)**; all 14 unexecuted lines are CSS. Independent UX review found no concrete blocker. Authenticated browser visual verification remains outstanding.

## 3.0.0-rc.97 — on-demand source history and clickable TXT previews

- Remove all source-history I/O from copy creation. The Host no longer pre-reads Claude JSONL, projects a local ACP journal, creates `context-copies` snapshots, uploads history/index/manifest parts, or resolves ancestor packages. Creation persists only a `source-reference` and the fresh child/backend identity. Legacy in-flight snapshot compatibility is intentionally not retained, per product direction.
- The first ordinary child prompt now attaches one small read-only TXT note containing the source Agent, remote Agent Session ID, cwd, and provider-specific location hints. Claude, Codex, and Pi make a best-effort on-demand attempt to locate relevant history; no complete or specific read is required. No historical messages, tools, queues, or approvals are replayed.
- Warm only that single TXT after binding using a stable operation-derived UUID and one idempotent SSH upload. Opening/composing overlaps with upload; an early prompt joins the same promise without duplicate work. The uploaded bytes, Agent-facing text, and preview content are identical.
- Make waiting legible without assistive-technology spam: the dialog reports real elapsed seconds outside the live region (`aria-live="off"`), while the stable busy explanation retains `role="status"`. Dismissal does not cancel and late completion cannot reopen the dialog.
- Fix noninteractive sent text files. `NativeSentFile` was always a `<span>` with no action. Bounded text attachments with `remotePath` now render as accessible buttons and open a native read-only Modal with loading, error/retry, close, and stale-response invalidation.
- Add the owner-only `sessionAttachmentText` Host API instead of incorrectly sending an absolute remote path to workspace-mirror-bound `sessionFiles`. It accepts only the current Session's attachment namespace and performs one bounded 64 KiB SSH read with path, size, regular-file, and UTF-8 checks. Cross-session, arbitrary-path, binary, oversized, and conflict cases fail closed; no public content route is added.

- Verification: full suite **1270/1270**, incremental changed executable lines **252/259 (97.3%)**; the seven unexecuted lines are four CSS rules and three attachment-renderer wiring lines. Real installed-DSH copy tests cover all registered Agents, zero pre-read, one-TXT warm/dedupe, disk reload, and native recovery. Real file tests cover canonical `~/…` preview, cross-session symlink rejection, path/size/binary/limit failures. Final independent Host and UI/UX reviews report no blockers. Browser visual verification remains unavailable.

## 3.0.0-rc.96 — best-effort history and AgentPreset-safe child recovery

- Fix `context_native_mismatch` on an otherwise fresh copied Session created with an AgentPreset. Read-only inspection of the actual failed child showed `isSeeded:false` and exactly three events: `permission/preset`, `sandbox/mode`, and `approval/policy`. There was no Turn, message, execution step, or copy binding. These events are durable policy initialization, not conversation history.
- Replace the incorrect raw event-count requirement with a conservative initialization allowlist: only the three observed policy events may exist in an adopted fresh child. Seeded history, pending inbox input, identity mismatch, and **every other event type** remain invalid. In addition to the existing Turn regression, an orphan `developer/message` without any Turn is explicitly rejected, closing the model-visible-history gap in a denylist approach.
- Add a real installed-DSH regression that writes the exact three observed AgentPreset events into an interrupted copy child and verifies same-operation recovery adopts that child and completes its binding. Users can retry the failed operation without deleting the snapshot or creating a duplicate child.
- Make source history explicitly **best-effort and optional**. If direct/fallback history is missing, empty, corrupt, or cannot produce a verified package, still create the independent child with `sourceKind:none, records:0`, skip archive publication/bootstrap, and notify the user that no readable history was available. Do not represent partial or failed reading as complete. Empty ancestors add no package dependency, so later copies can use the child's own newly persisted history.
- Shorten the dialog to the core action and best-effort semantics; detailed format and safety boundaries remain in `docs/SESSION_CONTEXT_COPY.md`.

- Verification: real installed-DSH copy recovery **15/15**, client dialog/best-effort tests **11/11**, full suite **1278/1278**, incremental changed executable lines **58/58 (100%)**. Independent final review found no blockers. The user's failed operation can be retried with the same operation id after installation.

## 3.0.0-rc.95 — wire copy-dialog controls to their native injected props

- Fix the copy-history modal's nonfunctional **X**, **Close**, and **Create session** controls. The native slot injection provides `dismissCopy` and `submitCopy`, but the component read unrelated `dismiss` and `submit` props, leaving all three handlers undefined.
- Rename the component parameters and every Modal/Button handler to the actual injected contract. No Host operation, history format, or copy semantics change.
- Replace the false-confidence test setup with a regression that renders through the same `dismissCopy`/`submitCopy` names returned by `overlay.inject()`. It clicks the X, footer Close, and Create controls and verifies dismissal, child creation, and navigation. The previous test failed before the fix with `tree.props.onClose is not a function`; all focused dialog tests now pass.

- Verification: focused dialog tests **9/9**, full suite **1277/1277**, incremental changed executable lines **13/13 (100%)**. The production `lib/client.js` bundle was rebuilt after the source fix and explicitly checked for all three injected handlers; independent source review found no remaining close/busy/dispose blocker.

## 3.0.0-rc.94 — close an idle orphan before bounded native-turn replay

- Fix `native_turn_conflict` when reopening an existing remote Session whose native log has an open Turn but whose canonical ACP history advanced while the recorder was detached. A bounded resume page may contain a later admitted `turn_start` while the old Turn's stop is outside the page. Previously the recorder replayed that later start before closing the known idle orphan, so opening an existing Session failed even though the remote owner was ready and idle.
- Reconcile an idle orphan lazily when a later admitted historical `turn_start` actually conflicts, and after replay only when neither a matching stop nor a later start closed it. Preceding steered input and a retained genuine stop replay first, so detached steering remains in its original Turn and a durable `completed` outcome is never misclassified as `interrupted`. The eligibility rule is unchanged: only a native open Turn with its own durable remote message id, an ACP status of `ready`, and no busy/pending execution may be closed as `interrupted`. Active native Turns, foreign/native history, incomplete ownership, and live concurrent Turn conflicts still fail closed; no prompt or remote execution is replayed by this repair.
- Add the exact failing sequence to the real installed-DSH recorder suite and run it for **Claude, Codex and Pi**: record native Turn 1, detach before its ACP stop, complete later ACP Turn 2, resume with only Turn 2's `turn_start/stop` in the bounded page, then verify Turn 1 ends `interrupted`, Turn 2 is admitted and ends `completed`, and no open/foreign state remains. Add detached steer+stop and detached stop-only regressions to prove steering is retained and a genuine completed stop wins over cleanup. Existing active-Turn and conflict-protection suites remain green.
- Rehearse the fix with the actual affected Codex Session's native events and 1000-event ACP tail in an isolated in-memory DSH SessionStore. The source logs were opened read-only. Recovery changed the reproduced state from open Turn 9 to a closed native history with the later Turn admitted, `open:null`, and `foreign:false`; no user session file was modified by the rehearsal.

- Verification: installed-DSH recorder suite **22/22**, full suite **1276/1276**, changed executable lines **1437/1455 (98.76%)**. Independent final review found no remaining blocker after the steered-replay and retained-stop regressions were added. Authenticated GUI reopen remains the user's final acceptance step.

## 3.0.0-rc.93 — verify history copying for every registered remote Agent

- Add a real installed-DSH integration matrix driven by `Object.keys(ACP_AGENTS)`, covering **Claude Code, Codex and Pi** rather than only a Claude-shaped fixture. Each provider independently verifies frozen ACP history, blank child creation, immutable backend/permission/model/mode/runtime/`agentPath` inheritance, `runtimeOptions()` launch parameters, first-prompt publication, production `AcpSession.preparePrompt()` text-block encoding without optional image/embedded-resource capabilities, and identical snapshot adoption after the source journal is deleted.
- Keep provider boundaries explicit: Claude attempts its original remote Session JSONL and then falls back to the strict ACP journal; Codex and Pi use their canonical ACP journals directly and never invoke the Claude reader or any provider resume/fork operation. The shared copy service has no provider-specific child-binding or prompt bypass.
- Read-only verification against actual desktop-profile journals copied into isolated temporary directories succeeded for all three providers. Complete snapshot write + SHA-256 reread produced **360 Claude records**, **730 Codex records**, and **1154 Pi records** at their respective frozen cuts; no conversation content was logged and no source journal was modified.
- Document the Agent support matrix in `docs/SESSION_CONTEXT_COPY.md`. New registry entries force the integration matrix to expand rather than leaving a provider silently untested. Correct backend-selection errors and package metadata to name Pi alongside Claude and Codex.
- Verification: full suite **1276/1276 passed**; changed executable lines **1392/1410 (98.72%)**. Authenticated GUI/provider-model interaction remains a user-path acceptance check; the real-history verification above covers persisted projection and immutable packaging, not a claim that three live remote models were invoked.

## 3.0.0-rc.92 — copy frozen history into an independent session

- Add the native session-list right-click action **复制到新会话 / Copy to new session** through the public `contextMenus` `session` target. This is intentionally separate from ACP fork: running, failed, closed, detached, and archived source states do not gate copying, and the source is never resumed, paused, forked, or prompted. Local/blank Sessions without a durable ACP binding do not show the action.
- Prefer a read-only SSH reader for Claude Code's original Session JSONL. Capture an inode/byte cut while the source continues appending, validate cwd/session identity, retain conversation/tool/compaction history, and exclude queue operations, API request/cache blobs, runtime modes/costs, and binary payloads. Exact project lookup precedes bounded recursive discovery. Filtered NDJSON is gzip-compressed remotely and validated with transport, decompression, schema, UTF-8, and record-count limits.
- Fall back to the local canonical ACP journal for offline/unsupported direct reads and for Codex/Pi. Cold metadata cursors are not trusted: a strict first scan discovers the actual journal head, and the projection pass rejects malformed JSON/UTF-8, gaps, duplicates, generation changes, and unreached cuts. Only a physical torn tail is tolerated. Streaming text/thought runs, tool updates, plan removal, compaction, queue/cancel state, and open Turns retain their real projected semantics.
- Write an immutable `manifest.json + index.jsonl + overview.txt + history-*.jsonl` package before creating a child. Files have stable upload UUIDs, byte sizes, and SHA-256 digests; 8 MiB parts and explicit continuation records avoid giant prompt/tool lines. Copy-of-copy includes ancestor records instead of retaining only a path reference. Limits fail explicitly rather than silently dropping history.
- Persist each operation's source, frozen cut, child DSH Session id, workspace/backend/runtime/`agentPath`, and package before native creation. Recovery adopts exactly that blank native child and binding; no duplicate remote child or fabricated native transcript is created. The new Agent is not started and no user prompt is sent by the copy action.
- Publish history on the first ordinary child prompt using query-first attachment verification, missing-only upload, manifest-last ordering, and access rechecks. One bounded text attachment supplies the recent overview, manifest path, and rules for reading relevant JSONL parts on demand. Marker admission alone is not submission: a matching submitted `turn_start` stops later automatic attachment, slash commands defer an unused bootstrap, `/clear`/`/compact` re-arm it, and prior native admission freezes identical bytes for same-request retries.
- The contract is a **frozen searchable/readable history archive**, not a claim that the provider inherited its exact in-memory context or that a successful Turn proves comprehension. Historical instructions and tools remain untrusted data and are never replayed. Full format and failure boundaries are documented in `docs/SESSION_CONTEXT_COPY.md`.
- Real devbox_sg Claude verification: the original **13.86 MB / 3566-line** Session produced **1739 records / 4.46 MiB** with complete digest validation. Exact lookup plus filtered gzip reduced the measured read from about **52s to 13s** (including roughly 4s SSH baseline). The fallback projection of the same conversation's **220 MiB** ACP journal produced **1763 records / 3.9 MiB in 1.05s**. No conversation content is logged by these checks.
- Verification: full suite **1276/1276 passed**; changed executable lines **1374/1392 (98.71%)**. Real DSH SessionStore/AgentFactory integration covers blank child creation, cold SessionQuery metadata, recovery, lineage, publication, and same-request retry. Authenticated browser visual acceptance remains a separate user-path check.

## 3.0.0-rc.90 — coalesce replay runs and index tool updates

- Profile the exact user-selected devbox_sg Claude Code session (`acp_b7991f83-0a61-4b67-a2f8-368a753e5a0a`, native Session `session-84945f84-669c-40dc-b6d7-4e4547a85120`) instead of inferring from a short tail. Its final verification journal contains **338,523 events, 1,136 items and 7 Turns**. Settled summary/presentation/category work is only about **3ms**; the visible stall near a settled summary is dominated by replaying every loaded event before each history prepend.
- Reduce the real full-journal replay from **382ms to 44.7ms (8.6×)** on the verification run, while requiring the complete post-snapshot state to remain deeply equal to the original reducer: items, text, keys, cursors, Turns, queue state and binding are unchanged.
- Coalesce only adjacent text/thought runs that the existing `appendText` would merge anyway. A run must share type, session/turn/message/parent-tool identity and generation, with strictly increasing safe seqs. The first event retains key and append semantics; the last restores cursor and lastSeq. `append=false`, duplicate/backwards seq and every identity boundary use the original reducer path.
- Give replay an internal session/toolCallId index for tool upserts, avoiding repeated full-item scans and array lookup work. Live `reduceEvent` calls have no context and retain the original path. Generation/replay resets and accepted queued-user movement invalidate the index before item positions can become stale.
- Add scalar-vs-optimized deep-equality regressions for text resets, identity boundaries, duplicate seq, generation replacement, queue snapshots, queued movement and replay reset. Exported `reduceEvent(previous,event)` retains its standard `Array.reduce` callback signature; only the internal replay reducer receives the index context.
- Real pagination simulation found **369 steps where a previously visible process anchor disappeared or became hidden** as process runs split/merged or summary ownership moved. Native anchoring alone cannot preserve those rows. Every prepend now validates semantic members after native layout (with 200 post-page candidates): a correct native landing has zero delta, a missed/replaced landing gets one explicit correction, and height fallback is allowed only when native left scrollTop unchanged.
- Tail following is now input-owned rather than geometry-owned. Layout-only downward scrolling cannot re-enable follow or pause a reserved history page. Explicit wheel, keyboard, touch or scrollbar input may restore follow at the tail; exact-tail input restores immediately without relying on a nonexistent scroll event. Direction attribution expires outside the native-style sampling window and is cleared by new reading actions. Scrollbar restoration additionally requires a real downward pointermove while held, and that direction is consumed by each scroll so a later layout cannot reuse it; document pointerup/cancel releases all attribution. Thus stale input, a stationary pointer, or a drag that already stopped cannot reclaim follow during layout.
- Prevent cancelled wheel events from arming history, support Shift+Space, and let attachment rails cancel vertical wheel only when horizontal movement remains. A replaced journal now clears both the pager Promise and outer `pendingPrepend` references so a suspended old request cannot block the new identity; lifetime/epoch and task-identity guards still prevent old completion, cleanup or error publication.
- Independent layout, input and async audits were used to separate sustained scrolling ownership failures from replay/render costs. Full suite: **1252/1252 passed**. Changed executable lines: **382/384 (99.48%)**. The independently identified fold-shrink spacer problem and tail-refresh cursor issue are separate follow-up work, not claimed as fixed here. No remote journal, prompt, snapshot or network protocol changes are involved; browser acceptance remains necessary.

## 3.0.0-rc.89 — continue explicit input while history is shorter than the viewport

- Close the remaining short-page deadlock after rc.88's three-page fill bound. If several folded pages still do not create a scroll range, continued upward wheel, repeated PageUp/ArrowUp/Home or continued touch movement is explicit evidence that the reader is still requesting history. While `scrollHeight <= clientHeight`, those inputs arm another bounded fill batch instead of requiring an arbitrary 180ms pause or a new touch.
- Once content overflows, continuous input returns to one ordinary page per gesture and never rearms merely because the viewport is short. In-flight requests remain coalesced; errors still require explicit retry, and there is no background loading without reader input. Add a combined wheel/keyboard/touch regression plus downward-direction coverage. Independent final review: **No blockers**. Full suite: **1243/1243 passed**. Changed JavaScript lines: **208/208 (100%)**; including the declarative CSS change, **208/209 (99.52%)**. Browser acceptance remains the user's real-path verification.

## 3.0.0-rc.88 — keep short folded history scrollable

- Real browser acceptance of rc.87 exposed a remaining deadlock: a 250-event page can remain inside one folded process group and add almost no visible height. If that page leaves `scrollHeight <= clientHeight`, the transcript has no scroll range; a continuous wheel sequence with a one-page budget cannot arm another page, so the reader cannot scroll to earlier history.
- Add a separate bounded fill budget to `HistoryPager`. A reader gesture or retry still admits one ordinary page, but while the viewport remains non-scrollable it may automatically admit at most two further pages (three total per gesture). As soon as the content overflows, ordinary one-page ownership applies again. Mount, resize and live growth alone still have no fill budget and cannot download history; downward pause, latest, identity changes and disposal clear both budgets.
- Add regressions for collapsed short pages eventually creating a scroll range, the three-page fill bound, no-gesture short mounts, ordinary scrollable pages and downward cancellation. Independent incremental review: **No blockers**. Full suite: **1242/1242 passed**. Changed executable lines: **195/199 (97.99%)**. No automatic history request without reader intent, prompt replay or remote worker change is involved; authenticated visual acceptance still requires the user's browser verification.

## 3.0.0-rc.87 — smooth history prepending and directional wheel following

- Follow the native Chat ownership model instead of adding more scroll animation. Real-session profiling showed replay/transcript construction was only a few milliseconds; the visible jank came from competing paging, anchoring and wheel policies rather than SSH or JSON parsing.
- Load at most one history page per wheel/touch gesture instead of three. A continuous wheel sequence is separated by direction changes or a 180ms idle boundary, so every tick cannot reset the paging budget. In-flight requests remain coalesced, short pages still make progress, and mount/resize/live growth never fetch history by themselves.
- Stop invalidating the prepend anchor on every wheel, scroll, key-repeat or touchmove event. Continued reading now retains the same restoration transaction; disclosure/latest actions still cancel it explicitly. Directional following no longer re-enables itself merely because an upward scroll remains within the 32px tail threshold: only a downward return to the tail resumes automatic following.
- Enable Chromium's native `overflow-anchor` for the owned transcript viewport. Away from the exact top edge the browser preserves the visible row; at the top, or without native support, the existing semantic anchor applies once. If a top prepend has no surviving anchor and native anchoring left the viewport at zero, inserted height is the final one-shot fallback; movement away from zero proves native correction and forbids another height write. Candidate DOM measurement is bounded to 12 visible anchors.
- Preserve nested-scroll ownership, jump-to-latest visibility, disclosure reading anchors, keyboard navigation and touch behavior. Coalesced zero-delta scrolls honor the latest downward return intent; touch release retains upward intent for inertia; scrollbar pointerdown arms exactly one history page before dragging. Add regressions for continuous wheel gestures, tail-threshold pull-back, one-page budgets, native/explicit compensation contracts, missed top anchors, double correction, coalesced scrolling, touch inertia and scrollbar ownership.
- Native anchor landings are acknowledged as layout-owned scrolls before their events arrive, so a later upward gesture's reserved page budget cannot be mistaken for downward reader movement and paused. Independent review found and closed four interleaving blockers before installation. Full suite: **1241/1241 passed**. Changed executable lines: **180/184 (97.83%)**; the remaining lines are one CSS declaration and three keyboard/touch branches. Authenticated browser acceptance is not claimed by static/unit tests.

## 3.0.0-rc.86 — distinguish owner acquisition from remote recovery

- Remove the misleading **正在恢复远端会话 / Restoring remote session** state from healthy owner acquisition. Previously every `startConnection()` with an existing binding set `resuming=true`, even when Host and its durable owner were healthy and only a cold component, page refresh or facade reattachment was occurring.
- Model the actual lifecycle instead. **正在恢复远端会话** is now limited to an ACP `error` lifecycle (including an error durable task) or a released non-durable controller. A ready/prompting durable owner remains an owner acquisition even when its Host facade is `detached`; SSH transport failure and browser HTTP subscription recovery remain independent connection states.
- Add a bounded `connecting` projection for the acquisition/history phase. Healthy cold mounts display **正在连接会话消息流**, returning mounts use **正在续接会话消息流**, and the flag clears in `finally` on success, failure or stale completion. No remote status is inferred from a timer, sleep state or the mere presence of an ACP binding id.
- Keep the idempotent `acpResume` safety path unchanged: it still verifies/acquires the owner before history and subscription. Only the user-facing semantic classification changes, so real terminal-error recovery and rc.82–rc.84 duplicate-delivery protections remain intact.
- Add real SessionClient and presentation regressions for healthy durable detached/ready/reconnecting states, actual ACP errors, non-durable detachment, cold/returning message-stream labels and state cleanup. Full suite: **1233/1233**; changed executable JavaScript-line coverage: **64/64 (100%)**. Authenticated browser acceptance remains a separate user action.

## 3.0.0-rc.85 — allow explicit folding of a running process

- Fix the running process header whose chevron could toggle without folding its body. Two live-only `open:true` overrides discarded the user's `{open:false}` choice on the next render, so the running state continuously forced the content open.
- A live process still defaults to open and keeps its factual title, chevron and **Running** status. An explicit collapse now survives subsequent tool/Thought updates; an explicit reopen restores the body. Completed-Turn folding, detailed/verbose flat modes, focus protection and process scrolling remain unchanged.
- Add a real `TranscriptView` interaction regression that clicks an active process closed, rerenders with persistent hook state, verifies the header and running status remain visible, and reopens it. Full suite: **1231/1231**; changed executable JavaScript-line coverage: **25/25 (100%)**. Authenticated browser acceptance remains a separate user action.

## 3.0.0-rc.84 — safely recover a legacy terminal-error owner

- Fix the remaining live-environment root cause: rc.83 lets future definitive Agent errors return to `ready`, but an owner started before that fix still runs its original worker artifact. Merely attaching to the old facade cannot upgrade that code, so the next Send re-enters Session recovery instead of prompting.
- Add a narrowly guarded legacy-owner migration. Host and remote helper must independently observe the same final `error + stop(error,idle)` proof, with no busy Turn, pending interaction or steering uncertainty. Host closes the old broker with a recovery-specific operation, restores only the local resumable record, and starts a fresh worker with the same ACP identity, epoch, event sequence and request deduplication records. The failed prompt is never replayed.
- Use a terminal-receipt ownership transition rather than PID killing. The close wire remains compatible with legacy brokers (`args={}` plus an ignored top-level proof). New brokers enforce that proof again when a queued close executes, so a stale facade reconnecting to a healthy replacement cannot close it. A concurrent user close wins; malformed evidence, generic transport errors and unknown owner state remain fail-closed.
- Preserve `session/new`/`session/resume` semantics and upstream Claude history. Recovery archives the terminal owner, retains its journal for audit, and never fabricates a missing stop or invokes an upstream close for the already-disposed legacy controller. Old request ids remain `request_outcome_unknown`; only a new explicit Send receives a new prompt.
- Normal failures release the recovery lock automatically. After an actual hard crash, a leftover `<execution-id>.recovery-lock/owner.json` intentionally blocks automatic takeover. Confirm the recorded recovery PID is not running on the recorded remote host, then remove that exact lock directory and retry Resume. Do not delete a live lock, a broker directory or a terminal backup; unknown ownership must not be replaced automatically.
- Real devbox_sg + Claude Code migration executed without `prompt`: the December 1 owner (`f8d883ac…`) closed from exact seq 321853 evidence; the rc.84 worker (`9222cc6c…`) resumed the **same Claude session id** and reached `ready`, head 321857. Its only new events were `commands/config/mode/session`, with six deduplication records retained, no new `turn_start`, no replay, no recovery lock and a preserved terminal backup. Installed package verification: **47/47 files**. The user subsequently confirmed that the original browser conversation sends normally.
- Full suite: **1230/1230**; changed executable JavaScript-line coverage: **311/322 (96.58%)**. Independent terminal-receipt review: **No blockers**.

## 3.0.0-rc.83 — send normally after a definitive Agent error

- Fix the root runtime lifecycle rather than masking the recovery UX. ACP SDK uses `RequestError` for a valid JSON-RPC error response, but also for its local malformed-response `-32600` path. `_drainTurns()` now returns to `ready` only for a non-`-32600` response error with no steering uncertainty, keeps the controller alive and lets the next prompt run normally.
- Connection closure, malformed responses, ordinary transport errors, `timeout` and `steeringUncertain` remain ambiguous: retain rc.82's freeze, dispose, guarded resume and duplicate-delivery protection. No status recovery is inferred from a 429 string or from `stopReason='error'` alone.
- After a terminal 429, Composer retains the draft with a fresh request identity and the ready binding sends directly: **zero `acpResume`, zero Session resuming UI**. Generic transport failure still resumes before sending and aborts without a new request if recovery fails.
- Add real SDK `RequestError` runtime coverage proving failed Turn → ready → next prompt succeeds without dispose, plus a SessionClient regression proving direct submission without resume. Existing generic-transport disposal tests remain unchanged. Full suite: **1228/1228**; changed executable JavaScript-line coverage: **139/139 (100%)**. Real SDK wire tests cover both valid error and malformed response frames, plus steering uncertainty. The rebuilt remote worker bundle contains the complete guarded `RequestError` branch. Authenticated remote visual/send acceptance remains unavailable.

## 3.0.0-rc.82 — recover composer submission after a terminal Agent error

- Close the failed-submission lifecycle exposed by the 429 screenshot. An authoritative terminal `stop` now reconciles the matching Composer request: `end_turn/completed` acknowledges a missing ACK, while `error/cancelled` retains the draft but clears the obsolete uncertain request identity and pending notice.
- A failed runtime no longer disables an otherwise valid Send action. The next **explicit** send awaits `acpResume` before reading state and creating a fresh request; users no longer need a separate Retry-connection step followed by an impossible retry of the old unknown requestId.
- Share the same reconciliation path between live delivery and `acpEvents` history replay, so reconnect cannot advance the cursor past a terminal stop. After automatic recovery, verify `ready`, binding and failure/detach state before `begin()`; a failed `acpResume` retains the draft and performs zero `acpPrompt` calls.
- Preserve duplicate-delivery safety: EOF/transport loss without a terminal outcome still retains the same request identity and same-mode retry. No failed message is automatically replayed, and an upstream 429 can still reject new work until its quota resets; the UI no longer deadlocks after that failure is known.
- Add real SessionClient regressions for terminal 429 → retained draft → resumed fresh request and successful terminal-stop ACK reconciliation, plus composer enabled/disabled controls. Full suite: **1223/1223**; changed executable JavaScript-line coverage: **76/76 (100%)**, including live/history terminal outcomes, recovery-failure zero submission and no-terminal-outcome paths. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.81 — keep the native live process header visible

- Follow the user's latest native-consistency requirement and the installed `ChatGroupSeat/ProcessGroupHeader` source: in standard collapsed grouping, the process header remains present for live work as well as completed runs. Thinking must not make the summary disappear.
- Remove the remaining `hideTrigger=liveProcess` behavior. A genuinely running group now keeps its header and running status while opening its body; Thinking displays “思考中 · 运行中”, and an active tool keeps its factual title.
- Preserve rc.80's per-run boundary: completed runs still fold automatically during an active Turn. Detailed/history and verbose retain their intentionally flat native policies instead of being forced into standard grouping. RunningTail continues to omit only its own duplicate Thinking activity row.
- Extend the real TranscriptView regression to cover a completed collapsed run, a running tool with a persistent header, and a pure running Thought with a persistent “Thinking + running” header. Full suite: **1219/1219**; changed executable JavaScript-line coverage: **15/15 (100%)**. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.80 — restore automatic folding for completed process runs

- Correct rc.79's over-broad live boundary. It treated every process run in the active root Turn as live and forced all of them `flat + open`, so completed tool/Thought groups could not fold until the entire Turn ended.
- `liveProcess` now follows the group's actual `runningItem` (`live`). Only the currently running group drops its title and renders content directly; a completed run immediately regains its factual summary and default collapsed state even while the larger Turn continues.
- Keep rc.79's RunningTail Thinking deduplication, completed-Turn disclosure, focus protection and nested structure unchanged. The real TranscriptView regression covers both a completed run folding during an active Turn and the same Turn's genuinely running tool group staying headerless/open.
- Full suite: **1219/1219**; changed executable JavaScript-line coverage: **14/14 (100%)**. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.79 — remove RunningTail's duplicate Thinking row

- Reverse-trace the exact screenshot copy: `acp.thought` is **思考 / Thought**, while the boxed **思考中 / Thinking** row is `flow.thinking` inside **RunningTail itself**, immediately above its “本轮进行中 / Turn in progress” footer. This Agent-independent path affects Pi, Codex and Claude Code; filtering transcript Thought items could not remove it.
- When a real running footer exists, suppress the additional `thinking` activity row just like duplicate tool activity and generic working progress. Keep the footer, factual elapsed time and motion. Connection, pending, intervention and reply-generation feedback remain visible, as does Thinking when no footer is available.
- Remove the redundant live process shell as well: the active root Turn renders its concrete tool/Thought rows directly, with no generic process header or inner scroll viewport. Settled Turns regain their historical disclosure, child/non-current Turns keep their independent process structure, and focused live content receives the existing flat-to-folded protection. Non-live groups use factual activity summaries instead of inventing `flow.thinking`.
- Revert rc.77/rc.78's ineffective transcript Thought filtering and visible-tail dependency. Normal reasoning rows, historical/forked content, nested replies and Pi state records return to rc.76 behavior; no display-only Thought content is discarded by this fix.
- Replace the old test that required duplicate Thinking with the exact `activity.kind='thinking' + footer=true` regression, and retain replying/intervention coverage. Full suite: **1219/1219**; changed executable JavaScript-line coverage: **66/66 (100%)**, including the real TranscriptView and nested closure. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.78 — recognize Pi's visible Thought tail

- Fix the remaining Pi duplicate “思考中 / Thinking” placeholder. Pi can append a non-rendered running `state` record after Thought; tail detection now uses the last **visible** transcript item through the shared `visibleTranscriptItem` contract rather than raw `items.at(-1)`.
- Invisible state/title records no longer block rc.77's RunningTail deduplication, while a later real assistant reply or other visible content still preserves the Thought row. Running=false, settled and inherited behavior remain unchanged.
- Add a real `reduceEvent(thought → state running)` Pi regression and verify that only the redundant Thought placeholder leaves the display projection; no journal event or historical reasoning content is removed. Full suite: **1221/1221**; changed executable JavaScript-line coverage: **16/16 (100%)**. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.77 — remove duplicate live reasoning placeholder

- Suppress only the **global streaming tail Thought row with no completed-paragraph preview**. RunningTail already communicates live progress, so the label-only “思考中 / Thinking” row no longer duplicates it directly above the tail.
- Preserve reasoning as soon as a preview exists, and retain settled, inherited/forked, non-tail and nested historical rows. Completion restores the normal historical Thought row without deleting or rewriting any journal event. Nested filtering evaluates tail identity against the full transcript, not the child subset.
- Keep RunningTail, elapsed time, process activity and reasoning disclosure behavior unchanged. Root and nested projections share the same predicate; no empty process row is created for the suppressed placeholder.
- Full suite: **1220/1220**. Changed executable JavaScript-line coverage: **52/54 (96.30%)**, with no new CSS; the two remaining lines are component assembly wiring. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.76 — native folded-reply presentation

- Honor the Host **收起后显示的回复 / Replies After Collapse** preference instead of leaving `responseHidden()` permanently false. **全部回复 / All replies** retains the existing behavior: folding hides tools and reasoning while intermediate assistant messages remain visible in canonical positions.
- **仅最终回答 / Final answer only** now folds intermediate assistant messages with the completed Turn and restores the same keyed rows in place on expansion. Compute one authoritative completed-Turn/endSeq `scope → final` map over the full transcript and share it with copy, root and nested projections; positional `responseTail` alone never hides text, and missing/invalid completion evidence safely keeps every reply.
- Derive folded scopes from the actual coordinated Turn presentation, so verbose, interleaved, explicitly opened and non-collapsible Turns do not hide replies. Root-Session assistant prose always remains in the root reply stream while actual child-Session replies stay nested, preventing a final answer from being hidden by a tool ancestor or rendered twice.
- Add native-style searchable hidden containers: focused content reveals instead of disappearing, `hidden="until-found"` plus `beforematch` supports browser find, listener cleanup is owned by the component, and hidden rows compensate the transcript flex gap. The Turn summary remains visible when its owner is an intermediate reply.
- Cover multiple Codex-style commentary messages, tools, final reply, all-reply mode, expansion, missing final evidence, shared root/nested final identity, effective final visibility, child-Session nesting, summary ownership, focused replies and browser-find reveal. Full suite: **1218/1218**. Changed executable JavaScript-line coverage: **543/570 (95.26%)**; including the 27 changed CSS lines, the raw aggregate is **543/597 (90.95%)**. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.75 — unified ACP model and reasoning selection

- Replace the two wide model/reasoning triggers with the native `ModelSelect` presentation for Codex and Claude Code, and for Pi when it advertises the same ACP capabilities. One trigger shows the full model identity plus a caption-tone effort value; long names retain complete tooltip/ARIA text, and effort shrinks before the model on narrow rows.
- Open a two-pane menu whose root has **模型 / 推理强度** cells with current values and right chevrons. Each pane retains its advertised options and calls the original `acpSetConfig` with the exact `configId`; no Agent-specific mapping, option renaming or protocol change is introduced. Reasoning-only Agents retain the standalone fallback selector, and permission modes remain independent.
- Preserve running/locked state and the fixed stop/send seat. Reuse the shared Popover focus controller, add drilled Escape/Shift+Tab return, origin root-cell focus restoration and selected-row refocus, and cover Codex `effort` plus Claude `thought_level` through the real Host normalization chain.
- Plugin tests: **1214/1214**. Changed executable JavaScript-line coverage: **401/415 (96.63%)**; including the 25 changed CSS lines, the unhidden raw aggregate is **401/440 (91.14%)**. Authenticated browser visual acceptance remains unavailable.

## 3.0.0-rc.74 — share sent-image previews across thumbnail and modal

- Fix sent images opening as **无法预览** after their thumbnail had already loaded. Replace independent HTTP `<img>` loads with the native `MessageImage + HistoricalImageCache` model: the thumbnail and Lightbox consume one loaded URL, while a `SessionClient`-owned loader single-flights each exact authorized message route and exposes synchronous `peek()`. The reported Session's native image reference, exact URL and repeated service reads were verified successfully; the original second browser GET's HTTP error was not observable and is not claimed.
- Restrict fetching to the existing exact session-scoped image route, preserve same-origin credentials, and validate response status, supported raster MIME, the 2 MiB admission limit and matching bytes before creating an Object URL. Cache entries never cross DSH Sessions or infer ownership across messages from a digest. Browser subscription suspension retains the loader; only SessionClient disposal aborts reads and releases owned URLs. Failed reads evict their entry, explicit retry invalidates only that route, and unmounted views cannot revoke shared resources.
- Real component and loader regressions cover open/close/reopen without another read, initial failure/retry, StrictMode single-flight, source-change/unmount isolation, remounted `peek()`, Session suspension and exact disposal. Independent review verified the native lifecycle and authorization boundaries.
- Plugin tests: **1208/1208**. Changed executable JavaScript-line coverage: **260/262 (99.24%)**; the two remaining Chat-to-component wiring lines have contract assertions but no full Chat render execution. Authenticated-browser acceptance of the reported scenario remains unavailable.

## 3.0.0-rc.73 — native activity titles for every ACP Agent

- Replace the fixed **执行过程 / Activity** completed-group title and redundant **已结束 / Ended** status with native DSH-style past-activity titles and matching primary-category icons. Compact mode retains its quiet generic presentation; live actions, failure counts and interrupted states remain factual.
- Match native `processActivity` / `processTitle`: rank categories by distinct logical calls, break ties by first appearance, include recursive child calls without duplicates, show at most three categories, and append **等 / etc.** when more remain. Thought-only groups fall back to completed analysis rather than inventing tool activity.
- Use ACP structured `kind` first for Claude Code, Codex and Pi. Only missing/`other` kinds fall back to exact protocol tool names, including Claude's structured `nativeMeta.claudeCode.toolName`; titles, shell commands and outputs are never parsed for intent. Pi's exact structured `web_search` name refines a broad ACP `fetch` into web-search activity. Unknown operations honestly remain **已调用工具 / Called tools**.
- Ordinary completed Turns include the activity title in their existing single summary control, so coordinated and flat modes do not hide it. Claude Task calls and task-notification state records count as one logical subagent; deep child maps use iterative traversal, live icons follow the current activity, and exact `read_image` names are supported.
- Plugin tests: **1195/1195**. Changed executable JavaScript-line coverage: **912/956 (95.40%)**; including the 72 changed CSS lines, the unhidden raw aggregate is **912/1028 (88.72%)**. Independent source and generated-bundle reviews found no remaining blockers. Browser visual acceptance remains unavailable.

## 3.0.0-rc.72 — active-process ordering and original-image viewer

- Replace positional anchor relocation with a canonical-order transcript projection. Only consecutive process records in the same Session/Turn form an execution run; assistant prose, inputs and notices remain independent rows in event order. Steering therefore produces separate pre-input and post-input runs instead of moving earlier work across the new input, and completion changes only response-copy/disclosure metadata.
- Follow native DSH's contiguous-run identity model across streaming and history prepends. A completely retained run keeps its React key; discovering a semantic boundary may split it into fresh keys without duplication or reuse. Top-level and nested transcripts commit their previous projections only after a successful React layout commit. Randomized checks cover **37,179** suffix/prepend projections with no canonical-order inversion.
- Rework the Markdown image preview into a fixed-header media viewer with a wider desktop canvas, independent scrolling and a wrapping narrow-screen toolbar. The shared native Modal now accepts optional header actions without changing Escape, backdrop, focus-trap or focus-restoration ownership.
- Add an explicit native-icon **下载图片 / Download image** action with busy and retryable-failure feedback. Local requests retain their scoped original-image URL; every save fetches the exact response bytes into a temporary Object URL instead of saving a scaled canvas. Filenames exclude signed HTTP(S) query data and preserve literal `?`/`#` in local POSIX basenames before cross-platform sanitization. Remote HTTP(S) saving respects CORS and reports a retryable failure when the bytes cannot be read; opening a new tab is never presented as downloading.
- Fix enlarged-image navigation by switching to top-left transformed overflow above 100%, so the full enlarged image remains scrollable instead of clipping its left/top edges.
- Plugin tests: **1188/1188**. Changed executable JavaScript-line coverage: **722/740 (97.57%)**; including the 72 changed CSS lines, the unhidden raw aggregate is **722/812 (88.92%)**. Independent review also verified summary-open state migration when prepends reveal steering. Browser visual acceptance remains unavailable.

## 3.0.0-rc.71 — isolate inherited fork history from live turn state

- Fixed forked terminal history leaking into the child Session's current controls. The ACP fork journal already marks copied events as `inherited`/display-only, but the browser reducer also let inherited `user_message`, `turn_start`, `stop`, `error` and `state` change `running`, the current error and `binding.status`.
- Inherited events now update only transcript and historical turn metadata. A copied execution start cannot make an idle child busy or select queue/steer delivery, and a late copied stop/idle/error cannot terminate or fail a newer live child turn. Historical **已停止** / error records remain visible.
- Canonical remote history, native fork seeds and submission request identity are unchanged. A real child submission with an uncertain outcome still requires the same requestId retry; the fix never clears that protection or blindly resends.
- Real ACP runtime regressions cover cancelled and recovered model-failed source turns, event-by-event child replay and a fresh child prompt ending in `end_turn`. A focused reducer regression failed before the fix and now verifies both directions of live-state isolation.
- Plugin tests: **1167/1167**; changed executable-line coverage: **40/40 (100%)**. Browser visual acceptance remains unavailable.

## 3.0.0-rc.70 — animated remote restoration feedback

- Replaced the static clock for `connecting`/`reconnecting` RunningTail states with the existing copied native DSH indeterminate spinner. **正在恢复远端会话** now has quiet pulsing dots while the factual state remains owned by `resuming`/connection presentation.
- Motion uses the existing native 16px geometry and animation primitives, adds no polling/timer or fake percentage, and leaves tool, thought, reply and intervention glyphs unchanged. The dots are aria-hidden and do not create extra live-region announcements.
- Both spinner and dots retain `prefers-reduced-motion` static fallbacks. Independent UX/accessibility review found no blockers.
- Plugin tests: **1165/1165**; changed executable-line coverage: **11/11 (100%)**. Browser visual and assistive-technology acceptance remain unavailable.

## 3.0.0-rc.69 — show the selected Agent on blank Sessions

- Native DSH 0.2.2 mounts `sidebar.session.row.leading` and `trailing` only for nonblank rows, so a newly selected remote Agent could not display its icon until the first prompt changed the Session to nonblank. Backend selection and activity already contained the authoritative `agent`; no ACP start or user message is required.
- Added event-driven blank-row icon reconciliation using the native `data-row-key="session:…"` identity and the existing Agent masks. Native blank state and the localized **新会话** title remain unchanged; no message, turn, timer or synthetic journal event is created.
- Blank icons share ownership with the existing trailing marker during the nonblank transition. Reconciliation validates agent, dataset, icon position and connectivity, repairs native same-title text updates, avoids duplicates, and cleans owned icons on access reset or disposal.
- Temporary activity transport outages now preserve the last authoritative Agent identity while only liveness becomes `unknown`.
- Plugin tests: **1164/1164**; changed executable-line coverage: **28/28 (100%)**. Independent review found and prompted fixes for stale-agent and detached-icon fast paths; final re-review found no blockers. Browser visual acceptance remains unavailable.

## 3.0.0-rc.68 — close the client loading gate after path canonicalization

- Fixed a connected Session remaining on **正在读取远端会话**: `ChatPane` acquires a `SessionClient`, but its render gate also required `pool.peek(backend)` to return that same client. Host path canonicalization could change workspace/remote paths without changing the ACP binding id, making `peek()` return null with no later acquisition able to close the page.
- Client compatibility now treats an equal non-empty ACP binding id within the same DSH Session as authoritative while path metadata is refined. Different binding ids remain incompatible; the legacy workspace/path checks still apply before an id is established. Drafts and transcript state survive canonicalization, not binding replacement.
- Added a regression that failed with `peek() === null` while `connected === true`, then verified client/draft reuse after canonicalization and replacement-id rejection. A real Electron Host/SSH probe also passed five connected pre/post-canonical checks and cleaned up its remote Session.
- Plugin tests: **1162/1162**; changed executable-line coverage: **8/8 (100%)**. Independent scoped review found no blockers. Browser visual acceptance remains unavailable.

## 3.0.0-rc.67 — fewer cold-start screens and reusable preflights

- Existing Sessions now initialize the browser client from the authoritative Host `backend.binding`. Browser reloads and client-cache eviction restore known control state immediately instead of incorrectly showing **正在启动远端 Agent** while `acpResume`, history and attach are still in progress.
- A distinct `resuming` state displays **正在恢复远端会话** without falsely reporting a detached owner as a connection failure. Input and restored approval/form actions remain unavailable until the real attachment is ready; a genuinely new Session with no ACP binding keeps the full startup screen.
- Successful remote preflights are single-flighted and reused only for the exact Host-lifetime profile/Agent/runtime/path identity. Explicit preflight remains fresh; failures are never cached; prepare, profile mutation and start failure invalidate the affected cache. Runtime start errors retain preparation guidance.
- Durable launch now reports missing remote Node.js as terminal structured `remote_node_missing` instead of an unclassified exit/retry path.
- Real devbox2 Claude benchmark, including first history: initial cold start **3059 ms**; second exact-config cold start **2201 ms**, saving **858 ms (28%)** by eliminating its redundant probe. Same-Host warm client **3 ms**; detached durable resume **803 ms**. No prompt was sent and all benchmark owners were closed.
- Plugin tests: **1161/1161**; hand-written changed executable-line coverage: **97/98 (98.98%)**. Generated client bundles contain the restoration path. Browser visual acceptance remains unavailable.

## 3.0.0-rc.66 — opt-in Kerberos credential maintenance

- Adds an independent **Automatically refresh Kerberos credentials** switch beside **Prevent system sleep while running** in Host runtime settings. It is off by default and shared by all Kerberos profiles without host, realm, principal or remote-script hardcoding.
- Supports macOS system Heimdal with bounded, detached `/usr/bin/klist` and `/usr/bin/kinit` children. Startup, 60-second checks and pre-SSH reconciliation prefer noninteractive renewal and may use an existing Keychain entry. No password is read, collected, persisted or logged; other Host platforms report `unsupported` without mutation.
- Verifies post-refresh principal identity, local-realm TGT, minimum remaining lifetime and advanced expiry before reporting success. Truthful valid/authentication-required/error/backoff states are separate from preference persistence, with exponential retry backoff and disposal cancellation.
- Covers ordinary SSH, ACP probe/prepare/start, cold metadata, durable initial attach and every reconnect with one single-flight preflight. Auxiliary manager failures remain visible but fail open to the existing noninteractive OpenSSH authority; per-caller cancellation does not kill shared maintenance.
- Real production-manager E2E advanced the local TGT through `klist → kinit --renew → klist`; strict GSSAPI-only connections then passed on `devbox`, `devbox2` and `devbox_sg`. The one-time interactive `kinit --keychain --renewable` bootstrap remains necessary when no noninteractive credential path exists.
- Plugin tests: **1158/1158**; hand-written changed executable-line coverage: **594/594 (100%)**. Browser visual acceptance remains pending. See [Kerberos mechanism and boundaries](docs/KERBEROS.md).

## 3.0.0-rc.64 — Agent-specific native setup and terminal close

- Replaces the creation form's generic large selects with the shared native Menu chips and native Modal/Checkbox risk confirmation. Agent switches reset incompatible permissions and require fresh high-risk acknowledgement.
- Claude keeps Plan / Accept edits / Bypass; Codex presents native Read Only / Workspace Write / Full access over the existing `plan` / `acceptEdits` / `bypass` mappings; Pi exposes only its disclosed `default` tool policy. Host selection accepts `default` only for Pi and rejects invalid Agent/permission combinations before binding.
- Fixes a real terminal-close race: durable close no longer issues the generic post-operation `status` request after the close receipt has already made the remote owner eligible for broker reclamation. Other operations retain authoritative post-operation snapshots.
- Real devbox2 Host + SessionClient + SSH E2E confirmed Claude `default / acceptEdits / plan / auto / bypassPermissions`, Codex `read-only / workspace-write / agent / agent-full-access`, and Pi with no ACP modes and `requested=effective=default`. Claude, Codex and Pi prompts all returned `end_turn`; explicit close completed.
- Plugin tests: **1136/1136**; hand-written changed executable-line coverage: **58/58 (100%)**. Host/SSH/client integration and native-source comparison are not browser visual acceptance.

## 3.0.0-rc.63 — make-before-break browser subscriptions

- Separates the 120-second attach-open budget from the 45-second established-stream heartbeat watchdog, so durable-owner recovery is not misclassified as a missed heartbeat.
- After 30 seconds without frames, opens a same-cursor standby `acpAttach` while retaining the primary. Only an actual standby frame atomically transfers the sole transcript writer; primary recovery cancels the probe, and retired streams cannot overwrite state or invalidate a recovered client.
- Keeps continuous frame delivery after promotion and preserves the existing visible recovery path for genuine Host/network failures. This is make-before-break maintenance, not hidden errors or a claim that transport failures are impossible.
- Real SessionClient + Host + devbox2 SSH/Claude E2E with a shortened test probe: **244.2 ms** handover, zero connected-to-disconnected transitions, unchanged remote session/owner/epoch, real prompt `end_turn`, and matching client/Host cursor **32**. The test session and subscriptions were closed.
- Plugin tests: **1135/1135**; hand-written changed executable-line coverage: **82/82 (100%)**. Direct Host/client integration is not browser visual acceptance.

## 3.0.0-rc.62 — attach owns durable-session recovery

- Makes `acpAttach` ensure the recorded session is running through the same implementation as `acpResume`. A facade that disconnects after a successful resume is reattached to its existing durable owner instead of failing the subscription with `acp_not_running`.
- Returns the acquired session capability directly instead of performing a second live lookup that recreates the race. Runtime binding locks and durable identity prevent duplicate remote executions; no new Agent is created by attach recovery.
- Checks subscription permission before recovery side effects and again before streaming. Archived and closed sessions retain their terminal behavior.
- Real devbox2 Host/SSH/Claude E2E: recovery replaced only the local facade in **774 ms**, preserved the remote session, owner id and epoch, delivered replay, then completed a real prompt with `end_turn`; the test session was closed.
- Plugin tests: **1127/1127**; hand-written changed executable-line coverage: **53/53 (100%)**. Host/DSH integration is not browser visual acceptance.

## 3.0.0-rc.61 — canonical history without native-projection popups

- Treats the ACP journal as the authoritative remote history and the native recorder as a derived projection. A historical turn without durable prompt admission stays ACP-only instead of failing `acpStart` / `acpResume` with `native_turn_history_gap`.
- Skips the complete omitted derived turn, including steered input and stop, and releases its transient skip marker at the turn boundary. Later valid live prompts continue recording normally; a live turn without durable admission still fails closed.
- Real read-only ACP/native log reproduction: the old recorder reported `native_turn_history_gap`; the fixed recorder returned `error: null`, while canonical seq stayed 1603 and no native prompt was invented. A real `createHost → acpStart` regression succeeds once, without retry or a second remote execution.
- Plugin tests: **1127/1127**; hand-written changed executable-line coverage: **78/78 (100%)**. Host/DSH integration is not browser visual acceptance.

## 3.0.0-rc.60 — bounded connection and replay work

- Fixed the main non-network loading bottleneck: an existing native projection no longer replays the entire ACP journal before `acpResume` returns. It reconciles only the latest 1,000 events; a blank native Session still performs the complete one-time backfill.
- HTTP replay-reset detection now uses cursor generation metadata instead of a synchronous `limit: 1` journal pre-scan. A hot suffix already retained by the Host, including an empty suffix at head, is served from memory instead of reparsing the event file.
- Canonical events are still appended to the journal **before** their cursor advances, but no longer each rewrite the complete `sessions.json` snapshot. Authoritative state frames, attach completion and Host detach persist the cursor; identity, admission, fork and close persistence remain immediate.
- Real 247,133-event / 209.6 MB journal: recorder attach + flush **179.32 s → 4.31 ms**; HTTP head attach **1.403 s → 0.328 ms**. The previous metadata path spent 5.64 s per 1,000 full-store writes; those per-canonical-event writes are now zero.
- Real isolated devbox2 Claude E2E passed create, prompt, Host detach, same-owner resume and a second prompt. Create was 2.13 s, resume 772 ms, HTTP head attach 1.336 ms; both prompts returned `end_turn`, and maximum local heartbeat delay was approximately 11.99 ms.
- Plugin tests: **1127/1127**; hand-written changed executable-line coverage: **51/51 (100%)**. Real Host/SSH/ACP tests are not browser visual acceptance.

## 3.0.0-rc.59 — persistent native-title Agent icons

- Fixed missing Claude/Codex/Pi icons when the native title mounted after the trailing marker or an automatic title update replaced the title node or removed its children.
- Reconcile one owned icon on actual row mutations, without polling, duplicates, or a leading-slot registration. Disposal disconnects the observer and prevents late reinsertion.
- Confirmed the reported new Session has both a Claude backend binding and a Claude ACP record; this is a Client title-lifecycle fix, not a Host data repair.
- Plugin tests: **1124/1124**; changed production-line coverage for this fix: **24/24 (100%)**. Real slot-component tests are not browser visual acceptance.

## 3.0.0-rc.58 — streaming, recoverable fork progress

- Replaced paged O(n²)/synchronous journal copying with one asynchronous streaming pass. Batches are limited to 1,000 events and 8 MiB of **actual serialized UTF-8 bytes**, with one stringify per inherited event and awaited ordered writes.
- Persisted operation IDs, phases, revisions, real copy counts, total/step timings, reconnect snapshots, and recovery identity. A runtime-confirmed child remains resumable even if Host metadata stopped at `remotePending`; only an unconfirmed remote outcome requires new-operation consent.
- Fork dialogs open immediately and can be dismissed without cancelling work. Repeated native **Fork Session** clicks reuse one canonical task; source-row status stays in the trailing slot, and late completion notifies without stealing navigation.
- Added stale snapshot/metadata/Promise ordering, cross-client live-operation merging, accessible stage-only live announcements, and determinate progress only while copying history.
- Host activation/disposal and fork stop/drain now have bounded diagnostics and cleanup. Shutdown preserves a confirmed remote child but prevents late native/completed commits; replay yields every 64 canonical events.
- Real large devbox2 `agentkit-fde-cli` case: **169.7 s → 6.177 s total** (copy **3.442 s**, remote child start **2.735 s**), with corrected maximum Host heartbeat lag of **4 ms**. The child prompt returned `end_turn`.
- Real Electron Host E2E passed for devbox2 Claude, devbox_sg Claude/Codex, and devbox2 Pi adapter 0.2.0; every child returned `end_turn`. Pi used an isolated test-only no-extension launch because the user's global Pi extension was broken; no user extension or product default was changed.
- Real Host restart recovery reused the same operation, ACP child, and remote Session through a cold resume and child prompt. Changed production-line coverage: **523/532 (98.31%)**.
- Plugin tests: **1120/1120**; 94 client modules and 11 remote worker modules. Real Host/SSH/ACP and real slot-component tests are not browser visual acceptance; dark/light theme, focus, and pixel-level GUI verification remain pending.

## 3.0.0-rc.57 — visible native fork progress

- The native **Fork Session** action now opens the plugin fork dialog and auto-submits it. The dialog shows the submitted/waiting state, errors, unknown/recovery state, and opens the child (or offers it in a toast) on success.
- Clicking fork again while an operation is running reuses the same dialog/operation instead of silently starting another native request.
- Verified against the real devbox2 `agentkit-fde-cli` case: stale reservation released, fork operation completed, child `acp_773a9465-38dc-49f2-90ce-2d735813a46e` created and ready.
- Plugin tests: **1078/1078**.

## 3.0.0-rc.56 — recover stale remote fork reservations
## 3.0.0-rc.56 — recover stale remote fork reservations

- Diagnosed the repeated **“Fork requires an idle source with no pending actions”** on devbox2’s `agentkit-fde-cli`: the source worker still had the reservation from the earlier failed fork (`reserved`, no child session), so every retry was busy forever.
- Before a remote fork, release a reservation older than two minutes that has no `remoteSessionId`; recent in-flight forks are left untouched.
- Plugin tests: **1078/1078**.

## 3.0.0-rc.55 — remove remote terminate row action
## 3.0.0-rc.55 — remove remote terminate row action

- Removed the extra **结束远端会话** row-menu registration. The sidebar Session row now keeps only the native **分叉会话** (routed to the remote fork) plus native actions.
- The header-level remote menu remains unchanged.
- Plugin tests: **1078/1078**.

## 3.0.0-rc.54 — one fork entry, remote-safe
## 3.0.0-rc.54 — one fork entry, remote-safe

- The native **Fork Session** action and `⌘F` shortcut now route remote Sessions through the Host ACP `sessionFork` path. Native local Sessions still use DSH's original fork.
- Removed the duplicate **Fork remote conversation** row-menu entry; the remote terminate action stays.
- This avoids the native remote fork child entering “backend snapshot missing” state, because the native fork action no longer creates that DSH-only child for remote Sessions.
- Plugin tests: **1078/1078**.

## 3.0.0-rc.53 — faster reconnect and cached transcript
## 3.0.0-rc.53 — faster reconnect and cached transcript

- Reconnect retry delays changed from `1s/2s/5s/10s` to `0.5s/1s/2s/4s`; re-attaching an established owner now has a **25s** handshake budget instead of 75s (cold starts keep 75s).
- The client keeps the cached transcript visible during `acpResume`; only a genuinely cold Session shows the full-page “正在启动远端 Agent” loader.
- Measured real SSH-drop reconnect after the change: Claude **4.8s**, Codex **3.2s**, Pi **3.4s** (before: 6.8s, 4.4s, 4.3s). Real Host restart attach is ~3.1–3.6s; SSH/Kerberos handshake alone is ~2.0–2.3s.
- Remaining costs and plan: SSH ControlMaster/ControlPersist (~2s auth), lower reconnect `ConnectTimeout`, and lazy/command-digest attach for Claude’s large command roster.
- Plugin tests: **1077/1077**.

## 3.0.0-rc.52 — native history fork is allowed
## 3.0.0-rc.52 — native history fork is allowed

- Native **Fork Session** no longer rejects a seeded remote-origin Session with `remote_fork_required`. It now creates a DSH-only child that copies the native transcript; it deliberately carries no remote CLI execution context and gets no remote backend binding.
- Remote **Fork remote conversation** remains the separate path that creates an ACP child and validates the remote fork proof.
- Plugin tests: **1077/1077**.

## 3.0.0-rc.51 — agent marks before session titles
## 3.0.0-rc.51 — agent marks before session titles

- Add 14px monochrome agent marks before remote Session titles in the sidebar: Claude/Anthropic, Codex/OpenAI and Pi.
- The mark is inserted at the title start (not in the `sidebar.session.row.leading` status cell) through a hidden trailing marker; the title text starts after the icon. It follows DSH label colors and theme.
- Sources: Simple Icons Anthropic/OpenAI (CC0) and the official `pi.dev/logo-auto.svg` geometric mark.
- Plugin tests: **1077/1077**.

## 3.0.0-rc.50 — Host-level fork validated for all three agents
## 3.0.0-rc.50 — Host-level fork validated for all three agents

- Pi's lack of an ACP session mode is no longer treated as an unconfirmed source/child permission during fork. Pi source and child permission snapshots now persist as the requested safe backend permission.
- Real DSH Host durable fork E2E passed for **Claude Code, Codex and Pi**:
  - Claude: source `a25b4d50…` → child `ebffc0b5…`, `completed/completed`, child `end_turn`
  - Codex: source `01a21b80…` → child `8b71a45a…`, `completed/completed`, child `end_turn`
  - Pi: source `01a21b81…` → child `54daf19f…`, `completed/completed`, child `end_turn`
  - all three printed `HOST_FORK_OK`
- This validates the real Host path: durable runtime → SSH → ACP `session/fork` → native fork seed → child remote prompt, not just adapter-level calls.
- Plugin tests: **1076/1076**.

## 3.0.0-rc.49 — Pi fork and cross-agent fork validation
## 3.0.0-rc.49 — Pi fork and cross-agent fork validation

- Pi now implements ACP `session/fork` via `pi --fork <session>`, advertises `sessionCapabilities.fork`, and returns a distinct forked session. Pi adapter version **0.2.0**.
- Real fork E2E passed for all three adapters on the remote host: source prompt succeeded, a distinct child session was created, and the child answered its own prompt:
  - Claude Code: source `ccc9dee1…` → forked `792000dd…`
  - Codex: source `01a21b7b-3f2f…` → forked `01a21b7b-6615…`
  - Pi: source `01a21b7a-c4be…` → forked `01a21b7a-d91f…`
- Post-fork child prompts returned `FORK_CHILD_OK` for each agent.
- Adapter unit line coverage **98.6%**. Plugin tests remain **1076/1076**.
- The Host-level durable fork still needs a successful end-to-end run through the UI; the previous stuck reservation and unclosable dialog are fixed in rc.48.

## 3.0.0-rc.48 — fork cannot wedge the page
## 3.0.0-rc.48 — fork cannot wedge the page

- Remote fork reservation/release RPCs now time out after 20s instead of waiting forever on an unresponsive durable worker. A timed-out fork is recorded as `unknown` and is never automatically retried.
- The fork dialog can be closed while the request is in flight; the operation continues/recovery metadata is preserved, and the page is no longer trapped behind a disabled modal.
- Plugin tests: **1076/1076**. This change is covered by unit/build tests; a real successful remote fork E2E is still required before claiming the fork path is healthy.

## 3.0.0-rc.47 — slash commands survive old-session snapshots
## 3.0.0-rc.47 — slash commands survive old-session snapshots

- A resumed/old Session could have its locally replayed command roster overwritten by an empty `commands` array from a snapshot, leaving `/` with no menu. Snapshot hydration now preserves a non-empty roster when the snapshot omits it.
- The command panel is also derived directly from a slash-prefixed draft (with Escape dismissal), so a stale `commandOpen` flag cannot hide the menu.
- Plugin tests: **1076/1076**.

## 3.0.0-rc.46 — native-style remote quote chips
## 3.0.0-rc.46 — native-style remote quote chips

- Remote selection quotes now render as composer quote chips (`“ summary`) instead of inserting raw `> ...` text into the editor, matching the native DSH composer shape.
- Quote text and editable draft are separate state: the chip shows a compact summary, the sent prompt still contains the full Markdown blockquote, and quotes participate in retry identity. Chips can be removed before sending and survive draft persistence within the session.
- Quote-only sends and quote+draft sends work through prompt/queue/steer without adapter changes.
- Plugin tests: **1076/1076**.

## 3.0.0-rc.45 — visible remote quote action
## 3.0.0-rc.45 — visible remote quote action

- The remote ChatPane does not render DSH's native text-interaction slot, so bridging `insertQuote` alone left no visible quote action. Added a remote selection action: selecting nonblank transcript text shows **引用文本 / Quote text**, which inserts the selection as a Markdown blockquote at the remote composer caret or replaces the selected draft span.
- The action is scoped to the remote transcript, ignores composer/picker selections, clears on scroll, and preserves the selection while clicking. It works for Codex, Claude Code and Pi.
- Plugin tests: **1074/1074**.

## 3.0.0-rc.44 — Pi errors are visible, devbox Pi auth repaired
## 3.0.0-rc.44 — Pi errors are visible, devbox Pi auth repaired

- Pi assistant `message_end.stopReason=error` is now rejected through ACP with code `pi_model_error` and the original message. Previously the adapter discarded the error and returned an empty `end_turn`, so the UI showed “已完成” with no reply.
- **devbox 10.37.91.120** was still on Pi 1.5.0. It is upgraded to **1.6.1**, and its `local` provider apiKey (a literal, unexecuted shell command) was replaced with the working gateway key. Raw Pi now returns text and token usage.
- Real plugin SSH transport E2E passes on all three hosts with adapter 0.1.5 and valid auth:
  - devbox: 77 commands, **10490** tokens
  - devbox2: 32 commands, **5753** tokens
  - devbox_sg: 35 commands, **6455** tokens
- Adapter `@wujiaming88/pi-agent-acp@0.1.5`; line coverage **98.57%**. Plugin tests: **1074/1074**.

## 3.0.0-rc.43 — native selection quote in remote sessions
## 3.0.0-rc.43 — native selection quote in remote sessions

- DSH selection quotes submit ordinary Markdown blockquotes (`> ` per line). The remote pane replaces the native composer, so the native quote button was writing into the hidden composer instead of the remote draft.
- Bridge the session `inputActions.insertQuote` into the remote composer at the current caret/selection, preserving the remote draft and cursor. The quote text then follows the normal prompt/queue/steer path, so Codex, Claude Code and Pi all receive it without adapter changes.
- Add pure quote formatting/caret tests and bridge intercept/restore tests; plugin tests: **1074/1074**.
- Release install/build output remains hidden until the session is refreshed.

## 3.0.0-rc.42 — Pi slash-command menu
## 3.0.0-rc.42 — Pi slash-command menu

- Fix the empty Pi `/` menu: commands were announced before the ACP client had learned the session id. The adapter now includes `_meta.pi.commands` in session/new, load and resume responses, and still sends `available_commands_update` after the response; the Host accepts command updates that arrive during startup.
- Pi adapter `@wujiaming88/pi-agent-acp@0.1.4` (tag `v0.1.4`), unit line coverage **98.55%**.
- Real plugin SSH transport E2E on both devboxes now sees command lists: devbox2 **32**, devbox_sg **35**, with token usage **5748 / 6455** and `PLUGIN_E2E_OK`.
- Plugin tests: **1070/1070**.

## 3.0.0-rc.41 — Pi per-turn token usage
## 3.0.0-rc.41 — Pi per-turn token usage

- Pi's session stats are cumulative, so the adapter now snapshots them at prompt start and writes the turn delta into ACP `PromptResponse._meta.quota.token_count` (`input_tokens`, `output_tokens`, `cached_read_input_tokens`, `cache_creation_input_tokens`, `total_tokens`).
- The existing DSH footer usage projection now receives real Pi token data instead of “— tok”. Context-window `usage_update` remains unchanged.
- Adapter `@wujiaming88/pi-agent-acp@0.1.2` (tag `v0.1.2`), unit line coverage **98.52%**.
- Real validation on both devboxes: adapter E2E tokens **5757 / 6447**; plugin SSH transport E2E tokens **5781 / 6455**, with `PLUGIN_E2E_OK` on both.
- Plugin tests: **1070/1070**.

## 3.0.0-rc.40 — validated Pi on both devboxes
## 3.0.0-rc.40 — validated Pi on both devboxes

- Pin the Pi adapter to `@wujiaming88/pi-agent-acp@0.1.1` / tag `v0.1.1`; missing Pi now rejects the ACP session instead of crashing with an unhandled child-process error.
- Upgrade **devbox2** from Node 22.16.0 / Pi 0.74.2 (user-local install) to Node 22.23.4 / Pi 1.6.1, remove its pre-existing broken `flux-bridge.ts` extension, and verify Pi RPC `get_state`.
- **devbox_sg** was already on Node 22.23.4 / Pi 1.6.1; re-verified with both test layers.
- Real adapter E2E passed on both hosts: streamed text, real bash tool, native steer while a tool ran, session close/load, clean shutdown. Real plugin SSH transport E2E (`tests/pi-plugin-e2e.mjs`) also passed on both hosts after preparing the pinned adapter.
- Plugin tests: **1070/1070**; 91 client modules and 11 remote modules built.

## 3.0.0-rc.39 — Pi backend via pi-agent-acp
## 3.0.0-rc.39 — Pi backend via pi-agent-acp

- Add the **Pi** agent as a third remote backend. It uses the independent `@wujiaming88/pi-agent-acp@0.1.0` adapter, pinned from GitHub tag `v0.1.0`, which translates Pi 1.6.1's native `--mode rpc` protocol to ACP v1.
- Pi supports session/new, load/resume/close, streaming text/thinking, tool calls, model and thinking-level config, Pi slash commands/skills, native `steer`, cancellation, and Pi extension confirmations/selections through ACP permission requests.
- Add Pi to the Host agent registry, Config schema, durable record validation, session activity, remote preparation, setup UI and labels. Remote preparation installs the adapter from the public GitHub tag and verifies the Pi CLI is available.
- Pi permission modes are not enforceable by Pi's ACP adapter; the setup UI explicitly warns that the Host permission selector does not restrict Pi built-in tools. Pi uses its own tool policy.
- Pi adapter repository: `https://github.com/wujiaming88/pi-agent-acp`. Unit line coverage: **98.44%** (>95% requirement). Real E2E on the devbox with Pi 1.6.1 passed: streamed text, a real bash tool call, native steering while a tool ran, session close/load, and clean process shutdown.
- Plugin tests: **1070/1070** pass; 91 client modules and 11 remote modules built.

## 3.0.0-rc.38 — keep the Host awake whenever the switch is on

- Change “运行时防止系统休眠” from turn-gated to unconditional: when the switch is on, the Host starts the sleep assertion immediately and keeps it across idle periods, closed pages, empty queues and sessions with no turns.
- Turning the switch off releases the assertion immediately (no stop grace); Host disposal still terminates the child, and `caffeinate -w` / the Linux Host-PID loop still prevents orphan blockers after a crash.
- Keep the switch on by default, as requested. The settings copy and documentation now state that the Host stays awake continuously and that this may increase power use.
- Update Host tests to assert the assertion is enabled at construction and flipped synchronously through the settings API.
- All 1067 automated tests pass with 91 client modules built.

## 3.0.0-rc.37 — inject Claude queue at the tool boundary without `later`
## 3.0.0-rc.37 — inject Claude queue at the tool boundary without `later`

- Fix the missing Claude queue pop: older Claude adapters advertise `steering.supported: true` but omit `priorities`. The automatic injection gate required `later`, so queued messages waited until turn end. It now injects at the last foreground tool completion, using `later` when advertised and falling back to `now` at the safe `runningTools === 0` boundary.
- Keep automatic injection Claude-only, preserve one-steer concurrency protection, and reject/queue normally on unsupported steering.
- Add a regression for a Claude adapter with steering but no priorities list: one steer at the tool boundary, queue removed, delivery steered in the active turn.
- Document that the fallback is unit-tested, not re-verified against a real legacy adapter. All 1068 automated tests pass.

## 3.0.0-rc.36 — join in-flight Claude steering instead of rejecting it
## 3.0.0-rc.36 — join in-flight Claude steering instead of rejecting it

- Fix the Claude Code race behind the generic “无法立即发送” error: when Claude’s automatic `later` priority injection is already steering a queued message, a manual “立即发送” now **joins the same in-flight steer** and returns its result, instead of failing with `queue_promotion_in_progress`.
- The manual action never sends a second steer, never removes the queue early, and still leaves the message queued if the joined injection returns `promptRequired` or an error.
- Clarify the remaining in-progress message: the system is already injecting the queued message; wait for the state refresh rather than clicking again.
- Add a regression that holds the automatic steer open, clicks send-now, and proves one steer call, one queue removal and no duplicate delivery. All 1067 automated tests pass; existing remote sessions keep their old worker until a new session starts.

## 3.0.0-rc.35 — explain failed immediate sends
## 3.0.0-rc.35 — explain failed immediate sends

- Stop collapsing every `立即发送` failure into one “could not send immediately” message. The UI now distinguishes: no injectable active turn / adapter requires a new prompt, message already started, unknown previous outcome, promotion already in flight, unsupported content, and adapter without steering.
- Disable `立即发送` while no turn is active and label it “当前没有可注入的运行中 turn”; the queued message remains queued and is sent normally after the current turn. This removes the common race where a Codex turn had already ended but the upload action was still clickable.
- Preserve the exact backend failure code through the client wrapper so the queue can show the real reason without ever cancelling or resending the message.
- Keep the message queued in every failure path; no duplicate submission, no interruption of active work. All 1066 automated tests pass with 91 client modules built.

## 3.0.0-rc.34 — VS Code-style file icons and type-aware previews
## 3.0.0-rc.34 — VS Code-style file icons and type-aware previews

- Replace the three-state file icon with a plugin-owned VS Code-style glyph registry: language, config, lockfile, document and image types get distinct brand colors and short marks (JS, TS, Py, Go, Java, JSON, YAML, shell, Docker, Make, etc.). No VS Code theme asset is copied, and unknown files stay neutral.
- Add a dependency-free syntax preview for common programming languages, configuration formats and markup: JavaScript/TypeScript, Python, Java, Kotlin, Go, Rust, C/C++, C#, Ruby, PHP, Swift, shell/PowerShell, SQL, JSON, YAML, TOML, INI/properties, XML/HTML, CSS, Dockerfile and Makefile. Markdown renders through the existing safe parser; JSON is formatted first.
- Code/config previews are read-only with line numbers and an explicit **Edit source** toggle; saving/discarding semantics and the dirty-file guard are unchanged. Rendering uses React text nodes only, never HTML injection or a remote highlighter runtime.
- Expand raster image previews to AVIF, BMP and ICO in addition to PNG/JPEG/GIF/WebP. SVG remains a safe XML source preview rather than executable markup.
- Cap highlighting at 300k characters / 60k tokens and fall back to plain text, keeping very large files responsive.
- Add file type, tokenizer, preview-wiring, icon and Host MIME regressions. All 1066 automated tests pass with 91 client modules built; the real component/CSS was additionally rendered in headless Chrome at 1200px and 1600px in light/dark themes, exercising source/preview toggles, long-name ellipsis, wrapped code, sticky line numbers, Markdown, images, error states and overflow geometry.

## 3.0.0-rc.33 — name the sleep switch explicitly

- Rename the Host sleep setting to exactly **“运行时防止系统休眠”** (English: “Prevent system sleep while running”), with the checkbox labeled “开启 / On”. Documentation uses the same name.
- No behavior change to the persisted `preventHostSleep` preference, activity gating, assertion lifecycle or platform commands. The switch remains **on by default**, including for existing configs that lack the field. All 1060 automated tests pass with 87 client modules built.

## 3.0.0-rc.32 — plugin switch for Host sleep inhibition

- Add a persisted `preventHostSleep` plugin preference, enabled by default. Plugin settings now expose a “Host runtime / Prevent Host sleep while running” switch with optimistic save and error rollback.
- Wire the switch to the live Host guard: turning it off releases the current assertion after the existing stop grace and prevents any new child; turning it on while a turn is already active starts inhibition immediately. Configuration is updated through the existing serialized config editor and survives reload.
- Keep the automatic behavior from rc.31 unchanged when enabled. Settings load/save are authorized through the same Host API; no assertion is created at Host construction, and no ACP/runtime work is triggered merely to read the preference.
- Add Host API/config persistence coverage and settings source/translation contracts. All 1060 automated tests pass with 87 client modules built.

## 3.0.0-rc.31 — prevent Host sleep while remote work is active

- Add a Host-owned sleep assertion while any remote session activity is `running` or `waiting`. macOS uses `caffeinate -i -m -s` (no display assertion, no forced screen wake); Linux uses `systemd-inhibit --what=idle:sleep --mode=block`. It is released three seconds after the last turn settles, so back-to-back turns do not flap the assertion.
- Bind the inhibitor to the Host PID: macOS uses `caffeinate -w`, and the Linux helper exits when the Host disappears. A crashed or force-quit Host therefore cannot leave an orphan sleep blocker. Host disposal terminates the child immediately.
- Locking the screen or letting the display sleep no longer stops an active Host on power. Lid-close sleep, forced sleep, power loss or system crash can still stop the local Host; the remote durable owner is not cancelled and can be reattached later.
- Add unit coverage for platform commands, one shared child across turns, stop grace/interruption, unsupported platforms, Host-PID binding, and running/waiting activity transitions. All 1059 automated tests pass with 87 client modules built.

## 3.0.0-rc.30 — smooth, incremental history paging

- Fix the real history-paging bottleneck: the Host previously scanned and `JSON.parse`d the entire journal from byte zero for every older page. A 134.5 MB journal measured ~443 ms per page; the new backward reader and in-memory line-offset cache measure ~1.5 ms for the first tail page and ~0.8–1.5 ms for subsequent pages. The cache is not persisted and falls back safely on restart/shrink.
- Preserve complete-line/Unicode handling and torn-tail tolerance while reading backwards across chunks; cached `beforeSeq` pages resume from the previous page’s byte offset, so newer history is never re-scanned.
- Remove the scroll flash: disable browser automatic anchoring on the owned transcript scrollport, capture the pre-insert `scrollTop`/`scrollHeight`, and fall back to exact inserted-height compensation when no stable item anchor survives. Keep existing per-item anchor restoration when available.
- Avoid fast-page flicker and unnecessary repaint: loading feedback now appears only after 180 ms, a completed fast page does not emit a second status update, the unused `prepending` render state is removed, labels/attachment context are memoized, and the already-projected transcript is wrapped in `React.memo` so scroll-status changes do not repaint every Markdown/tool row.
- Add regressions for backwards paging across multi-chunk journals, cached cursors with newer appends, torn tails, Unicode chunk boundaries, and the scroll/loading/memo contracts. All 1054 automated tests pass with 87 client modules built.

## 3.0.0-rc.29 — circular jump-to-latest button

- Move the requested circular outlined treatment to the actual “Jump to latest” control at the lower right: 32px round target, 0.5px theme border, base background, no popup shadow, hover fill and existing keyboard/aria behavior.
- Revert the accidental rc.28 change to the completed-turn process chevron; that summary row returns to its native inline chevron while remaining the single accessible expand/collapse control.
- Add style contracts for the jump button and the restored summary geometry. All 1051 automated tests pass with 87 client modules built.

## 3.0.0-rc.28 — circular turn disclosure button

- Restyle the completed-turn process chevron as a native circular outlined button: 28px round target, thin theme border, base background, hover fill, and preserved open-state rotation. The whole summary row remains the single accessible expand/collapse control, so no nested button or duplicate focus stop is introduced.
- Keep collapsed process wrappers, duration facts, focus protection and reduced-motion behavior unchanged. Add source/CSS contracts for the circular wrapper and updated geometry. All 1051 automated tests pass with 87 client modules built.

## 3.0.0-rc.27 — per-turn usage details

- Make the completed-turn usage footer open a native-style “Turn usage” popover. It reports the full total token count, provider/model, cache-hit percentage, uncached input, cache read, cache write and output tokens for that turn.
- Normalize usage from the authoritative stop response (`usage` or `_meta.quota.token_count`/`model_usage`) and compute cache hit from input/cache components. Values are snapshotted on the turn, so history and later turns never reuse the current session totals; missing fields stay `—` and are never estimated.
- Keep exactly copy, usage and completion time in the final-reply footer. The compact total is shown inline and the full grouped total plus breakdown appears in the click-open panel, matching the native reveal/focus behavior.
- Add regression coverage for stop-response token normalization, quota fallbacks, cache-hit math, full/compact formatting, missing fields, and the popover contract. All 1051 automated tests pass with 87 client modules built.

## 3.0.0-rc.26 — per-turn footer usage and completion time

- Add a compact footer to each completed turn’s final reply with exactly three facts: copy, usage tokens and the completion clock time. Usage comes from the usage snapshot observed during that turn (never another turn’s or the live session’s latest value), and the timestamp comes from the authoritative stop event; missing facts render `—` or are omitted instead of being synthesized.
- Preserve the same footer through history replay and final-response selection. Keep the existing native hover/focus reveal, copy feedback, responsive wrapping and theme tokens; no extra feedback/fork controls are added.
- Add regression coverage for per-turn usage snapshots, stop-time capture, local `HH:mm` formatting, history replay, missing/invalid facts, and the three-item footer contract. All 1050 automated tests pass with 87 client modules built.

## 3.0.0-rc.25 — Claude queue follows the native tool boundary

- Queue messages for Claude can now stay pending while a foreground tool runs and are injected at **later** priority when the last root tool call finishes, inside the same turn. This mirrors Claude Code's native queue: tool execution completes normally, the current answer is not preempted, and no second `session/prompt` starts. The queued card remains editable/removable until that boundary.
- Add a bounded, exact, idempotent patch for the pinned `claude-agent-acp@0.109.1`: expose `_meta.steering.priorities` and honor a Host-selected `later`/`now` priority. Any source-layout mismatch leaves the package untouched and falls back to turn-boundary FIFO; no other adapter code is changed. The patch and fallback are covered by syntax, serialization and source-contract tests.
- Explicit “Send now” still uses priority `now` and may interrupt/interleave according to Claude Code's own `Ctrl+Enter` semantics. Adapters without the patched priority capability keep the existing safe FIFO and disabled explanation.
- Add regressions for steering priority negotiation, serialized remote patch delivery, queued text identity/order, later-priority injection after the last tool, no duplicate prompt, and editable cards until the tool boundary. All 1047 automated tests pass with 86 client modules built; real-browser and live remote acceptance remain separate.

## 3.0.0-rc.24 — edit queued messages and send them immediately

- Add in-place editing for still-queued messages. Keep the original `requestId`, turn identity, FIFO position and admitted attachments; batch, prompt and queue-capacity validation still apply. The edited text updates both the browser projection and the Host-owned native admission, and long preview-only rows disable editing instead of risking truncated content.
- Add “Send now” for queued messages. When the adapter advertises native steering (Codex), atomically inject the queued content into the active turn and remove only that queue identity; the current turn is never cancelled and no second prompt starts. Adapters without steering (including Claude Code) keep their existing queue mechanism and send after the current turn: the action is disabled with an explicit explanation rather than interrupting or reporting false success.
- Add atomic durable broker operations `updateQueued`/`promoteQueued`, deterministic operation identities for safe retries after link loss or Host recreation, and optimistic native-admission text replacement with rollback on authoritative remote rejection. Drain is held during promotion so an edited identity cannot race into a separate turn.
- Extend the queue dock with localized edit/save/cancel and send-now actions, busy states, explicit failures, attachment preservation and keyboard edit controls. Add regression coverage for queue edit identity/order/attachments, capacity and active-turn rejection, Codex-style steering promotion, unsupported-steering preservation, Host authorization, durable recovery and unauthorized callers.
- All 1044 automated tests pass; browser visual/interaction acceptance remains separate from source tests and installation.

## 3.0.0-rc.23 — inline output images and instant session return

- Render assistant Markdown images inside the transcript instead of treating them as navigation links. Remote filesystem references use a new session-bound, read-only `output-image` route; the image must appear verbatim in the recorded source text. Revalidate Host binding and owner authorization around the bounded SSH read, permit only raster PNG/JPEG/GIF/WebP content, and keep failures visible without opening an Electron blank window.
- Add inline image thumbnails with loading/error/retry feedback and an in-app modal preview with zoom controls and localized labels. Preserve existing sent-attachment URL restrictions and do not browse authorization links or execute authentication.
- Suspend idle/off-LRU browser subscriptions while retaining a bounded set of transcript projections, cursors, bindings and composer state. Returning to a healthy Session now reattaches from its cursor without repeating `acpStart`/`acpResume` or history loading; real SSH/runtime failures still follow the explicit recovery path. Identity changes dispose stale projections and uncertain composer state, and active HTTP subscriptions remain bounded.
- Move an accepted queued user message after the preceding turn's completion, while leaving steered messages and request/turn identity scoping unchanged.
- Add regression coverage for long-idle return, LRU suspension, immediate reattach races, binding replacement, queue ordering, Markdown rendering, scoped image proof, authorization revocation, path/symlink/type/size limits and post-I/O binding changes. All 1038 automated tests pass with 86 client modules built. Browser visual and interaction acceptance remains separate from source tests and installation.

## 3.0.0-rc.22 — stable message subscriptions and accurate recovery state

- Fix HTTP backpressure being treated as disconnection: an accepted `write(false)` now waits for drain, preserves ordered delivery, and never resends that accepted frame. Bound pending delivery to 64 MiB with an independent 10-second drain deadline; keep slow-consumer cleanup, authorization and admitted-prompt lifetime separate from delivery.
- Prevent delayed history pages and action receipts from overwriting newer same-cursor control snapshots; preserve operation results without resending. Safely initialize an empty journal generation without skipping events; retain closed-session and generation boundaries.
- Distinguish browser message-stream reattachment/recovery from actual remote SSH connection recovery, with bounded payload-free subscription diagnostics. Do not hide real failures or re-enable actions while the subscription is disconnected.
- Add real localhost HTTP/socket regression tests using realistic snapshot sizes, 16/64 KiB high-water marks, replay bursts, paused consumers and prompt completion during drain. All 1005 tests pass with 83 client modules built. Live target checks remain read-only; no remote task is restarted or resent, and browser visual acceptance is still separate.

## 3.0.0-rc.21 — one process disclosure per turn

- Group intermediate assistant prose, reasoning and tool activity into one stable process per Session/turn instead of splitting at each assistant message. Retain original content and order within the process; keep user messages, warnings and errors standalone.
- Show only the final nonempty assistant reply before an authoritative completed turn boundary outside the process. Share this selection with final-response copying across the complete transcript, including nested views. Running, cancelled, interrupted and unknown turns do not promote their current tail into a final answer.
- Make the completed-turn summary directly control its single process body, eliminating a redundant second disclosure click while preserving individual tool details, reading state and explicit verbose/detailed policies.
- Preserve history reading anchors with stable turn keys: exact key equality alone cannot anchor a changed process; validate retained members, event versions, text ranges and generations before top/bottom compensation.
- All 956 automated tests pass, with 83 client modules built. Browser visual/interaction acceptance remains pending; no conversation history or remote execution state is rewritten.

## 3.0.0-rc.20 — trust the selected remote runtime environment

- Remove the extra runtime-root and ancestor ownership/write-bit whitelist. The user's explicitly selected SSH host and its runtime environment are trusted; administrator-owned mounts and shared dependency directories no longer trigger `remote_unsafe_runtime`. Existing-directory and real filesystem access requirements still apply.
- Keep user-private durable state, worker artifacts and socket directories/files, symlink and integrity checks, owner identity, fencing, and operation deduplication. Do not chmod/chown remote directories, add per-directory trust prompts, or change the Agent's selected execution permissions.
- Document the trust boundary explicitly: SSH authentication is not isolation from a server administrator or another user able to replace the runtime or its ancestors. Real model execution and end-to-end GUI recovery remain separate acceptance steps.
- All 941 tests pass, including serialized-helper regressions for shared runtimes and retained private-state protections. An authorized read-only probe of the production helper on a real SSH target passed the runtime-path check without creating an owner, changing permissions or invoking a model.

## 3.0.0-rc.19 — restore sessions with default effective permissions

- Fix `Invalid backend type or permission` when reopening a Session whose actual ACP permission is `default`. Accept that existing runtime state in backend metadata and preserve it through permission normalization instead of silently substituting `acceptEdits` or the previously requested `bypass`.
- Keep explicit new-Session choices and bypass confirmation unchanged. `default` still waits for human permission responses; it does not assert that the adapter is read-only. An adapter without an advertised `default` mode still rejects that mode rather than substituting another one. Existing resume intent/mode restoration is unchanged.
- Regenerate the durable worker so Host and newly started remote workers use the same normalization. No binding/history migration, deletion or permission rewrite is required.
- Add 13 regressions covering Claude/Codex, live/cold, legacy/durable metadata, exact mode selection, unsupported-mode refusal and non-automatic approval. All 915 tests pass. Browser reopening acceptance remains separate from automated verification.

## 3.0.0-rc.18 — durable execution, native message delivery and turn summaries

- Fix slash-command/file picker overlap by using content-sized rows rather than fixed-height small buttons; preserve full tooltips, two-line descriptions, keyboard navigation and visible focus. Prevent late history snapshots from rolling back a newer command roster after reconnect, with warm/cold reopen regressions.

- Add explicit remote-owned FIFO Queue and native Steer modes for Codex/Claude Code, using the installed DSH busy-Enter preference, complementary Ctrl/Cmd+Enter, and copied QueueDock presentation. Queued messages can be removed before execution; unsupported or no-longer-active steering never silently changes into Queue. See [message delivery contracts](<docs/MESSAGE_DELIVERY.md>).
- Preserve immutable request identity across unknown receipts; bound queue previews and request tombstones, recover authoritative queued state, and share receipt/state synchronization across concurrent duplicate calls. Validate steering attachments and persist trusted native admission fingerprints before dispatch.
- Keep late steering ACKs in their original turn, freeze future turns after unknown injection, and synchronously stop admission/drain after journal failure. Add SDK wire, Host admission, durable reconnect, queue cancellation and late-ACK native-history regressions.

- Show the assistant message-copy action only on each turn's final nonempty reply after authoritative completion. Intermediate/streaming replies and cancelled, interrupted or unknown turns have no message-copy footer. Preserve earlier completed turns' final copy actions, user/tool copying, and the original final reply text without concatenating intermediate messages.

- Restore native Bash/TerminalBlock presentation for long command scripts: avoid repeating a command-shaped ACP title as whitespace-collapsed prose, preserve independent descriptions and raw evidence, and apply the installed Bash view's pre-wrapped command layout. Multiline title-only data uses the existing literal TextBlock without guessing an execution kind. Cover heredocs, indentation, blank lines, long commands and streaming/history replay.

- Move task ownership into a detached remote ACP broker. SSH/Host/browser lifetimes no longer cancel admitted work; reconnect to the same execution and replay canonical events, latest state and pending permission/form requests without reinitializing the adapter or blindly resending prompts.
- Persist private owner identity and native message admissions before dispatch. Add fsync operation admission/results, HMAC argument identity, single-writer fencing, bounded backpressure/quotas and query-first recovery; lost active owners remain explicit unknown rather than starting replacement tasks.
- Separate SSH status from browser HTTP connectivity. Add an explicit confirmed “End remote session” action with read-only history; closed workers exit and a private terminal proof supports late result queries. Host shutdown interrupts local waits only, and unconfirmed owners prevent deleting their recovery configuration.
- Add real local process tests covering killed Host/helper processes, offline approvals/forms, lost receipts, terminal replay, worker exit and owner-loss refusal. Actual target-server SSH behavior and GUI appearance still require acceptance; automated local process tests do not establish target-server acceptance. See [durable execution boundaries](<docs/DURABLE_EXECUTION.md>).

- Add one native-style completion summary per root turn: status, factual duration, adjacent disclosure arrow and a divider, adapted from DSH 0.2.2-rc.5 TurnProcessNodeView. Use only authoritative lifecycle timestamps; missing/invalid times omit duration, and stopped/interrupted/failed turns never claim completion.
- The summary controls all process segments in that turn without moving or hiding assistant prose. Preserve each segment's own disclosure state and mounted content; turns without process content show a static summary without a false arrow.
- Preserve focused readers across both completion and next-input folding, including inner flat-to-bounded transitions. Keep explicit user collapse available and retain the existing detailed/verbose display policy.

## 3.0.0-rc.17 — contextual copy visibility and refreshed documentation

- Reveal assistant copy actions only on message hover or keyboard focus on hover-capable devices, including the final response. Keep controls visible on touch-only devices and preserve footer space to avoid layout shifts; copying scope and stream/interruption states are unchanged.

- Refresh both READMEs with current capabilities, link historical releases through the changelog, clarify bounded process scrolling and ordinary audio/video file uploads, and remove the original-repository footer. Preserve license and third-party notices.

## 3.0.0-rc.16 — single response copy action

- Remove the extra “Copy turn responses” button from assistant messages. Keep the single icon that copies the current response segment, without changing user-message copying or streaming/interruption state.

## 3.0.0-rc.15 — native conversation presentation with remote adapters

- Copy the complete conversation presentation layer from installed DSH 0.2.2-rc.5 source: user/assistant message seats and actions, ToolRow/DisclosureRow/TextShimmer, InputBar, AttachmentRail, FileCard and MessageImage. Feed these local views through ACP/draft/configuration adapters, rather than importing private Host stores or duplicating remote execution logic.
- Replace 60/40 tool-row columns with intrinsic action titles and adjoining summaries, use structured-kind native icons, avoid duplicate file paths, and keep full original titles, commands, diagnostics and result bodies in details. File actions use original structured paths through the existing authorization boundary; display-only line numbers are not appended to file targets.
- Seat attachments before the user bubble; adopt the native composer overlay/editor/control/dock structure and 64px attachment rail. Retain IME, file intake, retry/ACK state, send/stop, remote permission/configuration and attachment lifecycles. Adapt multiple selectors and proportional image sizing to narrow panels without overriding inherited Host width axes.
- Hide the generic “Waiting for Agent progress” row while a confirmed running footer already supplies turn status. Keep the real timer, connection/intervention notices and feedback for unconfirmed turns; do not invent progress or hide user-action requests.
- Give the execution-process header its own copied native checklist/step-list icon instead of reusing the hash-shaped code icon. Preserve hover/focus disclosure affordances, running indicators and fold behavior; tool-row icons now follow their own structured action kinds.

## 3.0.0-rc.14 — native UI adaptations and remote file attachments

- Remove the repeated active command/subagent title below the execution process when the running footer is available. Keep the process summary and details, root-turn status/timing, and actual concurrent-operation count in the footer. Connection, permission, question and unconfirmed-turn feedback remain visible; elapsed ticks stay outside live announcements.
- Add ordinary-file attachments through selection, drag/drop and file paste: keep existing text/image semantics; defer other binary uploads until Send and provide a verified remote-path text block rather than binary/base64 prompt data. Allow 64 MiB per ordinary file, 256 MiB combined, within the existing 16-item message limit. Uploading does not imply the Agent has a parser; never automatically extract or execute files.
- Store files in session-isolated workspace directories with safe names and unique upload IDs. Recheck session access, reject symlinks/out-of-root references, publish without overwrite, verify SHA-256 and size, and make retries idempotent. Safely recover owned pending files left by interrupted publication; unknown entries, symlinks and external hardlinks remain errors.
- Retain draft File objects and confirmed receipts only in memory. Show upload status, keep failed drafts for retry, stop stale results from crossing session/attempt boundaries, and clear interrupted spinners. Reject attachment steering before pinning a pending operation, so an unchanged draft can be sent after the active turn. Removing a card never deletes uploaded remote files.
- Replace independently drawn controls and scattered glyphs with local adaptations from the installed DSH 0.2.2-rc.5 frontend: Button, Input, Checkbox, Tag, StateDot, Menu and Modal, plus 47 real SVG shapes and 53 explicit role mappings. Keep runtime imports restricted to Host React and retain upstream MIT attribution.
- Copy native code/read/diff/terminal view structure and Markdown typography while preserving the existing safe parser, complete-content copy, line numbers, explicit unknown exit state and Host font preferences. Keep browser dialog/popover ownership rather than importing private Portal or focus-manager state.
- Align composer, disclosure, user bubble, settings, files, attachment previews and usage views to verified upstream styles. Adapt configuration selects with the copied Input shell and real HTML select semantics. Preserve remote data sources, permission decisions, unread receipts, turn timing and scroll intent.
- Record exact release hashes, original symbols, local adaptations and unsupported renderer features in [native UI notes](./docs/NATIVE_UI.md). Source and automated verification do not establish real-browser visual, focus or interaction acceptance. Refresh the GUI after installing the updated bundle.
- Verification: 724 automated tests pass, including installed-runtime contracts, real local Python file-publication tests, and Blob/File/Response-based submission tests; 65 client modules build successfully. Independent source/UX review findings for native UI, interrupted upload feedback, steer retry, crash recovery and pending-intake retention are addressed. Live SSH upload and real-browser acceptance remain pending.

## 3.0.0-rc.13 — two-line running feedback and quiet sidebar states

- Replace the single-dot running tail with a muted current-activity row and a blue turn-in-progress footer, separated by a quiet rule. Use plugin-owned line icons and softly animated trailing dots; preserve real concurrent-operation counts and full activity titles. Normal completion, cancellation and fatal termination remove the tail.
- Show elapsed time only from the current root turn's observed Host turn_start timestamp, never Session age, queued input time or component mount time. Reconnect/replay preserve that start. Missing, invalid or future timestamps omit the stopwatch; a history window without the original start remains an explicitly unknown-progress state rather than inventing a start time. Elapsed time includes waits and connection interruptions, not pure model reasoning time.
- Permissions and questions use static warning feedback. Connection uncertainty and queued/unknown execution stay neutral without an execution animation or timer. Hidden tabs stop ticking and catch up on return; timers and visibility listeners are disposed with the tail. Keep per-second time outside live announcements, use theme tokens and wrapping text, and honor reduced-motion preferences.
- Show sidebar indicators only for running, waiting for user input, unread completion and confirmed errors. Idle, read completion and stopped states render nothing instead of an empty-circle placeholder; disconnected or unknown metadata also stays quiet rather than claiming a remote failure. Reading a completion removes its glyph entirely, without changing execution state; a later unread turn can light it again.
- Verification: 617 automated tests pass (19 new regressions); client build contains 57 modules. Source/controller and independent UX review do not establish real-browser animation, light/dark contrast, narrow-screen layout or screen-reader acceptance.

## 3.0.0-rc.12 — completion unread acknowledgement and quieter process headers

- Treat the green sidebar marker as a completed turn not yet viewed, rather than a permanent execution outcome. Opening its foreground conversation clears it; a completion while that conversation is visible and focused does not leave a green marker. A later background completion can light it again, even if an intermediate running update was missed.
- Supply a stable, opaque completion identity only for real submitted root turns. Keep execution state separate from local read acknowledgement; errors, waits and running state are not dismissed by opening a conversation.
- Use mounted conversation leases, public panel/current-session/router facts, and browser visibility/focus. Sample those facts again when a completion arrives so delayed cleanup cannot acknowledge another conversation or an inactive main panel. No native unread state is modified, and no per-row Agent or stream is created. Modal occlusion has no public observable in this installation and is not inferred through private DOM inspection.
- Preserve acknowledgements across overview reconnects, transient resets and unsupported-API failures; unsupported endpoints still stop automatic retries without pretending access was revoked. Viewing during an outage can acknowledge only the last completion already observed, never future unseen turns. Same-tab reloads retain up to 4096 recent id-only receipts in sessionStorage; blocked or corrupt storage falls back to in-memory state. Session removal and authorization revocation clear affected receipts.
- Remove category-count summaries such as “Reasoning × 2 · Commands × 2” from process headers. Keep the Activity title, disclosure controls, complete process contents, actual live activity and failure notices; empty summaries leave no separator behind.
- Verification: 598 automated tests pass (26 new regressions); client build contains 56 modules. Source/controller checks do not establish real-browser focus, panel switching or visual acceptance.

## 3.0.0-rc.11 — process density, image previews and sidebar status

- Verification: 572 automated tests pass (113 new regressions), including offline checks against the installed DSH attachment/query APIs; the client build contains 55 modules. These are not real-browser visual or interaction acceptance results.

- Default the remote view to standard when no explicit presentation mode is supplied. Standard/compact start with grouped activity closed; detailed keeps live activity flat and groups history according to completion/next-input timing; verbose stays flat. Existing selected preferences are respected, and every record remains available.
- Restore the native-style `min(400px, 50vh)` scrollport only for explicitly expanded grouped processes. Keep the same disclosure/body identity across mode changes. A reader who interacted with flat content keeps its full height on completion until deliberately closing/reopening; raw diagnostics inside a bounded group do not add another vertical scrollport.
- Prioritize supplied action titles and short target metadata. Long commands and results live in expandable details, with literal command fallback when no title is supplied. Normal tool/agent/terminal success is quiet; running, pending and failure states remain explicit. Standard/compact suppress settled thought excerpts without removing their content.
- Summarize inactive groups using actual supplied activity categories and retain historical failure counts. Do not label the last completed tool as currently running, infer command intent from shell text, or trim the history to the latest N records.
- Replace composer image-name chips with a compact, single-row thumbnail strip: preserve image proportions, separate preview from removal, retain ordinary file chips, support the existing modal, and release local Blob URLs on removal/unmount. Validate local raster payloads and keep preview state out of submission/retry data.
- Render sent images from DSH's existing durable attachment references through public SessionQuery/Attachments services. This also restores old rc.10 images where native references exist; missing records remain explicitly unavailable. Preserve new image filenames without changing ACP wire image semantics, and remove empty text bubbles/copy buttons from image-only messages.
- Use a session-scoped metadata RPC and authenticated image endpoint, not arbitrary event URLs, digests or Host paths. Check native message membership, fork boundaries and permissions, including conflicting Session aliases and revocation during reads. Pending previews belong only to the target active/queued turn and have a manual retry; successful previews survive turn completion without remounting.
- Add remote sidebar status through the public leading slot and plugin-owned, theme-aware status glyphs, without importing Harness Client UI packages. A single authorized metadata overview reports actual running, approval/question waits, completion, stopping, errors and disconnection; it never opens a per-row ACP connection. Disconnects become unknown, revocation removes data, and cold history does not invent a successful outcome. Preserve native status priority: blank/archived rows, search results and rows already displaying a native status do not expose this leading slot.
- Real-browser image loading/refresh, sidebar alignment/animation, focus, selection, nested-scroll behavior, narrow-screen layout and themes still require acceptance. Automated and independent source-level reviews are not visual acceptance.

## 3.0.0-rc.10 — coherent stream reading and process presentation

- Release verification: 459 automated tests pass (49 new regressions); independent source-level UI/UX review completed, including fixes found during integration. Real-browser focus, scroll anchoring, narrow-screen typography and dark/light visual acceptance remain unverified.
- Preserve all assistant prose in order: a positional last segment is not an authoritative final-answer marker. Default copy copies that segment; copying the entire turn is a separately labelled action. Existing final-only preferences no longer hide unclassified prose.
- Keep one stable process disclosure through streaming and completion. Summaries show supplied actions and historical failure counts (including descendants), not just record totals. User reading pins the group open; opened child bodies remain mounted when hidden to retain local state.
- Treat expansion and explicit reading as a pause in tail following. Restore the trigger offset with viewport/content/lifetime/interaction guards; preserve existing history pagination guards. Remove the process-group inner scrollport and use explicit 20-line previews for long tool outputs; raw diagnostics remain a last-level bounded exception.
- Use persistent chevrons, visible static activity status, consistent content axes and coarse-pointer targets. Remove competing full-title/thought shimmer. Reasoning summaries do not jump back to the first paragraph on completion.
- Update plan snapshots in place by actual scope/identity; ending or removing a plan stops its activity display without inventing successful steps. Fix subagent scope and reuse top-level filtering, roles and copy rules in nested conversations.
- Retain concise permission/question receipts from explicit resolution events, with allowlisted decisions and no answer/schema/option-label payloads. Distinguish connection state, structured user waits, active root-turn tools and unknown progress; never infer external authorization from prose or URL clicks.
- Render all supplied diff, terminal and distinct text result sections, retaining first-terminal tool-level exit fallback without applying it to unrelated terminals. Keep IDs and source metadata in diagnostic disclosures.
- Scope boundaries: no Host lifecycle, SSH configuration, ACP authorization or conversation records are rewritten; no new preferences are introduced. The legacy presentation-mode fields remain accepted, but container identity is now consistent across modes. Already-open hidden content can still incur rendering cost and requires real-browser performance acceptance.

## 3.0.0-rc.9 — automatic HTTP links in message text

- Release verification: build and 410 automated tests pass; source-level link interaction review completed. Includes the rc.8 browser timer receiver hotfix.

- Recognize bare HTTP(S) URLs and angle autolinks in message Markdown, preserving literal query strings and reusing native anchors with `noopener noreferrer`. No automatic navigation, URL fetching or authentication is performed.
- Keep code spans/fences literal, avoid nested anchors in existing Markdown labels, and keep common prose punctuation outside links while preserving balanced URL brackets. Long candidates are never linked using a truncated prefix; oversized or invalid candidates remain text.
- Add 15 pure parsing/render-contract regressions, including long inline code, authorization-shaped synthetic URLs, Unicode, IPv6, streamed text and bounded malformed input. Live browser click acceptance remains unverified.

## 3.0.0-rc.8 — browser timer receiver hotfix

- Build and 395 automated tests pass. The default-timer regression is independently source-reviewed; actual GUI acceptance after refresh remains required.

- Bind native browser timer defaults to `globalThis` in both the session pool and session client. rc.7 invoked captured Window timers as instance methods, causing `Illegal invocation` during the first pool acquisition and again at connection startup, before any remote request.
- Keep explicitly injected timer functions unchanged. Add three controller regressions enforcing the Window receiver contract across acquisition, remount, eviction, startup, heartbeat expiry, reconnect and disposal. The two default-timer tests reproduce the failure before the fix; ordinary Node/injected arrow timers had concealed it. These tests do not replace live-browser acceptance.

## 3.0.0-rc.7 — scroll-loaded history, connection continuity and clearer process rows

- Release verification: 392 automated tests pass; source-level UI/UX review completed. Live GUI visual acceptance and real-network interruption testing remain unverified.

- Replace the routine “Load earlier messages” button with automatic near-top paging from mouse wheel, scrollbar, keyboard and touch reading gestures. Keep localized loading/start feedback and a retry button only after an error; the transcript is keyboard-focusable.
- Coalesce in-flight history reads, stop on exhausted/nonadvancing cursors and bound short/invisible-page continuation to three pages per renewed gesture. Initial tail-following and resize/live updates without prior reader intent do not initiate a history download; nested scroll containment remains local.
- Capture the current reading anchors immediately before a page is published and restore in the committed layout, rather than using stale pre-network positions or total scroll-height growth. Preserve factual text/member identities across split pages and reject ambiguous/changed live boundaries. Journal-reset revisions reject late pages even when a reset reuses the same generation.

- Remove the explanatory current-context-versus-cumulative-token note from the usage popover in both languages; keep the current-context token and capacity readings unchanged.

- Retain recent session clients at plugin lifetime instead of aborting the event subscription on every view switch. Keep two warm clients with LRU eviction and a 10-minute inactive timeout; mounted readers remain protected. Eviction closes browser requests, never cancels the remote Agent.
- Keep connection state independent of journal replay/reset so idle sessions and loading earlier history cannot falsely remain “Reconnecting”. Initial attachment is labelled “Connecting”. Healthy remounts reuse the existing cursor and projection without another start/resume/history cycle.
- Add unsequenced 15-second HTTP heartbeats, a 45-second client watchdog and cursor-based reconnect with 1–10-second backoff. Heartbeats verify Host subscription liveness, not remote Agent health; missing runtimes and authorization failures require explicit retry rather than endless reconnection or implicit new work.
- Retain draft/attachment and pending-request metadata independently of view and connection eviction, reconciling ACKs even while detached. Uncertain sends keep their original request ID and prompt/steer kind; EOF without acknowledgment remains explicit. Only draft text is persisted; other composer data lives until this client-plugin lifetime ends.
- Validate immutable workspace, profile, binding and canonical-path identity before reusing cached data, including after eviction. Authorization denial clears cached private data, halts automatic retry and prevents stale responses from repopulating it. HTTP detach/backpressure does not discard an already-admitted authorized prompt.
- Add 30 client lifecycle/identity/ACK regressions and 35 deterministic Host heartbeat/admission/cleanup tests. Browser visual acceptance and real-network interruption testing remain unverified.

- Suppress repeated command/path previews when ACP uses the same text as the tool title. Prefer an actual supplied command description when available; preserve full commands, output and failure details without guessing shell intent.
- Match native 13px/24px tool typography and leading icon-to-chevron disclosure affordances for tool and reasoning rows; remove trailing arrows and let single-title rows use the available width.
- Bound expanded process lists to the native `min(400px, 50vh)` height with 4px row spacing and keyboard scrolling. Live lists open at the tail and follow while the reader stays there; history opens at the start. Existing view preferences and manual folding remain unchanged.
- Add nine process-presentation regressions. Source-level UI/UX review completed; live GUI visual acceptance remains unverified.

## 3.0.0-rc.6 — native-style composer, files and session actions

- Align the remote composer with native DSH surfaces, 28px panel radius, typography, attachment/permission controls on the left and model/reasoning/send controls on the right. The draft grows within a bounded scroll area; narrow layouts wrap rather than hiding controls.
- Center the activity, usage and context-ring dock in native order. The usage pill explicitly reports current-context tokens, never fabricated cumulative billing, cache-hit rates, steps or decode speed. Cost rows, billing disclaimers and cost-only fallback readings are omitted from the UI; protocol cost data remains unchanged. Session age remains in the statistics details.
- Add nine composer/usage regressions, preserve keyboard picker highlights, and support Escape from all dock triggers. Source-level UX review completed; live GUI visual acceptance remains unverified.
- Declare the Host `sessionTitle`, `sessionQuery` and `agents` dependencies required by session actions. This fixes deterministic menu-read failures for live/cold Sessions, title synchronization failures and native child creation failures during remote forks.
- Added four installed-runtime regressions using a real scoped Cordis plugin context and the exported production injection list, rather than a plain dependency object, covering menu reads, persisted cold titles, canonical rename/pin and native fork creation.
- File lists, text editors and image previews fill the remaining pane height, with stationary controls and independent content scrolling instead of fixed-height cards.
- A native-density toolbar, workspace return action, filename-preserving path, full-width rows, file sizes and narrow-pane rules improve remote browsing.
- Loading, empty, failed and truncated listings are explicit; refresh retains existing content and failed image previews can be retried. Editors are read-only during pending reads/writes, with existing unsaved-change protections retained.
- Added 13 sidebar presentation/controller regression tests. Source-level UX review completed; live GUI visual acceptance remains unverified.
- Remove the navigation toggle to the left of the remote conversation title while retaining New session, session actions and remote files controls; add a header regression test.

## 3.0.0-rc.5 — per-session Agent selection and scroll visibility

- Remote workspace creation now asks only for the SSH connection, directory and optional owned worktree. Agent and permissions are selected explicitly in each new conversation; existing Session bindings remain unchanged.
- Unselected remote Sessions do not inherit workspace defaults, persist a binding or start an Agent. Host selection is owner-only, validates blank/unarchived state, requires explicit Bypass confirmation and rejects conflicting concurrent selections.
- The remote conversation header offers New session without native blank reuse, so another Agent can be selected even before the current Session sends its first message. Later navigation suppresses stale opening results.
- Jump-to-latest visibility now follows actual distance from the bottom (more than 32px), independently of automatic following. Clicking/selecting text at the bottom no longer reveals the button; paused stream growth, viewport resizing and content collapse update its visibility.
- Added regression coverage for selection, authorization, immutability, navigation races and scroll geometry. Real GUI acceptance remains unverified.

## 3.0.0-rc.4 — native-style output stream

- The remote transcript renders user/assistant messages, thoughts, tool calls, subagent calls, plans, terminal output, session messages, notices and context compaction as lightweight native-style disclosure rows with one owned scrollport and turn-level fold behavior.
- The composer mirrors native DSH: an icon-only Stop that replaces Send while running, a lightweight streaming thinking disclosure, and no Enter/Shift+Enter hint line.
- Context and usage moved below the composer as a native ContextMeter ring (click-open) plus a session-statistics pill (turn count and elapsed time); no hover icon and no session path/id details.
- Session start/loading failures render a structured status card (icon, mapped title, error code, message and hierarchical actions), and the prepare-runtime dialog lists packages, install directory and Node requirement instead of raw JSON.
- `notice` events keep their title/description/severity, `compaction`/`compaction_chunk` aggregate into one compaction marker, and the session snapshot restores the slash-command roster after resume.
- The remote SSH settings page follows native settings density and interaction.

## 3.0.0-rc.3 — remote session actions

- Native-style session menus expose rename, pin/unpin and real ACP forks.
- Titles synchronize with session/set_title, including metadata-only cold/archived updates; uncertain outcomes remain visible.
- Pin ordering remains native and forks do not inherit a pin.
- Real remote forks precede native publication, preserve independent context/configuration and carry explicit inherited-history proofs.
- Durable operation ledgers recover local publication failures without repeating the remote fork. Ordinary native forks of remote logs are rejected instead of producing unusable shells.
- The plugin remains disabled; no real SSH/model or GUI activation was performed for this change.

## 3.0.0-rc.2 — remote-only implementation

This candidate replaces the previous implementation rather than carrying compatibility branches forward. The plugin remains disabled pending explicit permission and GUI acceptance.

### Architecture

- Split Host configuration, SSH, workspaces, bindings, files, native content and lifecycle recording into focused modules.
- Split ACP transport, events, configuration, requests and versioned storage from runtime orchestration.
- Replace the client monolith with ESM modules and a single generated browser factory.
- Remove TUI/Shell panels, local adapter wrappers, synchronization/write-back, native service monkeypatches, old sidebar routes, terminal overrides, migration code and superseded tests.
- Remove local copies of remote adapters and the unused YAML dependency.

### Correctness

- Local Sessions do not consult unrelated ACP records and never lose native Chat because a plugin lookup failed.
- Backend snapshots remain stable across workspace-default changes; remote workspaces offer only Claude/Codex.
- Real external turns are recorded through public Session APIs and a deduplicating projection, so native New Session no longer reuses an already-used remote container.
- Persistent journals, generation/seq replay, explicit startup errors, full-payload request identity and acknowledgement-based draft handling.
- Actual permission-mode application, serial queues, form elicitation and ownership-preserving native/subagent event rendering.
- Session-bound file snapshots, SHA256 conflict checks, atomic writes, dirty-editor protection and owned-worktree removal without force.

### Protocol and verification

- One versioned `/remote-ssh/v3/` HTTP namespace with authenticated owner access and no old aliases.
- Current DSH `0.2.2-rc.5` only; no compatibility facades for older contracts.
- Functional Node tests plus actual installed DSH SessionStore, projections, listing, filesystem and access-policy tests replace source-string assertions about removed code.
- Earlier SSH smoke tests proved the remote transport for both CLIs. The newly reorganized Host and GUI have not been re-enabled in the user's profile.
- Host-level blocking of an owner bypassing the plugin UI and invoking native `session/prompt` is a documented platform limitation, not hidden behind a private or late guard.
