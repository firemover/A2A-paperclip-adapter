## ADDED Requirements

### Requirement: Package metadata references the canonical repository
`package.json` `repository.url` SHALL reference `https://github.com/firemover/A2A-paperclip-adapter` so that npm provenance verification matches the GitHub Actions publishing repository.

#### Scenario: Provenance publish after rename
- **WHEN** the `Publish to npm` workflow runs in `firemover/A2A-paperclip-adapter`
- **THEN** `repository.url` in the published manifest matches the workflow repository and provenance verification succeeds
