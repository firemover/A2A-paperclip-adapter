## ADDED Requirements

### Requirement: Release-Grade Package Manifest and Governance Documentation
The repository SHALL ship at version `1.0.0` with an explicit `package.json` `files` whitelist, `exports` for `./durable-comment-wakes` and `./recovery-worker`, `recovery-worker.test.mjs` included in `npm test`, `.gitignore` excluding `__pycache__/`, and root `LICENSE`, `SECURITY.md`, `OPERATIONS.md`, `CHANGELOG.md`, and `.github/workflows/ci.yml` files.

#### Scenario: Validating npm package contents and test suite
- **WHEN** `npm test` and `npm pack --dry-run` are executed
- **THEN** all Node test suites (including `recovery-worker.test.mjs`) run and pass, and the package tarball excludes `openspec/` and `*.test.*` while including all runtime JS/Python modules and documentation
