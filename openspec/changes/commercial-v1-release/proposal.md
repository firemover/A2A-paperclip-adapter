# Commercial v1.0.0 Product Release (`paperclip-a2a-adapter`)

## Why
The adapter has proven its core A2A v0.3/v1.0 transport, sender attribution, durable SQLite comment wake queue, and cancellation safety in live Paperclip `v2026.1207.0` usage. To ship as a turnkey commercial-grade product (`v1.0.0`), it still requires:
1. **Runtime resilience against transient network blips and Paperclip disposition rules**: long-running `tasks/get` polling and Agent Card discovery fail on a single transient `502`/`503`/`504`/`429` proxy error; default `completeStatus: "in_review"` triggers `HTTP 422 invalid_issue_disposition` on Paperclip `v2026.1207.0+` when no explicit review path exists; and `examples/minimal-a2a-agent.mjs` has unbounded in-memory task maps and request body reads.
2. **First-class operator & lifecycle CLI**: operators currently have to pipe raw JSON into `comment_journal.py` for queue inspection/reconciliation, and `paperclip-a2a connect` overwrites existing `adapterConfig` fields instead of merging with `expectedConfigurationRevision`.
3. **Commercial packaging, CI, legal, security, and SRE documentation**: missing `LICENSE`, `SECURITY.md`, `OPERATIONS.md`, `CHANGELOG.md`, `.github/workflows/ci.yml`, npm `files` whitelist, and updated `v1.0.0` product documentation.

## What Changes
- Add bounded transient retry with backoff for idempotent read-only A2A operations (`discoverAgentCard` and `tasks/get` polling) on HTTP `429`/`502`/`503`/`504` and transient network errors, while keeping `message/send` and `message/stream` strictly non-retried.
- Automatically fall back from `in_review` to `done` when Paperclip rejects a post-reply status `PATCH` with `HTTP 422 invalid_issue_disposition`, preventing false run failures on fresh installations.
- Bound request body size and stored task/context retention in `examples/minimal-a2a-agent.mjs`, and make `recovery-worker.mjs` path checks cross-platform (`node:path` `isAbsolute`).
- Expand `paperclip-a2a` CLI (`bin/install.mjs`) with `--version`, safe config merging + `expectedConfigurationRevision` on `connect`, company agent checks in `doctor`, `list-agents`, `journal-status`, `journal-resolve`, `journal-unlock`, `journal-clear-session`, `recovery-worker`, and `systemd-unit`.
- Ship `v1.0.0` commercial packaging (`package.json` `files`, `exports`, `repository`, `scripts`), `.gitignore` hygiene, `LICENSE`, `SECURITY.md`, `OPERATIONS.md`, `CHANGELOG.md`, GitHub Actions CI (`.github/workflows/ci.yml`), and comprehensive `README.md` / `AGENT_SETUP.md`.

## Impact
- `a2a-client.mjs`, `a2a-adapter.mjs`, `durable-comment-wakes.mjs`, `recovery-worker.mjs`, `examples/minimal-a2a-agent.mjs`
- `bin/install.mjs`, `install.sh`
- `package.json`, `.gitignore`, `.github/workflows/ci.yml`
- `LICENSE`, `SECURITY.md`, `OPERATIONS.md`, `CHANGELOG.md`, `README.md`, `AGENT_SETUP.md`
- `a2a-adapter.test.mjs`, `durable-comment-wakes.test.mjs`, `recovery-worker.test.mjs`
