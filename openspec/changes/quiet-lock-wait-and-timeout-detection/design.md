# Design: Quiet Lock-Wait & Accurate Timeout Handling

## Decisions
1. **Signal-based timeout detection**: Hoist `timeoutSignal` in `a2a-adapter.mjs` and compute `const timedOut = !cancelled && (Boolean(timeoutSignal?.aborted) || err?.name === 'TimeoutError')`. When `timedOut && activeTaskId`, invoke bounded `cancelTask(activeTaskId)` just like on host cancellation so timed-out peer tasks do not leak.
2. **Thread-silent error summaries**: Set `summary: ''` for lock-held exits in `durable-comment-wakes.mjs` and for `timedOut` exits in `a2a-adapter.mjs`, preventing `legacy_adapter_summary_compatibility` from posting `"Wake needs attention"` or `"A2A execution failed"` comments while retaining `errorMessage` and `log()` diagnostics.
3. **Single dispatch annotation**: Check whether `res?.errorMessage` already contains `(request was dispatched to A2A peer` before appending it in `durable-comment-wakes.mjs`, and propagate `timedOut: Boolean(res?.timedOut)` on `reconcile()`.
