# Design: Pre-Dispatch Bootstrap Recovery & Config Schema Cleanup

## Context
Paperclip `v2026.1207.0` checks both `adapterResult.executionRecovery` (in `runtime-execution.ts` for usage/accounting) and `run.resultJson.executionRecovery` / `run.resultJson.executionCancellation` (in `legacy-execution-recovery.ts`) to determine whether a cancelled or failed external-adapter run started provider work or can recover automatically without operator reconciliation.

## Decisions
1. **Dual placement for pre-dispatch bootstrap proof**: When `!dispatched` in `a2a-adapter.mjs`, emit `executionRecovery: { kind: "bootstrap", providerWorkStarted: false }` at both top-level and `resultJson.executionRecovery`, and attach `resultJson.executionCancellation: { state: "acknowledged", forced: false }` when `cancelled` (or when `cancelConfirmed` is true).
2. **Whole-run `anyWorkDispatched` guard in `durable-comment-wakes.mjs`**: Track whether any assignment or comment in the current durable run invoked `onDispatch` or completed execution. Attach `bootstrap` recovery metadata on lock-busy exits, pre-dispatch `abortedExit`, and pre-dispatch `failureResult` exits **only** when `anyWorkDispatched === false`. Once an earlier event in the batch has dispatched or completed, omit `providerWorkStarted: false` so usage accounting and reconciliation proofs remain accurate.
3. **Single canonical schema fields**: Retain one `commentJournalPath` and one `commentCutover` definition in `getConfigSchema()` and enforce unique field keys in unit tests.
