# Spec: Paperclip agent authority

## ADDED Requirements

### Requirement: Scoped authority and secret boundary
The adapter SHALL expose to the peer only the explicitly approved brief text and protocol-required identifiers; it SHALL NOT forward Paperclip JWTs, API keys, unrelated issue fields or operator secrets.

#### Scenario: Peer request content
- **WHEN** the adapter sends the brief to the configured A2A endpoint
- **THEN** the request carries the documented text-only message and no Paperclip credential

### Requirement: Explicit approval and once-only dispatch
The adapter SHALL require a local operator approval bound to the exact brief and normalized recipient fingerprint before dispatch, and SHALL preserve the local reservation when an outcome is ambiguous.

#### Scenario: Changed profile or brief
- **WHEN** the peer profile fingerprint or approved brief changes
- **THEN** dispatch is refused and the issue is not sent until a new explicit approval exists

#### Scenario: Ambiguous outcome
- **WHEN** the peer call times out, is cancelled or returns an unrecognized response
- **THEN** the adapter reports failure, keeps the reservation and does not automatically repeat `message/send`
