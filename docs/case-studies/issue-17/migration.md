# Six cutover contracts

The [source manifest](applications.lino) gives each requested revision, the observed HEAD, and the pair of Git blob IDs for each matching path. An absent blob on either side means an addition or removal. Review additions before enabling the route. This is source evidence. The tests below use controlled inputs. No production change, live authorization or parity across four runtimes is implied.

## Regression checks

The [migration ledger](../../../contracts/migrations.lino) records 198 application cases, 81 durability cases and 38 account cases. The [coverage check](../../../experiments/migration-coverage.mjs) compares sorted TAP names, requires zero skipped, failed, cancelled or deferred cases, and rejects Node warnings. It also records the count and SHA-256 digest of direct `assert` calls in each of 49 test and comparison files. A renamed test, new file, removed assertion or changed expectation requires review. These source checks cannot prove that every conditional branch ran.

Use the TAP commands in [Checks](../../../.github/workflows/release.yml) and [Portable contracts](../../../.github/workflows/portable.yml) to capture all three suites. After reviewing intentional changes, run `node experiments/migration-coverage.mjs --record migrations.tap contracts.tap account.tap` and review the manifest diff. The SDK comparisons run with Node browser storage disabled because GramJS 2.26.22 loads store2, which probes the localStorage getter during import and triggers an ExperimentalWarning on Node 26.15.1 without a storage file. None uses a browser store. Warnings from comparison modules fail the run.

## Common procedure

