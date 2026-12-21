# Proposal: Silent filtered wakes and no-op exits

## Why

Paperclip's heartbeat finalizer publishes a non-empty `resultJson.summary` as an issue comment when the run has no typed final agent message (`legacy_adapter_summary_compatibility` in `heartbeat-run-summary.ts`). The adapter already refuses to call A2A for wakes filtered by `wakeMode` and for early no-op guards (duplicate run, missing comment body, self-authored comment, terminal issue status), but returning a non-empty `summary` causes those internal notices to be posted to the issue thread as if the agent had answered. CON-8 showed it twice: `No external work: wakeReason "issue_disposition_repair" ignored in issues mode`.

## What Changes

- Filtered wakes (`issues` and `assigned_only` modes) and early no-op guards (already-posted run, missing comment body, self-authored comment, terminal issue status) exit 0 with an empty `summary`, so Paperclip publishes no comment.
- Every silent no-op awaits `ctx.onLog` before returning so the explanatory reason is reliably persisted in the run log before `execute()` resolves.
- `all` mode and real work dispatches remain unchanged.

## Capabilities

### Modified Capabilities

- `paperclip-full-capabilities`: filtered wakes and early no-op guards require an empty summary and an awaited `ctx.onLog` entry.

## Impact

- `a2a-adapter.mjs`: shared `silentNoop(reason)` helper awaiting `log()` and returning `makeResult(0, '')` for all early no-op exits.
- `a2a-adapter.test.mjs`: covers awaited async `onLog`, filtered wakes, self-authored comments, duplicate runs, and terminal issue status.
- No Paperclip change. No change to `bridge.mjs` or the Continuum static adapter.
