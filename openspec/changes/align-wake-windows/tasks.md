## Align wake windows
- [x] Poll an active A2A task for the configured timeout window (derived maxPolls).
- [x] Floor the durable wake lease at max(300, timeoutSec + 60).
- [x] Node suites pass (a2a-adapter, durable-comment-wakes, recovery-worker, bridge).
- [x] Live alignment applied and verified: peer A2A_RESPONSE_TIMEOUT_SEC=1740, adapter timeoutSec=1800, commentLeaseSec=1860; comment 65afb7de completed by the recovery wake and its reply posted to CON-17 at 18:51:58Z.
- [ ] Independent review of this diff.
