# Design

## Current verified state

Published adapter head `b1c8bd` fixes multipart comparison: each text part is line-ending-normalized before a single LF joins parts, including empty parts. The mock suite (68/68) and OpenSpec strict validation passed; Ark independently read the exact commit and ran the same commands. A live Agent Card check against Ark passed for card metadata only. No live Paperclip installation was changed to this version in this change.

## Gaps to close before a full product claim

These gaps are fact-based and independently confirmed only where stated:

1. **Comment-driven wake**: the installed Paperclip skill documents `wakeReason=issue_commented` with a wake comment id. The adapter currently drops every non-`issue_assigned` wake; Paperclip adapter context shape for comment wakes has not yet been verified in the installed server.
2. **Peer session continuity**: Ark reported her process has no continuation, `input-required`, cancellation, file parts, or Paperclip API callback; simpler peer implementations may vary. A2A capabilities must be negotiated or explicitly configured and fail closed without reporting them.
3. **Durable route**: Ark reported the current peer forwards rely on a `/tmp` proxy and an SSH forward not proven to survive restart. The host-side port layout is an operational prerequisite, not solved by adapter code.
4. **Paperclip feature surface**: attachments, status updates, transcript/card rendering, skills sync, cost reporting and model discovery need contract work and live verification; they must not be simulated with text messages.

## Phased approach

1. Keep the verified single-text dispatch contract as a stable base, with its security invariants unchanged.
2. Add a narrowly scoped, tested comment-response wake only after reading the installed Paperclip adapter context and adding mocks plus one live Paperclip test. Never forward full issue history; only the explicitly approved triggering text.
3. Define an A2A capability handshake or static profile fields for optional lifecycle features, then implement each only when a live peer supports it. Unknown or missing capability declines the feature visibly.
4. Separate durable transport setup (persistent unit/service and host firewall) from the adapter. Verify with a real host/container restart before calling it durable.

## Non-goals of this change

This change does not alter live Paperclip, ANEC, Ark's process, ports or secrets. It does not claim full feature parity with Hermes; it states the current boundary and an incremental path.
