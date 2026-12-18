# Tasks: Universal Paperclip A2A Adapter (`a2a_agent`)

## 1. Universal A2A Adapter Core (`v0.2.0`)

- [x] 1.1 Implement universal A2A JSON-RPC + SSE client (`a2a-client.mjs`) supporting Agent Card discovery, v0.3/v1.0 fallback, streaming with polling fallback, auth schemes, and `tasks/cancel`.
- [x] 1.2 Implement Paperclip `ServerAdapterModule` (`a2a-adapter.mjs`, `index.mjs`, `ui-parser.cjs`, `package.json`) with declarative `getConfigSchema()`, `sessionCodec`, `issue_assigned` + `issue_commented` wakes, `input-required`, and hot-reload support.
- [x] 1.3 Verify live 2-turn E2E against Paperclip (`CON-6`) and Ouroboros (`127.0.0.1:18800`) and publish commit `fdc58647ddae329f1d4251e4e5bc513d961bd61f`.

## 2. Frictionless Installation & Agent Onboarding

- [x] 2.1 Implement zero-dependency CLI installer (`bin/install.mjs`: `install`, `connect`, `probe`, `doctor`, `--json`) and one-liner `install.sh`.
- [x] 2.2 Add minimal A2A v0.3 JSON-RPC + SSE reference server (`examples/minimal-a2a-agent.mjs`) and AI agent onboarding guide (`AGENT_SETUP.md`).
- [x] 2.3 Verify CLI `probe`, `install`, and `doctor` live against Paperclip + Ouroboros and publish commit `e156cb88ef67f1a97346c5c694a0002984f0f586`.

## 3. Full Paperclip Capabilities (`v0.3.0`)

- [x] 3.1 Implement `paperclip-bridge.mjs` with `AGENTS.md` instructions bundle, `listSkills`/`syncSkills`, rich company/issue/document/work-product/team/project/goal context, `paperclip-actions` executor, opt-in `full_api` + `runtimeMcp` mode, and `usage`/`costUsd` extraction.
- [x] 3.2 Wire `supportsInstructionsBundle`, `listSkills`, `syncSkills`, `onHireApproved`, `onUsage`, and `tool_call`/`tool_result` UI transcript parsing into `a2a-adapter.mjs` and `ui-parser.cjs`.
- [x] 3.3 Run full 87-test suite on Linux Node v24.18.0, verify live reload and `CON-7` run in Paperclip, and publish commit `cfaa5d3a0a45c34ccfd1fa513b275fc7a85a4126`.

## 4. OpenSpec Validation & Publication

- [x] 4.1 Author OpenSpec `proposal.md`, delta `specs/*/spec.md`, `design.md`, and `tasks.md` under `openspec/changes/universal-a2a-adapter/`.
- [x] 4.2 Run `openspec validate universal-a2a-adapter --strict` and publish OpenSpec artifacts to `origin/main`.
