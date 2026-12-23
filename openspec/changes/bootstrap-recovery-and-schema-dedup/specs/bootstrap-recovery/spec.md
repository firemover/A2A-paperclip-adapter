## ADDED Requirements

### Requirement: Pre-Dispatch Bootstrap Recovery Metadata
When an adapter run or durable comment coordinator run fails or is cancelled before any A2A peer dispatch or completed event occurs in that run, the returned result SHALL include `executionRecovery: { kind: "bootstrap", providerWorkStarted: false }` at top-level and in `resultJson.executionRecovery`, and SHALL include `resultJson.executionCancellation: { state: "acknowledged", forced: false }` when cancelled.

#### Scenario: Durable run cancelled before first dispatch
- **WHEN** `ctx.signal` aborts before the first claimed durable event dispatches to the A2A peer
- **THEN** the result includes `executionRecovery: { kind: "bootstrap", providerWorkStarted: false }` and `resultJson.executionCancellation: { state: "acknowledged", forced: false }`

#### Scenario: Durable run aborted on second event after first event completed
- **WHEN** the first comment in a durable batch completes and `ctx.signal` aborts before the second comment dispatches
- **THEN** the second comment is returned to `pending` and the lock is released
- **AND** the returned result does NOT claim `providerWorkStarted: false`

### Requirement: Unique Adapter Configuration Schema Keys
`getConfigSchema()` SHALL return unique `key` values across all configuration fields with no duplicate `commentJournalPath` or `commentCutover` entries.

#### Scenario: Inspecting config schema keys
- **WHEN** `getConfigSchema()` is called
- **THEN** every entry in `fields` has a distinct `key`
