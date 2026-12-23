## ADDED Requirements

### Requirement: Bounded A2A Cancel Confirmation
When Paperclip aborts an active A2A run after a task has been created, the adapter SHALL initiate `cancelTask` once, await the bounded cancellation attempt before returning, log whether cancellation was confirmed, and return `cancelled: true` with `cancelConfirmed`.

#### Scenario: Dispatched task cancelled before completion
- **WHEN** `ctx.signal` aborts while an A2A task is active
- **THEN** the adapter awaits the single `cancelTask` promise before returning
- **AND** the result has `exitCode: 1`, `cancelled: true`, `summary: ""`, and an accurate `cancelConfirmed` boolean

### Requirement: Abort Stops Durable Drain Without Losing Pre-Dispatch Work
When `ctx.signal` is aborted during durable comment processing, the coordinator SHALL stop claiming additional events, release any pre-dispatch claim back to `pending`, and release the issue lock if no dispatched claim remains.

#### Scenario: Abort fires before the next claim
- **WHEN** a durable drain loop checks `ctx.signal.aborted` before calling `claim_next`
- **THEN** no additional comment or assignment is claimed
- **AND** the lock is released if no claimed events remain

#### Scenario: Abort fires before dispatch of a claimed event
- **WHEN** a claimed event exits with `exitCode !== 0` and `dispatched` is false while `ctx.signal.aborted` is true
- **THEN** the event is released back to `pending`
- **AND** the drain loop stops without claiming subsequent events and releases the lock

### Requirement: Dispatched Abort Preserves Reconciliation Safety Quietly
When a dispatched durable event is cancelled or requires reconciliation, the coordinator SHALL keep the event in `claimed` state, return an empty `summary`, and record the diagnostic reason in `errorMessage` and `log()`.

#### Scenario: Dispatched comment is interrupted by Paperclip
- **WHEN** `executeOne` returns after dispatch with `exitCode !== 0` and `cancelled: true`
- **THEN** the comment remains `claimed` and is not automatically returned to `pending`
- **AND** the result has `summary: ""` and includes `errorMessage`, `cancelled: true`, and `cancelConfirmed`
