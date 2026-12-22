# Comment wake recovery

## ADDED Requirements

### Requirement: Issue lock carries a bounded lease
The durable journal SHALL track a lease (owner token and expiry) for the issue lock; the holder renews it before each claim, and `renew_lock` SHALL fail once the lock token no longer matches.

#### Scenario: Holder renews its lease
- **WHEN** the lock holder calls `renew_lock` with its token
- **THEN** the stored expiry moves forward and the call returns true.

#### Scenario: Lost lock is detected
- **WHEN** the lock token changed or the lock was released and the old holder calls `renew_lock`
- **THEN** the call returns false so the wake reconciles instead of claiming.

### Requirement: Expired orphaned lock is taken over only without claims
`acquire` SHALL replace an existing lock with a new token and lease only when the lease is expired (missing, mismatched token or `expires_at <= now`) and the issue has zero claimed events; with an active lease or any claimed event it SHALL return no token.

#### Scenario: Wake behind an expired lock takes over
- **WHEN** a wake arrives while another worker holds a lock whose lease has expired and nothing is claimed
- **THEN** the wake takes over the lock and delivers the pending events.

#### Scenario: Claimed event blocks takeover
- **WHEN** a claimed comment or assignment exists on the issue
- **THEN** `acquire` never issues a token and the claimed event is not claimed or executed again.

### Requirement: Held lock produces a bounded wait then failure
A wake meeting a held lock SHALL poll for takeover a bounded number of steps before returning the `Wake needs attention` result with the issue-lock message.

#### Scenario: Lock stays held beyond the wait
- **WHEN** the lock is active or claimed events exist for the whole bounded wait
- **THEN** the wake returns exit code 1 with an `Issue lock is held` error and records its events as pending.

### Requirement: Pending events are delivered by the next wake after recovery
Pending verified events surviving a lock-held wake SHALL be claimed by the next wake for the issue once its lease is expired or the lock is released; no operator step is required.

#### Scenario: Pending event delivered automatically
- **WHEN** an event arrived while a lock was held and the lease later expires
- **THEN** the next wake claims and executes that pending event.

### Requirement: Attempts are bounded and exhausted events are quarantined
Pre-dispatch release SHALL count attempts per event; at `maxAttempts` the event SHALL become `quarantined` (comment with reason `max_attempts`, assignment state `quarantined`) and SHALL NOT be claimed again.

#### Scenario: Repeated failure reaches the limit
- **WHEN** a pending comment fails before dispatch `maxAttempts` times
- **THEN** it is quarantined and a later wake completes without executing it again.
