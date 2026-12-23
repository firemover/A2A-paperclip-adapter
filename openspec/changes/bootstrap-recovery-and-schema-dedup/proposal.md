# Forward Pre-Dispatch Bootstrap Recovery & Deduplicate Config Schema

## Why
1. Paperclip's `legacyExecutionNeedsReconciliation` skips the manual `legacy_execution_requires_reconciliation` ("Press Retry") hold when a failed or cancelled run carries `executionRecovery: { kind: "bootstrap", providerWorkStarted: false }` (and `executionCancellation: { state: "acknowledged", forced: false }` on cancellation). While `a2a-adapter.mjs` sets top-level `executionRecovery` on pre-dispatch errors, `durable-comment-wakes.mjs` did not forward pre-dispatch bootstrap recovery metadata or `resultJson.executionRecovery` / `resultJson.executionCancellation` when a run failed or aborted before dispatching any work to the A2A peer.
2. `getConfigSchema()` in `a2a-adapter.mjs` contained duplicate field entries for `commentJournalPath` and `commentCutover` left over from branch integration, rendering duplicate inputs in Paperclip's agent configuration UI.

## What Changes
- Populate `executionRecovery: { kind: "bootstrap", providerWorkStarted: false }` at top-level and inside `resultJson` (plus `resultJson.executionCancellation: { state: "acknowledged", forced: false }` when cancelled) whenever an adapter run or durable comment run exits before any work is dispatched to the A2A peer.
- Never attach `providerWorkStarted: false` once any event in the durable run has dispatched or completed work.
- Remove duplicate `commentJournalPath` and `commentCutover` entries from `getConfigSchema()`.

## Impact
- `a2a-adapter.mjs`
- `durable-comment-wakes.mjs`
- `a2a-adapter.test.mjs`
- `durable-comment-wakes.test.mjs`
