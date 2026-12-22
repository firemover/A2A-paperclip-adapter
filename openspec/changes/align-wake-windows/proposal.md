# Align A2A wake windows with the peer response timeout

## Problem
The A2A client stopped polling an active task after a fixed 250 polls (~300 s at the default poll interval), so a comment wake whose peer Presence turn takes longer than that failed with MAX_POLLS_EXCEEDED even when timeoutSec allowed a longer wait. The durable wake's lease used a configured commentLeaseSec as-is, so a small configured lease could expire while the wake was still legitimately in flight.

## Proposed change
- Poll `tasks/get` for an active A2A task for the whole configured `timeoutSec` window: pass `maxPolls = ceil(timeoutSec*1000 / pollIntervalMs) + 2` to the A2A client at both call sites.
- The durable comment wake lease is `max(300, timeoutSec + 60)` even when `commentLeaseSec` is configured smaller; a configured larger value still wins.
- Deployment alignment (config, not code): peer `A2A_RESPONSE_TIMEOUT_SEC` <= 1740, adapter `timeoutSec` above it (1800), `commentLeaseSec` = 1860. Live 22.12.2026: peer 1740, adapter timeoutSec 1800, commentLeaseSec 1860.

## Status and scope
A late answer beyond the configured timeout stays an ambiguous outcome: the adapter/peer reconciliation path (claimed journal row, operator resolution) is unchanged; this change only stops premature poll exhaustion and lease undercutting. Independent review was not performed before this commit.
