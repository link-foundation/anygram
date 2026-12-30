# Changelog

## 0.6.1

### Patch Changes

- 4d2e449: Allow npm several minutes to make a release public before verifying its integrity and provenance. Retry registry reads without repeating the upload.

## 0.6.0

### Minor Changes

- Verify returned Telegram messages, distinguish read deadlines from cancelled work and expose shared admission windows and retry evidence.

  Run the default journal in a worker, reuse unchanged chunks, add durable edit-only status revisions and logical peer claims, and support checked imports and writer handoff. Expose versioned adapter capabilities, raw TDLib calls and correlated pending-send confirmations.

  Add durable Telegram intake, reply verification, recovery and shared flood control to the bot and client pipelines.

  Check releases against the tested revision, recover hosted runner allocation failures, and enforce warning-free lint and locked dependency checks across runtimes.

  Reject invalid channel and inherited receipt keys during recovery.

  Introduce shared Telegram backend routing and optional client adapters alongside
  schema-backed rich-message factories, bounded rich-tree renderers, bound content
  getters and exact message/peer-correlated full-content retrieval. Preserve rich
  file labels and supply the required empty plain text for rich-only sends. Add
  actual current SDK byte/rendering comparisons and explicit older-schema limits.
  Add schema-aware native request peer/message shortcuts, recursive resolution through
  the selected backend, checked shortcut declarations and cancellation/depth guards,
  independent Bot API and encrypted MTProto HTTPS/TCP transports. Add four native
  TCP framing formats with bounded streams and send-only acknowledgements,
  SOCKS4/4a and SOCKS5 CONNECT with proxy-side DNS, IPv4/IPv6 and optional authentication,
  continuous AES-CTR obfuscation and MTProxy secret/DC routing, binary WebSocket
  transport with TLS validation, masked frames and bounded fragmented streams,
  layer-232 TL support,
  account/QR/email/2FA authentication, portable sessions and storage, DC migration,
  ordered update recovery, bounded watched-channel scheduling, media upload/albums
  and message-origin downloads, peer/contact helpers, bot middleware/events,
  polling ownership, formatted runtime templates and shared bot session middleware
  with grammY/Telegraf storage semantics. Share nested composers, persistent
  scenes/wizards and Telegraf command/launch dispatch. Bound HTTP response bodies,
  release readers, enforce cancellation and per-request deadlines, and await
  all DC transport closures while retaining cleanup failures. Use shared receive
  buffers to bound assembly copies for fragmented TCP/WebSocket streams. Preserve
  exact IDs and expose typed failures without retrying ambiguous side effects.
  Drain accepted updates and persisted cursors before stopping recovery, preserve
  independent failures, and bound pending session notifications and handler errors.
  Add bounded MTProto 2.0 secret-chat envelope encryption/decryption with explicit
  originator direction, integrity/padding checks and owned-key destruction.
  Add the independently versioned secret-chat TL codec, preserve historical
  constructor IDs and retain flag-only fields from the primary TL text.
  Track secret-chat sequence parity, ordered acknowledgements, duplicate/gap
  recovery and exact cached retransmissions with bounded private state. Validate
  portable snapshots and recover unsent messages and active gaps after restart.
  Copy decoded TL byte/fixed-integer fields independently of Buffer input storage.
  Replace deleted unacknowledged secret messages with self-deletion services and
  create follow-up deletions, reserving bounded cache capacity before mutation.
  Generate recoverable secret-chat DH exchanges with refreshed configuration,
  bounded safe-prime validation caching, local entropy, public-value bounds,
  fingerprint verification and owned private-exponent destruction.
  Upgrade outgoing secret-chat layers while preserving historical cached bytes,
  headers and deletion serialization through retransmission and restart.
  Support explicitly selected legacy secret-chat envelopes for initial layer
  negotiation, retaining MTProto 2.0 as the default without automatic fallback.
  Track secret-chat layer notifications and sequence-based modern-envelope
  cutovers, preserving initial negotiation races and rejecting late downgrades.
  Prepare initial secret-chat request/accept RPCs with protected recoverable state,
  participant/key validation and mandatory persistence before sending or exposing
  ready credentials. Discard invalid exchanges and preserve independent failures.
  Add shared invite-membership inspection and bounded follow-group workflows,
  including exact peer matching, notification settings and archival. Own account
  connections through application work and bounded disconnect/destroy cleanup,
  retaining all exhausted cleanup causes alongside the original failure.
  Normalize GramJS/teleproto protocol class aliases and fixed-width big integers
  through the shared request path; compare compatible schema layouts in both
  directions against independent serializers.
  Add shared GramJS/teleproto-style account data views, including camelCase TL
  objects, exact marked dialog IDs, peer-qualified top messages and bounded
  pagination, without requiring vendor model classes on native backends.
  Add schema-backed native API class constructors and generated declarations,
  retaining numeric random IDs and converting owned requests into vendor runtime
  classes through the shared adapter path. Bound atomic file reads/writes and
  follow session imports while preserving prior files on validation failure.

  Apply shared request depth/vector guards before canonical and vendor conversion,
  including configured native codec limits before queued RPC work.
  Return shared camelCase data from GramJS-style invocation/send facades and apply
  the same normalization depth/vector guards to complete response values.
  Allow awaited nested bot updates without deadlocking the outer queue, deduplicate
  active ancestor IDs and bound nesting. Share active session transactions across
  nested contexts while preserving replacement, deletion and failure persistence.

  Preserve grammY chat/inline edit signatures and Telegraf's separate positional
  view over one transport. Retain structured Bot API failure data for application
  recovery, copying parameters and redacting native response descriptions.

  Accept buffered and Blob source wrappers in Bot API multipart media, preserving
  filenames and guarding total bytes, file count, nesting and vector lengths.

  Add explicit native Bot API InputFile paths, URLs, byte iterators, Node/web
  streams and reusable suppliers. Share bounded file/HTTP readers and cancellation,
  start request deadlines before upload preparation, close rejected/late sources,
  and retain plain file IDs and Passport error JSON fields.

  Convert owned file sources through selected grammY, Telegraf and current
  node-telegram-bot-api clients with one shared bounded reader and request scope.
  Preserve vendor file instances and support legacy multipart formData contracts.

  Share explicit InputFile source preparation with account cloud and encrypted
  uploads, including part-capacity/byte limits, cancellation, source cleanup and
  selected-backend serializers. Preserve legacy random-access upload behavior.

  Share canonical bot identity, send, edit, delete, forward and document operations
  across all four bot transports. Separate cancellation/deadline controls from
  payload fields, preserve explicit object-message options, and retain grammY's
  zero-payload raw method signatures.

  Add a complete community-posting application example over selected bot and
  account transports, with durable scoped prompts, rate limits, publication
  reconciliation and publish-before-delete lifting. Own CLI polling, account
  connections and shutdown through cancellation and bounded local persistence.

  Preserve positional and context cancellation signals, separate embedded bot
  request controls through the shared translator, and retain raw Telegram timeout
  fields and explicit message deletion across bot framework views.

  Route event listener failures through the shared update recovery boundary and
  preserve Telegraf's original-error/context callback contract. Await recovery
  before acknowledging updates, retaining failures and queue ownership.

  Map all 198 public helpers from the pinned grammY API through one shared
  positional translator, preserving raw-object compatibility, aliases, inline
  routes, rich-message branches, poll normalization and request controls. Check
  regenerated method facts and declarations against actual SDK comparisons.

  Share all six query registration shortcuts and asynchronous scoped filters,
  preserving actual grammY string/regular-expression match values, trigger-array
  snapshots and query context aliases across selected bot transports.

  Prevent JSON serialization from issuing synthetic toJSON requests through raw
  account or bot method proxies, while preserving explicit RPC invocation.

  Map all 125 public pinned Telegraf API members through shared selected-backend
  operations, retaining aliases, ordered options, formatted text and defaults.
  Add canonical file URLs with private server/token configuration, explicit custom
  file roots and metadata lookup through the selected backend. Preserve embedded
  request controls when a final options object supplies undefined controls.

  Share complete pinned context update aliases and aggregate source resolution,
  preserving grammY/Telegraf precedence, business/reaction identifiers and detached
  Telegraf message helpers without changing incoming updates.

  Add the pinned context chat delivery shortcuts and aliases, preserving business,
  forum and direct-message scope, caller overrides, SDK-specific dice/invoice
  signatures, draft identifiers, checklist scope errors and request controls through
  the shared positional APIs. Keep concrete context types in middleware and scenes.

  Bind pinned chat administration, author and forum context helpers through the
  shared positional APIs. Preserve business pin defaults, SDK-specific moderation
  arguments, topic sources, scope errors, dynamic aliases and cancellation, with
  checked declarations derived from the regenerated API argument tuples.

  Bind pinned user, query, business, managed-bot, payment, gift/story and
  configuration context helpers through the same operation boundary. Preserve file
  selection, identifier requirements, SDK error quirks and immutable arguments.
  Share exact public API argument widths across scoped contexts so overrides retain
  omitted optional slots, and compile declarations/examples for both SDK styles.

  Bind pinned message edits, forwarding/copying, reactions, suggested posts and
  deletion through shared positional operations, retaining inline/business scope,
  checklist targets, ephemeral recipients and SDK-specific reaction formats.
  Preserve public override calls and explicit deletion/request extensions. Add
  Telegraf persistent chat action lifecycle and optional disabled-by-default error
  tracing, clearing timers after callback completion or failure.

  Compile pinned public grammY filter facts independently, with bounded query
  registration/cache state, context checker factories and SDK validation semantics.
  Preserve SDK-specific entity/text sources, reaction summaries/views and Telegraf
  passport/web-app/telegram/webhook aliases, including dynamic bot usernames.
  Expose the standalone filter predicate and indexed reaction-list utilities.

  Separate grammY registration scopes from Telegraf fluent composition, sharing
  context filters with lazy routes, branches, forks and scoped error boundaries.
  Add Telegraf static middleware factories, entity/reaction guards and exact command
  payload/argument parsing; retain scenes, query extensions and the shared bot
  runner. Export BotError with original context/value and preserve catcher causes.

  Retain fluent receiver types for custom Telegraf/Composer subclasses and scenes,
  including generic custom contexts, without weakening middleware callback types.

  Export independently generated official Bot API field models through a type-only
  Telegram namespace. Preserve nested message/update fields, recursive rich text,
  tagged unions, keyboard strings and owned upload inputs, with reviewed primary
  facts, exact regeneration and explicit comparisons against pinned SDK types.

  Refine grammY-style filter, checker and scoped helper declarations from the
  reviewed public query grammar. Preserve custom contexts, correlated alternatives,
  implied fields, aggregate accessors and chat types; reject invalid literal
  queries. Compare the complete query union and a shared checked migration fixture
  against actual grammY with strict library checking in CI.

  Refine Telegraf raw-update checks, subtype/guard registrations, static factories
  and command/entity helpers while preserving fluent custom contexts. Share
  independently owned update refinements, retain SDK-specific getter order and
  compare a portable fixture against actual Telegraf with strict checking in CI.

  Generate independent request/result declarations for all 185 official Bot API
  methods. Refine raw dispatch and existing positional inventories, preserving
  owned file, formatting, exact-ID and request-control extensions. Check required
  fields, shared option shapes and result inference against frozen preceding
  declarations and portable actual-SDK fixtures, with primary-source parser gates.

  Retain official operation results through grammY and Telegraf context delivery,
  administration, services and message actions. Check portable inferred results and
  negative assignments against frozen declarations and actual pinned SDKs, with an
  explicit assertion for Telegraf's chat-boost result declaration discrepancy.

  Type media, scoped delivery, reply/edit options and native canonical Bot API
  arguments from shared operation contracts. Preserve recognized binary/source
  upload inputs recursively in requests and top-level formatted captions without
  changing response models; compare portable fixtures against actual pinned SDKs.

  Retain public Bot API message subtype names and method-specific content/edit
  results through raw methods, positional APIs and scoped replies.

  Add scoped terminal keyboard controls and bounded static PNG rendering through
  the complete downstream migration, with capture cancellation and upload recovery.

  Expose public entity and button subtype names with required payloads and
  recursive rich-label constraints, retaining the general wire-model aliases.

  Own one JSON webhook response per update, preserve grammY and Telegraf reply
  policies, retain selected-client HTTP fallback and close retired response scopes.

  Support all pinned grammY webhook adapter names and typed custom adapters with
  shared initialization, authorization, bounded bodies, deadlines and cleanup.

  Support Telegraf callback/registration and HTTP/TLS launch/stop contracts with
  bounded input and startup cleanup, SDK custom contexts and handler deadlines.

  Preserve Telegraf nested API roots, mode/test routing and per-update mutable
  Telegram settings through selected backends, canonical file links and shared
  polling ownership.

  Control native Telegraf API and attachment connections through Node agents,
  retain bounded URL uploads and expose standalone Telegram construction with
  shared webhook scopes, subclass behavior and existing model namespaces.

  Preserve Node JSON response authority on framework-enhanced webhook responses,
  including Express responses that also expose a send method. Verify installed
  Express/Koa/Fastify/Hono HTTP integration with isolated pinned dependencies.

  Reduce AES-IGE temporary buffer copies while retaining independent ciphertext
  comparisons, caller data and the existing encrypted large-file upload deadline.

  Resolve reusable photo/document/chat-photo/media request arguments through shared
  schema conversion, with selected backend routing, checked shortcut types,
  layer-232 poll answer indices and preserved response answer media.

  Bind detached account messages to shared source-peer operations, retaining each
  style's deletion default, correlated reply/edit results, bounded reply lookup,
  media metadata and checked helper declarations without a vendor runtime.

  Bind account button rows and poll interactions to the same selected origin,
  including callback password proofs, explicit contact/location consent and exact
  poll option selection, with typed migration examples and actual SDK comparisons.

  Share bound forward, via-bot, service-action and identified destination metadata.
  Recover missing senders with one bounded reload, merge reduced peers according
  to official field rules and retain bounded message-context inputs for min peers.
  Preserve each source hash through selected adapters and encrypted native TCP.

  Share account reaction conversion, paginated reaction-user lookup and bound
  author-free copies through canonical operations. Preserve exact custom emoji
  IDs, selected peers, correlated delivery, cancellation and typed errors; convert
  scheduled forwarding Dates to Telegram timestamp seconds.

  Add schema-backed rich-message factories, bounded text/block renderers and
  origin-bound full-content fetches. Preserve exact media references, correlate
  fetched message IDs and peers, and retain cancellation and selected failures.

  Share bounded custom account parser callbacks and settings across canonical
  send/edit operations, both account facades and bound text views/replies/edits.
  Preserve explicit formatting, exact mention inputs, original peer hashes and
  selected failures; keep callback state outside TL requests and Bot API defaults.

  Add independent HTML parsing and escaped HTML output for account messages,
  including standard character references, exact mention/emoji IDs, date flags,
  balanced nesting and bounded input, output and entity counts. Share the `html`
  setting across canonical clients, account facades and bound message views.

  Add independent legacy Markdown and MarkdownV2 account modes, protected code,
  exact links/dates, complete-line quotes, checked extension imports and escaped
  output. Keep quote prefixes outside equal-span formatting independent of entity
  order. Preflight escaped output allocation across account and rich markup before
  constructing oversized strings, preserving existing limits and test deadlines.

  Share explicit parser settings and bounded caption validation across single-file
  sends, albums, message-file replies and replacement-media edits. Expose both
  account media facades with checked caption/entity types, preserve per-item
  formatting and random IDs, and reuse shared SDK media casts with detached byte
  references. Resolve captions and destinations before consuming upload sources.

  Use legacy Markdown defaults on both account facades and bound messages while
  retaining canonical plain calls. Preserve explicit global disable and parser
  identity across backend scopes, inherit empty per-call and album modes, and
  keep keyboard labels literal even with configured custom parsers.

  Share account photo/MIME inference, explicit document attributes, thumbnails,
  current media flags and detached references through sends, albums and bound
  replies/edits. Add finite concurrent upload batches, fractional SDK progress,
  random-access/CustomFile inputs and cancellation during pending reads. Retain
  ordered encrypted-file state, independent part buffers and cleanup failures.

  Preserve native Api class guards and schema methods on shared account views
  without changing enumerable fields, existing prototypes or origin-bound helpers.
  Rebuild owned views with selected SDK runtime classes before invocation, retaining
  canonical raw identity and native subclass semantics.

