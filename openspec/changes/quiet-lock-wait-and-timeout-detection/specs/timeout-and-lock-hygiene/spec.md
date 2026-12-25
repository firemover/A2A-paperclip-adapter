## ADDED Requirements

### Requirement: Silent Issue Thread on Lock-Held Wake Exit
When `processDurableComments` cannot acquire the issue lock within the bounded wait, it SHALL return `exitCode: 1` with `summary: ""` and a descriptive `errorMessage` so Paperclip does not publish a thread comment.

#### Scenario: Concurrent wake sees held issue lock
- **WHEN** `processDurableComments` fails to acquire the lock after `commentLockWaitSteps`
- **THEN** the returned result has `exitCode: 1`, `summary: ""`, and `errorMessage` mentioning `Issue lock is held`

### Requirement: Accurate Timeout Detection and Peer Task Cleanup
When the adapter's `timeoutSec` deadline expires while `ctx.signal` is not aborted—even if `fetch` throws `AbortError`—the adapter SHALL set `timedOut: true`, format `errorMessage` with `A2A deadline exceeded (<timeoutSec>s)`, attempt bounded `cancelTask` if an active task exists, and return `summary: ""`.

#### Scenario: Composite AbortSignal deadline expires during active task polling
- **WHEN** `timeoutSignal` aborts with an `AbortError` while polling an active A2A task
- **THEN** the adapter awaits bounded `tasks/cancel`, sets `timedOut: true` and `summary: ""`, and includes `A2A deadline exceeded` in `errorMessage`

### Requirement: Deduplicated Dispatched Error Annotation
When `durable-comment-wakes.mjs` enters `reconcile()` for a dispatched child execution failure, it SHALL NOT duplicate `(request was dispatched to A2A peer)` if the child `errorMessage` already contains that annotation, and SHALL preserve `timedOut` from the child result.

#### Scenario: Child adapter already annotated dispatched error
- **WHEN** `executeOne` returns after dispatch with `timedOut: true` and `errorMessage` containing `(request was dispatched to A2A peer`
- **THEN** `processDurableComments` returns `timedOut: true` and an `errorMessage` containing `(request was dispatched to A2A peer` only once
