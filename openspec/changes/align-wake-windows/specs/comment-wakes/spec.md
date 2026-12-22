# Align A2A wake windows

## ADDED Requirements

### Requirement: Active task polling lasts the configured wake timeout
The A2A client SHALL poll `tasks/get` for an active task for the whole configured `timeoutSec` window: the poll limit is derived from `timeoutSec` and `pollIntervalMs` (ceil(timeoutSec*1000 / pollIntervalMs) + 2) rather than a fixed 250 polls.

#### Scenario: Long presence turn is awaited to the timeout
The peer returns a task in `working` for longer than 250 poll intervals while `timeoutSec` is larger.
- **WHEN** the wake's `timeoutSec` is 1800 and `pollIntervalMs` is 1200
- **THEN** the client keeps polling until the task is terminal or the timeout signal aborts.

### Requirement: Durable wake lease never drops below the wake timeout plus margin
The durable comment wake SHALL use a lease of at least `max(300, timeoutSec + 60)` seconds; a configured `commentLeaseSec` MAY only raise it.

#### Scenario: Configured lease is smaller than the timeout
- **WHEN** `timeoutSec` is 1800 and `commentLeaseSec` is 900
- **THEN** the lease used is 1860 seconds.