## 0.5.0

### Minor Changes

- 66211b5: Add fresh merge simulation to CI/CD to prevent stale merge preview issues
  - Add "Simulate fresh merge with base branch" step to lint and test jobs
  - This ensures PR CI validates the actual merge result, not a stale snapshot
  - Prevents CI failures on main branch after merging PRs that sat open for days
  - Add case study documentation for issue #23 with root cause analysis
  - Add ignore patterns for case study data files in ESLint and Prettier

  See docs/case-studies/issue-23 for detailed analysis of the stale merge preview problem.

  Fixes #23

## 0.4.0

### Minor Changes

- e6c2691: Add multi-language repository support for CI/CD scripts
  - Add `scripts/js-paths.mjs` utility for automatic JavaScript package root detection
  - Support both `./package.json` (single-language) and `./js/package.json` (multi-language repos)
  - Add `--legacy-peer-deps` flag to npm install commands in release scripts to fix ERESOLVE errors
  - Save and restore working directory after `cd` commands to fix `command-stream` library's `process.chdir()` behavior
  - Add case study documentation with root cause analysis in `docs/case-studies/issue-21/`

## 0.3.0

### Minor Changes

- 80d9c84: Add CI check to prevent manual version modification in package.json
  - Added `check-version.mjs` script that detects manual version changes in PRs
  - Added `check-changesets.mjs` script to check for pending changesets (converted from inline shell)
  - Added `version-check` job to release.yml workflow
  - Automated release PRs (changeset-release/_ and changeset-manual-release-_) are automatically skipped

