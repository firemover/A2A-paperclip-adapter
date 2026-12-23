# Spec: Durable Wake Config

## ADDED Requirements

### Requirement: Durable wake tuning options are preserved by normalizeAdapterConfig
`normalizeAdapterConfig()` SHALL preserve `commentLeaseSec`, `commentMaxAttempts`, `commentLockWaitSteps`, and `commentLockPollMs` when supplied as valid integers (positive for lease/attempts/poll, non-negative for wait steps). When `commentLeaseSec` is supplied, it SHALL be floored at `max(300, timeoutSec + 60)`.

#### Scenario: Operator configures a larger comment lease
- **WHEN** `adapterConfig` sets `timeoutSec: 600` and `commentLeaseSec: 900`
- **THEN** `normalizeAdapterConfig()` returns `commentLeaseSec: 900` and `processDurableComments()` receives `900`

#### Scenario: Operator configures a lease below timeout plus margin
- **WHEN** `adapterConfig` sets `timeoutSec: 600` and `commentLeaseSec: 120`
- **THEN** `normalizeAdapterConfig()` returns `commentLeaseSec: 660`

#### Scenario: Operator configures retry and lock-wait tuning
- **WHEN** `adapterConfig` sets `commentMaxAttempts: 5`, `commentLockWaitSteps: 0`, and `commentLockPollMs: 500`
- **THEN** `normalizeAdapterConfig()` preserves all three values instead of dropping them

### Requirement: Recovery coordinator honors PAPERCLIP_A2A_PYTHON
`recovery-worker.mjs` SHALL resolve its Python executable from `PAPERCLIP_A2A_PYTHON` (defaulting to `python3`) and fail with a descriptive error when the binary is not found.

#### Scenario: Missing Python binary
- **WHEN** `queryJournal()` is invoked with a nonexistent Python executable
- **THEN** it rejects with an error mentioning `Python 3` and the missing binary name
