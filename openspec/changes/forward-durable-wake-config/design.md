# Design: Forward Durable Wake Config

## Decisions

1. **Optional integer parsing**: Add a small `readOptionalInt(value, { min })` helper in `a2a-adapter.mjs` that returns `undefined` when unset/empty and parses numeric strings (Paperclip UI number inputs can serialize strings) or numbers when valid and `>= min`.
2. **Lease floor in `normalizeAdapterConfig`**: Compute `minLeaseSec = Math.max(300, timeoutSec + 60)`. When `commentLeaseSec` is provided, store `Math.max(minLeaseSec, parsedLease)`. Leave it `undefined` when not provided so `durable-comment-wakes.mjs` applies the same floor itself.
3. **UI schema exposure**: Add `commentLeaseSec` and `commentMaxAttempts` under `Advanced` in `getConfigSchema()` right after `commentCutover`. Keep `commentLockWaitSteps` and `commentLockPollMs` config-only to avoid cluttering the UI.
4. **Consistent Python lookup**: In `recovery-worker.mjs`, define `pythonCommand()` reading `process.env.PAPERCLIP_A2A_PYTHON || 'python3'` and add `ENOENT` handling matching `durable-comment-wakes.mjs`.
