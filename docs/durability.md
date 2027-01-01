# Durable Telegram work

## Start a bot

Run `node examples/durable-bot.mjs poll` with a private `BOT_TOKEN` environment variable. Send `/start` or `/receipt`. The latter adds a sender-checked acknowledgement button. Stop with SIGINT. For webhooks, set `WEBHOOK_SECRET`, run the same script with `webhook`, and forward HTTPS POST requests to the loopback listener on port 8080 at `/updates`. Register that path with Telegram using the same `secret_token`. Register middleware before constructing a webhook callback. Choose a single intake mode per bot.

```js
import { Bot } from '@link-foundation/anygram';

const bot = new Bot(process.env.BOT_TOKEN);
bot.command('start', (ctx) => {
  ctx.delivery.result({ ready: true });
  ctx.delivery.reply('Ready');
});
await bot.start();
```

Polling, authenticated webhooks and manual `handleUpdate` journal updates before dispatch. Polling commits a whole batch with its next offset and fences stale owners. A failed commit prevents the next offset or successful HTTP response. Polling and webhook startup scan outstanding work and schedule periodic recovery. When embedding manual dispatch in an event loop, also call `await bot.recovery.start()` after registering handlers and `bot.stop()` on shutdown. A custom receiver must authenticate before calling Anygram and await capture before confirming its own cursor. Telegram can forget even recent updates once confirmed.

