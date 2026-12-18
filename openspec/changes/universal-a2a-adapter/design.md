# Design: Universal Paperclip A2A Adapter (`a2a_agent`)

## Architecture

The universal adapter is structured as three zero-dependency ESM modules plus a CommonJS UI parser and CLI:

1. `a2a-client.mjs` — protocol transport layer (Agent Card discovery, HTTPS/loopback enforcement, Bearer/Basic/API-Key headers, v0.3/v1.0 JSON-RPC with `-32601` fallback, SSE streaming with polling fallback, universal answer extraction from `Message` / `Task.artifacts` / `Task.status.message` / `Task.history`, and `tasks/cancel`).
2. `paperclip-bridge.mjs` — Paperclip platform integration (`AGENTS.md` bundle reader, `listSkills`/`syncSkills`, parallel company/issue/document/work-product/team/project/goal context gathering, `paperclip-actions` parser & executor with agent name-to-UUID resolution, opt-in `full_api` metadata builder, and usage/cost extractor).
3. `a2a-adapter.mjs` — Paperclip `ServerAdapterModule` (`type: "a2a_agent"`), declarative `getConfigSchema()` (23 UI fields), `sessionCodec`, `testEnvironment`, `onHireApproved`, and `execute`.
4. `index.mjs` — root external adapter entrypoint propagating `?t=...` query strings to dynamic imports so Paperclip's `POST /api/adapters/a2a_agent/reload` hot-reloads all sibling modules without server restarts.
5. `ui-parser.cjs` — Paperclip UI transcript parser (`paperclip.adapterUiParser: "1"`) rendering `[a2a]` and `[a2a:event]` (`artifact`, `message`, `status`, `thinking`, `tool_call`, `tool_result`, `error`).
6. `bin/install.mjs` & `install.sh` — zero-dependency installer and diagnostic CLI (`install`, `connect`, `probe`, `doctor`, `--json`).

## Key Decisions & Trade-offs

- **Three explicit trust tiers (`actions` / `full_api` / `text_only`)**: Default `actions` mode gives any A2A agent full Paperclip power (subtasks, documents, work products, approvals, status/assignee updates) while keeping `ctx.authToken` strictly inside the Paperclip host. `full_api` is explicit opt-in for trusted autonomous A2A agents that call Paperclip REST/MCP directly.
- **Preventing prompt-echo action triggers**: The `Paperclip Actions Protocol` instructions describe the JSON action schema inline rather than embedding a literal ` ```paperclip-actions ` fence, ensuring echo-style or minimal peers never accidentally execute example actions.
- **Paperclip lifecycle verification compatibility**: Non-fatal Agent Card hints (such as `securitySchemes` on loopback or proxy URL differences) are logged at `level: "info"` in `testEnvironment()` so Paperclip's automatic agent verifier transitions reachable agents to `ready`.
- **Paperclip API base normalization**: Automatically appends `/api` when `PAPERCLIP_API_URL` is provided without `/api` (matching Paperclip's runtime env).
- **Backward compatibility**: All existing Continuum files (`bridge.mjs`, `dispatch-state.mjs`, `peer-template/`, `peer-ark/`, `CONTRACT.md`, `bridge.test.mjs`) remain untouched and pass 68/68 tests.

## Verified State

- Automated test suite on Linux host (`100.64.163.60`, Node v24.18.0): **87/87 passed** (`bridge.test.mjs` 68 + `a2a-adapter.test.mjs` 19).
- Live Paperclip (`v2026.1207.0`, company `CON`) + Ouroboros (`127.0.0.1:18800`):
  - Adapter installed and hot-reloaded at `v0.3.0` (`supportsInstructionsBundle: true`, `supportsSkills: true`, `supportsLocalAgentJwt: true`, 23 UI config fields, UI parser loaded).
  - Live `testEnvironment` passed against Ouroboros (`v2.0.0`, protocol `0.3.0`, `streaming: yes`, 235 skills).
  - Live 2-turn E2E (`CON-6`): Turn 1 (`issue_assigned`) returned `210` and persisted `contextId = c8eac980ebea4141b84b3242016ff17b`; Turn 2 (`issue_commented`) reused the exact `contextId` and returned `219`.
  - Live v0.3.0 E2E (`CON-7`): completed with `status: "succeeded"` and full context delivery.
  - Live CLI `probe`, `install`, and `doctor` verified against Paperclip and Ouroboros.
