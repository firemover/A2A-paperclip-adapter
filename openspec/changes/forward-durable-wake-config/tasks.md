# Tasks: Forward Durable Wake Config

- [x] 1.1 Preserve and validate `commentLeaseSec`, `commentMaxAttempts`, `commentLockWaitSteps`, and `commentLockPollMs` in `normalizeAdapterConfig()` and expose `commentLeaseSec` and `commentMaxAttempts` in `getConfigSchema()`.
- [x] 1.2 Honor `PAPERCLIP_A2A_PYTHON` and add clear `ENOENT` error handling in `recovery-worker.mjs`.
- [x] 1.3 Add regression tests in `a2a-adapter.test.mjs` and `recovery-worker.test.mjs`, and mark independent review done in `openspec/changes/align-wake-windows/tasks.md`.
- [x] 1.4 Run `openspec validate forward-durable-wake-config --strict`, full Node (132/132) and Python (22/22) test suites, hot-reload `a2a_agent` on Paperclip (29 UI fields), and push to `origin/main`.
