# Paperclip Universal A2A Adapter

Universal [Paperclip](https://github.com/paperclipai/paperclip) external adapter for **any AI agent implementing the Agent2Agent (A2A) protocol**, built on top of the Continuum Paperclip adapter foundation.

Install this package once in Paperclip (**Settings → Adapters → Install from local directory** or npm), then connect any number of A2A agents directly from Paperclip's UI without editing code or duplicating adapter packages.

## Features (`a2a_agent`)

- **Zero-code per-agent configuration**: Declarative `getConfigSchema()` renders connection, authentication, protocol, transport, session, and safety fields directly in the Paperclip UI.
- **Broad A2A compatibility**:
  - Automatic Agent Card discovery (`/.well-known/agent-card.json` with fallback to `/.well-known/agent.json`, or explicit `cardUrl`).
  - **A2A v0.3 JSON-RPC** (`message/send`, `message/stream`, `tasks/get`, `tasks/cancel`) and **A2A v1.0 JSON-RPC** (`SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask`) with automatic detection and fallback.
  - **SSE streaming** (`message/stream`) when advertised by the Agent Card, with automatic fallback to `message/send` + bounded `tasks/get` polling.
  - Handles both `Task` responses (artifacts, `status.message`, `history`) and direct synchronous `Message` replies.
- **Full Paperclip issue lifecycle**:
  - `issue_assigned` — checks out the issue, dispatches the brief, posts the agent's reply.
  - `issue_commented` / `issue_mentioned` / `issue_reopened_via_comment` — continues the conversation using persisted A2A `contextId` (`sessionCodec`) and automatically skips self-authored comments to prevent reply loops.
  - `input-required` — posts the agent's clarifying question on the issue and preserves `contextId` / `taskId` so the next human comment resumes the task.
  - Cancellation — sends best-effort `tasks/cancel` when Paperclip aborts a run.
  - Live transcript UI — ships `./ui-parser` (`ui-parser.cjs`, `paperclip.adapterUiParser: "1"`) for structured status and streaming assistant output in Paperclip's run log.
- **Security & safety**:
  - Paperclip's `authToken` (JWT) is used **only** for local Paperclip API calls and is **never** forwarded to external A2A agents.
  - Supports `none`, `bearer`, `basic`, and `api_key` authentication to the A2A agent.
  - Remote A2A and Paperclip URLs require HTTPS by default (loopback HTTP allowed; dev override `allowInsecureRemoteHttp` is opt-in).
  - Neutralizes `@mentions` (`@` → `＠`) in posted replies by default to prevent accidental mention loops.
  - Filters empty replies, `pong`, echoes, and configurable `receiptTexts` / `receiptPrefixes`.
  - Run-scoped comment idempotency (`<!-- a2a-run:<runId> -->`) prevents duplicate comments on retry.

## Quick Start in Paperclip

1. Clone or copy this repository onto your Paperclip host:
   ```bash
   git clone https://github.com/firemover/continuum-paperclip-adapter.git
   ```
2. In Paperclip, open **Settings → Adapters → Install from local directory** and point it to the repository directory (or install via API `POST /api/adapters/install` with `{"packageName": "/path/to/continuum-paperclip-adapter", "isLocalPath": true}`).
3. Create a new Agent in Paperclip and choose adapter type **A2A Agent (Universal)** (`a2a_agent`).
4. Configure the agent's **A2A Endpoint URL** (for example `http://127.0.0.1:18800/` for a local Ouroboros peer, or `https://your-agent.example.com/a2a/`), optional authentication, and session/transport preferences.
5. Click **Test Environment** to verify Agent Card discovery, protocol version, capabilities, and skills.
6. Assign an issue to the agent — it will execute via A2A and post its response as a comment; reply in comments to continue the same A2A session (`contextId`).

## Architecture & Files

### Universal A2A Adapter (root package)
- `package.json` — Paperclip external adapter package manifest (`exports["."]`, `exports["./ui-parser"]`, `paperclip.adapterUiParser: "1"`).
- `index.mjs` — Paperclip external-adapter entrypoint exporting `type`, `label`, `createServerAdapter`, `getConfigSchema`, `sessionCodec`, plus Continuum exports.
- `a2a-adapter.mjs` — Universal `a2a_agent` Paperclip `ServerAdapterModule` implementation.
- `a2a-client.mjs` — Reusable A2A JSON-RPC + SSE client, Agent Card discovery, and result extraction.
- `ui-parser.cjs` — Paperclip UI transcript parser for `[a2a]` and `[a2a:event]` log lines.
- `a2a-adapter.test.mjs` — Unit & integration tests for the universal A2A adapter.

### Continuum Static-Profile Adapter (preserved for backward compatibility)
- `bridge.mjs` — Strict single-dispatch static-profile adapter (`createPeerAdapter`) with `Task.history` consistency binding and operator approval gate (see [CONTRACT.md](CONTRACT.md)).
- `dispatch-state.mjs` — Durable filesystem approval and once-only dispatch reservation (`operator-state/`).
- `peer-template/` and `peer-ark/` — Static-profile per-peer entrypoints.
- `binding.json.example` — Placeholder format for local Paperclip company/agent UUID bindings.
- `bridge.test.mjs` — 68 security and regression tests for the strict Continuum profile.

## Running Tests

```bash
npm test
# or individually:
node --test a2a-adapter.test.mjs
node --test bridge.test.mjs
```
