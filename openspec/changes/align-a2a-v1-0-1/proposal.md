# Align Universal A2A Client & Reference Peer with Official A2A v1.0.1

## Why
PR #2 (`bia/a2a-v1-jsonrpc`) introduced core A2A 1.0 JSON-RPC framing (`supportedInterfaces`, `A2A-Version: 1.0`, `ROLE_USER` / `ROLE_AGENT`, `returnImmediately`, `task`/`message`/`statusUpdate`/`artifactUpdate` wrappers, and removal of silent `-32601` cross-version resend). Before merging to `main`, several A2A v1.0.1 specification requirements and the PR's own pre-merge checklist remain unfinished:
1. `supportedInterfaces` patch versions (such as `"1.0.1"` or `"0.3.0"`), interface ordering, optional `tenant` routing, and pure v1.0.1 Agent Cards that omit legacy `preferredTransport` must be accepted cleanly.
2. Same-origin `supportedInterfaces[].url` endpoint selection must be supported while strictly enforcing origin-pinned credential isolation so configured `authHeaders` are never sent to a cross-origin URL advertised by an Agent Card.
3. `extractAnswerFromResult` and `extractTextFromParts` (plus `paperclip-bridge.mjs` action extraction) must support A2A 1.0 `ROLE_AGENT` in `Task.history` and kind-less v1.0 `Part` objects (`{ text }`, `{ data }`, `{ url }` / `{ raw }`).
4. SSE streaming in v1.0 must merge initial `task` snapshots with subsequent `artifactUpdate` and `statusUpdate` deltas without discarding streamed chunks or breaking stateless streaming servers, and must fail closed on malformed JSON frames.
5. `examples/minimal-a2a-agent.mjs`, `CONTRACT.md`, `README.md`, `AGENT_SETUP.md`, and automated test fixtures must be updated and verified end-to-end against Paperclip.

## What Changes
- Complete A2A v1.0.1 JSON-RPC + SSE conformance in `a2a-client.mjs`, `a2a-adapter.mjs`, and `paperclip-bridge.mjs`, including `supportedInterfaces` version prefix matching (`1.*` / `0.3*`), `tenant` propagation, same-origin interface URL selection, and strict cross-origin credential isolation.
- Upgrade `examples/minimal-a2a-agent.mjs` into a dual-stack A2A `1.0.1` + `0.3.0` reference peer supporting `A2A_PROTOCOL_VERSION=dual|1.0|0.3`.
- Update `CONTRACT.md`, `README.md`, `AGENT_SETUP.md`, and `CHANGELOG.md` to document A2A `1.0.1` support, explicit version enforcement (no silent cross-version resend), and credential isolation rules.
- Replace the obsolete cross-version `-32601` fallback test and add comprehensive fixtures for A2A 1.0.1 polling, SSE streaming, error handling, explicit `a2a-0.3` mode, endpoint selection, and cross-origin credential isolation.

## Impact
- `a2a-client.mjs`, `a2a-adapter.mjs`, `paperclip-bridge.mjs`, `bin/install.mjs`
- `examples/minimal-a2a-agent.mjs`
- `CONTRACT.md`, `README.md`, `AGENT_SETUP.md`, `CHANGELOG.md`, `package.json` (`1.1.0`)
- `a2a-adapter.test.mjs`
