## ADDED Requirements

### Requirement: Remote npm Adapter Installation via CLI
When `paperclip-a2a install` (or `connect`) is invoked with `--npm` and `a2a_agent` is not yet registered in Paperclip, the CLI SHALL request `POST /api/adapters/install` with `{ packageName: "paperclip-a2a-adapter", isLocalPath: false }` (and optional `version` when `--package-version` is set).

#### Scenario: Installing adapter remotely via npx with --npm
- **WHEN** `cmdInstall` runs with `{ npm: true, paperclip: "https://paperclip.example.com" }` and `GET /api/adapters/a2a_agent` reports not installed
- **THEN** the CLI posts `{"packageName":"paperclip-a2a-adapter","isLocalPath":false}` to `/api/adapters/install`

### Requirement: Provenance-Backed npm Release Configuration
`package.json` SHALL declare `"publishConfig": { "access": "public" }` and `.github/workflows/release-npm.yml` SHALL verify test suites and tag-to-manifest version equality before running `npm publish --provenance --access public`.

#### Scenario: Package manifest audit for public npm publishing
- **WHEN** `package.json` is inspected
- **THEN** `publishConfig.access` equals `"public"` and `name` equals `"paperclip-a2a-adapter"`
