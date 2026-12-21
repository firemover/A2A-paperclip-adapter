# Design: Silent filtered wakes and no-op exits

## Decision

Introduce an async helper `silentNoop(reason)` inside `execute(ctx)` that awaits `log('[a2a] ' + reason)` and returns `makeResult(0, '')`, used by both `wakeMode` filter branches and all four early issue/comment no-op guards (already-posted run, missing comment body, self-authored comment, terminal issue status).

## Why empty summary and awaited log

Paperclip `readCommentText` returns null for a blank string, so an empty summary guarantees `legacy_adapter_summary_compatibility` never posts an internal no-op notice onto the issue thread. Awaiting `log()` ensures asynchronous `ctx.onLog` sinks finish writing the diagnostic reason before `execute()` settles.

## What does not change

- `wakeMode=all` still dispatches every wake.
- Real issue assignments, comment continuations, `input-required`, and manual issue runs still execute normally.
- `bridge.mjs` is untouched.
