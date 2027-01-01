# Candidate packages and command line

## Install from the reviewed checkout

The [scoped npm release](https://www.npmjs.com/package/@link-foundation/anygram) at 0.6.1 predates the CLI. A minor Changeset prepares the JS release. Python and Rust use the proposed 0.7.0 version. The Go module needs a corresponding `go/v0.7.0` tag. On 2026-12-31 the [PyPI project endpoint](https://pypi.org/pypi/anygram/json), [crate index](https://index.crates.io/an/yg/anygram) and [Go submodule proxy](https://proxy.golang.org/github.com/link-foundation/anygram/go/@v/list) returned 404. Names and publication rights remain unverified. An unrelated package with a matching name must never be substituted.

Run `node experiments/package-consumer.mjs --all-runtimes` after `npm ci --ignore-scripts` with Node, Bun, Deno and Python on Linux. The [consumer check](../experiments/package-consumer.mjs) installs the integrity-pinned npm 0.6.1 release, the freshly packed candidate and then 0.6.1 again. The candidate keeps its checkout version until Changesets runs. The test distinguishes it by the tarball digest, CLI and snapshot export. Each [isolated process](../experiments/package-replay.mjs) checks the baseline exports and reopens its runtime's journal. Redeliveries must produce no repeat handler call or reply. The next command must still work. The first installation can fetch the pinned release. Subsequent installations run offline. Repeat after publication with the released artifacts before production cutover.

The [portable workflow](../.github/workflows/portable.yml) checks three other candidate artifacts on Linux. Use a clean checkout with a fresh temporary directory as `dest`. Each script prints the SHA-256 of its artifact.

- Run `experiments/package-wheel.sh "$dest"` from an active Python virtual environment. Install the wheel with `python -m pip install -r python/requirements.lock "$dest"/anygram-*.whl` and run `python -I python/test_anygram.py Contracts.test_methods`. CI reuses that wheel for optional SDK checks.
- After running the Go suite to cache the locked dependencies, run `experiments/package-go.sh`. It builds a ZIP from the committed module and license, serves it through a temporary file proxy and runs an [external consumer](../experiments/go-consumer.go). Only the unpublished module is exempt from the public checksum lookup. The temporary module cache is discarded. The synthetic tag cannot establish ownership or public availability.
- Run `experiments/package-crate.sh "$dest"`. The script checks the crate's revision and lockfile. From the extracted `anygram-0.7.0` directory run `cargo test --locked --all-features -j 1`. CI supplies the absolute browser helper paths and includes the ignored bridge test in the same build.

Run from the checkout on a private machine. Use current Node 24 for the command and the runtime matrix in the release workflow for the JS library.

```sh
npm ci --ignore-scripts
export ANYGRAM_TEST_HELPER="$PWD/experiments/web-helper.mjs" ANYGRAM_TEST_SECRET=fixture
node experiments/web-bridge.mjs
dest=$(mktemp -d)
npm pack --ignore-scripts --pack-destination "$dest"
(cd "$dest" && npm install --ignore-scripts ./link-foundation-anygram-*.tgz && node_modules/.bin/anygram doctor)
python3 -m venv "$dest/venv"
"$dest/venv/bin/pip" install -r python/requirements.lock ./python
"$dest/venv/bin/python" -I python/test_anygram.py
"$dest/venv/bin/python" -I python/test_download.py
"$dest/venv/bin/python" -I python/test_records.py
(cd go && go test ./...)
(cd rust && cargo test --locked --all-features -j 1 -- --include-ignored)
```

For a separate Go project use `go mod edit -replace github.com/link-foundation/anygram/go=/absolute/path/to/anygram/go` and require the module locally. Rust consumers can add a path dependency with `cargo add --path /absolute/path/to/anygram/rust`. Python requires 3.11 or later and httpx. The Go package requires Go 1.26.11 or later for the pinned Telego module. The HTTP client uses the standard library. Rust uses reqwest with native TLS, serde_json and futures. Linux build hosts need OpenSSL development headers and pkg-config. JS adapters remain optional. Browser Commander and a browser engine belong to the host. No SDK requires the Anygram CLI for ordinary requests.

### Standalone command

After `npm ci --ignore-scripts` in a clean checkout, run `python3 scripts/build-cli.py` with Python 3.11+ and [Bun 1.5.0](https://github.com/oven-sh/bun/tree/9749a871ac9f4fec0bc51eea60116890314e5e37) on PATH. The build uses the host architecture. The full workflow targets x64 Linux, Intel macOS and Windows. The executable embeds Bun, the native CLI, its journal worker and production JS dependencies. Browser operations still need an explicitly configured helper. The archive also includes the licenses, dependency notices and a Links Notation manifest identifying the tested source before the release version commit. See the bundled Bun license for WebKit rebuild instructions. To change the runtime, build the linked Bun revision with your changes and replace the compiler on PATH for a private rebuild.

The build checks the archive and runs the extracted command from an isolated directory with synthetic profile data. It verifies doctor, capabilities, environment isolation, a dry run, refused writes and a worker-backed journal read. No Telegram credentials or installed Node runtime are needed to run the executable. For example, on Linux x64 after building or obtaining both files from a trusted release, use a new empty directory for each version.

```sh
cd dist
sha256sum -c anygram-linux-x64.zip.sha256
dest=$(mktemp -d)
unzip -q anygram-linux-x64.zip -d "$dest"
(cd "$dest" && ./anygram doctor --format json)
```

Use `shasum -a 256 -c` on macOS. On Windows compare `Get-FileHash -Algorithm SHA256` with the sidecar, extract with `Expand-Archive` and run `.\anygram.exe doctor --format json`. Check the revision and executable hash against a trusted build before granting account access. Checksums alone do not establish publisher identity. Keep the previous executable and a private backup of the closed profile directory for rollback. Stop the active process before switching versions and reconcile pending requests before restarting. Never start two writers or replay an old cursor from backup automatically.

The main release job requires all three archives and checksum files from the same workflow. It checks contents, target, revision and hashes before versioning and attaches the files to the GitHub release. PR checks only produce candidates. Published binary installs and upgrades remain unverified.

### Native Bot API calls

These fragments make an authenticated read only. The caller supplies a token privately. Disable HTTP wire logging in every runtime. A token occurs in the URL required by Telegram.

```js
import { createClient } from '@link-foundation/anygram';
const client = await createClient({ token, backend: 'native' });
const me = await client.getMe({ signal });
```

```python
from anygram import Bot

async def identity(token):
    async with Bot(token) as bot:
        return await bot.methods.get_me()
```

```go
// Import github.com/link-foundation/anygram/go as anygram.
func identity(ctx context.Context, token string) (json.RawMessage, error) {
    client, err := anygram.NewBot(token, nil)
    if err != nil { return nil, err }
    defer client.Close()
    return client.Methods().GetMe(ctx, nil)
}
```

```rust
async fn identity(token: String) -> Result<serde_json::Value, anygram::Error> {
    let mut bot = anygram::Bot::new(token)?;
    bot.methods().get_me(serde_json::json!({})).await
}
```

The named interface covers all 194 methods in the [10.5 inventory](case-studies/issue-17/bot-api.lino). In JS use `await new BotApi({ token }).methods.getMe({}, { signal })` or `ctx.api.methods.getMe()`. See the [typed widget example](../examples/typed-bot-checked.ts). The older positional methods, raw calls and pinned model declarations remain available.

Run `node scripts/generate-bot-bindings.mjs --check` to check the generated bindings, all 426 TypeScript model declarations and [shared cases](../contracts/bot-methods.lino). Each row names the HTTP method, expected result category and unconditionally required fields. The categories are true (1), integer (2), string (3), object (4), array of objects (5), message object or true (6) and single outgoing message (7). A missing or null required field fails locally. Every named `getMe` binding also requires `is_bot` to be true and `id` to be a positive integer below 2^52. Use the raw call interface for unverified response data. Unexpected results leave writes uncertain. Reconcile them before retrying. Use higher-level receipt checks for sender, reply and rendered entity evidence.

Named [sendMessage](https://core.telegram.org/bots/api#sendmessage) calls require a chat except for ephemeral callback replies with a callback query ID and no receiver ID. Supply the ephemeral parameters as an object. For an addressed send the [shared receipt cases](../contracts/send.json) check a positive server message ID, the numeric chat ID or matching username, business connection, forum thread and direct message topic. Prefer the numeric ID because usernames can change hands. Plain text must match exactly. When using a parse mode, verify the rendered text and entities separately. Ephemeral callback replies only check the outer result shape. Telegram can ignore the chat ID in that mode and there is no delivery guarantee.

The [lookup cases](../contracts/lookup.json) exercise the named methods on every route. A [getChat](https://core.telegram.org/bots/api#getchat) result must match the signed ID or the requested username, including active aliases. A [getChatMember](https://core.telegram.org/bots/api#getchatmember) result must identify the requested user. It does not echo the chat, so it cannot independently prove the peer. A [business connection](https://core.telegram.org/bots/api#getbusinessconnection) ID must match exactly, including case. A [file](https://core.telegram.org/bots/api#file) must include nonempty file and unique IDs. Multiple file IDs can identify the same file. Compare a previously recorded unique ID before using the result as evidence of file identity.

The [result rules](../contracts/mutations.lino) specify a method, result field, expected value or type, and optionally the request field it must match. The generator checks both field types against the pinned schema before emitting tables for each language. The `self` path validates a scalar result and `each` checks the specified field on every list item. An empty list is valid. An optional inline message ID can be absent. An explicit null or empty string fails validation. Regenerate with `node scripts/generate-bot-bindings.mjs`. The [158 cases](../contracts/mutations.json) run through all named transports. For example, [revoking an invite](https://core.telegram.org/bots/api#revokechatinvitelink) requires the same invite link and a true revocation flag, while [editing a story](https://core.telegram.org/bots/api#editstory) requires the requested story ID and a valid peer. A different result leaves the write uncertain. Reconcile before retrying. The invite lacks an independent chat ID, and the story cannot establish the business connection by itself. A positive expiration timestamp on a prepared message does not establish that it is still usable.

The same routing checks cover all [22 other single-message sends and forwards](../contracts/outgoing.json). A plain caption must match when supplied. Forwarding checks the destination, which can differ from the source chat. A matching peer alone cannot prove file contents or forwarding provenance.

For [copyMessages](https://core.telegram.org/bots/api#copymessages) and [forwardMessages](https://core.telegram.org/bots/api#forwardmessages) supply 1–100 positive source IDs in strictly increasing order. Single copies and forwards require one positive source ID. Telegram can skip messages or [schedule a message with ID zero](https://core.telegram.org/bots/api#messageid). The checked methods require one distinct positive server ID per input. An incomplete response leaves the operation uncertain. Do not replay the batch. If you need partial IDs, select the raw interface before sending and reconcile with the destination. MessageId alone cannot prove the source mapping or destination.

For [albums](https://core.telegram.org/bots/api#sendmediagroup) supply an array of two to ten media objects. The reply must contain one message per input with matching destination and plain captions, distinct server message IDs and one nonempty group ID. [Checklist edits](https://core.telegram.org/bots/api#editmessagechecklist) require the target chat, message and business connection. Compare the returned checklist contents separately.

For the seven named methods returning [Message or True](https://core.telegram.org/bots/api#editmessagetext), choose one target. Use a nonempty `inline_message_id` for inline edits. Only true confirms that request. Otherwise supply `chat_id` and a positive integer `message_id`. The returned message must match both and the business connection. Supplied plain text and captions are compared without rendering. The [edit cases](../contracts/edit.json) check that invalid target combinations make no call. A matching response does not verify markup, media contents, location or game scores.

These tests send synthetic values to isolated transports. They check names, field presence and outer result types. They cannot establish nested model validity, conditional requirements, permissions, actual uploads or live acceptance. When a file is already on Telegram, pass its opaque ID where the operation allows it. For new files follow the multipart instructions below.

Wire integers outside JavaScript's safe range arrive as decimal strings in native Bot API responses and raw webhook bodies. This keeps unknown identifiers intact when written to a JSON journal. Supply large IDs as strings or bigint. An object already decoded by middleware may have lost precision. The webhook adapters reject unsafe numeric values in those objects. Python keeps integer values, Go exposes the original JSON result, and Rust uses arbitrary-precision serde_json numbers. All four HTTP readers reject malformed UTF-8.

Python `updates()`, Go `Listen` and Rust `updates(offset)` fetch up to 32 updates at a time. Persist each result before advancing. These transports bound JSON responses to 4 MiB and allow one request at a time. Use task cancellation, a cancelled context or drop the future respectively. Close the Python context, close the Go client or drop the Rust owner. The caller owns retries, reconciliation and persistent offsets. Keep a timestamp with each committed cursor. Start at zero when the age is unknown or at least 24 hours. A supplied offset is assumed fresh. Within a stream the pollers [expire positive offsets](durability.md) based on the last nonempty batch. The [shared fixture](../contracts/polling.lino) records elapsed milliseconds, expected request offset and any returned IDs. A disconnected request can have taken effect. The JS durability layer is described [separately](durability.md). MTProto, rich adapter styles, full durable delivery, streaming uploads and CLI packaging across all languages remain incomplete.

#### Uploading a file

Pass a file value on the named interface to use [multipart/form-data](https://core.telegram.org/bots/api#sending-files). For example, the following calls change a chat photo. Use only an authorized chat where the selected bot can perform that operation. Obtain `data` from a trusted file and check its size before reading it into memory.

```js
await api.methods.setChatPhoto(
  { chat_id, photo: { data, filename: 'chat.jpg' } },
  { signal }
);
```

```python
from anygram import Upload
await bot.methods.set_chat_photo(chat_id=chat_id, photo=Upload("chat.jpg", data))
```

```go
result, err := client.Methods().SetChatPhoto(ctx, map[string]any{
    "chat_id": chatID, "photo": anygram.Upload{Filename: "chat.jpg", Data: data},
})
```

```rust
let photo = anygram::Upload {
    field: "photo".into(), filename: "chat.jpg".into(), data,
};
let result = bot.methods().set_chat_photo((serde_json::json!({"chat_id":chat_id}), [photo])).await?;
```

For a nested album, JS accepts file values directly in the media array. In Python, Go and Rust put the reference `attach://file0` in the array and pass the upload at the top level under `file0`. Use unique field names for each file. [The shared fixture](../contracts/upload.json) exercises chat photos, sticker uploads and an album with an existing ID and new bytes. Each test inspects filenames, binary content and the serialized fields locally.

The three new bindings accept at most 1,000 nonempty in-memory files and 64 MiB of file data in total. Telegram may impose smaller limits. Use simple ASCII basenames starting with a letter, digit or underscore, followed by letters, digits, dots, hyphens or underscores, up to 255 characters. Field names use letters, digits and underscores, start with a letter or underscore and are limited to 128 characters. Go buffers the encoded body. Cancellation after dispatch can leave a write uncertain.

For opt-in JS serialization use `new TlCodec({ registry: layer239 })` with both imports from `@link-foundation/anygram/tl`. The default stays on 232. Verify the negotiated layer, transport and live peer separately.

### Ambiguous Bot API responses

All four native clients check the [Bot API envelope](https://core.telegram.org/bots/api#making-requests) before interpreting results. A successful response needs HTTP 200, boolean `ok` set to true, a result and no error code. Failures need `ok` set to false, an integer error code and no result. When present, `parameters` must be an object and `retry_after` an integer in the supported range of 0 to 2,147,483,647 seconds.

Each native decoder rejects duplicate fields at any depth, including names that match after JSON unescaping. Raw JavaScript webhook bodies and the guarded Go HTTP transports use the same checks. Middleware and SDKs that supply decoded objects may already have discarded repeated keys. A malformed envelope or a server error leaves writes uncertain. A provider refusal requires a matching 4xx HTTP status or a complete HTTP 200 response. A redirect, partial response or conflicting 4xx status cannot establish that a retry is safe. Even a valid retry delay in an HTTP 502 response with Bot API code 429 only tells the caller how long to wait. Reconcile the earlier write before sending it again. JavaScript exposes both `httpStatus` and the SDK-compatible `error_code` on provider errors. The [shared cases](../contracts/envelopes.json) exercise both contradictory responses and ordinary refusals.

### Bounded bot file downloads

The four native bot clients call [getFile](https://core.telegram.org/bots/api#getfile) with an opaque file ID, then fetch its relative path on the configured server. Telegram documents a 20 MB cloud download limit. A larger local byte budget does not raise that limit. The [grammY files plugin](https://grammy.dev/plugins/files) also exposes a URL and [aiogram](https://docs.aiogram.dev/en/latest/api/download_file.html) accepts file destinations. Here the client keeps credential-bearing URLs private and the application controls where bytes go.

| Client     | Operation                                                                                                                                                                       | Cancel                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| JavaScript | `await client.downloadTo(id, async (chunk, active) => sink.writeFile(chunk, { signal: active }), { maxBytes, signal })` with a Node FileHandle                                  | Abort the supplied signal. Each callback receives the combined signal including the request deadline. |
| Python     | `await bot.download_to(file_id, write_chunk, max_bytes=limit)` with an async function accepting bytes                                                                           | Cancel and await the task.                                                                            |
| Go         | `n, err := client.DownloadTo(ctx, id, writer, limit)` with an io.Writer                                                                                                         | Cancel the context. A blocking sink must also observe cancellation.                                   |
| Rust       | `let mut chunks = Box::pin(bot.download(id, limit).await?);` then `while let Some(chunk) = chunks.try_next().await? { consume(chunk).await?; }` with futures_util::TryStreamExt | Drop the stream or in-flight future.                                                                  |

Use a nonnegative byte limit below 2⁵³. JS defaults to 64 MiB and retains the buffered `downloadMedia` method. Discard all partial output on cancellation, sink failure, unexpected length or any other error. Commit only after the transfer returns successfully or the Rust stream ends cleanly. The sink must yield control and finish each write before asking for more. A missing size and missing HTTP length leave only transport EOF as evidence of completeness. The [four-byte fixture](../contracts/download.json) checks byte order, rejection of oversized or truncated bodies, path validation and cancellation at the halfway point. Absolute local server paths remain separate from remote file downloads. JS `getFileLink` continues to support explicit local paths.

### Optional Bot API SDKs

These bindings accept a caller-owned SDK instance or HTTP transport. Each exposes identity and text sending. The host controls polling, credentials, middleware, logging, timeout and teardown. Disable SDK retries and wire logging. A cancellation during a write or an unexpected response requires reconciliation.

| Runtime | Install from this checkout                                                           | Select adapter                                                                          | Isolated test                                                             |
| ------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Python  | `pip install -r python/requirements.lock -r python/aiogram.lock './python[aiogram]'` | `from anygram.aiogram import Aiogram` then `Aiogram(sdk)`                               | `python -I python/test_aiogram.py`                                        |
| Python  | `pip install -r python/requirements.lock './python[ptb]'`                            | `from anygram.ptb import PythonTelegramBot` then `PythonTelegramBot(sdk)`               | `python -I python/test_ptb.py`                                            |
| Python  | `pip install './python[telebot]'`                                                    | `from anygram.telebot import PyTelegramBot` then `async with PyTelegramBot(sdk) as bot` | `python -I python/test_telebot.py`                                        |
| Go      | Import `github.com/link-foundation/anygram/go/gotelegram`                            | `gotelegram.New(token, transport)`                                                      | `cd go && go test ./gotelegram`                                           |
| Go      | Import `github.com/link-foundation/anygram/go/gotgbot`                               | `gotgbot.New(token, transport)`                                                         | `cd go && go test ./gotgbot`                                              |
| Go      | Import `github.com/link-foundation/anygram/go/gotg`                                  | `gotg.New(token, transport)`                                                            | `cd go && go test ./gotg`                                                 |
| Go      | Import `github.com/link-foundation/anygram/go/telego`                                | `telego.New(token, transport)`                                                          | `cd go && go test ./telego`                                               |
| Go      | Import `github.com/link-foundation/anygram/go/tgbotapi`                              | `tgbotapi.New(token, transport)`                                                        | `cd go && go test ./tgbotapi`                                             |
| Rust    | Add the `teloxide` feature on the path dependency                                    | `anygram::teloxide::Teloxide(sdk)`                                                      | `cd rust && cargo test --locked -j 1 --features teloxide --test teloxide` |

[SDK comparison](../contracts/sdk.lino) uses the same [Bot API JSON](../contracts/bot-wire.json) for aiogram 3.34.0, python-telegram-bot 22.8, pyTelegramBotAPI 4.38.1, go-telegram/bot v1.33.0, gotgbot v2.0.0-rc.37, go-tg v0.18.0, telego v1.14.0, tgbotapi v5.5.1 and teloxide-core 0.13.0. Each binding exercises eight fixture scenarios including a successful send, a seven-second flood wait, the wrong destination, getMe and a different text in the correct chat. The last three responses carry a human account, a zero ID or an ID outside the [BotFullInfo range](https://core.telegram.org/bots/api#botfullinfo). The typed SDK bindings and CLI bot `whoami` reject those identities. For the same check in native code use JS `await api.whoAmI()`, Python `await bot.get_me()`, Go `client.GetMe(ctx)` or Rust `bot.get_me().await`. These calls preserve additional provider fields. Raw calls still expose the provider result. At 3a90187 the three native packages and adapters accepted that last result. Each binding now treats a peer or plain text mismatch as an uncertain write. Each original SDK returns the parsed message in both mismatch cases. The fixture makes ten local calls per SDK including those two direct comparisons. The [gotgbot release](https://github.com/PaulSonOfLars/gotgbot/releases/tag/v2.0.0-rc.37) targets Bot API 10.3. Its MIT-licensed Go module uses the standard library. Pass an initialized `*gotgbot.Bot` with redirects and retries disabled in its HTTP client. The adapter calls its context methods and retains its native User and Message types. Importing the base Anygram package does not load any of the Go SDKs. The aiogram and python-telegram-bot adapters disable inherited markup. The pyTelegramBotAPI adapter refuses inherited defaults. The [python-telegram-bot release](https://pypi.org/project/python-telegram-bot/22.8/) declares LGPL-3.0-only. CI verifies the optional wheel against [its hash](../python/ptb.lock). Enter the SDK's async context before wrapping it. The test uses ExtBot with an HTML default and accounts separately for the getMe call during initialization and a cancelled send. Set `PTB_TIMEDELTA=true` before launch to opt into duration objects and avoid the SDK's deprecation warning for integer retry delays. Both representations are accepted. A migration error leaves the original target unchanged. The native Python method accepts an explicit parse mode. In that case Telegram renders the text and the method cannot verify its content by direct comparison. Use the raw method for markup and independently verify the rendered message before recording delivery. These are synthetic responses. The experiment establishes neither a server defect nor a confirmed delivery. The SDKs expose different provider errors. When status is lost the adapter preserves uncertainty instead of inferring a safe retry.

For Python, the aiogram adapter keeps the stock aiohttp session, middleware and multipart encoder while limiting each dispatch to one POST. It disables redirects and checks up to 4 MiB of response data before SDK conversion. With python-telegram-bot 22.8, leave HTTPX redirects disabled for **both** the normal and polling pools. Anygram rejects a redirect-enabled pool before using it. SDK initialization and custom session implementations remain under the caller's control. Disable redirects and automatic write retries there too.

### Selecting the JavaScript transport

Select an installed backend up front. Use `grammy`, `telegraf`, `gramio`, `wrappergram` or `node-telegram-bot-api`. Run `node --test tests/bot-sdk-methods.test.js` to check all named bindings against a local HTTP fixture.

```js
import { Bot, createClient } from '@link-foundation/anygram';

const backend = 'grammy';
const api = await createClient({
  token,
  backend,
  native: false,
  libraries: [backend],
});
const bot = new Bot(token, { api });
const identity = await bot.api.methods.getMe();
```

Install [GramIO 0.15.3](https://www.npmjs.com/package/gramio/v/0.15.3) separately for `backend: 'gramio'`. Its `clientOptions.api.baseURL` includes the final `/bot`. When injecting an instance use `createAdapter('gramio', new GramioBot(token, gramioOptions(options)))` with `Bot` imported as `GramioBot` from `gramio` and `gramioOptions` from Anygram. The factory applies these options automatically. They disable the formatting plugin and combine the SDK fetch signal with each request's deadline. Do not enable SDK debug logging, request URL logging or automatic retries. On Node and Deno GramIO puts non-file upload fields, including captions and recipient identifiers, in the query string. Use the native route for sensitive uploads. Anygram rejects multipart webhook setup before reading a certificate.

Install [Wrappergram 2.1.0](https://github.com/gramiojs/wrappergram/tree/v2.1.0) separately for `backend: 'wrappergram'`. Its `clientOptions.baseURL` includes the final `/bot`. If using a different suffix, supply `fileOptions.apiRoot` explicitly for file links. The factory installs `wrappergramUploads` before caller middleware. When passing your own Telegram instance to `createAdapter`, put that exported function first in its `middlewares` list. It sends the entire multipart payload in the body. Keep automatic retry middleware disabled. Anygram rejects the SDK-only `suppress` option so that errors always reach recovery. The SDK owns JSON response decoding.

[Telegraf 4.16.3](https://github.com/telegraf/telegraf/issues/2111) can stall after sending the first multipart fragment on Node 26. Its underlying sandwich-stream reads once per readable event and can leave buffered bytes behind. Use Node 24 for this release and run `node experiments/telegraf-named.mjs`. On Node 26, `bash experiments/telegraf-upload.sh` checks the [pinned upstream fix](https://github.com/telegraf/telegraf/commit/0d55618dc29708ea1df615f1ce4008fe78671cbc) in an isolated build. This also passed on Bun and Deno with the upstream build. It leaves the npm installation untouched. To use that SDK explicitly, pass its Telegram instance to `createAdapter('telegraf', { telegram })` as in the [verification program](../experiments/telegraf-named.mjs). Recheck the published encoder when a release incorporates that commit. Never submit again through a different transport after a timeout.

#### Redirects and delivery

Use a trusted endpoint that accepts POST requests directly. A 307 can send a write to a second endpoint before the application sees a result. Native Bot API, native MTProto HTTP, the automatically constructed grammY and node-telegram-bot-api clients, GramIO with `gramioOptions` and Wrappergram requests disable redirects. Supplied clients and custom fetch implementations must enforce this policy themselves. A refusal after submission leaves the outcome uncertain.

Telegraf 4.16.3 on Node and Deno uses node-fetch. The factory gives each call a fresh agent selector that rejects a second hop. **On Bun 1.5.0 the published Telegraf 4.16.3 cannot guarantee this.** Bun's built-in node-fetch follows redirects without consulting the selector again. The legacy route remains available for compatibility with trusted endpoints. Request the fetch hook explicitly with `clientOptions.telegram.fetch` to fail before submission if the installed version cannot honor it.

For Bun with Telegraf, the [isolated upstream build](https://github.com/telegraf/telegraf/tree/4fb0a27b994cdc8e01148c333d772e7c1ced0631) supports custom fetch. Run `bash experiments/telegraf-upload.sh` with Node, Bun and Deno to compare it with the earlier upload fix. The [integration](../experiments/telegraf-redirect.mjs) provides a Telegram instance with an explicit fetch hook to `createAdapter`. Recheck the hook and remove the legacy agent selector once supported npm releases all honor fetch. This probe uses local fixtures with synthetic tokens.

### Selecting the Python transport

Use `bot.methods` on the native client, `Aiogram(sdk)`, `PythonTelegramBot(sdk)` or `PyTelegramBot(sdk)`. For example, `await bot.methods.get_chat(chat_id=-1001234567890)` returns the decoded JSON result. These named methods preserve extension fields. Keep the direct `send_message` for a typed plain-text receipt. [The shared tests](../python/test_sdk_methods.py) run 194 operations through the installed SDKs, inspect the prepared form parameters and check all three upload fixtures. Install all three Python extras to run `python -I python/test_sdk_methods.py`. Use JSON-compatible values, structured media lists and top-level `Upload` fields. aiogram generates attachment names. Its adapter binds each file reference once and leaves caption and text values alone. PTB and pyTelegramBotAPI retain the chosen file keys. All three omit optional nulls.

For [pyTelegramBotAPI 4.38.1](https://pypi.org/project/pyTelegramBotAPI/4.38.1/) (GPL-2.0, opt-in), create `sdk = AsyncTeleBot(token)` from `telebot.async_telebot` with default settings on a dedicated asyncio thread. Use one call at a time inside `async with PyTelegramBot(sdk) as bot`. Each call borrows the SDK's empty thread-local session slot and clears it on completion or cancellation. Do not share that thread with other TeleBot clients. The adapter rejects changed tokens, formatting defaults, proxies, debug logging, custom endpoints and automatic retries. The context owns its aiohttp session. The typed methods use AsyncTeleBot directly. Named methods use the pinned SDK's private request helper and multipart builder. Recheck that interface on upgrades.

[Upstream issue 2696](https://github.com/eternnoir/pyTelegramBotAPI/issues/2696) reproduces HTTP 502 with success JSON. A write stays uncertain in Anygram. Keep the bounded 4 MiB check and reject redirects and duplicate fields. Retire the upstream negative control in [test_telebot.py](../python/test_telebot.py) when the SDK itself rejects conflicting status. The fixtures exercise forms and responses without live delivery.

Run [the unmodified SDK probe](../experiments/python-sdk-forms.py) before upgrading dependencies. [aiogram 3.34.0](https://github.com/aiogram/aiogram/issues/2241) with aiohttp 3.14.5 omits a required zero-length `custom_title` from its form. The adapter keeps the string truthy during form assembly. Retire that change once the original form contains `custom_title=`. [PTB 22.8](https://github.com/python-telegram-bot/python-telegram-bot/issues/5508) with `ExtBot` defaults assumes each raw media record has a `parse_mode` attribute. Anygram enters the pinned SDK's private `_do_post` after default insertion. This retains the rate limiter and polling pool. Replace the binding once public dispatch accepts raw lists and existing endpoints without errors or warnings. Test both against the pinned SDKs after every upgrade.

### Selecting the Go transport

The native client, `gotgbot.New(token, transport)`, `gotg.New`, `telego.New` and `tgbotapi.New` expose through `Methods()` the [194 named operations](../contracts/bot-methods.lino). The [method tests](../go/methods_test.go) check required parameters, false, Unicode, the actual HTTP method path and response category through each transport. The [upload tests](../go/upload_test.go) inspect file bytes, filenames and album attachment references. The gotgbot adapter uses the SDK’s `RequestWithContext` and multipart writer even when no file is present. Optional null fields are omitted on multipart requests. For example, `methods.GetChat(ctx, map[string]any{"chat_id": int64(-1001234567890)})` returns an exact JSON result. The method layer checks the outer result category. Use the adapter’s direct `SendMessage` for the additional plain-text receipt check. Transport tests use synthetic response bodies and do not establish the SDK’s typed model support for Bot API 10.5 or live availability.

For go-telegram/bot, use `methods, err := gotelegram.NewMethods(token, transport)`. The [typed suite](../go/gotelegram/methods_test.go) exercises 193 public SDK methods and one [single-batch poll](../go/gotelegram/poll_test.go). Each poll uses a fresh SDK instance. It stops after one HTTP exchange even on failure, so it cannot advance the offset for the caller. Use a limit of 1–100 and timeout of 0–59 seconds. Save the batch before passing the next offset.

For a default menu lookup, [Telegram expects an omitted chat ID](https://core.telegram.org/bots/api#getchatmenubutton). The [v1.33.0 reproducer](../experiments/default-menu.go) prints `chat_id=null` when run from `go` with `go run ../experiments/default-menu.go`. The adapter strips only the injected null for this method. See [go-telegram/bot 354](https://github.com/go-telegram/bot/issues/354). Remove the exception when the unmodified SDK passes both the default and explicit ID cases in `TestDefaultMenu`.

The adapter checks the encoded multipart request before transmission. It restores explicit zero values, the polling limit, original attachment filenames and equivalent JSON formatting. It drops an unsolicited empty sticker set name on `deleteChatStickerSet`. Unknown options, unsupported union variants and lossy nested conversions fail locally. The adapter keeps the original JSON result alongside SDK decoding for exact numbers and extension fields. There is no native fallback. The existing `gotelegram.New` still offers the two typed operations.

Use `gotelegram.New` or `gotgbot.New` with a caller-owned transport or nil for the Go default. Construction issues no request. Both enforce a 60-second timeout, disable redirect following and validate the HTTP status and up to 4 MiB of response data before SDK decoding. For example, both underlying SDKs returned a successful account from an HTTP 502 response containing a valid `getMe` success body. The guarded clients reject this inconsistent result and preserve 429 retry timing. Run `go test -run 'TestEnvelope|TestSDK' ./gotelegram ./gotgbot` in `go` to check both paths. The existing `gotelegram.Adapter{SDK: sdk}` and `gotgbot.Adapter{SDK: sdk}` forms leave HTTP limits and envelope validation to the host. The adapter cannot recover a discarded status from a decoded SDK object.

The opt-in [tgbotapi v5.5.1](https://pkg.go.dev/github.com/go-telegram-bot-api/telegram-bot-api/v5@v5.5.1) package is MIT licensed, has no external Go dependencies and predates the current schema. The [binding](../go/tgbotapi/adapter.go) uses a per-call BotAPI with an explicit endpoint so creating the adapter makes no identity request. It attaches the Go context at the SDK's HTTP boundary. Typed calls use `GetMe` and `Send` with `NewMessage`. Named methods use `MakeRequest` or `UploadFiles` and preserve raw JSON fields. The transport checks each response before SDK decoding. The [isolated comparison](../go/tgbotapi/adapter_test.go) includes cancellation during multipart transfer.

The MIT-licensed [telego v1.14.0](https://github.com/mymmrac/telego/tree/43843bde810c0fd2bab9d0a620ce0c271d2961a9) binding uses the SDK's typed `Bot.GetMe` and `Bot.SendMessage` with JSON. The generated methods use its multipart constructor and HTTP caller. The SDK validates a numeric prefix and a 35-character token suffix. Supply a caller-owned transport without retries or nil for the default. The binding disables SDK logging and redirects, limits HTTP responses to 4 MiB, checks the Telegram envelope before decoding and closes the upload pipe on every return. It shares these response checks and a 60-second HTTP deadline with go-tg. The base package only loads the optional SDK when the application imports the binding.

The MIT-licensed [go-tg v0.18.0](https://github.com/mr-linch/go-tg/releases/tag/v0.18.0) binding uses the SDK’s fluent `GetMe` and `SendMessage` calls. The named methods use `tg.Request` with URL-encoded fields or multipart files. Supply a caller-owned Go HTTP transport or nil for the default. Use a transport without retries. The wrapper disables redirects. Calls use the original HTTP context and a 60-second HTTP deadline.

The [upstream regression probes](../experiments/go-tg-response_test.go) use a synthetic Doer. From `go`, run `go test -run TestNull ../experiments/go-tg-response_test.go` and repeat with `TestCancel`. On v0.18.0 these deliberately reproduce [a null response panic](https://github.com/mr-linch/go-tg/issues/178) and [a blocked upload worker](https://github.com/mr-linch/go-tg/issues/179). Run `go test ./gotg` for the protected path. The adapter checks the 4 MiB envelope before SDK decoding and finishes encoding multipart data in memory before HTTP dispatch. Cancellation during encoding waits for the bounded file input to drain. Budget for both the original and encoded bytes. Retire the extra buffering after the corresponding probes pass and retain the HTTP status, size and cancellation checks.

### Selecting the Rust transport

Enable the `teloxide` feature and use `anygram::teloxide::Teloxide::new(token)?` for a 60-second timeout, no proxy, no transport retries and rejection of redirects. For a trusted local Bot API server, set `.with_api_url(url)` before first use. Wrapping a configured `teloxide_core::Bot` as `anygram::teloxide::Teloxide(sdk)` keeps the caller's HTTP policy. Reject redirects as errors there too. Merely stopping redirects can let the SDK parse their bodies as successful responses. Keep the direct typed methods for `Me` and `Message`. For JSON results call `adapter.methods().get_chat(serde_json::json!({"chat_id":42})).await?`. The adapter uses the SDK's JSON and multipart request builders. Its file identifiers replace attachment references inside media lists while literal captions stay intact. SDK parsing can discard duplicate JSON keys and HTTP status information. A failure never selects another transport. Run `cargo test --locked -j 1 --features teloxide --lib` from `rust` to exercise both routes with the same local HTTP fixtures.

## Interchange records

Read one complete UTF-8 line, removing the line terminator only. Choose compact Links Notation by default and JSON only when the sender explicitly selected it. The [Lino fixture](../contracts/record.lino) and [JSON line](../contracts/record.jsonl) encode the same graph. Keep credentials and session data outside either form. Base64 provides no confidentiality.

| Runtime | Decode and encode                                                                                                                                                   | Representation                                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JS/TS   | Import `decodeRecord` and `encodeRecord` from `@link-foundation/anygram/records`. Pass the format as the second argument.                                           | Objects and arrays preserve identity. Use bigint, Uint8Array, undefined and byte-backed InputFile.                                                                          |
| Python  | Import `decode_record` and `encode_record` from `anygram.records`. Pass the format as the second argument.                                                          | Use dict, list, bytearray, File, UNDEFINED and Integer. Integer preserves a bigint tag even on small values. Ordinary integers outside the safe range acquire the same tag. |
| Go      | Use `anygram.DecodeRecord(line, "lino")` and `anygram.EncodeRecord(value, "json")`. Both return a value and an error.                                               | Use RecordObject fields in insertion order, json.Number and tagged []any slices. RecordBytes constructs the bytes tag.                                                      |
| Rust    | Import `decode_record`, `encode_record` and `Format` from `anygram::records`. Use `decode_record(line, Format::Lino)?` then `encode_record(&value, Format::Json)?`. | Use ordered serde_json::Value trees with explicit tags. The byte_string helper constructs the bytes tag.                                                                    |

A Lino definition such as `(obj_0: object ((str c2VsZg==) obj_0))` declares an object with a self reference. The corresponding JSON tree is `["define","obj_0",{"self":["ref","obj_0"]}]`. Number the shared containers in encounter order from zero. A reference targets an already introduced definition, including the enclosing one. Every definition must be used. In Go and Rust the explicit edges avoid expanding cyclic graphs. Check identity by comparing edge IDs. Never recursively follow references without a visited set.

Use tags `["integer","9007199254740993"]`, `["bytes","AP8="]`, `["undefined"]`, `["file",bytes,name,mime]` and `["list",items]`. A literal list resembling a tag is itself wrapped as a list. A missing key, null, false and undefined are different. Use decimal integer tags up to 128 digits for exact IDs and timestamps. Plain numbers must have a finite canonical JS representation with safe integer magnitude. Use Unicode scalar text, unique keys in JS property order and no `__proto__` key. Shared values should be containers, never scalar strings. Retain unknown fields in order.

Only canonical single records are accepted. The shared translated bounds are 4 MiB per record, 48 levels of application data, 128 levels of wire nesting and 65,536 opening delimiters outside strings. Size is checked before parsing and after serialization. Supply bounded containers and snapshot files before encoding. Transfer larger files with the streaming APIs. Invalid input is rejected without echoing the record. The general profile parser and existing journal snapshots have their own schemas.

All four implementations use links-notation 0.36.0. The JS encoder uses lino-objects-codec 1.3.6. Python 0.3.3 of that codec [uses different type markers](https://github.com/link-foundation/lino-objects-codec/issues/126). The JS decoder [accepts dangling references](https://github.com/link-foundation/lino-objects-codec/issues/127) and [drops an array's first reference](https://github.com/link-foundation/lino-objects-codec/issues/128). Read modern inline definitions directly and compare the re-encoding byte for byte until the upstream codecs pass the same positive and negative cases. The compact fixture intentionally triggers lino-check readability advice about parentheses and Base64. Its one-line object encoding preserves compatibility. Human-authored profiles and rules use readable notation.

## Private profiles

Create an owner-only directory (0700 on POSIX, user-only ACL on Windows) at `~/.anygram/profiles` or `ANYGRAM_HOME`. Create `work-bot.lino` as an owner-only regular file (0600). The four indented rows are references. A colon is valid only in a top-level alias definition before the tree. For example, define `@route: native` and use `backend @route`. See the [validated profile](../contracts/profile.lino). Dangling, unused and duplicate identities are rejected. The parser and `lino-check` come from links-notation 0.36.0.

```text
anygram
  account work-bot
  role bot
  backend native
  format lino
```

Supply `ANYGRAM_WORK_BOT_TOKEN` through a private environment or secret manager. For `personal.lino` choose `account personal` and `role user` and supply `ANYGRAM_PERSONAL_API_ID` and `ANYGRAM_PERSONAL_API_HASH`. Keep labels stable and never reuse one for a different identity. The session file and journal contain private data.

For an optional [bot SDK](#selecting-the-javascript-transport), install its pinned package alongside the npm CLI in the same project. Put `backend grammy` in the bot profile and run `anygram whoami --account work-bot --backend grammy`. The same selection works for `gramio`, `wrappergram`, `telegraf` and `node-telegram-bot-api`. The flag and profile must match. `anygram capabilities --backend grammy` describes the bot commands without loading the SDK. A dry run validates the selection without constructing a client. An unavailable SDK fails client construction. There is no native fallback. Standalone archives exclude these packages. Keep vendor debug logging disabled and check the transport's upload limitations before sending files. SDK JSON decoders may round integers outside the safe range.

Add an indented `identity 123` row to bind a native or bot SDK profile to a specific Telegram ID. Replace 123 with the expected positive ID. A bound bot checks `getMe` before online operations. An unbound bot retains the existing single-call behavior. Every native user connection checks that the account is the active user and rejects bot sessions. With an identity configured, the ID must also match exactly. The CLI holds new session material in memory until this check passes. Local import, export, status and logout do not contact Telegram and cannot verify the identity. Use `whoami` to check imported credentials before use.

```sh
anygram help
anygram doctor
anygram capabilities --backend native
anygram auth status --account personal
anygram whoami --account work-bot
anygram dialogs --account personal --limit 10
anygram history --account personal --chat @example --limit 20 --format json
anygram send --account work-bot --chat @example --text hello --dry-run
anygram edit --account work-bot --chat @example --message 42 --text updated --dry-run
anygram listen --account work-bot --once
```

`auth login --account personal --write` reads private noninteractive input, one JSON object per line with a string field named `phoneNumber`, `phoneCode` and, if requested, `password`, in prompt order, up to 4096 bytes total. Use a trusted input provider. Never paste codes or passwords in commands. Import reads a trusted Anygram, GramJS or Telethon session on stdin. Both the input and converted session must fit in 8192 bytes. Export requires `--output`. Both operations stage the complete file beside its destination and publish it exclusively using a hard link. Protect the destination directory and set a user-only ACL on Windows. Session reads reject symbolic links, non-files and group or public access on POSIX. `auth status` checks for a locally configured key. Only an authorized online request can verify that the session is still valid. Logout removes the local session only.

```sh
anygram auth import --account personal --write --confirm < trusted.session
anygram auth export --account personal --write --confirm --output backup.session
```

See [offline backup and rollback](durability.md#offline-backup-and-rollback) for whole-store `journal backup`, `journal verify` and `journal restore`.

Import, export, logout, delete, webhook changes and recovery require both `--write` and `--confirm`. Upload, download, send, reply and edit require `--write` for execution. Use `--stdin` instead of `--text` for private text (16384 bytes maximum). Download streams up to 16 MiB into a private staging directory beside the output. It publishes with a hard link only on success and never replaces an existing file. Use a filesystem that supports hard links. A forced process kill may leave a private staging directory. Dry runs validate the local route without constructing a client. `listen --once` requests one bot batch and does not take ownership of a long-running poller. Stop competing intake first. Preserve the journal before reconciliation.

For bot downloads pass `--file` with a Bot API file identifier. A native user download takes a chat and a server message ID. These selectors are mutually exclusive. The CLI checks the signed-in identity, peer and message, refuses messages marked protected or expiring, and checks the same attachment again if the reference expires. A document or photo must fit within 16 MiB. Partial data stays private and an existing destination is preserved.

```sh
anygram download --account work-bot --file FILE_ID --output report.pdf --write
anygram download --account personal --chat @example --message 42 --output photo.jpg --write
```

For native user commands, supply a username or a [Bot API dialog ID](https://core.telegram.org/api/bots/ids). For example, `-1007` selects basic group 1007 and `-1000000000007` selects channel 7. Secret chat IDs are unsupported. Public names can change owners. The CLI passes `{ verifyUsername: true }` to `getInputEntity` to bypass the local name cache and check the peer and primary or active alias in one [resolution response](https://core.telegram.org/method/contacts.resolveUsername). The CLI also checks the peer kind, ID and requested name before returning `lookup`. Save the verified ID if later operations must use the same destination. When a session lacks an access hash, numeric lookup searches up to 100 pages and 10,000 dialogs for the exact peer. Reply, edit and delete first read the selected message and check its ID, peer kind and peer ID. This matters because [messages.deleteMessages](https://core.telegram.org/method/messages.deleteMessages) for users and basic groups carries only message IDs. The CLI also requires a positive update count after deletion. This cannot eliminate races with another client.

The native user CLI checks edited text, original sender and forum topic against the returned message. For replies, it derives the [forum topic](https://core.telegram.org/api/forum#forum-topics) from the original message and sends `top_msg_id` only for a reply inside a non-General topic. The GramJS and teleproto message helpers follow the same rule. An ordinary discussion thread does not supply a forum topic. The CLI checks any explicit sender on new messages against the selected account. Anonymous or alternate senders can leave the outcome uncertain.

For sends, replies and uploads, it matches the request's random ID to the server's message ID. A short send response already gives that ID. If the message body is missing, the CLI reads it once. It verifies the outgoing peer, text or attachment identity and any requested reply target. A failed check after submission can mean that a write succeeded. Inspect the conversation before retrying.

Native bot sends and edits check the returned chat, message ID, route and plain text. A reply must identify the selected message in the same chat. Upload checks the destination and document identifiers. These checks cannot establish file contents or delivery to a reader. For a single deletion the CLI requests [deleteMessage](https://core.telegram.org/bots/api#deletemessage) and requires an explicit true response. The [batch method](https://core.telegram.org/bots/api#deletemessages) can skip missing messages. Treat a receipt mismatch as an uncertain write and reconcile it before retrying.

By default, output is one Lino object, or JSON via `--format json`, using the [record APIs](#interchange-records). Ordinary trees retain the tags of [journal snapshots](../src/journal.js). Integer and bytes tags preserve decimal and base64 respectively. Arrays carry a list tag. Telegram's wire encodings are unchanged. Standard error reports a redacted diagnostic. Exit codes are 0 for command completion, 1 for a request failure, 2 for invalid input, 4 for a provider 429 and 130 for cancellation. Inspect the returned receipt even on success.

### Streaming CLI records

```sh
anygram dialogs --account personal --stream --limit 50
anygram history --account personal --chat @example --stream --format json
anygram listen --account work-bot --once --stream
anygram listen --account work-bot --stream --batches 3 --limit 10 --dry-run
```

Each line contains one compact Lino or tagged JSON record. Empty results produce no lines. Dry runs return one preview. The CLI awaits each write before reading another record. The limit is 1–100 rows (default 20) per command or bot poll. History and dialogs use pages of up to 16. History checks peer kind and ID before output. Interruption or a later error can leave a partial stream. Check the exit code and protect stdout and the journal as private data.

`--once` omits the offset. To consume updates, stop other receivers, pin the numeric bot identity in the profile and replace `--dry-run` with `--write --confirm`. Choose 1–100 polls with `--batches`. Each poll waits up to 20 seconds at Telegram. A local lease excludes other consumers sharing this profile and journal. A different profile or host can still compete. The CLI commits the inbox and cursor together after writing the batch, before sending a higher offset. The final batch is acknowledged on a later poll. A broken pipe, crash or expired lease can result in redelivery. Deduplicate by bot and update ID and use a durable handler when downstream work needs its own receipt. A successful stdout write only confirms local output.

### Webhook management

For a bot profile named `work-bot`, set `ANYGRAM_WORK_BOT_WEBHOOK_URL` privately to the HTTPS endpoint. Use `--url` only for a public URL and leave the environment setting unset in that case. Set `ANYGRAM_WORK_BOT_WEBHOOK_SECRET` privately for the [Telegram secret header](https://core.telegram.org/bots/api#setwebhook). Validate that header at the receiver before accepting an update. Neither input is printed by a dry run. The info command reports configuration state and counters without paths, addresses or provider messages.

```sh
anygram webhook info --account work-bot
anygram webhook set --account work-bot --allowed-updates message,callback_query --dry-run
anygram listen --account work-bot --once --allowed-updates default --dry-run
```

Stop competing intake before changing modes. Execute a verified webhook change with `--write --confirm` in place of `--dry-run`. Delete uses the same consent and leaves queued updates intact. [Update filters persist](https://core.telegram.org/bots/api#getupdates). An omitted list keeps the previous filter. The value `default` sends an empty list, which excludes membership and reaction updates by default. Older queued updates can still arrive. Changing the filter on `listen --once` requires `--write`.

## Web host contract

An authorized host creates an isolated profile and mounts `mountTelegramWeb(options, ready)` from `@link-foundation/anygram/web` before navigation. See [the typed contract](../src/web.d.ts) and [offline fixture](../experiments/web-trigger.mjs). Supply a private WorkerJournal, a client with shared pacing, exact signed-in user ID, client a or k, known build, profile, explicit operations and an authenticated driver. `inspect` reports session, tab count and peer facts. `count` checks a unique stable message target. `submit` owns the client's UI interaction. `verify` must obtain server evidence correlated to the original key, independently of the rendered text. A DOM observation alone cannot establish that correlation. Disable unsupported operations and unknown builds. Treat page content as untrusted. Never substitute a bot credential, bypass a challenge, capture a private screen or retry a write on another route.

To check outcomes independently, provide a dedicated signed-in native MTProto user client for the same account. Keep the session in the trusted helper. The following driver method uses [readWebEvidence](../src/web-evidence.js) from the web export. The host supplies the correlation and permission checks.

```js
import { readWebEvidence } from '@link-foundation/anygram/web';

function nativeVerifier(api, observations) {
  return async (context, request, signal) => {
    const hints = await observations(context, request, signal);
    return readWebEvidence(api, request, signal, hints);
  };
}
```

Set `driver.verify` to the returned function. For a send or reply supply `sent: { key, message }` from the server acknowledgement for that exact intent. Never select an ID by text, position or a recent timestamp. If the mapping is missing, the result remains uncertain. For a reaction supply `availableFree: true` only after checking cost and whether other selections will be preserved. Other reads need no hints. The verifier never submits a write. It rechecks the user, resolves arithmetic dialog IDs and uses [server dialogs](https://core.telegram.org/method/messages.getPeerDialogs), message ID lookups or [search](https://core.telegram.org/method/messages.search). Partial searches, more than 100 results, ambiguous threads, missing explicit authorship on text writes and minimal reaction summaries cannot verify an action. A [reaction count](https://core.telegram.org/constructor/reactionCount) with `chosen_order` zero is a selection. Keep the independently authorized API client pinned to its native backend and close it on shutdown.

For Playwright, pass the isolated page as `page` to invalidate the mount on crash, tab closure or browser disconnect. Changing the account, client, profile or build requires a fresh mount. The driver must return current session and permission facts on each inspection, including after a selector lookup. For other hosts, bind the same events to the unregister function. A new page needs a new mount. All four clients reject non-cloud peers and out-of-range accounts before launching a helper. Use [Telegram dialog IDs](https://core.telegram.org/api/bots/ids). The driver’s peer kind must agree with the numeric dialog ID. For K, `inspect` must also return the verified boolean `channel`, true for channels and supergroups. Always pass the server message ID. Only the selector uses the [local K channel offset](https://github.com/morethanwords/tweb/blob/1ae8c3d000d58329e23e92a64edfe5a7ca48c83e/src/lib/appManagers/appMessagesIdsManager.ts). Fractional pending messages and client-local IDs cannot confirm a write.

Use a positive signed 32-bit root message ID for a [forum topic](https://core.telegram.org/api/forum). Every bridge checks this before starting a helper. Version 1 receipts may omit routing metadata. If they include the account, peer, client, operation or topic, each field must match the request. Contradictory evidence leaves a submitted write unresolved.

Go hosts can opt into [commander.RegisterInspect](../go/commander/inspect.go) for a read-only `inspect` request on Chromium. The optional subpackage uses [Browser Commander b5a0696](https://github.com/link-foundation/browser-commander/commit/b5a0696f869a0f9b6a29a4b73e420886a9e73ddf), which added Go after the surveyed JS release. Launch an isolated page with only `https://web.telegram.org` allowed. Complete consent and login, bind the user, profile, client and build in `Session`, then register before navigating to the exact `/a/` or `/k/` route. Unregister on completion or cancellation and wait for page shutdown. A trigger may never fire if the route never loads. Bound the wait with a context.

The host must supply fresh authenticated tab and peer observations through `Observe` and an independently paced server read through `Read`. A cached or pending message, changed session, duplicate selector or invisible target cannot confirm inspection. The [loopback test](../go/commander/inspect_test.go) uses synthetic evidence. Run `go test ./commander` from `go/` with `ANYGRAM_TEST_CHROMIUM` pointing to a Chromium executable in an isolated test environment. CI runs the compiled test in a network-disabled container. The standard Go client does not import the browser driver. Other operations still use the explicit helper.

In the action call `await serveWeb(invoke, signal)` for a single request. Await the unregister function on shutdown, destroy Commander and close the browser context in a finally block. The trusted executable must own its profile exclusively and clean up on disconnect. Version 1 reads a single JSON envelope from stdin to EOF (65536 bytes), ending with one JSON output (4096 bytes maximum). Go calls `anygram.Web(ctx, absoluteExecutable, request)`. Python uses `await anygram.web.web(executable, request)` after importing the submodule. Rust enables the optional `web` feature and calls `anygram::web::web(path, &request).await` in a Tokio runtime with I/O enabled. Cancel with the Go context, Python task cancellation or dropping the Rust future. Each bridge runs one child process with only PATH inherited. The workspace conformance helper needs Node and accepts only synthetic fixtures. For the CLI use a private user profile with `backend web-k` and `identity 123`, set `ANYGRAM_PERSONAL_WEB_HELPER` to the trusted absolute path and explicitly select the same backend. Configure its private storage independently.

```sh
anygram inspect --backend web-k --account personal --chat -100123 --message 42 --key read-42
anygram pin --backend web-k --account personal --chat -100123 --message 42 --key pin-42 --dry-run
anygram dialogs --backend web-k --account personal --chat -100123 --key list-1
anygram draft --backend web-a --account personal --chat -100123 --key draft-1 --text hello --dry-run
anygram archive --backend web-k --account personal --chat -100123 --key move-1 --dry-run
anygram unarchive --backend web-k --account personal --chat -100123 --key restore-1 --dry-run
anygram unpin --backend web-k --account personal --chat -100123 --message 42 --key unpin-42 --dry-run
anygram reaction --backend web-a --account personal --chat -100123 --message 42 --text '👍' --key react-42 --dry-run
anygram unreact --backend web-a --account personal --chat -100123 --message 42 --text '👍' --key undo-42 --dry-run
anygram reply --backend web-k --account personal --chat -100123 --topic 5 --message 42 --key reply-42 --text hello --dry-run
anygram edit --backend web-k --account personal --chat -100123 --topic 5 --message 42 --key edit-42 --text revised --dry-run
```

The bridge rejects malformed targets and absent write consent before launching any executable. Account is a positive signed 64-bit decimal string. Topic is a positive server message ID up to 2147483647. Peer is a nonzero signed 64-bit decimal string. Inspect, reply, edit, pin, unpin, reaction and unreact require a positive server message ID up to 2147483647. Send has no prior message. For a reply, `message` selects the original. The independent server read must identify a different message ID with `replyTo` equal to the original ID and `replyPeer` equal to the selected peer. Resolve both fields from the [reply header](https://core.telegram.org/constructor/messageReplyHeader) and its enclosing message. [Cross-chat replies](https://core.telegram.org/constructor/inputReplyToMessage) are outside this route. A verified reply carries both IDs. For edit, reply or send, supply explicit write consent and 1–4096 UTF-16 units of plain text. The intent key must have 1–128 UTF-16 units. Keys and text must contain well-formed Unicode. Inspect takes neither text nor write consent. It reads fresh server evidence on every invocation, including after restarting with a journal that contains an earlier inspection receipt. Reuse the key only for the same target.

Use `anygram schedule --account alice --backend web-a --chat -1001234567890 --message 42 --key read-queue` to **inspect** a selected scheduled item. Open its scheduled queue first. The driver must supply `scheduledMessage` from that view only. Returning the same ID from regular history is unsafe because the queues have separate numbering. Include `--topic` for a forum item. The verifier calls [messages.getScheduledMessages](https://core.telegram.org/method/messages.getScheduledMessages) and checks one outgoing item, its author, peer, topic and ID. The result includes `scheduledAt` in Unix seconds, preserving Telegram's [send when online](https://core.telegram.org/api/scheduled-messages) marker 2147483646. This operation never schedules or delivers anything. A missing author, inaccessible item or uncertain result cannot establish delivery.

Use `anygram thread --account alice --backend web-k --chat -1001234567890 --topic 5 --message 42 --key read-reply` for an existing reply. Open the thread in the isolated profile first. The driver must observe root 5 as the current topic and a single matching bubble for reply 42. The [thread lookup](https://core.telegram.org/method/messages.getReplies) requests only ID 42 under root 5. Check the peer and the reply header, using the top ID for nested replies. A verified receipt contains both IDs. Empty threads, an inaccessible reply or a different discussion peer cannot be verified by this read. Close the thread to return to the dialog.

Use `anygram search --account alice --backend web-k --chat -1001234567890 --key lookup1 --stdin` to resolve an exact text match in the selected peer. Supply the exact text without an extra newline. Add `--topic` to bind a thread. The authorized host performs a read-only search in `verify`, returning the matched text, `complete: true`, `exactMatches: 1` and the server message ID only after checking the entire selected scope. Each lookup refreshes the result and checks for a single visible item with that ID. Partial searches and duplicate hits stay uncertain. The receipt omits the text. Use a new key for a different query.

Before [sending or replying](https://core.telegram.org/method/messages.sendMessage), the driver must report the actual posting identity in `sendAs` and confirm `canSendFree: true`. Before [editing](https://core.telegram.org/method/messages.editMessage), report the original author in `editAuthor` and the exact currently editable server ID in `editableMessage`. Inspect the third argument to `driver.inspect` for the requested target. Obtain these facts independently of that request and recheck them at the control. Unknown permissions, paid sends and other identities stop submission. The optional trace emits `text-denied` without message data. Lost responses can still be reconciled after write permission expires.

Use `reaction` to add one free emoji and `unreact` to remove that same emoji. Pass the exact value in `text` (1–32 UTF-16 units, a local bridge limit) and authorize with `write` or CLI `--write`. [Telegram can send a reaction as a different peer](https://core.telegram.org/method/messages.sendReaction). The host must report `sendAs` equal to the selected user and list permitted emoji in `freeReactions`. Verify the individual user's server state before acting. Return `actor`, `reaction`, a boolean `chosen` and `availableFree: true` only if the change preserves other selections and incurs no charge. Refuse paid, custom or ambiguous controls. Recheck at the control and skip a change already made. Never toggle blindly. Confirm the exact message, actor, emoji and resulting selection with a fresh read. A count alone cannot identify the user. Restore a changed selection using a new key and separate consent.

Use `draft` with `--write` and an unused key to type plain text into an empty, selected dialog. Supply private text with `--stdin`. Use an isolated test peer with exclusive access across devices. Telegram has no atomic reservation between a draft read and a change. A concurrent editor on another device could lose work. Omit topic and message. The host must report `canDraft`, `plainComposer` and the exact `draftText`, recheck the empty composer immediately before typing, and never press Send. The independent [dialog read](https://core.telegram.org/method/messages.getPeerDialogs) must show an empty draft first, then a [plain draft](https://core.telegram.org/constructor/draftMessage) matching the composer. Verification returns only the key, state, peer and server `draftDate`. A lost acknowledgement leaves the key available for reconciliation without typing again. To undo the test, check that the same draft is still selected, clear it manually and verify the empty state from another session.

With Web A or K, `dialogs` checks **one selected peer**. Supply a numeric chat ID and an intent key. The driver must resolve exactly one dialog and report its current `dialogArchived` boolean. The independent `messages.getPeerDialogs` read must agree about main or archived membership. A mismatch leaves the result uncertain. This read uses no archive permission and never moves the chat. Use the native backend for enumeration with `--limit` or `--stream`.

To move a dialog between the [archive and main list](https://core.telegram.org/api/folders), select a peer without a topic, message or text. Enable the individual operation and use `write: true` or CLI `--write --confirm`. The host reports `exactDialogs: 1` and current `canArchive: true`. Read the selected peer's server dialog before changing it. Unknown state stops the operation and an already matching state needs no click. Set the requested destination explicitly, as in [folders.editPeerFolders](https://core.telegram.org/method/folders.editPeerFolders). Verify the same peer and a Boolean `archived` after submission. A missing dialog or an offline list cannot confirm a move. Reconcile a lost response with the original key. Use a new key and separate consent to restore the previous list.

To pin or unpin one exact message, authorize the individual operation and set `write` to true without sending text. The CLI requires both `--write` and `--confirm` in place of `--dry-run`. The host must report current `canPin` permission. Pin also requires `silentPin` and the driver must suppress notifications. Never use a bulk action. Refuse a UI that cannot meet those conditions. Read the exact server message and its boolean `pinned` value before submission and again for confirmation. Skip the click when the requested state already holds. After a submission, a revoked write permission does not prevent read-only reconciliation of pins or reactions. An absent field cannot establish an unpin. Record the previous state before the test and restore it with a separately authorized operation after verification. The optional synchronous `trace` callback receives only the stage name for denied operations, saved intents and mismatched evidence.

The [portable workflow](../.github/workflows/portable.yml) sets `ANYGRAM_TEST_HELPER` to the [synthetic protocol fixture](../experiments/web-helper.mjs) and `ANYGRAM_TEST_BROWSER` to the [CI launcher](../experiments/web-container.sh). The launcher uses [Playwright's browser image](https://playwright.dev/docs/docker) with the same version as the locked npm package. CI verifies the version before pulling by digest. The [offline engine fixture](../experiments/web-engine.mjs) runs with a read-only checkout and no external network. To repeat the browser checks use the workflow's pinned Commander extraction, run `experiments/web-container.sh lifecycle` with Docker available and set both absolute paths. Run `node experiments/web-bridge.mjs`, the Python bridge test, `go test -count=1 -run TestBridge .` in go and `cargo test --locked -j 1 --features web --test bridge -- --include-ignored` in rust. Without the second variable these commands exercise protocol fixtures only. The browser fixture permits just one synthetic edit and intercepts all navigation. It never loads a Telegram account.

Use the same intent key to reconcile uncertainty. New keys represent new operations. A helper failure or cancellation proves no absence. The fixtures use synthetic identities and server observations. No authenticated Telegram driver or browser account is bundled.
