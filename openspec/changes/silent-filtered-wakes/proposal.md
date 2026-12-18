# Proposal: Silent filtered wakes

## Why

Paperclip's heartbeat finalizer publishes a non-empty `resultJson.summary` as an issue comment when the run has no typed final agent message (`legacy_adapter_summary_compatibility` in `heartbeat-run-summary.ts`). The adapter already refuses to call A2A for wakes its `wakeMode` filters out, but it returns the refusal sentence as `summary`. That sentence lands on the issue thread as if the agent had answered. CON-8 showed it twice: `No external work: wakeReason "issue_disposition_repair" ignored in issues mode`.

## What Changes

- A wake rejected by `wakeMode` still exits 0 and still makes no network call.
- Its `summary` is empty, so Paperclip's comment path (`readCommentText` drops a blank string) publishes nothing.
- The same sentence is written to the run log through `ctx.onLog`, where operators can still see why the run did nothing.
- Both filter branches change: `issues` mode and `assigned_only` mode. `all` mode is unchanged and still dispatches.

## Capabilities

### Modified Capabilities

- `paperclip-full-capabilities`: watchdog suppression now also requires an empty summary and a log line, not only exit 0 and no A2A call.

## Impact

- `a2a-adapter.mjs`: the two early returns in the wake-policy block.
- `a2a-adapter.test.mjs`: the existing watchdog test asserts an empty summary and a log line; a new test covers `assigned_only`.
- No Paperclip change. No change to `bridge.mjs` or the Continuum static adapter.
