# Tasks

## 1. Verified baseline

- [x] 1.1 Fix multipart text comparison and add CR boundary regression tests; commit `b1c8bdc9ada5e587fb8ef8c597004d2836e84512` published to private `main`; later design commit is `34d0b68ae0e1cfeffeed1dd9b083550dfa9a4d9f`.
- [x] 1.2 Executor ran local `node --test` 68/68 and `openspec validate fix-part-boundaries --strict`; Ark read the exact commit, confirmed the code change, and independently ran the same suite: run `run-20261217T204829756292Z-d2268a6b`, Node v22.24.0, 68/68 passed, plus `openspec validate --strict fix-part-boundaries` valid.
- [x] 1.3 Record that live Paperclip installation and end-to-end execution were not re-run on this version.

## 2. Product capability specification

- [x] 2.1 Document current gaps and explicit boundaries in proposal/spec/design.
- [ ] 2.2 Verify installed Paperclip adapter context fields for `issue_commented` wake (read installed source and evidence, no live changes).
- [ ] 2.3 Define and review with Ark a capability handshake or static profile fields for sessions, cancellation, input-required and attachments; specify fail-closed behavior for unsupported peers. Any change to Ark's process or boot for this requires Ark's separate consent.
- [ ] 2.4 Design durable peer transport (persistent process/service listening inside the network namespace or a proxy in the same namespace, host firewall, verified by a real host/container restart, not `/tmp`) as deployment work, separate from adapter code. Ark's separate consent is required for any change to her process or bind.

## 3. Implementation stages

- [ ] 3.1 Implement a bounded comment-response wake if and only if verified against live Paperclip context; add mock and live tests.
- [ ] 3.2 Implement any supported lifecycle capability from 2.3 with peer and Paperclip live tests, keeping approval, reservation and result binding invariants.
- [ ] 3.3 Define authority limits for Paperclip API callbacks and secrets; implement only with explicit scope and review; never place a Paperclip JWT in the peer process.
- [ ] 3.4 Re-run full mock suite, OpenSpec validation, and independent Ark review on the exact final SHA.

## 4. Publication

- [ ] 4.1 Publish reviewed commits to private repository and confirm SHA via GitHub read-back.
- [ ] 4.2 Report final outcome with live checks and remaining limitations; do not call product complete until live Paperclip peer flow and restart durability are verified.
