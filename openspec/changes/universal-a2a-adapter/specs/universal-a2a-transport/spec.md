# Spec: Universal A2A Transport

## ADDED Requirements

### Requirement: Agent Card Discovery and Protocol Compatibility
The adapter SHALL discover the configured peer's Agent Card from an explicit `cardUrl` or `/.well-known/agent-card.json` with fallback to `/.well-known/agent.json`, enforce HTTPS for remote endpoints unless `allowInsecureRemoteHttp` is enabled, and support both A2A v0.3 (`message/send`, `message/stream`, `tasks/get`, `tasks/cancel`) and A2A v1.0 (`SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask`) JSON-RPC profiles with fallback on `-32601`.

#### Scenario: Legacy Agent Card fallback
- **WHEN** `/.well-known/agent-card.json` returns HTTP 404
- **THEN** the client automatically retries `/.well-known/agent.json` and validates the returned Agent Card

#### Scenario: Remote plain HTTP rejected by default
- **WHEN** a non-loopback `endpoint` uses `http://` and `allowInsecureRemoteHttp` is false
- **THEN** configuration normalization fails closed before any network request is made

### Requirement: Streaming with Polling Fallback and Multi-Turn Sessions
The adapter SHALL use SSE streaming (`message/stream`) when enabled and advertised by `capabilities.streaming`, fall back to `message/send` plus bounded `tasks/get` polling when streaming is unsupported, persist A2A `contextId` via `sessionCodec`, handle `input-required`, and issue best-effort `tasks/cancel` when Paperclip aborts a run.

#### Scenario: Streaming fallback to polling
- **WHEN** `message/stream` returns JSON-RPC `-32601` (Method not found)
- **THEN** the client seamlessly falls back to `message/send` and bounded `tasks/get` polling

#### Scenario: Multi-turn comment continuation
- **WHEN** Paperclip wakes the agent with `issue_commented` on an issue that has a persisted `contextId`
- **THEN** the adapter sends the triggering comment with that `contextId` and skips self-authored comments to prevent reply loops

#### Scenario: Cancellation propagation
- **WHEN** Paperclip aborts `ctx.signal` while an A2A task is active
- **THEN** the adapter sends a best-effort `tasks/cancel` request for the active task ID and reports cancellation without posting a comment
