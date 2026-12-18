# Proposal: Universal Paperclip A2A Adapter (`a2a_agent`)

## Why

The initial Continuum adapter (`bridge.mjs`, `peer-template/`, `peer-ark/`) is intentionally restricted to a single statically configured peer per package, `issue_assigned` text-only dispatch, and manual local approval files. To connect **any AI agent implementing the Agent2Agent (A2A) protocol** as a full-featured Paperclip team member—with zero-code UI configuration, effortless installation, and full utilization of Paperclip's platform capabilities—the repository needs a universal external adapter package (`a2a_agent`) alongside the preserved Continuum static-profile adapter.

## What Changes

- Add a root Paperclip external adapter package (`package.json`, `index.mjs`, `a2a-adapter.mjs`, `a2a-client.mjs`, `paperclip-bridge.mjs`, `ui-parser.cjs`) exporting adapter type `a2a_agent` with declarative UI schema (`getConfigSchema()`) and live transcript parser (`./ui-parser`).
- Support broad A2A compatibility: Agent Card discovery (`/.well-known/agent-card.json` + fallback `/.well-known/agent.json`), A2A v0.3 & v1.0 JSON-RPC with automatic fallback, SSE streaming (`message/stream`) with polling fallback (`message/send` + `tasks/get`), direct `Message` and `Task` replies, `input-required` handling, `tasks/cancel` on run abort, `Bearer`/`Basic`/`API-Key` auth, and multi-turn `contextId` session continuity (`sessionCodec`).
- Unlock full Paperclip platform capabilities for A2A agents: `AGENTS.md` instructions bundle (`supportsInstructionsBundle: true`), Paperclip Skills catalog (`listSkills` / `syncSkills`), rich company/issue/discussion/document/team/project/goal context, structured `paperclip-actions` execution (`update_issue`, `create_subtask`, `create_issue`, `upsert_document`, `create_work_product`, `comment_issue`, `request_approval`, `checkout_issue`, `release_issue`), opt-in `full_api` mode (run-scoped Paperclip REST API + `runtimeMcp` + `runtimeTools`), `onHireApproved` lifecycle hook, and usage/cost billing reporting (`onUsage`).
- Provide frictionless installation and AI-agent self-onboarding: `install.sh` one-liner, zero-dependency CLI `bin/install.mjs` (`install`, `connect`, `probe`, `doctor`, `--json`), `AGENT_SETUP.md`, and `examples/minimal-a2a-agent.mjs`.
- Preserve 100% backward compatibility with `bridge.mjs`, `dispatch-state.mjs`, `peer-template/`, `peer-ark/`, `CONTRACT.md`, and all 68 existing Continuum tests.

## Capabilities

### New Capabilities
- `universal-a2a-transport`: Universal A2A v0.3/v1.0 JSON-RPC + SSE client, Agent Card discovery, auth schemes, session continuity (`contextId`), `input-required`, and cancellation.
- `paperclip-full-capabilities`: Full Paperclip integration for A2A agents including `AGENTS.md` instructions bundle, Skills catalog, company/issue context enrichment, structured `paperclip-actions`, opt-in `full_api` + MCP access, hire hook, billing/usage reporting, and UI transcript parsing.
- `a2a-agent-onboarding`: One-liner installer (`install.sh`), machine-readable CLI (`bin/install.mjs`), minimal reference A2A server (`examples/minimal-a2a-agent.mjs`), and AI agent setup guide (`AGENT_SETUP.md`).

### Modified Capabilities
- None. Existing Continuum changes (`refactor-continuum-adapter`, `fix-part-boundaries`, `continuum-product-capabilities`) and static-profile files remain intact.

## Impact

- New root files: `package.json`, `index.mjs`, `a2a-client.mjs`, `a2a-adapter.mjs`, `paperclip-bridge.mjs`, `ui-parser.cjs`, `a2a-adapter.test.mjs`, `bin/install.mjs`, `install.sh`, `AGENT_SETUP.md`, `examples/minimal-a2a-agent.mjs`.
- Updated docs: `README.md`.
- Zero external runtime dependencies (Node.js >= 20 built-ins only).
- Verified with 87 automated tests (68 Continuum + 19 universal A2A) and live Paperclip (`CON`) + Ouroboros (`127.0.0.1:18800`) E2E runs.
