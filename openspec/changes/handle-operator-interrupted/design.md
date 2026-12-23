# Design: Clean Operator Interruption Handling

## Context
During `CON-18`, run `a5d4f954` was interrupted with `operator_interrupted` while an A2A request was in flight. The abort listener called `void client.cancelTask(activeTaskId)` without awaiting completion. `durable-comment-wakes.mjs` returned `summary: 'Comment wake requires reconciliation'`, which Paperclip posted as a comment on `CON-18`.

## Decisions
1. **Bounded cancel await in `a2a-adapter.mjs`**: Capture the in-flight `cancelTask(activeTaskId)` promise in `cancelListener` and await it in the `catch` path when `ctx.signal.aborted`. `a2a-client.mjs` already bounds `cancelTask` to 5 seconds and swallows transport errors. Log whether cancellation was confirmed and include `cancelled: true` and `cancelConfirmed` on the returned result.
2. **Stop durable drain on abort**: Check `ctx.signal?.aborted` at the start of each drain iteration in `processDurableComments` and immediately after any pre-dispatch failure. Release pre-dispatch claims back to `pending`, call `abandon` so the issue lock is not left orphaned, and stop claiming additional comments.
3. **Preserve safety for dispatched events**: If `dispatched === true` and execution fails or is cancelled, leave the event in `claimed` state and retain the lock for explicit reconciliation. Never auto-retry dispatched requests.
4. **Silent issue thread on reconciliation/abort**: Return `summary: ''` for aborted runs and `reconcile()` results so Paperclip does not post `"Comment wake requires reconciliation"` as a comment via `legacy_adapter_summary_compatibility`. Record the reason via `log()` and `errorMessage`.

## Trade-offs
- Awaiting `cancelTask` adds up to 5 seconds on abort when a peer is unresponsive, which is bounded and acceptable to give the peer a real chance to stop work.
- Suppressing the comment summary moves reconciliation visibility to the run error, run log, and Paperclip's recovery-action UI rather than duplicating it as an issue comment.
