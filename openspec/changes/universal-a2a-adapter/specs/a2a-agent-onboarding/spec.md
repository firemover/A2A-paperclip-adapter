# Spec: A2A Agent Onboarding

## ADDED Requirements

### Requirement: One-Command Installation and Machine-Readable CLI
The repository SHALL provide a zero-dependency CLI (`bin/install.mjs`, exposed via `package.json` `bin.paperclip-a2a`) supporting `install`, `connect`, `probe`, and `doctor` with `--json` output, and a shell installer (`install.sh`) capable of cloning/updating the adapter, running self-tests, installing/reloading `a2a_agent` in Paperclip, and optionally connecting an A2A endpoint.

#### Scenario: Idempotent adapter install and reload
- **WHEN** `node bin/install.mjs install --paperclip <url> --json` runs on a Paperclip host where `a2a_agent` is already registered
- **THEN** the CLI reloads the adapter without restarting Paperclip and returns JSON with `ok: true`, `action: "reloaded"`, `fieldsCount`, and `uiParserLoaded: true`

#### Scenario: Agent Card probe
- **WHEN** `node bin/install.mjs probe <endpoint> --json` runs against a reachable A2A server
- **THEN** the CLI outputs JSON containing `ok: true`, `name`, `protocolVersion`, `capabilities`, `skillsCount`, and `securitySchemes`

### Requirement: Self-Onboarding Documentation and Reference Server
The repository SHALL include `AGENT_SETUP.md` (with a copy-pasteable onboarding prompt, A2A contract, Paperclip capability modes, CLI commands, and troubleshooting) and a zero-dependency reference A2A v0.3 JSON-RPC + SSE server (`examples/minimal-a2a-agent.mjs`).

#### Scenario: Reference server end-to-end verification
- **WHEN** `examples/minimal-a2a-agent.mjs` is started locally
- **THEN** both `bin/install.mjs probe` and `createA2AAdapter` streaming execution succeed against it with `contextId` persistence
