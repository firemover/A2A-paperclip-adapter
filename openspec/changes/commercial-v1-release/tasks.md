# Tasks

- [x] 1. Implement bounded transient retry for `discoverAgentCard` and `tasks/get` in `a2a-client.mjs`, `invalid_issue_disposition` (`422` -> `done`) fallback in `a2a-adapter.mjs`, cross-platform `isAbsolute` in `recovery-worker.mjs`, and bounded body/state retention in `examples/minimal-a2a-agent.mjs`.
- [x] 2. Export durable journal operator helpers in `durable-comment-wakes.mjs` and upgrade `bin/install.mjs` (`--version`, non-destructive `connect` merge with `expectedConfigurationRevision`, `doctor --company`, `list-agents`, `journal-status`, `journal-resolve`, `journal-unlock`, `journal-clear-session`, `recovery-worker`, `systemd-unit`) and `install.sh`.
- [x] 3. Upgrade `package.json` to `1.0.0`, clean `.gitignore`, and author `LICENSE`, `SECURITY.md`, `OPERATIONS.md`, `CHANGELOG.md`, `.github/workflows/ci.yml`, `README.md`, and `AGENT_SETUP.md`.
- [x] 4. Add automated tests covering transient `tasks/get` retries, `422 invalid_issue_disposition` fallback, minimal A2A `413` body limit, CLI `journal-*` / `systemd-unit` / non-destructive `connect`, and cross-platform `recovery-worker` validation.
- [x] 5. Validate OpenSpec (`--strict`), pass full Node + Python test suites and `npm pack --dry-run` on the Linux host, hot-reload Paperclip to `v1.0.0`, verify `doctor --company CON --json`, push `main` + tag `v1.0.0`, and publish GitHub Release `v1.0.0`.
