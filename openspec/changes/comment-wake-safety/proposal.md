# Comment wake safety

## Problem
Paperclip may coalesce multiple comment identifiers into a wake with an unrelated primary reason. Selecting one comment or silently filtering the wake loses events. Retrying them from run IDs alone can duplicate external effects, because a peer may have acted before an uncertain failure.

## Proposed change
Preserve the previous behavior when the feature is not configured. Add opt-in durable registration of explicitly named comments, with a single-host SQLite journal, a coordinated cutover, per-comment claims, an issue-level lock and quarantine. Do not automatically replay ambiguous historical events. Assignment and comments remain separate work components.

## Status and scope
The implementation is an experimental candidate, not approved for deployment. Local mocked tests cannot establish safe migration or prove external effects occurred once. Required reconciliation, session continuity after partial failure, actual Paperclip consumer verification and production cutover procedure remain open. See design.md and tasks.md.