## 0.2.2

### Patch Changes

- 9a12139: Fix CI/CD check differences between pull request and push events

  Changes:
  - Add `detect-changes` job with cross-platform `detect-code-changes.mjs` script
  - Make lint job independent of changeset-check (runs based on file changes only)
  - Allow docs-only PRs without changeset requirement
  - Handle changeset-check 'skipped' state in dependent jobs
  - Exclude `.changeset/`, `docs/`, `experiments/`, `examples/` folders and markdown files from code changes detection

## 0.2.1

### Patch Changes

- 55aef41: Make Bun the primary runtime choice throughout the template
  - Update all shebangs from `#!/usr/bin/env node` to `#!/usr/bin/env bun` in scripts, experiments, and case studies
  - Update README.md to prioritize Bun in all sections (features, development, runtime support, package managers, scripts reference)
  - Update examples to list Bun first
  - Bun now described as "Primary runtime with highest performance" and "Primary choice" for package management
  - Maintains full compatibility with Node.js and Deno

## 0.2.0

### Minor Changes

- d3f7fcd: Improve changeset CI/CD robustness for concurrent PRs
  - Update validate-changeset.mjs to only check changesets ADDED by the current PR (not pre-existing ones)
  - Add merge-changesets.mjs script to combine multiple pending changesets during release
  - Merged changesets use highest version bump type (major > minor > patch) and combine descriptions chronologically
  - Update release workflow to pass SHA environment variables and add merge step
  - Add comprehensive case study documentation for the CI/CD improvement
  - This prevents PR failures when multiple PRs merge before a release cycle completes

