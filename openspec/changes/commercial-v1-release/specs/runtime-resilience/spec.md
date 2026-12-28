## ADDED Requirements

### Requirement: Transient Retry for Read-Only A2A Discovery and Task Polling
The A2A client SHALL retry `discoverAgentCard` and `tasks/get` (`GetTask`) up to 3 total attempts when a request fails with HTTP `429`, `502`, `503`, `504` or a transient network error while `signal` is not aborted, and SHALL NOT automatically retry `message/send` (`SendMessage`) or `message/stream` (`SendStreamingMessage`).

#### Scenario: Transient 503 during active task polling recovers
- **WHEN** `tasks/get` returns HTTP `503` once and returns a `completed` task on the next attempt
- **THEN** `sendAndAwait` completes with `state: "completed"` and the peer's answer without failing the run

#### Scenario: Non-idempotent message/send error is not retried
- **WHEN** `message/send` returns HTTP `503`
- **THEN** `sendAndAwait` rejects immediately after 1 `message/send` call

### Requirement: Graceful Fallback on Paperclip invalid_issue_disposition
When posting a completed A2A reply succeeds and the subsequent `PATCH` to `in_review` fails with HTTP `422` containing `invalid_issue_disposition`, the adapter SHALL log the disposition fallback and `PATCH` the issue status to `done` instead of failing the run.

#### Scenario: Paperclip rejects bare in_review transition without review path
- **WHEN** `completeStatus` is `"in_review"` and `PATCH /issues/:id` with `{"status":"in_review"}` returns HTTP `422` `invalid_issue_disposition`
- **THEN** the adapter sends `PATCH /issues/:id` with `{"status":"done"}` and returns `exitCode: 0`

### Requirement: Bounded Reference A2A Agent Server
`examples/minimal-a2a-agent.mjs` SHALL enforce a 1 MiB JSON request body limit (returning HTTP `413` when exceeded) and bound stored tasks and contexts to at most 500 entries each.

#### Scenario: Oversized JSON-RPC payload sent to minimal A2A agent
- **WHEN** a client sends a POST body larger than 1048576 bytes
- **THEN** the server responds with HTTP `413` without buffering unbounded data
