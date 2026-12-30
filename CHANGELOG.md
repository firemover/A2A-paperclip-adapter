# Changelog

All notable changes to `paperclip-a2a-adapter` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.2] - 2026-12-30

### Changed
- Repository renamed to `firemover/A2A-paperclip-adapter`; `repository`, `homepage` and `bugs` URLs updated for npm provenance.

## [1.1.1] - 2026-12-30

### Fixed
- `paperclip-a2a` CLI now runs when invoked through a symlink (`npx paperclip-a2a-adapter`, `npm install -g`); previously it exited silently.
- Normalized `bin` path and restored the executable bit.

## [1.1.0] - 2026-12-30

### Added
- **Full Official A2A v1.0.1 JSON-RPC & SSE Alignment (PR #2)**:
  - `AgentCard.supportedInterfaces` discovery (`protocolBinding: "JSONRPC"`, `1.0` / `1.0.1` / `0.3` version matching, `tenant` routing) without requiring legacy `preferredTransport`.
  - Origin-pinned endpoint selection and credential isolation: adopts same-origin `supportedInterfaces[].url` paths (e.g. `/a2a/v1`) while refusing to redirect RPC traffic or configured `authHeaders` cross-origin.
  - Strict A2A v1.0.1 wire framing: `A2A-Version: 1.0` and `Accept: application/a2a+json` headers, `ROLE_USER` / `ROLE_AGENT`, kind-less `{ text }` / `{ data }` / `{ url }` parts, `configuration: { returnImmediately: true }`, oneof `SendMessageResponse` / `StreamResponse` unwrapping (`task`, `message`, `statusUpdate`, `artifactUpdate`), SSE snapshot + delta merging, and bare `Task` validation on `GetTask` / `CancelTask`.
  - Upgraded `examples/minimal-a2a-agent.mjs` into a dual-stack A2A `1.0.1` + `0.3.0` reference server (`A2A_PROTOCOL_VERSION=dual|1.0|0.3`).
- **Public npm Registry Distribution (`paperclip-a2a-adapter`)**:
  - Published to npmjs.org with SLSA provenance (`publishConfig.access: "public"`, `.github/workflows/release-npm.yml`) and added `--npm` remote installation flag to `paperclip-a2a install` / `connect`.

### Changed
- Removed silent `-32601` cross-version resend (`v1.0 -> v0.3`) on `SendMessage` to prevent ambiguous duplicate execution across mismatched protocol versions.

## [1.0.0] - 2026-12-28

### Added
- **Commercial SRE & Operator CLI (`paperclip-a2a`)**:
  - Added `--version` / `-v`, `list-agents`, `journal-status`, `journal-resolve`, `journal-unlock`, `journal-clear-session`, `recovery-worker`, and `systemd-unit` commands with full `--json` automation support.
  - Added `--company` deep agent verification to `paperclip-a2a doctor`.
  - Added non-destructive `adapterConfig` merging with `expectedConfigurationRevision` optimistic concurrency on `paperclip-a2a connect` updates so secrets and durable journal settings are never overwritten.
- **Transient Transport Resilience**:
  - Bounded automatic retries (up to 3 attempts with exponential backoff) for idempotent read-only A2A operations (`discoverAgentCard` and `tasks/get` / `GetTask` polling) on HTTP `429`, `502`, `503`, `504` and transient network errors, while keeping `message/send` and `message/stream` strictly at-most-once.
- **Paperclip `v2026.1207.0+` Disposition Compatibility**:
  - Automatic fallback from `in_review` to `done` when Paperclip rejects an agent status update with `HTTP 422 invalid_issue_disposition` due to no explicit review path.
- **Authoritative Sender Attribution**:
  - Verified `Source Attribution (Paperclip)` JSON block and `message.metadata.paperclip.attribution` on every turn (including follow-ups reusing `contextId`), resolving issue creators and comment authors from `/api/companies/:companyId/user-directory` and team roster without leaking user email addresses.
- **Cancellation, Timeout & Pre-Dispatch Recovery Hygiene**:
  - Bounded `tasks/cancel` await on both Paperclip run cancellation (`operator_interrupted`) and `timeoutSec` expiry, accurate Node 24 composite `AbortSignal` timeout detection, pre-dispatch `executionRecovery: { kind: "bootstrap", providerWorkStarted: false }` metadata, and silent `summary: ""` exits so internal holds/cancellations never spam issue threads.
- **Commercial Packaging, CI & Documentation**:
  - Added `LICENSE` (MIT), `SECURITY.md`, `OPERATIONS.md`, `CHANGELOG.md`, GitHub Actions CI matrix (`.github/workflows/ci.yml` across Node 20/22/24 + Python 3.12 + tarball audit), explicit `package.json` `files` whitelist and `exports` (`./durable-comment-wakes`, `./recovery-worker`), and bounded request body / map retention in `examples/minimal-a2a-agent.mjs`.

### Fixed
- Deduplicated `commentJournalPath` and `commentCutover` fields in `getConfigSchema()` (27 unique UI fields).
- Forwarded `commentLeaseSec`, `commentMaxAttempts`, `commentLockWaitSteps`, and `commentLockPollMs` through `normalizeAdapterConfig()`, flooring `commentLeaseSec` at `max(300, timeoutSec + 60)`.
- Made `recovery-worker.mjs` honor `PAPERCLIP_A2A_PYTHON` and cross-platform `node:path` `isAbsolute()` checks.

## [0.3.0] - 2026-12-22

### Added
- Full Paperclip capabilities bridge (`paperclip-bridge.mjs`): `AGENTS.md` instructions bundle, `listSkills` / `syncSkills` ephemeral mode, full company/issue/discussion/document/work-product/team/project/goal context, structured `paperclip-actions` executor, opt-in `full_api` + `runtimeMcp` mode, `onHireApproved`, and `onUsage` token/cost reporting.
- Opt-in SQLite durable comment wake queue (`comment_journal.py`, `comment_journal_recovery.py`, `durable-comment-wakes.mjs`) and standalone `recovery-worker.mjs`.
- One-command installer (`install.sh`), CLI (`bin/install.mjs`), AI self-onboarding guide (`AGENT_SETUP.md`), and zero-dependency reference server (`examples/minimal-a2a-agent.mjs`).

## [0.2.0] - 2026-12-18

### Added
- Universal `a2a_agent` Paperclip external adapter supporting A2A v0.3 and v1.0 JSON-RPC, Agent Card discovery, SSE streaming (`message/stream`) with polling fallback (`message/send` + `tasks/get`), multi-turn `contextId` sessions, `input-required`, Bearer/Basic/API-Key auth, and `ui-parser.cjs`.

## [0.1.0] - 2026-12-18

### Added
- Initial static Continuum peer bridge (`bridge.mjs`, `dispatch-state.mjs`, `peer-template/`, `peer-ark/`, `CONTRACT.md`).
