# Unattended recovery amendment (isolated candidate)

## Goal and safety contract
A persistent, restartable driver discovers pending issue keys and requests fresh authorized execution through a supported Paperclip lifecycle. It never manufactures an assignment or reuses stale run credentials. Until such a lifecycle is verified, an injectable isolated driver is testable but is not connected to production and cannot claim unattended production recovery.

Lock and lease creation must be atomic. Missing or mismatched leases are ambiguous and cannot justify takeover; an expired matching lease may be replaced only in the same transaction that checks zero claims. Claimed/dispatched effects are never retried automatically: uncertain external outcomes require reconciliation or peer-enforced idempotency. Alert on ambiguous/claimed locks; do not unlock them. Recovery of pending records must verify existing comment identity and issue in a fresh authenticated context before dispatch.

## Scenarios
- A pending record remains after a locked wake; when the lease expires or lock is released, a running driver requests a recovery run without a second event.
- Driver restart rediscovers the same pending issue from durable state, without relying on process memory.
- Concurrent lock holders cannot be created through lease-registration gaps or takeover races.
- A claimed/dispatched event is never replayed after timeout, lease expiry or driver restart; it remains visible for reconciliation.
- A recovery run with no incoming comment IDs explicitly drains registered pending events, never creates a synthetic issue assignment.

## Verification and limits
Tests use disposable fixtures, isolated journal and simulated fresh authorized callbacks. Inspect local Paperclip source read-only; any production integration needs verified supported wake initiation, scoped short-lived credentials and matching deployed build. No claim of live verification or exactly-once delivery follows from this candidate.
