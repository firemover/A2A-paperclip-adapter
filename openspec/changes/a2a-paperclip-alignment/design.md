# Design: Paperclip Alignment

## Decisions

1. **Hot-reload propagation**: Replace the static `import { processDurableComments } from './durable-comment-wakes.mjs'` in `a2a-adapter.mjs` with `await import(\`./durable-comment-wakes.mjs\${_q}\`)`, matching `./a2a-client.mjs` and `./paperclip-bridge.mjs`.
2. **Coalesced `wakeCommentIds` in default mode**: Per Paperclip's `server/src/lib/queued-comment-context.ts`, `withQueuedCommentIdsInRunContext` sets `wakeCommentIds` (ordered array), `wakeCommentId` (latest), and `commentId` (latest). When `commentJournalPath` is unset, `a2a-adapter.mjs` extracts all unique IDs from `wakeCommentIds` (falling back to `wakeCommentId`), resolves each against `/issues/:id/comments` (respecting the absent-ID no-substitution rule), filters out self-authored comments, and formats all remaining comments in order.
3. **Manual vs assignment checkout**: Only `wakeReason === 'issue_assigned'` enforces the strict `['todo', 'in_progress']` + `assigneeAgentId === ctx.agent.id` stale check and mandatory `/checkout`. For `manual` wakes, `/checkout` is attempted only when assigned to this agent in `todo`/`in_progress`, never blocking `in_review`/`blocked` manual runs.
4. **Journal probe in `testEnvironment()`**: Export `probeCommentJournal({ path, cutover })` from `durable-comment-wakes.mjs` (calling `list_open` on `comment_journal.py` via `PAPERCLIP_A2A_PYTHON || 'python3'`). `testEnvironment()` invokes it when `commentJournalPath` is set and reports `level: 'error'` on failure or `level: 'info'` with open-item count on success.
5. **CLI & UI ergonomics**: Expose `commentJournalPath` and `commentCutover` in `getConfigSchema()` under `Advanced`, and add `--comment-journal`, `--comment-cutover`, and `init-journal` to `bin/install.mjs`.
