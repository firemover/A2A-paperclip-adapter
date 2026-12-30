## ADDED Requirements

### Requirement: CLI runs when invoked through a symlink
The `paperclip-a2a` CLI SHALL run its command when started through a symlinked bin path created by `npm install`, `npm install -g`, or `npx`.

#### Scenario: npx invocation prints version
- **WHEN** an operator runs `npx paperclip-a2a-adapter --version`
- **THEN** the CLI prints the package version and exits with code 0

#### Scenario: Symlinked bin path
- **WHEN** the CLI is executed through a symlink that points to `bin/install.mjs`
- **THEN** the main-module check resolves the real path and the command runs
