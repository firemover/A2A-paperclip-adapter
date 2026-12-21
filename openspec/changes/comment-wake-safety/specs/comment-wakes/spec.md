# Comment wake safety

## ADDED Requirements

### Requirement: Explicit comment identity is respected
A comment wake naming an absent ID SHALL NOT substitute a different comment. With durable processing disabled the wake exits silently and logs why. With durable processing enabled the explicit ID is recorded as quarantined and logged; other verified events in the queue still proceed.

#### Scenario: Explicit ID absent
- **WHEN** an issue comment wake names an ID not returned by the issue comments endpoint
- **THEN** no peer dispatch for that comment occurs, and no last-comment fallback is used.

### Requirement: Default filtered wakes remain silent
When durable processing is unconfigured, filtered recovery wakes SHALL remain silent even if they contain comment IDs and log that a comment may have been coalesced.

#### Scenario: Filtered recovery wake, default configuration
- **WHEN** an issues-mode filtered wake carries IDs and durable processing is disabled
- **THEN** a diagnostic is logged and there is no peer dispatch or issue comment.

### Requirement: Opt-in durable processing
When explicitly configured after a coordinated cutover, the adapter SHALL record named comment IDs before reading Paperclip, verify issue and comment identity, and process pending verified events under one issue lock.

#### Scenario: Crash during a claim
- **WHEN** the worker dies after a claim
- **THEN** the issue lock and the claimed comment or assignment remain recorded; a later wake records its IDs as pending and does not dispatch.

#### Scenario: Loss of journal
- **WHEN** the configured journal is absent or uninitialized
- **THEN** dispatch fails closed and an operator must investigate; the adapter SHALL NOT create a replacement automatically.

#### Scenario: Assignment wake without comment IDs
- **WHEN** an assignment wake has no comment IDs and durable processing is enabled
- **THEN** the request is recorded and processed under the same issue lock before comments.

### Requirement: One lock holder drains the queue
While holding the issue lock the adapter SHALL process pending verified comments in creation order until none remains. A concurrent wake SHALL record its IDs as pending and defer to the lock holder instead of failing.

#### Scenario: Concurrent wakes on one issue
- **WHEN** a second wake registers IDs while another worker holds the issue lock
- **THEN** its IDs become pending and the lock holder picks them up. If the lock was released first, the new wake acquires it. No wake strands pending events because it saw an extra ID.

#### Scenario: Quarantined event
- **WHEN** a wake names an unverified, undated or pre-cutover event
- **THEN** that event is retained as quarantined, logged, and not dispatched; other verified events proceed.

#### Scenario: Event arriving after dispatch begins
- **WHEN** another ID is registered after an earlier claim was dispatched
- **THEN** the in-flight dispatch cannot be reordered or recalled; chronology is limited to events registered before each claim.

### Requirement: Claims are not retried automatically
A claimed event SHALL NOT be retried automatically, including after a process crash, because a claim can mean the peer received the request while the response was lost.

#### Scenario: Ambiguous dispatch
- **WHEN** a dispatch fails and the reply is not confirmed
- **THEN** the event stays claimed and its issue lock stays held for operator reconciliation.

### Requirement: Assignment requests follow issue state
Assignment wakes carry no stable event identity. The adapter SHALL record a per-issue request that is cleared on completion or on a stale silent no-op, and process it first under the issue lock.

#### Scenario: Repeated assignment after completion
- **WHEN** a repeated assignment wake arrives after a successful reply
- **THEN** the issue is no longer actionable (for example `in_review`), the wake is a silent no-op, and its request is cleared. A later genuine reassignment to `todo` or `in_progress` is processed again.

### Requirement: Verified comment snapshot is dispatched
The adapter SHALL dispatch the verified comment snapshot without re-fetching its body, and a reply already posted for a comment ID SHALL NOT be sent again on retry.

#### Scenario: Reply posted but status update failed
- **WHEN** the reply comment was posted but the configured status PATCH failed
- **THEN** the event is recorded completed (the reply is not sent twice), and the run returns an error naming the failed status update.

### Requirement: Recovery preserves verified work and session continuity

A worker SHALL retry verification of already registered, awaiting-verification comments on a subsequent wake for the same issue. It SHALL snapshot the IDs before the authoritative API read so later arrivals are not judged against an earlier response. A failed API read SHALL leave those IDs awaiting verification. A lock holder SHALL check for and verify newly awaiting IDs before releasing the issue lock so a concurrent wake cannot leave them behind.

A worker releasing its issue lock after a pre-dispatch failure SHALL atomically check for non-excluded pending work. If such work arrived, it SHALL continue draining before release; excluded failures remain pending for a later wake.

When a peer reply was posted but a later operation failed, the event SHALL be completed without replay and its returned session parameters SHALL be used by subsequent events and retained in the final failure result.

Operator reconciliation SHALL NOT promote an awaiting-verification or unverified quarantined comment directly to pending. A quarantined comment may be restored to pending only if it has a valid stored verified snapshot; claimed events require explicit operator disposition after examining the external effects.

#### Scenario: Verification read fails and another wake arrives
- **WHEN** a comment is registered and its verification read fails, then a later wake arrives for the same issue
- **THEN** the registered comment is verified again against the authoritative response before dispatch.

#### Scenario: Another comment arrives while a failed worker releases its lock
- **WHEN** a pre-dispatch failure is excluded from retry and another verified comment becomes pending before lock release
- **THEN** the lock holder continues draining the new comment before releasing the lock.

#### Scenario: Posted reply followed by a status failure
- **WHEN** a reply is posted, its status update fails, and another comment is processed in the same drain
- **THEN** the later dispatch and the final failure result preserve the most recent session parameters.

#### Scenario: Operator attempts to replay an unverified comment
- **WHEN** an operator requests a pending state for a comment without a valid verified snapshot
- **THEN** the journal refuses that transition.