Telegram [retains updates for at most 24 hours](https://core.telegram.org/bots/api#getting-updates) and [can choose a random next ID after a week of inactivity](https://core.telegram.org/bots/api#update). A stale high [getUpdates offset](https://core.telegram.org/bots/api#getupdates) can acknowledge a lower ID before the handler sees it. Pollers return to offset zero after 24 hours without a nonempty poll. Empty polls and webhook intake never refresh the cursor. The journal saves `offsetAt` with the batch and uses journal creation time for older records. An expiry retains all receipts and gaps. It cannot recover updates already removed at the server.

### Storage and identity

The default is a local transactional file journal in `~/.anygram`. Each write stages a new generation, flushes it and publishes it by directory rename. Use a local filesystem with atomic rename and a private, persistent parent. POSIX requires an owner-only directory (0700). Windows requires a user-only ACL and lacks directory fsync here. Protect the host, volume, backups and replay tools as credentials. Message bodies, operation results, upload snapshots and acknowledgement secrets are stored in cleartext inside this boundary. Use encrypted storage and plan capacity. The default `WorkerJournal` moves filesystem operations, JSON parsing and serialization to a reusable [worker thread](https://nodejs.org/api/worker_threads.html). This preserves the same generation fence for the explicit synchronous `FileJournal` API. Transaction callbacks and structured cloning still consume time on the caller. A process queues transactions through one worker. A large section can delay other transactions. Keep drafts small and use short synchronous callbacks without side effects, since conflicts can run them again.

A section is capped at 128 MiB of JSON and may require several times that much working memory. Limit upload snapshots with `maxUploadBytes`. Large sections use 256 KiB chunks and hard-link unchanged chunks where supported. Repeated edits that shift byte offsets can rewrite the whole section. Existing JSON generations remain readable. Never run an older reader against the chunk format. Back up before upgrade and use the same current storage adapter for both consumers during handoff. An interrupted staging directory has no authority. Stop on a corrupt published generation or disk error, free capacity or restore a verified backup and reconcile possible external effects before resuming.

Pass `durability: { directory, account, backend }` on Bot and client options to customize the path, stable account identity and route label. Normally identity comes from the token or session key. Give opaque SDKs, rotating credentials and freshly authorized accounts a stable, unique account name before intake. Check `limits.stableAccount`. Opaque client objects without a credential have separate process identities and cannot coordinate across restarts. Durable intake rejects such identities until a credential or account name is supplied. Set distinct identities for test and production servers. Keep the same account across cooperating clients, and assign each custom transport a distinct stable backend label. Changing the label blocks outstanding sends. Avoid changing the meaning of an existing label.

Replicas on separate hosts need the same `durability.store` implementing [JournalStore](../src/durability.d.ts). Serialize each key in a database transaction. Pass an isolated mutable JSON draft (initially an empty object) to the synchronous change function, commit the whole draft atomically and return its detached result after durable commit. Discard the draft on exceptions. A store may return a promise and retry optimistic conflicts. Use synchronized clocks, access controls per tenant, and durable backups. Never share mutable draft references. Directory or transaction failures propagate. Schema v1 is upgraded on write to v2 with the journal creation timestamp. Unknown versions fail closed. Test restores with workers stopped. Completed payloads are retained for 30 days by default (`retentionMs`), then compacted to deduplication keys. Open receipts, gaps and pending steps have no age limit.

For intentional compatibility with process-local behavior set `durability: false` consistently on all layers. This also disables shared admission. Deno needs read/write permission to the journal and system permission for uid and homedir. Supply an explicit directory to avoid default home lookup.

### Offline backup and rollback

Stop **all writers** to the directory, including workers on other hosts. Keep exclusive control of the source and destination parent through the copy. Use private directories with owner-only permissions or equivalent Windows ACLs. The following commands operate on **every account** using the file journal. They reject account and backend options and never load a Telegram profile. Choose new sibling directories under a private parent.

```sh
anygram journal backup --directory ./journal --output ./backup --write --confirm
# Save the returned checksum separately as CHECKSUM in a trusted location.
anygram journal verify --directory ./backup --checksum "$CHECKSUM"
anygram journal restore --directory ./backup --output ./trial --checksum "$CHECKSUM" --write --confirm
```

The JS equivalent is `await snapshotJournal(source, { output, signal })` followed by `await snapshotJournal(output, { checksum, signal })`. To restore, add a fresh `output` path to the verification options. A backup or restore stages a separate copy, verifies the bytes and publishes it by rename. The receipt contains the format version, committed section count and SHA-256 checksum. Retain that checksum separately to detect changes. The checksum does not authenticate an untrusted source.

Only the latest committed generation per section is included. The digest covers sorted section keys, revision numbers and state hashes. For chunked sections the state binds the ordered chunk hashes. Copies check each chunk and preserve repeated references. Staging directories, credentials stored next to the journal and session files are excluded. Protect the backup like the original because application state and media can contain private data. The copy uses the existing layout and supports up to 128 MiB per chunked section and 16 MiB per legacy single file. It fails on empty stores, inaccessible generations, changed generation lists or a checksum mismatch. This is a byte integrity check. Also test the restored data with the intended reader.

For an offline upgrade rehearsal, open only the trial directory with the new reader. Version 1 sections upgrade on their first transaction. Verify pending effects, offsets and receipt identities before allowing any network access. To roll back the rehearsal, point the old reader at the untouched original and discard the trial. After a live cutover, first reconcile all later receipts and respect the [ownership transfer procedure](#import-inspect-and-reverse-a-cutover). Replaying a stale snapshot could repeat external effects. The [snapshot tests](../tests/journal-snapshot.test.js) cover interrupted staging, tampering and independent upgrades.

### Handlers and outcomes

- Incoming slash commands require a result by default. Middleware can call `ctx.delivery.requireReply(boolean)` or `disposition('filtered' | 'unsupported' | 'unauthorized' | 'cancelled' | 'no-reply')`. Return immediately after a disposition. The asynchronous `durability.replyPolicy(update, work)` can return a boolean or a disposition before dispatch. Unmatched middleware falls through as filtered. An accepted command with no required response remains visible as `missing-reply`.
- Stage the result and all replies with `result(value)`, `reply(text, options)` and `intent(method, params, { deadline, optional })`. The commit includes the handler outcome, attachment bytes and ordered intents. Deadlines are absolute Unix milliseconds. Use native Bot API parameters, including entities, for formatted intents. Reply defaults retain chat, original message, topic and business connection. Use `progress()` for optional cards. These are sent after commit, so an unavailable progress channel cannot interrupt a lookup. A generic error sent by a catcher cannot fulfill the result.
- Existing awaited context sends are recorded before calling Telegram and verified separately. Inline webhook shortcuts are disabled for required writes. An immediate send can interrupt a handler. Stage multipart work to commit all future steps before the first send. Avoid detached tasks or changing immediate call order during recovery. A raw send cannot convey whether its text represents progress or a final result. Mark ancillary operations explicitly with optional intents.
- A handler can restart until its outcome commits. Use `await work.effect(name, run, reconcile)` for each external effect with a stable step name. The application must enforce uniqueness of the supplied key in the external system. On recovery return `{ value }` for prior success or `{ absent: true }` for proven absence. Unknown outcomes stop the step. No local transaction can guarantee exactly-once execution by a separate service.
- Accepted sends have backend message IDs or a successful inline edit acknowledgement. Native operation receipt fingerprints can accompany those IDs. Ambiguity after a disconnect or death during a send is held for `reconcileWrite({ key, id, method, params })`. Return `{ accepted: true, value }` with actual backend evidence or `{ absent: true }` only with proof. Bot API usually cannot verify a lost response. Hold is the default. `replay(key, { duplicateRisk: true })` explicitly risks a duplicate for one uncertain receipt. The deployment-wide `duplicateRisk: 'retry'` allows replay of missing responses for ordinary sends. Status cards and conflicting returned messages still require reconciliation. Preserve native random IDs. Definite transient failures retry with jitter and a bounded attempt count (default six). Blocked recipients and expired deadlines stay inspectable.
- Acceptance supplies no recipient delivery or read evidence. Call `acknowledge({ interval, reminders })` after staging the required Bot API reply. A button token, original sender, chat and accepted message ID must match. Up to ten reminders are allowed. Missing acknowledgement escalates via `alert(reason, key)` and remains open. `markRead(key)` applies only to completed business messages with an explicit `authorizeRead(update)` returning true and Telegram authorization. It records the bot's action separately.

## Keep intake alive

Install the checkout in `/opt/anygram` with Node 20.18.3 or newer at `/usr/bin/node`, create a dedicated `anygram` service account and a root-only `/etc/anygram.env` containing `BOT_TOKEN=...`. Install [the template](../examples/anygram@.service) in `/etc/systemd/system`. Run `systemctl daemon-reload`, then `systemctl enable --now anygram@intake anygram@worker`. Both use the same private state directory. Replace the example handlers with the application's handlers before starting workers. The intake service continues polling during worker deployments. A standby poller using the same store retries after ownership conflicts and takes over after lease expiry. Use a replicated store for independent hosts. Never run multiple unrelated pollers against the same bot.

The service checks journal health each minute, reports failures on stderr and warns after 20 hours without successful intake. Forward these messages to an alert service. Monitor the service externally too, since a dead host cannot send alerts. Empty polls update contact time. They prove nothing about earlier gaps. A long quiet period on webhooks can also trigger a conservative warning.

### Inspect and recover

Use the service identity, journal directory and credential. `node examples/durable-bot.mjs health` outputs redacted JSON. `inspect KEY` selects an update. `reconcile` runs eligible steps. `replay KEY` requeues exhausted work and reconciles. Run mutating commands only with the original registered handlers and permissions. No public replay endpoint is exposed. The same operations are available on `bot.recovery`. Use `wake()` after reconnects. Health includes intake time, offset, hashed chat/topic keys, highest seen and processed message IDs, oldest pending time, receipt status, unresolved replies and acknowledgement state. High-water marks can pass unfinished earlier work.

If all receivers were offline, a gap of 24 hours or more is recorded on resumed intake. Record shorter known outages with `await recovery.gap(from, to, { chat })`. Use `irrecoverable: true` for a documented loss. Message ID jumps alone create no gaps. Coverage is per interval and chat. Unknown means no proof, pending means a source is being scanned, and complete requires that source's explicit attestation. Without retained history, report the blind interval, investigate a protected archive or ask an operator to account for lost work. No bot can reconstruct missing Telegram data from an empty poll.

[The offline outage demo](../examples/outage-recovery.mjs) runs with `node examples/outage-recovery.mjs`. Its synthetic archive uses object identity for provenance. In production supply a separately authorized trusted archive through [HistoryOptions](../src/durability.d.ts). Supply explicit consent, credential, allowlist and gap key. Only request bounded pages of original structured updates within the missing interval. Use the overlap for stable page boundaries and cursor deduplication. Verify authenticity, original IDs, the latest edit and freshness, recheck current permissions, and query the prior effect ledger. The application must also enforce current authorization in middleware. Return a completeness assertion only for ranges the source actually covers. No first-install historical scan occurs. Never parse commands from logs. Telegram account history requires separately authorized user access. Bot credentials do not grant that access.

## Backend coverage

For Bot API transports use `new Bot(token, { api: client, durability })` with a client from `createClient({ token, backend, libraries, durability })`. Omit the api option for native. For account adapters use `createAdapter` with the initialized client and `new Anygram({ adapters, backend, durability })`. Set `durability.onUpdate(update, work)` and await `client.recovery.receive(update)` at the subscription boundary. Pass normalized TL updates with stable peer and message IDs. A subscription that acknowledges before calling Anygram cannot provide durable intake. For account replies use `work.intent('messages.sendMessage', { peer, message, random_id })` with a resolved authorized peer and persistent native random ID.

| Backend               | Anygram admission and recovery boundary               | Limit of evidence or control                               |
| --------------------- | ----------------------------------------------------- | ---------------------------------------------------------- |
| Native Bot API        | Bot polling, webhook, direct BotApi calls             | No lost-response lookup                                    |
| grammY                | Bot with grammy adapter, raw Bot API                  | External plugins and runner outside boundary               |
| Telegraf              | Telegraf facade or Bot with telegraf adapter          | SDK launch outside boundary                                |
| node-telegram-bot-api | TelegramBot facade or Bot with selected adapter       | Factory disables transport retries by default              |
| GramIO                | Bot with gramio adapter, named calls and uploads      | SDK upload metadata may appear in the URL                  |
| Wrappergram           | Bot with wrappergram adapter, named calls and uploads | No SDK retry or error suppression                          |
| Native MTProto        | call, callWithReceipt, runUpdates and cursor          | RPC receipt alone does not prove delivery                  |
| @mtproto/core         | mtproto adapter RPC, subscribed updates               | SDK connection retries opaque                              |
| GramJS                | gramjs raw and shared calls                           | Factory requests one attempt and zero flood sleep          |
| teleproto             | teleproto raw and shared calls                        | Same factory settings as GramJS                            |
| mtcute                | mtcute RPC and shared calls                           | SDK internals opaque                                       |
| TDLib/tdl             | callTdlib and normalized events                       | No raw TL RPC, pending send state needs later confirmation |

All managed requests share asynchronous admission. Pagination charges managed page requests. Arrays of media count as several messages. The initial estimates smooth writes per peer, budget 20 group messages per minute and reserve four of 30 broadcast slots per second for replies. No paid broadcasts are enabled. Server waits are persisted in milliseconds. Slow mode applies to the peer, other waits to method and destination. Health via `await client.pacing.health()` separates estimates, learned penalties, age, peak, cooldown, local throttles, observed 429s and skipped work. Recovery counters separate transient transport, server and flood failures, deferred writes and verified receipts. These are local observations. Internal SDK attempts are unknown. Disable SDK retry plugins and hidden sleeps where possible. Direct SDK objects, extended clients, SDK-managed pagination, background traffic and direct HTTP bypass Anygram controls.

## Migrating Hive Mind

Start with [the integration example](../examples/hive-mind.mjs). Keep command semantics, membership lookup, scheduling and the durable job index in the application. Route every managed call for a bot through the same account and journal. Use an explicit numeric `senderId` for an opaque application identity. Never reuse a namespace across different accounts.

### Authorize, claim and schedule

1. Check membership and topic permissions before calling `await ctx.delivery.claim(peerGroup)`. All cooperating bots must use the same private store and group name. Return on false. A logical claim includes the chat, topic, business connection, original message ID and edit revision. Different update IDs across bots are expected. Identical text in a new message is independent. An edit needs a stable edit timestamp on every peer.
2. Throw a transient error on inconclusive membership reads. An `AbortError` on a lookup is retryable. Use the error type `OPERATOR_CANCELLED` for an explicit stop. Shutdown, lease loss, queue refusal, unavailable history and failed setup have distinct recovery reasons. A permanent refusal stays visible. A peer can take over an expired reservation until the first effect or outbox commit pins ownership. A replacement replica then needs that same bot identity.
3. Schedule with `effect('schedule', enqueueOnce, lookup)`. Store the external idempotency key and original update key in the scheduler. Require a unique constraint on the former. Use `durability.authorizeDelivery(update, method)` to recheck current permissions before dispatch, including retries. A false result revokes delivery.
   After a restart, return `{ value }` from the scheduler lookup or
   `{ accepted: true, value }` from `reconcileWrite` with the server receipt.
   Only return `{ absent: true }` for proven absence. A string flag, an inherited
   property or both outcomes together leaves work uncertain. At e1b2942 the
   [restart probes](../tests/durable-work.test.js) demonstrated a second enqueue
   on `{ absent: 'false' }` and false acceptance on `{ accepted: 'no', value }`.
4. Open one status with `ctx.delivery.status('Scheduled')`. Save the returned key, equivalent to `String(ctx.update.update_id)`. If completion races the handler commit, retain the completion in the scheduler until the card is visible. After restart, call the same bot account's recovery API.

```js
await bot.recovery.updateStatus(job.updateKey, {
  revision: job.revision,
  text: job.report,
  compact: job.summary,
  url: job.url,
  final: job.done,
  cancel: job.cancelled,
});
```

Use increasing positive integer revisions. A false result means missing, stale or closed. True means queued. Check `health().receipts` for the applied revision and verified outcome. Use `defer: true` with periodic recovery to coalesce bursts. A final or cancellation closes the input. Progress, heartbeat, a catcher response and cancellation cannot fulfill a required result. The original send captures its ID and reply route. Subsequent updates only edit that message. Supply a compact plain rendering and HTTPS details link fitting 4096 UTF-16 units together. Oversize content or a definite formatting or length refusal can use that rendering. A deleted target remains unresolved. An unchanged edit requires matching previously verified content. Uncertain edits block subsequent revisions pending reconciliation. Continue using separate ordered `reply` or `intent` calls for ordinary multipart delivery.

### Check evidence and limits

Read the [Bot API response contracts](https://core.telegram.org/bots/api). A copy ID or inline boolean is limited acceptance. Only verified messages count toward verified reply totals. Telegram can omit an original after deletion. Missing required evidence stays unresolved. For native albums preserve each [random ID mapping](https://core.telegram.org/constructor/updateMessageID) and returned message. For tdl use `client.callTdlib(method, params)`, retain the authenticated event stream and supply the [send success update](https://core.telegram.org/tdlib/docs/classtd_1_1td__api_1_1update_message_send_succeeded.html) as the accepted value from `reconcileWrite`. Match the pending local ID and chat before treating its new message as confirmed. If the source lacks such evidence, hold for investigation.

The [grammY retry plugin](https://grammy.dev/plugins/auto-retry) handles server waits and can retry network and server errors. Disable overlapping retry layers. Those errors may follow a successful write. Preserve typed pre-send evidence and `retry_after`. After exhaustion one automatic review is scheduled after `recheckMs` (default one hour), respecting the server deadline. Inspect before invoking `replay`. Use the optional `durability.trace(entries)` callback to collect failed-attempt diagnostics when a worker releases the receipt. It is disabled by default. Recovery diagnostics include stage, hashed stream, operation, attempt, retryability, effect certainty, reason and receipt key. Keep raw SDK errors and journal contents out of logs.

For /limits use `health().limits.scopes` on recovery. Each scope exposes `second` and `minute` with request counts and weighted messages. Broadcast usage and peak use a second. Other summaries use a minute. Samples exactly a window old expire. Compare `windowMs` with `estimateWindowMs` before displaying estimates. Include server wait, age, remaining cooldown, local delay, skips and retry reason. SDK attempts remain unknown. Paid sending requires explicit `allow_paid_broadcast: true` on a supported request. Never probe by flooding.

### Import, inspect and reverse a cutover

Freeze legacy dispatch, drain in-flight writes and preserve an immutable backup. Use one intake cursor. Put the legacy consumer behind the same writer check with `durability.consumer: 'legacy'` and transfer from the initial writer `anygram` before overlapping workers. Direct SDK writes bypass this fence. Normalize trusted records into [MigrationSnapshot](../src/durability.d.ts). For example, for two parts with the second definitely unsent:

```js
const snapshot = {
  version: 1,
  offset: nextConfirmedOffset,
  offsetAt: lastNonemptyBatchTime,
  records: [
    {
      update,
      state: 'processed',
      replies: [
        { method: 'sendMessage', params: first, value: confirmed },
        { method: 'sendMessage', params: second, status: 'pending' },
      ],
      effects: [{ name: 'schedule', key: job.key, status: 'done', value: job }],
    },
  ],
};
const preview = await recovery.importWork(snapshot, { dryRun: true });
if (preview.conflicts.length) throw new Error('Inspect conflicting records');
const applied = await recovery.importWork(snapshot);
if (applied.conflicts.length) throw new Error('Concurrent import conflict');
if (!(await recovery.transfer('legacy', 'anygram')))
  throw new Error('Writer changed');
```

- Import unhandled updates as `pending`, skipped work as `filtered` and deduplication tombstones as `retired`. Use `processed` for committed handlers. Keep original edits and structured attachments. Save uncertain replies as `uncertain` and unknown external effects as `started` with their original keys. Only provide a verified original status send for `card`, with part index, revision and closed state. Restore `ack` with the matching part, token, status, due time and remaining reminder count.
- Use absolute milliseconds for `offsetAt`, `created`, gaps and cooldown deadlines. Only advance the offset through an entirely accounted-for batch. Preserve the original observation time across imports. Without `offsetAt`, a legacy snapshot uses `created` or assumes a fresh handoff if both timestamps are missing. Omit old or unverified offsets. Cooldowns merge conservatively before the work transaction. If interrupted, repeat the identical snapshot in the same field order. Existing rows retain newer delivery state. Resolve conflicts against the authoritative ledger. The smaller `importReceipt` API still accepts completed work.
- Compare `seen`, `processed`, holes, accepted sends, verified replies and acknowledgements independently. Report blind intervals even after successful polling. Bot API retention is at most 24 hours. Verified archive backfill needs separately authorized, attested coverage of each gap. Missing callbacks or unavailable historical data may be irrecoverable.
- For rollback drain the new worker, call `transfer('anygram', 'legacy')` and check for true before restarting the old consumer. Keep the shared journal, external uniqueness index and all newer receipts. Never restore a stale offset over a live deployment.

### Adoption gate

Use `client.capabilities()` version 1 to check the selected adapter's raw and high-level operations. Unsupported routes raise `UnsupportedError` with version, operation and backend when known. Bot middleware, polling and webhooks require a Bot API path. Account transports use authorized native updates. Evaluate SDK-specific features against the exact deployed versions.

| Contract                                                                                                   | Offline evidence in the repository                                                                    |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Verification, cancellation, exhaustion, status revisions, peer claims, saturation, imports and rollback    | `tests/durable-migration.test.js`                                                                     |
| Polling, webhook, delayed membership, partial attachments, verified backfill, outages and acknowledgements | `tests/durable-work.test.js` and `node examples/outage-recovery.mjs`                                  |
| All twelve transports, lost confirmations, supported operations and explicit unsupported paths             | `tests/durable-adapters.test.js` on Node, Bun and Deno                                                |
| Crash boundaries, interruption, disk-full faults, contention, timer, poll and reply latency                | `node experiments/durable-crash.mjs` and `node --max-old-space-size=192 experiments/durable-load.mjs` |

These use simulated transports. [PR #11](https://github.com/link-foundation/anygram/pull/11) resolved the first-publication blocker. The scoped @link-foundation/anygram 0.6.1 artifact corresponds to commit 1302785ac9ce4f880ac8deefe9af1a87f2b288fa. For each upgrade verify the Changesets version, registry integrity, public installation and provenance through the release workflow and [npm signature verification](https://docs.npmjs.com/verifying-registry-signatures/). Never use the unrelated unscoped package.
