# Tasks

- [x] 1. Complete A2A v1.0.1 support in `a2a-client.mjs`, `a2a-adapter.mjs`, `paperclip-bridge.mjs`, and `bin/install.mjs` (`supportedInterfaces`, `1.0.1` version matching, `tenant`, same-origin endpoint selection + cross-origin credential isolation, `ROLE_AGENT` history & kind-less parts, SSE snapshot+delta merging, strict bare-Task `GetTask` validation, no cross-version resend).
- [x] 2. Upgrade `examples/minimal-a2a-agent.mjs` to support dual-stack A2A `1.0.1` and `0.3.0` (`SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask` as well as v0.3 methods).
- [x] 3. Update `CONTRACT.md`, `README.md`, `AGENT_SETUP.md`, `CHANGELOG.md`, and bump `package.json` to `1.1.0`.
- [x] 4. Add test fixtures in `a2a-adapter.test.mjs` covering A2A 1.0.1 polling, SSE streaming, error handling (`-32601`, malformed wrappers, non-JSONRPC interfaces), explicit `a2a-0.3` mode, same-origin endpoint selection, cross-origin credential isolation, and dual-stack reference peer.
- [x] 5. Validate OpenSpec (`--strict`), pass full Node + Python test suites, verify a full live Paperclip A2A 1.0.1 run, push to `bia/a2a-v1-jsonrpc`, verify green GitHub Actions CI, merge PR #2 into `main`, and reload live Paperclip.
