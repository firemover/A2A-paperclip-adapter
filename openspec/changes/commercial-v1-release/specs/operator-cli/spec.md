## ADDED Requirements

### Requirement: Non-Destructive Agent Reconfiguration in CLI
When `paperclip-a2a connect` updates an existing `a2a_agent` in Paperclip, it SHALL fetch the current agent record, merge existing `adapterConfig` fields with explicitly supplied CLI flags, and pass `expectedConfigurationRevision` when present.

#### Scenario: Updating endpoint preserves existing durable journal config
- **WHEN** `connect` updates an existing agent that already has `commentJournalPath` and `timeoutSec` configured
- **THEN** the `PATCH` payload preserves `commentJournalPath` and `timeoutSec` alongside the updated fields and includes `expectedConfigurationRevision`

### Requirement: First-Class Durable Journal and Service CLI Commands
The `paperclip-a2a` CLI SHALL support `--version`, `list-agents`, `journal-status`, `journal-resolve`, `journal-unlock`, `journal-clear-session`, `recovery-worker`, and `systemd-unit`, with `--json` output support for inspection and mutation commands.

#### Scenario: Inspecting open durable journal entries via CLI
- **WHEN** an operator runs `paperclip-a2a journal-status --path <db> --cutover <iso> --json`
- **THEN** the CLI outputs valid JSON listing open issue prefixes and their lock, comment, and assignment states
