# Public npm Registry Distribution & Provenance Release Workflow

## Why
Publishing `paperclip-a2a-adapter` to the public npm registry allows Paperclip administrators to install `a2a_agent` directly from Paperclip's Web UI (**Settings -> Adapters -> Install from npm**) without SSH or `git clone`, and enables AI agents and operators on remote machines to run `npx paperclip-a2a-adapter` against any Paperclip server.

## What Changes
- Add `"publishConfig": { "access": "public" }` to `package.json`.
- Add `--npm` (and optional `--package`) support to `paperclip-a2a install` and `paperclip-a2a connect` so remote CLI invocations (`npx paperclip-a2a-adapter install --npm --paperclip <url>`) instruct Paperclip to install `paperclip-a2a-adapter` directly from npm (`isLocalPath: false`) instead of referencing a client-side local path.
- Add `.github/workflows/release-npm.yml` to publish tagged releases (`v*`) to npmjs.org with GitHub OIDC SLSA `--provenance` after passing Python and Node test suites.
- Update `README.md`, `AGENT_SETUP.md`, and `CHANGELOG.md` with 1-click Paperclip UI npm installation and `npx paperclip-a2a-adapter` instructions.

## Impact
- `package.json`, `bin/install.mjs`
- `.github/workflows/release-npm.yml`
- `README.md`, `AGENT_SETUP.md`, `CHANGELOG.md`
- `a2a-adapter.test.mjs`
