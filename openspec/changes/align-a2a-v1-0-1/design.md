# Design: Official A2A v1.0.1 Alignment & Origin-Pinned Credential Isolation

## Decisions
1. **Interface Selection & Version Matching (`selectAgentInterface`)**:
   - Inspect `card.supportedInterfaces` in declared preference order for entries with `protocolBinding` equal to `JSONRPC` (case-insensitive).
   - Match protocol family by major/minor prefix (`1.*` -> `'1.0'`, `0.3*` / `0.2*` -> `'0.3'`), honoring explicit `protocolMode` (`a2a-1.0` or `a2a-0.3`) when set.
   - In `discoverAgentCard`, when `card.supportedInterfaces` is present, validate JSONRPC support directly from `supportedInterfaces` without requiring legacy `preferredTransport`.
   - Propagate optional `selectedInterface.tenant` into `SendMessage`, `SendStreamingMessage`, `GetTask`, and `CancelTask` request params.

2. **Same-Origin Endpoint Selection & Cross-Origin Credential Isolation**:
   - When `selectedInterface.url` is valid and shares the **exact same origin** (`protocol + host + port`) as the operator-configured `endpoint`, use `selectedInterface.url` as `rpcEndpoint` (enabling path routing such as `/a2a/v1`).
   - When `selectedInterface.url` has a **different origin**, keep `rpcEndpoint` pinned to the operator-configured `endpoint` and record `crossOriginInterfaceUrl` for `testEnvironment` diagnostics. Configured `authHeaders` are never transmitted to an unconfigured origin.

3. **Strict A2A 1.0.1 Wire Framing & No Cross-Version Resend**:
   - Send `A2A-Version: 1.0` and `Accept: application/a2a+json, application/json` (or `text/event-stream, ...` for streaming) on v1.0 calls.
   - Encode outbound user messages with `role: "ROLE_USER"`, kind-less `{ text }` parts, and `configuration: { returnImmediately: true }`.
   - Unwrap oneof `SendMessageResponse` (`task` | `message`) and `StreamResponse` (`task` | `message` | `statusUpdate` | `artifactUpdate`), validating `ROLE_AGENT` on direct messages and `id` + `status.state` on tasks, as well as bare `Task` objects returned by `GetTask`.
   - Never downgrade or resend a failed `1.0` request as `0.3` on `-32601` (preventing ambiguous cross-version duplicate side effects). Same-version streaming-to-polling fallback on `-32601` / `HTTP 404/405/501` remains supported.

4. **Streaming Snapshot + Delta Synthesis**:
   - Merge initial `task` stream snapshots with subsequent `artifactUpdate` chunks and `statusUpdate` state transitions so streamed artifacts are never overwritten by an earlier `TASK_STATE_SUBMITTED` / `TASK_STATE_WORKING` snapshot.
   - Only perform a follow-up `GetTask` after a `completed` v1.0 stream if no answer text was delivered inline in the stream.
