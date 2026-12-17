# Spec: Paperclip agent lifecycle

## ADDED Requirements

### Requirement: Verified execution wake
The adapter SHALL act only on wake reasons and issue context for which its tested contract can bind the work, and reject unknown or mismatched context without dispatch.

#### Scenario: Assignment wake
- **WHEN** Paperclip invokes the adapter with an `issue_assigned` wake and verified local issue/agent binding
- **THEN** the adapter may dispatch the approved brief exactly once under the existing contract

#### Scenario: Unsupported wake
- **WHEN** a wake reason is not implemented and tested, such as an unverified comment wake
- **THEN** the adapter returns a visible no-op or error without contacting the peer or posting a comment

### Requirement: Explicit continuation and cancellation boundary
The adapter contract SHALL document which A2A lifecycle operations it supports and SHALL NOT report multi-turn sessions, cancellation, input-required or attachments as working unless a real peer and live Paperclip run have been verified.

#### Scenario: Unsupported peer capability
- **WHEN** the configured peer cannot provide a required lifecycle capability
- **THEN** the adapter or deployment configuration makes the limitation visible and the work remains explicitly partial, not reported as complete
