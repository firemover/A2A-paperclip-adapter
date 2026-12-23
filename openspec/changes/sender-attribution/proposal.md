# Proposal: Paperclip sender attribution for A2A requests

## Why

Currently `a2a_agent` forwards issue text and comment bodies without authoritative Paperclip author metadata. On comment wakes, the agent sees `[User]` or plain text and cannot distinguish who created the issue versus who wrote a specific comment, nor correlate names to stable Paperclip IDs.

## What Changes

- Fetch company user directory entries via `GET /api/companies/:companyId/user-directory` (which requires only `assertCompanyAccess`, works with run-scoped agent JWTs) in `gatherPaperclipContext()`.
- Resolve stable IDs and display names for both `issue_creator` (`issue.createdByUserId` / `issue.createdByAgentId`) and `comment_author` (`comment.authorUserId` / `comment.authorAgentId` / `comment.authorType` / `comment.onBehalfOfUserId`).
- Include a structured `## Source Attribution (Paperclip)` JSON block in the prompt **on every turn** (including follow-up `issue_commented` turns with an existing `contextId`) and attach the same object at `message.metadata.paperclip.attribution`.
- Enrich verified comment snapshots from the durable queue with `authorUserId`, `authorType`, and `onBehalfOfUserId` from the authoritative Paperclip comments readback (without modifying the verified `body` snapshot or requiring a live SQLite journal schema migration).
- Show resolved display names and stable IDs in `## Recent Issue Discussion`.

## Capabilities

### New Capabilities
- `sender-attribution`: Authoritative Paperclip issue creator and comment author attribution (stable IDs + display names) delivered to A2A peers on both assignment and comment wakes.

### Modified Capabilities
- None.

## Impact

- Modified files: `paperclip-bridge.mjs`, `a2a-adapter.mjs`, `a2a-adapter.test.mjs`.
- Zero changes to `comment_journal.py` schema (no live migration required).
- Zero changes to `bridge.mjs` or Continuum static-profile adapters.
