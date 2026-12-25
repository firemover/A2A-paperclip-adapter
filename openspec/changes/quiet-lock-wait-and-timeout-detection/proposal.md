# Quiet Lock-Wait Summary & Accurate Node 24 Timeout Detection

## Why
Live verification on `CON-18` (runs `b7958f4e` and `d3f04532`) exposed three rough edges:
1. When an issue lock is held after the bounded wait (`!lock`), `durable-comment-wakes.mjs` returned `summary: "Wake needs attention"`, which Paperclip published as an agent comment on the issue thread via `legacy_adapter_summary_compatibility`.
2. When `AbortSignal.any([ctx.signal, timeoutSignal])` times out during `fetch()` in Node 24, `fetch()` throws `AbortError` (`"The operation was aborted"`) rather than `TimeoutError`. As a result, `a2a-adapter.mjs` reported `timedOut: false`, logged `"The operation was aborted"` instead of `"A2A deadline exceeded (<timeoutSec>s)"`, and did not send best-effort `tasks/cancel` to the peer on timeout.
3. Dispatched failure messages appended `(request was dispatched to A2A peer)` twice when both `a2a-adapter.mjs` and `durable-comment-wakes.mjs` annotated the error.

## What Changes
- Return `summary: ""` when a durable comment wake exits because the issue lock is held, keeping full diagnostics in `errorMessage` and `onLog`.
- Detect adapter deadline expiry via `timeoutSignal.aborted` (when `!ctx.signal?.aborted`) in addition to `err?.name === "TimeoutError"`, set `timedOut: true`, send bounded best-effort `cancelTask` if an A2A task is active, and return `summary: ""` so timeout failures do not post noisy comments on the issue thread.
- Deduplicate `(request was dispatched to A2A peer)` suffix and preserve `timedOut` in `durable-comment-wakes.mjs` reconciliation exits.

## Impact
- `a2a-adapter.mjs`
- `durable-comment-wakes.mjs`
- `a2a-adapter.test.mjs`
- `durable-comment-wakes.test.mjs`
