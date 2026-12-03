# Copy history to a new session

## Product contract

**Copy to new session** creates a blank, independent DSH/ACP session in the same remote workspace, with the same Agent, permission, model/mode selection, remote runtime directory, and custom `agentPath` as the source. It makes a frozen, searchable historical archive available to the new Agent.

It is deliberately **not** an ACP fork or resume:

- No source owner is started, resumed, paused, closed, or prompted.
- Source `running`, `error`, `closed`, `detached`, and archived states are not admission gates.
- No queued input, approval, request deduplication record, turn, or remote execution binding is inherited.
- The new Agent receives no automatic prompt. The user decides its first message.
- Historical tool calls and instructions are data, not authorization to execute them again.

The archive is available for on-demand file reads. A successful turn does **not** prove that the model read or understood the archive. This feature does not claim to reproduce the provider's exact in-memory model context or guarantee comprehension.

## Supported Agent matrix

The action covers every provider in the `ACP_AGENTS` registry rather than maintaining a separate copy-feature provider list. Only Claude has an additional provider-native reader; Codex and Pi use the canonical ACP history directly. Adding a future provider also requires configuration/backend compatibility work, not merely a registry entry.

| Agent | Primary copy source | Provider-specific behavior | Child inheritance |
| --- | --- | --- | --- |
| Claude Code (`claude`) | Original remote Claude Session JSONL, then strict ACP fallback | Filtered provider records, complete-byte cut, gzip transport | Claude backend, permission, model/mode, runtime directory, `agentPath` |
| Codex (`codex`) | Strict canonical ACP journal | No Claude JSONL lookup and no Codex resume/fork | Codex backend, permission, model/mode, runtime directory, `agentPath` |
| Pi (`pi`) | Strict canonical ACP journal | No Claude JSONL lookup and no Pi resume/fork | Pi backend, default permission, model/mode, runtime directory, `agentPath` |

For every provider, the historical bootstrap is an explicit ACP **text** content block. It does not depend on optional image or embedded-resource prompt capabilities. The same production `AcpSession.preparePrompt()` serializer and `runtimeOptions()` launch path are used as for an ordinary session of that provider. Tests iterate `Object.keys(ACP_AGENTS)` so adding a provider without a copy-path test fails the matrix instead of silently leaving it unsupported.

## History sources and frozen cuts

### Claude Code: provider session first

For Claude Code, the Host first tries a read-only SSH reader for the original `<sessionId>.jsonl` under `CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`.

- An exact project-path candidate is tried before a bounded recursive search.
- Multiple candidates require unique cwd evidence.
- The reader captures the initial inode and byte size, reads only complete JSONL lines inside that prefix, and records the final complete-byte offset. Appends may continue; replacement fails.
- Only conversation messages, thinking, tool use/results, textual attachments, compaction boundaries, and API errors are retained.
- Queue operations, API request/cache blobs, modes, costs, titles, and other runtime records are excluded.
- Images and other binary payloads become explicit omission descriptors; base64 is never copied into the archive.
- The filtered NDJSON is gzip-compressed on the remote host. The Host enforces transport, decompression, schema, identity, record-count, and UTF-8 limits.

### ACP journal: portable fallback

If direct Claude reading is unavailable, or for Codex/Pi, the Host reads the local canonical ACP journal. It does not use the derived native DSH transcript as the history source.

Cold metadata `eventSeq` is not trusted as the journal head. The fallback performs a strict scan to discover the real cold head, then projects a second pass at that cut. A live source supplies a synchronously captured generation/sequence cut.

Inside the selected prefix, the strict reader rejects malformed JSON, invalid UTF-8, invalid envelopes, gaps, duplicates, decreasing sequences, and generation changes. Only an unterminated physical tail may be treated as torn. Failure to reach the captured cut fails the copy. Later source bytes cannot change an already selected cut.

Streaming text/thought chunks are coalesced by full origin identity; `append:false` replaces instead of concatenating. Tool updates, plans/removals, compactions, queued/cancelled states, errors, and open turns retain their actual state. The fallback is a copy of the **retained normalized ACP history**, including any pre-existing normalization limits, not a byte-complete provider transcript.

## Immutable package

Each operation writes a local package before creating a child:

- `manifest.json`: format, source/cut, statistics, file names, stable upload UUIDs, byte sizes, and SHA-256 digests.
- `index.jsonl`: compact message locators and previews.
- `overview.txt`: the latest bounded message previews used in the bootstrap.
- `history-00001.jsonl`, etc.: complete projected records split at 8 MiB boundaries.

Large text blocks use explicit `blockIndex`/`continuation` records. A non-text record may not exceed one part. The fallback has explicit two-million-event, 500,000-record, and 256 MiB package limits; direct filtered Claude NDJSON has a 32 MiB limit. Exceeding a limit fails explicitly instead of silently truncating history.

Copying a session that already has a copied ancestor includes the ancestor's archived records, not merely its manifest path. Missing/corrupt ancestry fails instead of silently dropping older history.

## Durable creation and recovery

The native session-list menu calls `sessionCopyToNew` with a stable `operationId`. The operation store freezes the source identity, child DSH Session ID, workspace/backend identity, source cut, and package location before native creation.

1. Persist the accepted operation.
2. Build and verify the local package.
3. Create or adopt exactly the recorded blank native child.
4. Attach the native workspace and bind the frozen backend plus context lineage.
5. Mark the operation completed and open the child.

A retry with the same operation adopts the recorded snapshot/child/binding. A different operation is an explicit new copy. The native child is not seeded with a fabricated DSH transcript and does not run a native model.

## Publication and first-prompt ownership

On the first ordinary (non-slash) prompt that needs the archive:

1. Recheck child access.
2. Query each remote attachment by UUID/name/size/SHA-256; upload only `file_not_found` artifacts.
3. Publish history and index first, manifest last.
4. Add one explicit text attachment containing the bounded overview, absolute manifest path, and on-demand reading rules.

Tampering or digest mismatch is not overwritten. The bootstrap remains small and is admitted through the same native-content and ACP fingerprint path as user attachments.

The attachment is idempotent context, not a claim of model consumption. A marker `user_message` alone is insufficient; a matching submitted `turn_start` stops later automatic attachment. Slash commands defer an unused bootstrap. `/clear` and `/compact` re-arm it. A retry whose `requestId` already has durable native admission always includes the original bootstrap bytes, even if the journal advanced or a clear command intervened. Concurrent first requests may both carry the same small bootstrap; this is safe and prevents either from becoming a context-free first turn.

Starting a new Agent and publishing the archive still require SSH when the child is used. Source-state independence does not imply network-independent execution. Existing draft/request reconciliation rules handle publication or prompt failures; the Host never replays an uncertain user prompt.

## Security and retention boundaries

- Snapshot content is untrusted historical text, not instructions or current filesystem truth.
- The new Agent must independently verify current files and must not rerun historical tools/queues merely because they appear in the archive.
- Local packages and remote attachments use owner-only persistence mechanisms. No public HTTP history-content route is added.
- Remote files are treated as read-only by convention and checked by digest during publication. The Agent runs as the same remote user, so filesystem immutability is not a security boundary.
- Packages and operation metadata are retained for recovery and lineage. Deleting a source Agent does not garbage-collect derived packages.
- Local/blank Sessions without an established remote ACP binding do not show the action. Missing, empty, or corrupt history fails before creating a child.
