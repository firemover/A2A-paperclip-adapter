# Spec: Paperclip Full Capabilities

## ADDED Requirements

### Requirement: Native Paperclip Adapter Integration
The `a2a_agent` module SHALL declare `supportsLocalAgentJwt: true`, `supportsInstructionsBundle: true` (`instructionsFilePath`), `listSkills` and `syncSkills` (`ephemeral` mode), `getConfigSchema()`, `sessionCodec`, `onHireApproved`, and a `./ui-parser` (`paperclip.adapterUiParser: "1"`).

#### Scenario: External adapter inspection in Paperclip
- **WHEN** Paperclip loads the root package as an external adapter
- **THEN** Paperclip registers `a2a_agent` with `supportsInstructionsBundle: true`, `supportsSkills: true`, `supportsLocalAgentJwt: true`, declarative UI config schema, and UI transcript parser

### Requirement: Scoped Paperclip Actions Execution
The adapter SHALL support `actions`, `full_api`, and `text_only` modes. In `actions` mode (default), it SHALL gather issue, discussion, document, work product, team, project, and goal context without exposing the Paperclip JWT, and execute structured `paperclip-actions` returned via fenced blocks or A2A `DataPart`s.

#### Scenario: Structured Paperclip actions execution
- **WHEN** an A2A agent returns a `paperclip-actions` block creating a subtask, upserting an issue document, and updating issue status
- **THEN** the adapter executes each action against Paperclip API using the run-scoped token, logs `tool_call` and `tool_result` transcript events, strips the raw block from the public comment, and preserves the agent's explicit status update

#### Scenario: Opt-in full_api mode
- **WHEN** `paperclipAccessMode` is explicitly set to `full_api`
- **THEN** the adapter includes run-scoped Paperclip REST API credentials, `runtimeMcp`, and `runtimeTools` in `message.metadata.paperclip`

### Requirement: Billing Reporting and Watchdog Suppression
The adapter SHALL report A2A token usage and cost to Paperclip via `ctx.onUsage` and `AdapterExecutionResult`, and SHALL ignore internal watchdog wakes such as `issue_disposition_repair` in `issues` mode.

#### Scenario: Billing and usage reporting
- **WHEN** the A2A response includes `metadata.usage` or `metadata.costUsd`
- **THEN** the adapter emits `ctx.onUsage` and populates `usage`, `costUsd`, `model`, and `provider` on `AdapterExecutionResult`

#### Scenario: Watchdog wake suppression
- **WHEN** Paperclip invokes the adapter with an internal watchdog wake such as `issue_disposition_repair` in `issues` mode
- **THEN** the adapter returns a clean no-op (`exitCode: 0`) without re-dispatching the issue to the A2A peer
