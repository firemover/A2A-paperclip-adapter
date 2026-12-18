# Tasks

- [x] 1.1 Return an empty summary from both filtered-wake branches in `a2a-adapter.mjs`, logging the reason through `ctx.onLog`.
- [x] 1.2 Update the watchdog test to require an empty summary, zero network calls, and the reason in the log.
- [x] 1.3 Add a test that `assigned_only` ignores `issue_commented` the same way.
- [x] 1.4 `openspec validate silent-filtered-wakes --strict` — valid.
- [x] 1.5 `node --test a2a-adapter.test.mjs` 20/20 and `node --test bridge.test.mjs` 68/68, Node v22.24.0, working tree only.
