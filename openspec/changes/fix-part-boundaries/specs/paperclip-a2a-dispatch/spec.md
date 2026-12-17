## ADDED Requirements

### Requirement: Text part boundary preservation
The adapter SHALL normalize line endings independently within each text part and insert exactly one LF between adjacent parts, including empty parts, before comparing artifact and final agent history. It SHALL preserve leading and trailing spaces for comparison.

#### Scenario: CR at a boundary does not consume the separator
- **WHEN** history parts are `A\r` and `B` and the artifact is `A\nB`
- **THEN** the adapter SHALL reject the mismatch without posting a comment

#### Scenario: Matching independently normalized parts
- **WHEN** history parts are `A\r` and `B` and the artifact is `A\n\nB`
- **THEN** the binding comparison SHALL accept the matching text, subject to all other publication checks

#### Scenario: Empty part retains its boundaries
- **WHEN** parts are `A`, empty, and `B`
- **THEN** the combined text SHALL be `A\n\nB` before comparison
