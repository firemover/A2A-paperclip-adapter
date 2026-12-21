# Comment wake safety

## ADDED Requirements

### Requirement: Explicit comment identity is respected
A comment wake naming an absent ID SHALL NOT substitute a different comment. With durable processing disabled the wake exits silently and logs why. With durable processing enabled the explicit ID is recorded as quarantined and the batch stops for reconciliation.

#### Scenario: Explicit ID absent
- **WHEN** an issue comment wake names an ID not returned by the issue comments endpoint
- **THEN** no peer dispatch for that comment occurs, and no last-comment fallback is used.

### Requirement: Default filtered wakes remain silent
When durable processing is unconfigured, filtered recovery wakes SHALL remain silent even if they contain comment IDs and log that a comment may have been coalesced.

#### Scenario: Filtered recovery wake, default configuration
- **WHEN** an issues-mode filtered wake carries IDs and durable processing is disabled
- **THEN** a diagnostic is logged and there is no peer dispatch or issue comment.

### Requirement: Opt-in durable processing
When explicitly configured and after a coordinated cutover, the adapter SHALL record all named IDs in one SQLite transaction, verify issue/company and comment identity, and dispatch eligible IDs in chronological order. The shared journal and issue-level lock prevent overlapping batches for that issue. Events without verified identity or time, pre-cutover events, and uncertain outcomes require reconciliation; no automatic replay is permitted. An unfinished batch retains its lock. Assignment is processed independently only after the batch is recorded and verified; no exactly-once effect is claimed.

#### Scenario: Crash during batch
- **WHEN** the worker stops after recording a batch but before completion
- **THEN** the issue lock and all IDs remain recorded, and a later wake cannot automatically resend any claimed event.

#### Scenario: Loss of journal
- **WHEN** the configured journal is absent or uninitialized
- **THEN** dispatch fails closed and an operator must investigate; the adapter SHALL NOT create a replacement automatically.

#### Scenario: Quarantined event
- **WHEN** a batch contains an unverified, undated or pre-cutover event
- **THEN** the entire batch is retained for reconciliation without peer dispatch.

#### Scenario: Concurrent different IDs
- **WHEN** a second wake registers IDs while another worker holds the issue lock
- **THEN** its IDs remain visible as pending. Before each subsequent comment or assignment claim, the worker atomically checks for noncompleted IDs outside its verified batch and stops without issuing that claim if any exist. The issue lock is retained; an operator must reconcile and arrange a verified resubmission. Automatic draining is not claimed.

#### Scenario: Event arriving after dispatch begins
- **WHEN** another ID is registered after an earlier claim was dispatched
- **THEN** the in-flight dispatch cannot be reordered or recalled; subsequent claims stop for reconciliation. Chronological order is limited to the verified batch and is not guaranteed across late-arriving wakes.

#### Scenario: Assignment without comment IDs
- **WHEN** an assignment wake has no comment IDs and durable processing is enabled
- **THEN** it uses the same durable issue lock and records an assignment claim before dispatch.

#### Scenario: Repeated assignment wake
- **WHEN** a later assignment arrives for an issue with a completed assignment record and no reliable event identity
- **THEN** it stops for operator reconciliation rather than silently repeating or treating a new assignment as an established replay.
