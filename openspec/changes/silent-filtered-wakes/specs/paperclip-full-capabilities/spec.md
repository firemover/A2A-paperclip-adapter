# Spec: Paperclip Full Capabilities

## ADDED Requirements

### Requirement: Filtered wakes stay off the issue thread
When `wakeMode` rejects a wake, the adapter SHALL return exit code 0, SHALL make no A2A or Paperclip API call, SHALL return an empty `summary`, and SHALL write the ignored wake reason to the run log through `ctx.onLog`. An empty summary is required because Paperclip publishes a non-empty adapter summary as an issue comment.

#### Scenario: Watchdog wake in issues mode
- **WHEN** Paperclip invokes the adapter with `issue_disposition_repair` while `wakeMode` is `issues`
- **THEN** the adapter returns exit code 0, makes no network call, returns an empty `summary`, and the run log names `issue_disposition_repair`

#### Scenario: Non-assignment wake in assigned_only mode
- **WHEN** `wakeMode` is `assigned_only` and the wake reason is not `issue_assigned`
- **THEN** the adapter returns exit code 0, makes no network call, returns an empty `summary`, and the run log names the ignored wake reason
