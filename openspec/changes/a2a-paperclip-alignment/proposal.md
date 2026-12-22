# Proposal: Align Universal A2A Adapter with Paperclip Wake Contract

## Why

Cross-checking commit `bb0b988` against Paperclip's source (`server/src/lib/queued-comment-context.ts`, `server/src/modules/wake-queue/domain/context.ts`, and `server/dist/adapters/plugin-loader.js`) revealed five concrete integration gaps:

1. `a2a-adapter.mjs` statically imports `./durable-comment-wakes.mjs`, bypassing Paperclip's `?t=...` ESM hot-reload cache busting.
2. `getConfigSchema()` does not expose `commentJournalPath` or `commentCutover`, preventing UI configuration of the opt-in durable comment queue.
3. In default mode (without durable journal), coalesced `wakeCommentIds` with multiple comments only dispatch the last `wakeCommentId` and silently drop earlier coalesced comments.
4. The stale-assignment guard runs on `manual` issue wakes too, causing manual UI runs on `in_review` or `blocked` issues to exit as silent no-ops.
5. `testEnvironment()` does not verify the configured durable comment journal or Python runtime, allowing misconfigured journals to pass environment checks and fail only at runtime.

## What Changes

- Dynamically import `./durable-comment-wakes.mjs${_q}` in `a2a-adapter.mjs` for full Paperclip hot-reload support.
- Expose `commentJournalPath` and `commentCutover` in `getConfigSchema()` and `bin/install.mjs` (`connect` and `init-journal`).
- Deliver all verified non-self comments listed in `wakeCommentIds` when running in default (non-journal) mode.
- Scope the stale-assignment checkout guard strictly to `issue_assigned` wakes so `manual` issue runs on `in_review`/`blocked` issues continue to work.
- Probe the configured durable comment journal and Python runtime in `testEnvironment()` (fail closed on missing/uninitialized journal or absent `python3`), with configurable `PAPERCLIP_A2A_PYTHON`.

## Capabilities

### New Capabilities
- `paperclip-alignment`: Alignment of hot-reload, UI schema, coalesced default comment wakes, manual wake handling, and journal environment checks with Paperclip's actual runtime contract.

### Modified Capabilities
- None.

## Impact

- Modified files: `a2a-adapter.mjs`, `durable-comment-wakes.mjs`, `bin/install.mjs`, `a2a-adapter.test.mjs`.
- No changes to `bridge.mjs`, `comment_journal.py`, or Continuum static-profile adapters.