## 0.1.4

### Patch Changes

- e9703b9: Add ESLint complexity rules with reasonable thresholds

## 0.1.3

### Patch Changes

- 0198aaa: Add case study documentation comparing best practices from effect-template

  This changeset adds comprehensive documentation analyzing best practices from
  ProverCoderAI/effect-template repository, identifying gaps in our current setup,
  and providing prioritized recommendations for improvements.

  Key findings include missing best practices like code duplication detection (jscpd),
  ESLint complexity rules, VS Code settings, and test coverage thresholds.

## 0.1.2

### Patch Changes

- 2ea9b78: Enforce strict no-unused-vars ESLint rule without exceptions. All unused variables, arguments, and caught errors must now be removed or used. The `_` prefix no longer suppresses unused variable warnings.

## 0.1.1

### Patch Changes

- 042e877: Fix GitHub release formatting to support Major/Minor/Patch changes

  The release formatting script now correctly handles all changeset types (Major, Minor, Patch) instead of only Patch changes. This ensures that:
  - Section headers are removed from release notes
  - PR detection works for all release types
  - NPM badges are added correctly

## 0.1.0

### Minor Changes

- 65d76dc: Initial template setup with complete AI-driven development pipeline

  Features:
  - Multi-runtime support for Node.js, Bun, and Deno
  - Universal testing with test-anywhere framework
  - Automated release workflow with changesets
  - GitHub Actions CI/CD pipeline with 9 test combinations
  - Code quality tools: ESLint + Prettier with Husky pre-commit hooks
  - Package manager agnostic design

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
