# Spec: Paperclip Alignment

## ADDED Requirements

### Requirement: Coalesced comments in default mode are not dropped
When durable comment journaling is disabled and Paperclip provides multiple explicit IDs in `ctx.context.wakeCommentIds`, the adapter SHALL collect every matching non-self comment in order and include all of them in the dispatched prompt rather than silently dropping earlier IDs.

#### Scenario: Coalesced two-comment wake without durable journal
- **WHEN** `ctx.context.wakeReason` is `issue_commented` with `wakeCommentIds: ["c1", "c2"]` and `commentJournalPath` is unset
- **THEN** the adapter includes both `c1` and `c2` comment bodies in the A2A prompt in order

#### Scenario: Scalar and array IDs are both present
- **WHEN** a wake includes distinct scalar and array comment IDs
- **THEN** all distinct explicit IDs are included, and if only some of the IDs can be found the run fails without partial dispatch.

### Requirement: Manual issue wakes remain actionable
The stale-assignment checkout guard SHALL apply only to `issue_assigned` wakes. A `manual` wake targeting an `in_review` or `blocked` issue SHALL proceed instead of exiting as a stale assignment no-op.

#### Scenario: Manual run on an in_review issue
- **WHEN** Paperclip invokes `execute` with `wakeReason: "manual"` on an issue in `in_review` status
- **THEN** the adapter dispatches the issue to the A2A peer without rejecting it as a stale assignment

### Requirement: Durable comment journal is configurable and verified in testEnvironment
`getConfigSchema()` SHALL expose `commentJournalPath` and `commentCutover`, and `testEnvironment()` SHALL probe the configured journal and Python runtime, failing closed if the journal is missing/uninitialized or `python3` is unavailable.

#### Scenario: Uninitialized journal fails testEnvironment
- **WHEN** `commentJournalPath` and `commentCutover` are configured pointing to a nonexistent file
- **THEN** `testEnvironment()` returns `status: "fail"` with a diagnostic check code `a2a-comment-journal`
