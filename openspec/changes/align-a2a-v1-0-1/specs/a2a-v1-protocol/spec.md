## ADDED Requirements

### Requirement: A2A v1.0.1 Agent Card Discovery and Interface Selection
The client SHALL select `JSONRPC` entries from `AgentCard.supportedInterfaces` supporting `1.*` (`1.0`, `1.0.1`) and `0.3*` versions without requiring legacy `preferredTransport`, propagate `tenant` when declared on the selected interface, and honor explicit `protocolMode` overrides (`a2a-1.0` and `a2a-0.3`).

#### Scenario: Pure A2A 1.0.1 Agent Card with supportedInterfaces and tenant
- **WHEN** an Agent Card omits `preferredTransport` and declares `supportedInterfaces: [{ url: "http://127.0.0.1:18800/a2a/v1", protocolBinding: "JSONRPC", protocolVersion: "1.0.1", tenant: "t-1" }]`
- **THEN** discovery selects protocol family `"1.0"`, `rpcEndpoint` `"http://127.0.0.1:18800/a2a/v1"`, and forwards `tenant: "t-1"` on RPC requests

#### Scenario: Explicit a2a-0.3 mode overrides dual-stack 1.0 preference
- **WHEN** an Agent Card lists both `1.0` and `0.3` JSONRPC interfaces and `protocolMode` is `"a2a-0.3"`
- **THEN** the adapter selects the `0.3` interface and sends A2A v0.3 `message/send` requests without `A2A-Version: 1.0`

### Requirement: Origin-Pinned Endpoint Selection and Credential Isolation
When a selected `AgentInterface.url` has a different origin from the operator-configured `endpoint`, the adapter SHALL keep all RPC requests and `authHeaders` pinned to the configured `endpoint` and SHALL NOT transmit credentials to the foreign origin.

#### Scenario: Cross-origin interface URL in Agent Card with Bearer auth configured
- **WHEN** `endpoint` is `"https://trusted.example.com/"` with Bearer auth and `supportedInterfaces[0].url` is `"https://foreign.example.net/rpc"`
- **THEN** all JSON-RPC requests and `Authorization` headers are sent only to `"https://trusted.example.com/"` and never to `"https://foreign.example.net/rpc"`

### Requirement: A2A v1.0.1 JSON-RPC, SSE Streaming, and Fail-Closed Error Semantics
In A2A `1.0` mode, the client SHALL send `A2A-Version: 1.0`, `ROLE_USER`, kind-less `{ text }` parts, and `returnImmediately: true`, unwrap `SendMessageResponse` and `StreamResponse` oneof payloads, extract `ROLE_AGENT` answers from artifacts, status messages, direct messages, and `Task.history`, and fail closed without cross-version v0.3 resend when `SendMessage` returns `-32601` or malformed wrappers.

#### Scenario: A2A 1.0.1 SSE stream with initial task snapshot, artifact chunks, and terminal statusUpdate
- **WHEN** `SendStreamingMessage` streams `{ task: { id: "t1", status: { state: "TASK_STATE_WORKING" } } }`, `{ artifactUpdate: { taskId: "t1", artifact: { artifactId: "a1", parts: [{ text: "Hello " }] }, append: false } }`, `{ artifactUpdate: { taskId: "t1", artifact: { artifactId: "a1", parts: [{ text: "v1.0.1" }] }, append: true } }`, and `{ statusUpdate: { taskId: "t1", status: { state: "TASK_STATE_COMPLETED" } } }`
- **THEN** `sendAndAwait` completes with `"Hello v1.0.1"`

#### Scenario: SendMessage -32601 fails closed without cross-version resend
- **WHEN** protocol family is `"1.0"` and `SendMessage` returns JSON-RPC error `-32601`
- **THEN** execution fails closed after 1 `SendMessage` call without sending v0.3 `message/send`
