# Comment wake recovery (bounded)

## Problem
When an issue lock is left behind by a crashed or restarted worker, every later durable comment wake records its events but cannot deliver them: the lock is never released, `accept` keeps returning no token, and an operator must resolve it by hand. Pre-dispatch failures of pending events are released back to `pending` without any attempt bound, so a permanently failing event can cycle forever.

## Proposed change
Add a bounded automatic recovery layer on top of the durable journal without changing legacy behaviour when `commentJournalPath` is not configured:

- issue locks carry a lease (`issue_leases`), renewed by the holder;
- an expired lease on a lock with no claimed events can be taken over by the next wake (bounded `acquire`);
- a wake that meets a held lock waits a bounded number of poll steps before reporting `Wake needs attention`;
- pre-dispatch release counts attempts (`event_attempts`) and quarantines an event after a bounded number of attempts (`max_attempts`);
- claimed events are never released or taken over automatically.

## Status and scope
The defaults are fixed constants (lease 300 s, 15 poll steps of 200 ms, 3 attempts); tests may pass `leaseSec`, `maxAttempts`, `commentLockWaitSteps`, `commentLockPollMs` in the journal/config objects. No existing op signature, journal file or schema check is reset: recovery state lives in new tables, and `assignments` only widens its state check to admit `quarantined`. Delivery is still triggered by a wake for the issue (recovery pass at wake start); there is no separate scheduler.
