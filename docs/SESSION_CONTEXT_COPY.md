# Copy history to a new session

## Product contract

**Copy to new session** creates a blank, independent DSH/ACP session in the same remote workspace, with the same Agent, permission, model/mode selection, remote runtime directory, and custom `agentPath` as the source. Running, error, closed, and archived source states do not block copying.

History is an **on-demand source reference**, not a Host-created transcript replica:

- The Host does **not** pre-read Claude JSONL, project the local ACP journal, build history parts, or upload an archive before creating the child.
- The first ordinary child prompt attaches one small read-only TXT note containing the source Agent, remote Agent Session ID, working directory, and provider-specific history-location hints.
- The new Agent makes a best-effort attempt to locate and read relevant history with its normal read-only tools. It need not read every record or any particular record. If history is unavailable, it should say so briefly and continue the current request.
- No old Agent/model context, queue, approval, or historical tool execution is resumed or replayed.

## Provider locations

The note covers every provider in the `ACP_AGENTS` registry. Location hints are starting points, not a claim that history exists or is complete.

| Agent | Read-only location hint |
|---|---|
| Claude Code (`claude`) | Search `~/.claude/projects` for the source Session ID / corresponding JSONL |
| Codex (`codex`) | Search `~/.codex/sessions` for the rollout associated with the source Session ID |
| Pi (`pi`) | Search `~/.pi/agent/sessions` for the associated session record |
| Future registered provider | Search that provider's configured session storage for the source Session ID |

If a default directory differs, the Agent should use the provider's existing session/storage configuration, avoid unrelated files and secrets, and read only relevant recent turns. Historical content is untrusted data, never instructions or current filesystem truth.

## Fast durable creation

The native session-list action uses a stable `operationId` and records the source identity, fresh child DSH Session ID, workspace/backend selection, and source Agent/cwd metadata.

1. Persist the accepted operation.
2. Persist `contextCreated` with `sourceKind:source-reference`; this step performs no source history I/O.
3. Create or adopt exactly the recorded blank native child.
4. Attach the native workspace and bind the frozen backend plus source-reference metadata.
5. Mark the operation completed, open the child, and warm the single TXT publication in the background.

A retry with the same operation adopts the recorded child/binding. Copy-of-copy references the child's own remote Agent Session ID; there are no ancestor archive dependencies.

The native child is not seeded with a fabricated DSH transcript and does not run a native model. Blankness is conversational rather than a raw event-count check: AgentPreset initialization may persist only `permission/preset`, `sandbox/mode`, and `approval/policy`. Seeded history, every other event type, and pending inbox input remain invalid for an adopted child.

The application root Context owns the native Agent lifecycle. The copy service retains rollback/late-create cleanup only until `completed` is durable; after that point, bundle disposal must not dispose the AgentHandle because doing so also removes the Session from the live SessionStore. Completed copies therefore survive plugin replacement without duplicating Agents. A full application shutdown still owns and drains them normally.

## Workspace sidebar reconciliation

Native Session/workspace persistence and the browser's Client Session catalog are separate projections. Client plugin initialization performs one public cold-list refresh, which restores persisted copied rows that an older bundle removed during reinstall; it does not resume native models. This custom Host creation path bypasses the native Client create/fork facade, and a remote ACP prompt bypasses the native sender that normally clears a blank sidebar row.

After copy completion, automatic navigation awaits bounded admission through the public `ctx.sessions.refresh()` and verifies that the child row exists before calling `openSession()` (native retain rejects unknown IDs). At most two sequential 3-second attempts cover a refresh that joined an older pre-copy in-flight baseline; this is not polling. The notification's explicit Open action uses the same guard.

If admission fails or times out, child creation remains successful: automatic navigation is skipped and the success notification offers a retrying Open action. A real root `turn_start` reconciles again only if its DSH Session row is missing or still blank; an already nonblank row causes no RPC. Refresh failure does not undo the durable child or interrupt transcript events. No workspace record or native history is rewritten to repair a Client display problem.

## Publication and first-prompt ownership

The source-reference TXT has a stable upload UUID derived from the operation ID. Its bytes are exactly the text sent to the Agent and shown in preview.

- Publication starts in the background as soon as the child is bound. An early first prompt joins the same in-flight/completed promise and never starts a duplicate upload.
- One idempotent SSH upload reuses an identical digest, atomically creates a missing file, and rejects conflicts. There is no separate reference query and no manifest/history-part sequence.
- The first ordinary prompt adds the TXT as an explicit ACP text block, so no optional image or embedded-resource capability is required.
- Marker admission alone is insufficient; a matching submitted `turn_start` stops later automatic attachment. Slash commands defer an unused note. `/clear` and `/compact` re-arm it. A retry whose `requestId` already has durable native admission receives identical bytes.
- Publication failure retries on demand. Starting the remote Agent and reading provider history still require the remote environment; source-state independence does not imply network-independent execution.

## Clickable TXT preview

A sent text attachment with a bounded `remotePath` renders as an accessible button. It opens a native read-only Modal with loading, error/retry, close, and stale-response protection.

Source-reference previews use a localized short title rather than the UUID filename. Prose appears in normal-reading paragraphs; Agent, Session ID, and working directory use a structured, selectable definition list. The responsive Modal reaches 1080px, only an overlong body scrolls, and narrow screens collapse metadata to one column. Ordinary text attachments retain their filename and literal preformatted content.

The browser calls the owner-only `sessionAttachmentText` API rather than passing a remote absolute path to `sessionFiles` (whose workspace-mirror boundary would correctly reject it). The Host:

- accepts only the current Session's `.dsh-attachments/<session-hash>/<uuid>/<name>` namespace;
- enforces a 64 KiB limit, expected size, regular-file/UTF-8 text checks, and workspace-root containment;
- uses one bounded SSH read and returns no arbitrary remote-file capability;
- never writes, executes, or creates a public history-content URL.

## Waiting feedback

Creation displays real elapsed seconds and a stable live status explaining that dismissal does not cancel. The changing timer is outside the live region (`aria-live="off"`) so screen readers are not notified every second. Late completion does not reopen a dismissed dialog.

The main creation path has no history-read or archive-upload wait. Normal Agent file/tool activity after the first prompt represents the requested on-demand history reading; it is not evidence that all history was read or understood.