1. Freeze versions and export a private backup of the application database, sessions, journal generations, polling cursor, webhook settings and unfinished work. Record checksums and validate a restore offline before changing the owner. Avoid starting either poller against the backup. [Journal constraints](../../durability.md#storage-and-identity) apply across hosts.
2. Replay the same sanitized updates into a read-only observer with outgoing operations replaced by a recorder. Compare account, update, peer, topic, command entity offsets, reply target, side-effect keys, ordering and expected Telegram evidence. Preserve missing or conflicting evidence as unresolved. A mirror must never issue getUpdates against the owner's token.
3. Stop and drain the old owner. Import receipts and unresolved effects through [the handoff procedure](../../durability.md#import-inspect-and-reverse-a-cutover). Reconcile uncertain submissions by stable IDs before enabling one writer with the same namespace. Check backlog, drift and visible replies using an authorized isolated account. Treat timeouts, permissions and inconsistent reads as gates.
4. For rollback, stop the new writer, preserve its latest receipt and effect records and reconcile the delta against the old database. Restore the compatible reader and transfer the cursor before resuming a single owner. Never roll back external Telegram state by restoring an old offset alone. Keep ambiguous work held. Only application owners perform cutover.

## Application substitutions and evidence

| Application                                                                                                                     | Minimal substitution under application ownership                                                                                                                                                                                                                                                                                                                                                   | Comparison and rollback                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Hive Mind](https://github.com/link-assistant/hive-mind/tree/0076dd113f08b9036d262848cfa8843a9ef8ba85/src/lib/telegram)         | Register [installCommands](../../../examples/hive-mind.mjs) on a durable Bot. Inject authorized membership lookup, queue listing, per-owner cancellation, a persistent job index and tool command names. Save the original update key, argument string and UTF-16 offset with each job. Pass monotonically increasing revisions to reportJob after reattachment.                                   | [Migration tests](../../../tests/durable-migration.test.js) distinguish adjacent commands from retries and verify an in-place compact terminal edit. Compare job and status IDs under both readers. Restore the old dispatcher with those IDs and the latest revision. Do not repeat a scheduler call to discover whether it succeeded.                          |
| [telegram-bot](https://github.com/konard/telegram-bot/tree/a8829163a1fb563caa3c508ffedfba9b56591f87)                            | Feed a connected user client and exact resolved peer to [archive](../../../examples/telegram-archive.mjs). Compare history-to-markdown and chat-users first. Use full mode for all visible pages within the explicit bound. Verify the result boundary before increasing the limit. Render Lino, JSON, HTML or Markdown. Treat message author, join, removal and mention records as evidence only. | [Archive tests](../../../tests/archive.test.js) check a gap of exactly 14,400 seconds, ordering, stable IDs, markup escaping and frozen contact scope. Use separate private output paths. Revert readers by switching paths. For an uncertain contact operation stop and inspect the authorized account before any further change. No automatic contact removal. |
| [follow](https://github.com/konard/follow/tree/6084e7bc5936d03faf371960605bfb3b879713ee)                                        | Replace the Telegram boundary with [FollowClient](../../../examples/follow-client.js) and [the CLI](../../../examples/follow-cli.mjs). Compare extracted invite and public peer targets before enabling joins, mute or archive. Keep VK and environment storage with the host.                                                                                                                     | [Migration](../../../tests/follow-migration.test.js) and [workflow](../../../tests/follow-workflow.test.js) cover local scenarios. Record prior membership, approval and notification settings. Restore the previous session reader and completion index. Recheck current membership before manual reversal.                                                     |
| [telegram-terminal-bot](https://github.com/konard/telegram-terminal-bot/tree/7f3aeee50965160b31dca62b6e5b4e4a7af99bea/src)      | Inject [the terminal adapter](../../../examples/terminal-migration.js) into both modes with the authorized sender filter. Use [the inert harness](../../../experiments/terminal-harness.mjs) for comparisons. Do not connect a shadow or replay to a shell.                                                                                                                                        | [Migration](../../../tests/terminal-migration.test.js) and [shutdown](../../../tests/terminal-shutdown.test.js) check control and display behavior. Flush or hold the final frame, detach subscribers and transfer command receipts. Reattach the previous renderer to the existing session without reinjecting input.                                           |
| [telegram-community-posts](https://github.com/konard/telegram-community-posts/tree/29e3fe630d3703aedded040ef4bdd554dc0f0be9)    | Inject [the service](../../../examples/community-posts.js) with scoped prompts, stable owner IDs and an authorized history source or verified index. Stage replacements and hold old message IDs until replacement evidence exists.                                                                                                                                                                | [Recovery](../../../tests/community-recovery.test.js) and [backend](../../../tests/community-backends.test.js) check restart and routing. Preserve prompt, quota, callback and replacement state. Reconcile both post IDs before restoring the old service. Hold ambiguous sends and failed cleanup for inspection.                                              |
| [Meta Sovereign](https://github.com/link-foundation/meta-sovereign/tree/c3a2409441b4f34a51d3e8e80e73039dbfb92066/js/src/server) | Use an independent private profile per account. Compare [route sites](routes.lino) with authenticated account methods, including both permission outcomes. For export and contacts use the archive example with account-specific storage. Restrict the apply callback to reviewed recipients and require independently read back IDs.                                                              | The [archive test](../../../tests/archive.test.js) reopens the journal and compares Lino and JSON results. Restore the prior account slot and archive pointers, retain unresolved previews and discard incomplete staging. UI, cross-host export service lifecycle, purchases, calls, multi-account security and full route behavior remain open.                |

A change to login, payment, moderation, contact or terminal policy requires application-level authorization. The repository examples never authorize those actions on behalf of the host. A matching fixture cannot replace the controlled-account run or the released-package upgrade and reverse cutover.

## Export account example

[telegramExports](../../../examples/telegram-export.mjs) demonstrates a connected account with an independent output directory. Construct one instance per user. The store directory must already exist. The host supplies a trusted parent directory outside the store, an optional bounded media reader and an explicit reveal callback. The example creates a new private directory, refuses to overwrite an existing export and never launches an external application itself.

```js
const jobs = telegramExports({ client, account, store, download, reveal });
const settings = jobs.exportDefaults(true);
jobs.exportStart({ ...settings, chat, folder, formats: ['markdown', 'lino'] });
const status = await jobs.exportWait();
```

Use `exportStatus()` to read progress, `await exportCancel()` to interrupt and wait for closure, and `exportReveal()` for a completed or limited job. The returned phase distinguishes a scan limit, failure, cancellation and completion. Inspect mediaFailures even on completion. The default API scope is all visible messages up to the bound, HTML, with no media. CLI settings select the active conversation and Markdown. The example reads up to 10,000 history entries plus one lookahead. A deleted entry uses a slot. Dates use UTC calendar days. The active gap is checked before date filtering. Download callbacks receive a byte bound and cancellation signal and may return a byte array or an async iterable of chunks. A failed download leaves a failed marker. The paired Markdown and JSON files retain one complete record and references for continuations. Reopen the Lino and JSON records before switching archive pointers.

This bounded example does not implement unbounded range discovery across migrated chats, local calendar selection, individual media category filters or durable multi-host job ownership. Those remain gates for moving the original export service.

## Hive Mind handler comparison

Run `node experiments/hive-queue.mjs` with read access to raw GitHub files. It verifies the SHA-256 digests of the original [queue command](https://github.com/link-assistant/hive-mind/blob/0076dd113f08b9036d262848cfa8843a9ef8ba85/src/lib/telegram/solve/queue-command.mjs), [second revision](https://github.com/link-assistant/hive-mind/blob/4e2ddd3fef757dbe281d74b8471dd267468d5afe/src/lib/telegram/solve/queue-command.mjs), shared queue splitter and prefix parser before importing them. The second revision and [494f274](https://github.com/link-assistant/hive-mind/tree/494f274156ac6f9a67fa83983254a85938eeab83) await membership data. The same handler registers on Telegraf 4.16.3 and Anygram's TelegrafComposer. Application storage, localization, authorization decisions and sends are fixtures.

Each revision checks plain and addressed commands, a different bot, old and forwarded messages, private and unauthorized peers, pending membership and 500 pending entries split with repeated headers. The comparison checks every reply, original message ID, topic, read count and order. Removing the temporary directory disposes of the isolated modules. No live queue is attached.

The same command runs [the handoff rehearsal](../../../experiments/hive-cutover.mjs) for each revision. In an isolated checkout with this Anygram revision at `anygram/`, apply [hive-mind.patch](hive-mind.patch) with `git apply`. It changes only the Telegraf import. The rehearsal checks the CLI and watchdog digests, extracts the client construction block, and injects a synthetic identity, delivery journal and transport for the migrated client. Stop the old owner after its first reply, import that receipt, replay the original update, submit a second command twice, reopen the journal and replay again before the third command. Check exact topic and reply targets and watch for duplicate handler invocations. After draining the new owner, use `git apply --reverse`, verify byte equality and submit a fourth command to Telegraf. This checks the registration and delivery boundary only. Full service startup, real polling ownership, persistent deployment storage and scheduler recovery still require separate verification.

Run `node --no-experimental-webstorage --import ./experiments/migration-warnings.mjs experiments/hive-limits.mjs` for 18 cases at each of the same three revisions. The comparison extracts the exact `/limits` registration from the digest-checked CLI and loads the original quota selection, progress and receipt code. It compares Telegraf and Anygram requests and handler results. It also checks the original topic and reply, a resumed notice, local and delegated lookups, invalid filters, private and denied requests, duplicate intake, cancellation, a seven-second retry, permanent lookup failure, lost edits, wrong-topic receipts and the durable result handoff. Provider data, membership decisions, translations, delivery records and Bot API responses are synthetic. The harness waits for the detached command without starting the service.

Run `node --no-experimental-webstorage --import ./experiments/migration-warnings.mjs experiments/hive-fix.mjs` to compare 19 cases per revision. The original `/fix` handler, repository and option parsing, typo suggestions and override merge run with Telegraf and Anygram. A quoted repository after an em dash option and an em space is valid. A repository on the second line is outside the command. The checks include ignored redeliveries marked old, replies and forwards, disabled or stopped service, unauthorized topics, malformed options, competing modes, the original reply and topic, locale, overrides, delegation and exactly one local handoff when applicable. The solve parser accepts only the placeholder issue. Isolation, model policy, progress, delivery and queue submission use fixtures. Neither path starts work.

Run `node experiments/hive-controls.mjs` for another 58 comparisons across both revisions. These run the original pause, unpause, resume, list, status and invitation handlers. Compare the order and arguments of membership checks, URL claims and releases, task operations, invitation lookups and decisions, replies and edits. Session storage, task identity, Git hosting, authorization, localization and Telegram calls are inert fixtures. The old shell callback is never called. The tests cover missing sessions, cross-chat requests, paused intake, active and queued conflicts, private chats without a topic, forum topics, failed membership reads, Unicode pause reasons, two invitation types, an empty inbox and partial failure.

A synthetic creator response for user 25 on a request from user 20 lets the [pinned handler](https://github.com/link-assistant/hive-mind/blob/0076dd113f08b9036d262848cfa8843a9ef8ba85/src/lib/telegram/commands/telegram-pause-resume-command.mjs#L71-L72) resume a fixture session. The [second revision](https://github.com/link-assistant/hive-mind/blob/4e2ddd3fef757dbe281d74b8471dd267468d5afe/src/lib/telegram/commands/telegram-pause-resume-command.mjs#L75-L76) denies it. Enforce the sender, topic and permission check before dispatch on both versions. Resolve asynchronous checks before passing a boolean into a synchronous guard.

The optional `invitations` binding in [installCommands](../../../examples/hive-mind.mjs) requires a group and a current creator record matching the individual sender. Keep the host's freshness, topic and access policies in `authorized(ctx)`. Return the fresh Telegram record from `member(ctx)` and throw on transient failure. Bind `acceptOnce(key, ctx)` to the host's persistent, explicitly reviewed invitation set and store a public summary under that key. Return `{value: {summary}}` from `lookup(key)` for a known outcome, `{absent: true}` only for proven absence and undefined on uncertainty. Never expand the set on replay. [Restart cases](../../../tests/durable-hive.test.js) exercise both bot styles, permission loss after a transient lookup failure and a lost result after acceptance. To roll back, stop admission, reconcile the host keys and import the confirmed replies before enabling the old handler.

At 9d1e7c6, dispatching `/solve@helperBOT` followed by U+200B, a space, U+2060 and an argument with an emoji gave offsets 16 and 39 on the two interfaces. The host needs 19. One interface kept invisible separators and the other exposed the regex match array. The example now uses the command entity and original UTF-16 text. The [regression](../../../tests/durable-hive.test.js) also simulates an OOM report with a surviving job and a session replacement, preserving the evidence link on short edits and rejecting repeated or late revisions. The test does not allocate memory to exhaustion or run an external worker.

## Source identity and follow links

The [inventory check](../../../tests/inventory.test.js) recomputes Git blob IDs over the three original follow modules, both terminal bots, the virtual terminal and the community service entry point in the older archive. The same seven byte sequences occur at both requested and observed revisions. This allows the existing migration tests to exercise these sources without replacing their historical manifests. It says nothing about changes to their runtime dependencies.

Run `node experiments/follow-links.mjs` to check the digest of the [original extractor](https://github.com/konard/follow/blob/6084e7bc5936d03faf371960605bfb3b879713ee/telegram-links.lib.mjs) and feed its five upstream examples into the SDK and CLI. The test includes both invite domains, a missing hash, private message links and the joinchat prefix in an ordinary username. An existing membership must cause zero joins. The separate [input regression](../../../tests/follow-input.test.js) covers a malformed list starting with an open parenthesis and a private invite on stdin or in arguments. With links-notation 0.36.0 the parser error at d71e714 included the source text. The example reports a stable parse error and discards the unsafe diagnostic before account setup.

### Follow command cutover

In a disposable checkout at the [follow revision](https://github.com/konard/follow/tree/6084e7bc5936d03faf371960605bfb3b879713ee), make the tested Anygram tree with locked dependencies available as `./anygram`. Apply [follow.patch](follow.patch) with `git apply`. Check `node anygram-follow.mjs --help` without credentials. The new entry point takes the arguments of either Telegram command. Batch `--json` produces the original nine arrays, including pending approvals and completed settings. Read the exit status too. A failure can leave part of a batch unprocessed. The original VK extraction and cache writer stay with follow. Use only one command owner for writes. To roll back, stop the new owner, review any unconfirmed changes against current dialogs, reverse the patch with `git apply -R` and use the original commands. Keep the protected session separate from the legacy environment.

Run `node experiments/follow-cutover.mjs` without credentials. It checks source digests, runs the original yargs handlers and Telegram helpers against a synthetic GramJS-style account, then tests the patch and its reversal. Only fixture pacing, credentials, connection lifecycle, console, process exit and the parser completion hook are substituted. The archived parser helper uses the installed links-notation 0.36.0. The original declared ^0.12.0. Yargs is 17.7.2 and GramJS is 2.26.22.

The [upstream command report](https://github.com/konard/follow/issues/19) and [helper report](https://github.com/konard/follow/issues/20) include the offline comparison. Retire each workaround only after the same checks pass on a pinned corrected release. The pinned [batch handler](https://github.com/konard/follow/blob/6084e7bc5936d03faf371960605bfb3b879713ee/telegram-follow.mjs#L432-L440) swallows a connection TIMEOUT before the first RPC. The [join handler](https://github.com/konard/follow/blob/6084e7bc5936d03faf371960605bfb3b879713ee/telegram-join-group.mjs#L52-L59) calls an undefined detail helper. The harness reproduces both, checks overlapping user and channel IDs and parses `joinchatters` as a public username. It compares batch JSON, lists, join and leave calls, and tests expired invites and pending approvals.

At 05347cb the CLI also returned success for a rejected mute or failed settings read. [Follow CLI tests](../../../tests/follow-cli.test.js) exercise [Boolean notification results](https://core.telegram.org/method/account.updateNotifySettings), [folder updates](https://core.telegram.org/method/folders.editPeerFolders), changed invite destinations and cancellation during batch progress. [updatesTooLong](https://core.telegram.org/constructor/updatesTooLong) carries no target group. For a missing join or folder update, read back the exact typed dialog before reporting success. A missing leave confirmation raises `LEAVE_UNCONFIRMED`. These checks use isolated fixtures. They do not establish production membership.

### Terminal isolation and restart

Apply the [generated patch](../issue-1/terminal-migration.patch) to the pinned terminal sources. Keep Anygram durability enabled and protect the persistent journal as sensitive data. The journal stores inbound messages for recovery. The logger removes command bodies and untrusted exception details. Keep the authorized sender policy with the application. A terminal remains in the chat and topic where it started. Stop it there before opening one elsewhere.

For each authorized text message, the migration claims the original message within the bot account. A new delivery ID cannot repeat it. Independent keyboard presses use their own updates. A durable effect records the dispatch attempt before entering the handler. If the worker dies at that point, the terminal cannot confirm how many bytes were consumed. Reconciliation holds the interruption for operator review even when no bytes may have arrived. Inspect the terminal and receipt before deciding on a new action. Never resubmit unresolved input automatically on rollback.

[Inert tests](../../../tests/terminal-isolation.test.js) cover both source modes, different chats and topics, restart, adjacent identical messages and interruption after consuming a control byte. The [logger check](../../../experiments/terminal-runtime/startup.integration.js) reads the flushed Pino file. Legacy grammY comparisons and fixtures with durability disabled cannot persist the guard across process restarts.

### Meta Sovereign account dispatch

Run `node experiments/meta-routes.mjs` with network access to the public pinned revision. The check follows the actual table spreads, polls, upload and status registrations. It verifies all Git blob IDs before importing the account middleware, page URL selector and dispatcher in a temporary workspace. The shared server middleware has a separate pin in [meta-source.mjs](../../../experiments/meta-source.mjs). Regenerate [the observations](route-cases.lino) with `--write` after reviewing any source change.

Each row gives the HTTP verb, operation, source and line followed by the outcomes in column order. Numbers 1, 2 and 5 identify the selected synthetic account. The header overrides the query. The page omits account queries on global routes, where the server also rejects a forced extra slot. For JSON POSTs the last four results use body slots 2, 5, 3 and 0. Only accounts-dialogs selects another account at this stage. Its running slot reads the stored dialog and unread count without reconnecting, and slot 5 uses the offline account resolver. Global handlers can still validate their own bodies later.

The harness supplies trust decisions and records handler entry. Refusal must produce the expected error and zero handler calls. Disabled means the status endpoint described a disabled service. Unhandled means the router declined the request. These checks do not establish individual handler permissions, browser origin enforcement or Telegram results. Keep the original connection and per-account stores available during shadow reads and switch back before any write with unresolved scope.

### Contact status and voice transcription

Run `node experiments/meta-actions.mjs` to import the original contact and transcription POST handlers, action factories, status mapper and transcript writer at the same pin. Both Anygram call styles use a synthetic user transport. Each call is encoded independently using GramJS and teleproto and compared to the expected Anygram request. With Node 26 use a temporary `--localstorage-file` for the SDKs. Otherwise their store2 dependency reads unavailable localStorage at import and emits an experimental warning.

For shadow reads pass the application's `createContactsActions`, `createTranscribe` and `transcriptLinkId` to [metaAccount](../../../examples/meta-account.mjs) with its per-account store, queue, connected Anygram client, exact user ID string and peer resolver. The application must implement `authorize` by checking the connection's signed-in identity, role, slot and permission for the requested method and frozen arguments. It must be safe to recheck the decision, including after queueing. Keep the original action object for rollback. Keep one owner for trial-consuming transcription and ratings. Never mirror these to both accounts.

The [contact statuses](https://core.telegram.org/method/contacts.getStatuses) test checks exact user IDs and distinct last-seen variants. [Read dates](https://core.telegram.org/method/messages.getOutboxReadDate) with privacy or age restrictions have unknown read state even though the pinned handler returns true. The adapter returns null and the original reason. A positive date describes server evidence only. [Transcription](https://core.telegram.org/method/messages.transcribeAudio) tests cover a pending result, zero remaining trials, a deduplicated final update, Lino storage and JSON comparison after reopening. [Rating](https://core.telegram.org/method/messages.rateTranscribedAudio) requires the exact completed transcript ID and a true response. The original action returns success even when the response is false. Keep failures unresolved until independently reconciled. No contact change, real transcription or rating occurs in CI.

### Login and separate accounts

Run `node experiments/meta-login.mjs`. The Git-verified phone, QR and lifetime controllers, identity lookup, extra-account service and original account handlers run through both Anygram SDK styles. The transport, clock for QR rotation, links store, credentials and Telegram responses are fixtures. The cases cover code then password, invalid input, early and late cancellation, token rotation, DC migration, update notification, QR password, subscriber cleanup, log redaction, malformed and oversized sessions, bot, deleted and unexpected identities, standard and Premium slots, dialog reuse, unread counts and logout.

Inject [metaUserFactory](../../../examples/meta-session.mjs) as the application's client factory with `loadApi: () => Api`. Bind one factory to a trusted slot and its expected identity. The host must authorize opening a session or starting login before connecting, then recheck the verified identity and operation. Use a fresh pinned MTProto backend without autosaving or debug payload logging. Only store the returned session privately after completion. This example re-encodes imported user sessions for production bootstrap endpoints and rejects sessions marked as test. Legacy strings carry no test flag. Only import strings with trusted provenance. Discard cancelled clients and restore the prior factory for rollback.

Replace the original accounts-logout entry with `metaLogout` under the host's exclusive slot lock. Supply the original handler, credential reader, profile key helper and client factory. Take the expected user ID from the confirmed selection. Keep confirmation checks separate from an atomic durable claim per session generation. After a lost response retain the claim and reconcile independently before reuse. The original handler returns success and deletes all four keys even when the RPC throws. The wrapper requires an exact signed-in user, fresh permission, an unused claim and a logged-out result before deletion. The test checks one send after two attempts with the same in-memory claim. Durable cross-host exclusion, live sign-in and Telegram-side revocation remain unverified.

### Handler inputs and authorization

Run `node experiments/meta-handlers.mjs`. It loads all 79 route modules and the central router at the application pin. The [loader](../../../experiments/meta-dependencies.mjs) verifies the source blobs, follows local references and selects constants, validators and helpers. Two extra pins cover the private call state machine and topic colors. HTTP body parsing, JSON responses, origin classification, event encoding, status construction, account methods and storage are test boundaries. No real request stream, account connection, file, purchase or command is involved.

The [inputs](route-requests.lino) specify the verb, path suffix, expected method and a quoted JSON wire body or query. The [observations](route-handlers.lino) give status, response category and call count for each of five runs. These use a successful fixture, a missing method, a refusal, a seven-second flood wait and an untrusted origin. The last field captures the exact allowed arguments. An absent marker preserves undefined separately from null. The upload receives a stream stand-in and records its name. The events case counts both subscription and disposal. The refusal case locks the events channel and returns an unknown unread count for the aggregate. Run with `--write` only after inspecting source and request changes.

Read the response category before inferring anything about success. Across the original 459 endpoints, 440 return a forbidden result inside HTTP 200. The account list and unread aggregate can still return a successful envelope, and logout can report success even when revocation failed. The upload handler maps a thrown wait to 400. The other 458 return 429 with matching retry headers. At this boundary status, chat-info and unread-marks reach the account despite a simulated cross-origin request. Outer application middleware and live server behavior require separate verification.

For migration, review [the router patch](meta-routes.patch) against the pinned application and apply with `git apply` from its root. Bind `ctx.authorizeTelegram` on the scoped server context. Require an authenticated caller and exact account, method, URL, operation and body, including the selected extra slot on global routes. Require separate consent for writes. Reject anything outside the host's explicit operation list. The policy receives a private copy of the parsed JSON and must never log credentials. Recheck ownership at the action boundary after queueing. Supply `ctx.logoutTelegram(ctx, slot)` by binding the confirmed ID and slot lock to the logout wrapper above. Deny the operation when the account binding or lock is missing.

The harness applies the patch in an isolated copy. Every endpoint checks allowed arguments, denied origin, missing policy, policy refusal, policy error, a truthy non-boolean and a changed account. Logout additionally checks an absent guard and a lost response. Before rollback stop writes and reconcile uncertain claims, then reverse the patch with `git apply -R` and restore the earlier host policy. This proves the route and authorization boundary with synthetic responses. Telegram role permissions, method implementations, handler variants, persistence and live postconditions remain separate requirements.

### Cloud drafts

`node experiments/meta-handlers.mjs` also runs [the draft cases](../../../experiments/meta-drafts.mjs) against the pinned router, messaging and draft controllers, update mapper and chat state writer. The original handler turns missing or non-string text into an empty draft. Both save and clear update the local link even when Telegram returns false. The original sync treats updatesTooLong as an empty list. Each case can erase a previous draft. The patched handler requires a string, including for an intentional clear.

Use [metaDrafts](../../../examples/meta-drafts.mjs) inside the selected account context after reviewing the router patch. Expose `createMessaging` and `chatStateWriters` within the host and inject them alongside `createDrafts`. Bind an exact peer resolver, the signed-in user ID, a pinned client, the account queue and clock. Require the host to check identity and consent for the method, slot and frozen arguments, including account-wide reads for verification. Require explicit destructive consent for clears. Reserve one durable claim per confirmed intent outside the links transaction before sending. Never retry the transaction. Commit all link changes atomically only after the checks pass. Do not enable writes if the host lacks these controls.

The [save](https://core.telegram.org/method/messages.saveDraft) and [clear](https://core.telegram.org/method/messages.clearAllDrafts) calls require true and a matching [server read](https://core.telegram.org/method/messages.getAllDrafts). The original links hold one plain text draft per chat. Incomplete, duplicate, ambiguous, topic, saved subdialog and non-plain snapshots leave the links untouched. Both styles check exact IDs, dates, unread state preservation, empty text, removal, refused permissions, stale readback, a lost response and a failed commit. The test reopens Lino files and compares JSON. Its claims and transactions are fixtures. Snapshot verification cannot exclude a later edit by another device. Hold uncertain writes for independent reconciliation and stop writes before restoring the prior controller and reversing the route patch.

### Meta Sovereign export controller

Run `node --import ./experiments/migration-warnings.mjs experiments/meta-export.mjs`. The [fixture](../../../experiments/meta-export.mjs) checks the pinned HTTP table, history and media readers, background controller, HTML, JSON and linked Markdown writers and durable media rename. Both GramJS and teleproto styles use an injected MTProto transport. The fixture exercises all five routes, original date and size limits, the four-hour boundary, a flood wait, progress links reopened in Lino and JSON, permission denials, identity and peer mismatches, stale usernames, occupied directories, truncation, concurrent starts and cancellation during a page read. It uses a temporary private root, simulated account, queue and store, and an inert reveal callback.

To trial [metaExport](../../../examples/meta-export.mjs), bind the five methods in one authenticated account scope. Supply the original `parseExport` and `createHistoryExport`, a dedicated Anygram client, decimal user ID, exact input peer resolver, account store, queue, clock, sleep and explicit reveal callback. The host must keep the slot fixed and recheck authorization on every callback, including the resolved peer and output path. Permit migrated history and media separately. Prepare an existing private, trusted `outputRoot` outside `storeDir`. Use the canonical Downloads/Telegram Desktop directory under `home` to enable the original default. Only new direct child directories are accepted. The host must prevent concurrent filesystem changes. IDs that would lose precision in Desktop JSON are refused.

Compare the resulting files in a private test chat before enabling real exports. Progress writes remain best effort in the original controller. Check file counts and failures separately. Cancel, wait for the terminal progress state, retain or remove partial files according to policy and restore the previous actions before switching accounts. The test does not verify a connected session, OS file manager or crash recovery.

### telegram-bot command comparison

Run `node experiments/telegram-commands.mjs` on Node 24.2 or later. For an offline comparison append the path to the pinned checkout. The harness checks each Git blob against [both recorded revisions](applications.lino). It replaces only the utility module, which would otherwise fetch and evaluate code, prompt and authenticate. Each command gets a private temporary directory, an empty credential environment, a synthetic user session and a local adapter that serializes each request. The harness accelerates the upstream 30-second greeting sleep. Compare [the exact call sequences](telegram-commands.lino), command output and generated files. The CI check rejects unexpected stderr, a missing trace or changed output assertions.

- The two history runs return messages 4 and 5 in active mode and 3 through 5 in full mode. The first gap is exactly 14,400 seconds. Compare JSON IDs and Markdown authors and text.
- For chat-users and contact dry run, the server advertises 21 and exposes three people including an owner and a bot. Only one is eligible. Keep the participant cursor separate from user count. [channels.getParticipants](https://core.telegram.org/method/channels.getParticipants) can require administrator rights. For basic groups check [messages.getFullChat](https://core.telegram.org/method/messages.getFullChat). A participant count, hidden list or exhausted visible pages cannot establish complete membership. The [participant tests](../../../tests/account-participants.test.js) compare request bytes with both vendor SDKs.
- The three send commands run against synthetic destinations only. Return `updatesTooLong` after submission. The original member loop still records a greeting and the start command reports success. The sticker helper returns the chosen document without verifying delivery. Keep the original cache for comparison only.

Replace each outbound call with [greeting](../../../examples/telegram-greetings.mjs) and supply exactly one reviewed user ID, account ID, operation, unique approval ID, expiry in milliseconds and sticker document ID if applicable. Use decimal strings for all Telegram IDs and access hashes. Never derive consent from usernames or the participant list. The host resolves a bot for /start or a non-bot for an individual sticker. It owns a dedicated authenticated slot, durable journal and authorization for inspection, submission and reconciliation. Recheck after pacing. The host must independently map the saved random ID to the server message ID, read back the exact outgoing item and check for a pending state. Leave missing correlations uncertain. On restart use the identical intent and `{ confirm: true, inspectOnly: true }` for read-only reconciliation even after expiry. Keep unresolved keys through rollback and never replay them with a new approval. The [tests](../../../tests/telegram-greetings.test.js) reopen a real worker journal with an isolated transport. A server receipt gives no evidence of a human reading it.

Use [archive](../../../examples/telegram-archive.mjs) for a bounded scan of one chat. The default iterator stops on a short page. For an export, a short page with a deleted message used to end the walk before a later four-hour gap or timeout. The [history tests](../../../tests/telegram-history.test.js) replay offsets 0, 4, 3, 2 and 1. The archive requests `untilEmpty` and counts deleted positions toward the limit. It reports a gap, a limit or the end of visible history. A timeout, invalid cursor, missing page or foreign message fails the export and prevents reveal. Treat the private directory of any failed or cancelled job as incomplete. The optional diagnostic reports the stage and state only.

On a cold session use a username or exact signed ID. A missing numeric peer triggers a bounded dialog scan. Inspect the resolved numeric ID before relying on a username across exports. Keep a basic group such as `-100` distinct from a channel marked with `-100` followed by its ID. Each visible author, mention, forwarded user, contact, join or leave has one evidence row per message and source. This cannot recover missing or anonymous users.

### Headless user session

Stop the original command owner first. Keep a private offline backup of its `.telegram_session`. Use the [CLI login or session import procedure](../../portable.md) for a new dedicated slot. Do not evaluate the original remote loader. The [headless example](../../../examples/telegram-session.mjs) accepts an absolute path to a trusted GramJS or Anygram session, private application credentials, the expected decimal user ID, a style and an explicit backend. It uses the same strict UTF-8 reader and 8 KiB ceiling as the CLI. On POSIX give the owner exclusive access. On Windows restrict access using the account's ACL. The session file is read only during this command. A DC migration or renewal needs a separately reviewed update.

Use `withTelegramAccount(profile, run)` under the host's exclusive account lock. Select `native`, `gramjs` or `teleproto` for transport and `gramjs` or `teleproto` for syntax. [users.getUsers](https://core.telegram.org/method/users.getUsers) also works for bots, so the callback requires an exact self user without the bot flag. Use the callback's client only until the operation settles. The [session tests](../../../tests/telegram-session.test.js) inject an offline transport to check all six selections, account mismatch, cancellation, malformed files, timeouts, handler failure and cleanup. They establish local lifecycle behavior. Test authentication and [history](https://core.telegram.org/method/messages.getHistory) visibility separately against an authorized account.

### Contact review and recovery

Run [chatUsers](../../../examples/telegram-contacts.mjs) with a scoped user client. It merges history and participant evidence for one numeric source. A hidden list still permits a separate history read when authorized. Timeouts fail the request. The result records visibility separately from the history boundary and never asserts complete membership.

Pass `{ chat, selected }` to `contacts` to preview up to 100 explicitly selected decimal IDs. The host must display the source, account, exact IDs, five-minute expiry and proposed labels. Each contact gets the local label `User <id>`, an empty phone and no phone privacy exception. Review those changes before sending `{ key, confirm: true }` under the same exclusive account lock. A fresh scan must resolve every selected ID. Bots, self, existing contacts, incomplete profiles, deleted, support, fake and scam accounts are ineligible. A host policy must authorize the exact frozen intent again after admission for each [contacts.addContact](https://core.telegram.org/method/contacts.addContact) call.

Only report the requested contact membership after a separate [contacts.getContacts](https://core.telegram.org/method/contacts.getContacts) read. This proves observed presence only. Other clients may have made the same change. After a crash, timeout or partial write, use `{ key, confirm: true, inspectOnly: true }` under the same lock to check the original IDs without writing. Leave unresolved entries uncertain. Do not automatically revert additions or repeat an incomplete batch. The [contact tests](../../../tests/telegram-contacts.test.js) simulate the crash, reopen a private journal and verify a single submission across recovery.

### Reversible command entry point

In a clean, isolated copy of the pinned telegram-bot tree apply [telegram-bot.patch](telegram-bot.patch) using `git apply`. Mount the reviewed Anygram checkout read-only at `anygram/` with its locked dependencies installed. The patch adds one command entry point. Keep the six old scripts disabled during cutover. Their utility module can fetch and evaluate code and the old commands can send to unreviewed recipients.

The application supplies a private `anygram-host.mjs` with `withHost(command, run)`. Acquire an exclusive user lock and await `run(host)` once before unlocking. Bind one command, profile, private directory, transactional store and reviewed input to the host. Implement `allow(command, account, input)` before connecting and again before dispatch. The [dispatcher](../../../examples/telegram-command.mjs) requires true both times. For mutations also supply the submit and reconciliation policies above. Persist the result privately with `report(result)` after disconnect. Never pass credentials or approval material in command arguments.

Run `node anygram-command.mjs history-to-markdown` with a host-selected chat and fresh absolute output folder. The default scope is active. Use `scope: 'all'` in the reviewed input for a full bounded walk. Supply a bounded download callback for media. Select `chat-users` for visible sources, `add-chat-users-to-contacts` for the preview, confirmation or read-only reconciliation, or one of the three greeting commands with a single recipient. Exit 1 indicates a stopped command. Exit 2 covers limited, partial, cancelled, failed or uncertain results. Always inspect the saved evidence, including after exit 0.

The [cutover harness](../../../experiments/telegram-cutover.mjs) runs automatically in the pinned comparison. It injects a [synthetic host](../../../experiments/telegram-host.mjs), checks a denial before connection, both history scopes, partial membership, a contact preview without writes and all three unknown send outcomes for both styles. It reverses the patch and compares all seven original files byte for byte. For rollback, stop dispatch, preserve the journal, reconcile uncertain writes, remove the host and mount, then use `git apply -R`. Keep the original scripts offline until the application owner reviews their effects.

## Community posting cutover

At b49f54c use `node --test tests/community-topics.test.js` with the added
[regressions](../../../tests/community-topics.test.js) to reproduce 14 failures.
One pending record per author ignored topic boundaries, acknowledged callbacks
had no persistent IDs, and a footer from a reassigned username could authorize
deletion. Arbitrary send IDs and false delete responses counted as success.
The [service](../../../examples/community-posts.js) now checks the channel,
permission, exact replacement text and ownership. It keeps uncertain sends
and incomplete cleanup separate, including after restart.

At 864475c a reassigned handle could redirect cleanup after restart. Run
`node --test tests/community-channel.test.js` with the [new tests](../../../tests/community-channel.test.js).
The bot now binds the channel ID in the version 1 journal and uses it for
membership checks, publication and deletion. It checks the numeric receipt
and converts each MTProto search peer using [Telegram’s dialog ID formula](https://core.telegram.org/api/bots/ids).
For instance, channel 7 has Bot API ID -1000000000007. A different channel
or missing history peer stops the operation. A changed author username
cancels an outstanding prompt. Commands for another bot leave it intact.

Run `node experiments/community-cutover.mjs` in Anygram for the [offline rehearsal](../../../experiments/community-cutover.mjs).
It exercises the original global listener, reset quotas, unanswered callbacks
and early delete. Then it imports a receipt, replaces once, replays the
callback after restart and reverses the patch. The pinned `index.js` must
remain byte-identical.

1. Stop the original poller. Save a private copy of its offset and the
   [version 1 journal](../issue-1/community-posts.md) if present. Verify the
   account, bot and channel before using any legacy file without a channel
   binding. Supply `--channel-id=-1001234567890` with the independently
   verified Bot API ID (or numeric `channelId` in the SDK). A populated
   legacy journal requires this option until the next successful save.
   Never reuse it after transferring a channel username.
2. Reconcile prior receipts. Populate `users["1"].postId` and
   `users["1"].postUsername` only from the verified channel post and the
   numeric author, replacing 1 with the real author ID. Keep prior quota
   timestamps. An embedded deployment can supply its own verified index.
3. Place a tested checkout of Anygram with installed dependencies at
   `./anygram` in the consumer. Apply the [entry point](community.patch)
   with `git apply anygram/docs/case-studies/issue-17/community.patch`.
   Run `node anygram-community.mjs --help`. Keep the original token file
   private and provide a separate authorized search account. Configure
   only this [CLI](../../../examples/community-posts-cli.mjs) on an isolated
   channel first. Test the Russian menu, two authors, forum and direct-message
   topics, restart, callback replay, /cancel and /status. Compare the exact
   returned post and check the old ID survived every uncertain result.
4. To roll back, stop intake and drain handlers. Resolve delivery and deletion
   intents, and wait out the prompt and replay windows before an older reader
   can consume a new journal. Retain the latest verified receipts and offsets.
   Restoring stale limits or global once listeners can repeat posts. Keep
   publication disabled if the previous service cannot enforce these checks.
   Remove the entry point with `git apply --reverse anygram/docs/case-studies/issue-17/community.patch`.

Local tests use the pinned handler, synthetic updates and isolated transports.
Real channel ownership, permissions, search latency and rollback with live
accounts remain unverified.

### Hive Mind command ownership and callback replay

On 499e4f9 the six added [Hive Mind cases](../../../tests/durable-hive.test.js)
failed on the grammY and Telegraf interfaces. A truthy partial policy object
authorized work, an ungrouped bot skipped its claim, and a new update ID
could conceal a repeated callback. Restart the bot with the same journal
and replay one command or callback under another update ID. Expect one
enqueue or cancellation. A new message with identical text and a new click
on the same keyboard are independent actions.

Require a direct individual sender and an explicit true policy decision.
Throw on transient permission lookup failure so admission can be retried.
The default single-bot group uses the verified bot ID. Configure one shared
`peerGroup` for cooperating bots with the same store. Preserve the group
across restarts. Query IDs and command identities are separate from polling
offsets. Keep the legacy consumer offline until imported work is reconciled.
Historical journals without query identities need a replay boundary at
cutover. No per-user policy is inferred from the button text.

Run `node experiments/hive-routing.mjs` for 54 comparisons of the original
routing middleware in Telegraf 4.16.3 and Anygram. The
[pinned code](https://github.com/link-assistant/hive-mind/blob/0076dd113f08b9036d262848cfa8843a9ef8ba85/src/lib/telegram/messages/telegram-command-routing.mjs#L139-L144)
treats a restricted bot without an `is_member` field as absent. Its
[synchronous claim](https://github.com/link-assistant/hive-mind/blob/0076dd113f08b9036d262848cfa8843a9ef8ba85/src/lib/telegram/messages/telegram-command-routing.mjs#L187-L190)
dispatches when passed a promise resolving to false. Preserve those defects
as negative controls. The [second](https://github.com/link-assistant/hive-mind/blob/4e2ddd3fef757dbe281d74b8471dd267468d5afe/src/lib/telegram/messages/telegram-command-routing.mjs)
and [newer](https://github.com/link-assistant/hive-mind/blob/494f274156ac6f9a67fa83983254a85938eeab83/src/lib/telegram/messages/telegram-command-routing.mjs)
revisions defer the partial read and await the claim. The comparison checks
the original read parameters, signal, 7-second cooldown, dispatch count,
topic and six election outcomes. Background discovery and the application
database are isolated from the test.

Pass `externalPeers(ctx)` to [installCommands](../../../examples/hive-mind.mjs)
for independent bots outside the shared claim store. Supply the array of
known external bot IDs for the current group. Throw on an unavailable list.
The [restart tests](../../../tests/durable-hive.test.js) verify mismatched
member IDs, partial restricted status, membership changes and addressed
commands. Do not infer the full roster from administrator enumeration.
