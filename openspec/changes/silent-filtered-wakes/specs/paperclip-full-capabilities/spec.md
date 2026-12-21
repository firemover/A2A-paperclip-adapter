# Spec: Paperclip Full Capabilities

## ADDED Requirements

### Requirement: Filtered wakes and no-op guards stay off the issue thread
When `wakeMode` rejects a wake or an early no-op guard skips dispatch (already-posted run, missing comment body, self-authored comment, or terminal issue status), the adapter SHALL return exit code 0, SHALL make no A2A call, SHALL return an empty `summary`, and SHALL await writing the reason to the run log through `ctx.onLog` before returning.

#### Scenario: Watchdog wake in issues mode
- **WHEN** Paperclip invokes the adapter with `issue_disposition_repair` while `wakeMode` is `issues`
- **THEN** the adapter awaits `ctx.onLog` with `issue_disposition_repair`, returns exit code 0 with an empty `summary`, and makes no network call

#### Scenario: Non-assignment wake in assigned_only mode
- **WHEN** `wakeMode` is `assigned_only` and the wake reason is not `issue_assigned`
- **THEN** the adapter awaits `ctx.onLog` with the ignored wake reason, returns exit code 0 with an empty `summary`, and makes no network call

#### Scenario: Early no-op guard on issue or comment
- **WHEN** a comment wake is triggered by a self-authored comment, a run already posted its result, or an assigned issue is already `done` or `cancelled`
- **THEN** the adapter awaits `ctx.onLog` with the reason, returns exit code 0 with an empty `summary`, and makes no A2A call
