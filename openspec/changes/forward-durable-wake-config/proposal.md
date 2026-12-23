# Proposal: Forward durable wake configuration options and align recovery Python lookup

## Why

Review of `align-wake-windows` (`66f71af`–`976dca1`) and `comment-wake-recovery` (`e3bef80`) uncovered two concrete bugs:

1. `normalizeAdapterConfig()` in `a2a-adapter.mjs` silently strips `commentLeaseSec`, `commentMaxAttempts`, `commentLockWaitSteps`, and `commentLockPollMs` when building the normalized config object passed to `processDurableComments()`. As a result, operator-configured larger leases, retry limits, or lock-wait settings are ignored at runtime and fall back to defaults. They are also absent from `getConfigSchema()`.
2. `recovery-worker.mjs` hardcodes `python3` in `queryJournal()` instead of respecting `PAPERCLIP_A2A_PYTHON` like `durable-comment-wakes.mjs`, and omits a clear message when the Python binary is missing.

## What Changes

- Preserve and validate `commentLeaseSec`, `commentMaxAttempts`, `commentLockWaitSteps`, and `commentLockPollMs` in `normalizeAdapterConfig()`, flooring `commentLeaseSec` at `max(300, timeoutSec + 60)` whenever provided.
- Expose `commentLeaseSec` and `commentMaxAttempts` in `getConfigSchema()` under `Advanced`.
- Respect `PAPERCLIP_A2A_PYTHON` in `recovery-worker.mjs` and report a clear `ENOENT` error if Python 3 is missing.
- Add regression tests in `a2a-adapter.test.mjs` and `recovery-worker.test.mjs`.
- Mark the independent review task in `openspec/changes/align-wake-windows/tasks.md` complete with reference to this fix.

## Capabilities

### New Capabilities
- `durable-wake-config`: Forwarding and validation of durable comment wake tuning options and consistent Python runtime lookup across adapter and recovery coordinator.

### Modified Capabilities
- None.

## Impact

- Modified files: `a2a-adapter.mjs`, `recovery-worker.mjs`, `a2a-adapter.test.mjs`, `recovery-worker.test.mjs`, `openspec/changes/align-wake-windows/tasks.md`.
- No changes to `bridge.mjs`, `comment_journal.py`, or Continuum static-profile adapters.
