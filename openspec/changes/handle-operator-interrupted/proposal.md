# Handle Operator Interruptions Cleanly

## Why
When a user posts a follow-up comment while an A2A wake is running, Paperclip cancels the active run with `operator_interrupted` (`"Interrupted to send queued messages"`). Currently the adapter fires `cancelTask` without awaiting it, does not stop the durable drain loop when `ctx.signal` aborts, and returns a non-empty `summary: "Comment wake requires reconciliation"` that Paperclip publishes directly onto the issue thread via `legacy_adapter_summary_compatibility`.

## What Changes
- Await bounded peer `cancelTask` confirmation when a dispatched A2A run is aborted, and expose `cancelled` / `cancelConfirmed` on the adapter result.
- Stop claiming additional durable journal events once `ctx.signal` is aborted; release pre-dispatch claims cleanly back to `pending` and abandon the lock when nothing else is claimed.
- Suppress noisy `legacy_adapter_summary_compatibility` thread comments by returning an empty `summary` on aborted runs and reconciliation exits, while preserving full diagnostics in `errorMessage` and `onLog`.
- Preserve `comment-wake-safety`: never automatically return a dispatched `claimed` event to `pending` without explicit operator reconciliation.

## Impact
- `a2a-adapter.mjs`
- `durable-comment-wakes.mjs`
- `a2a-adapter.test.mjs`
- `durable-comment-wakes.test.mjs`
