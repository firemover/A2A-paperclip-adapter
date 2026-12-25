# Tasks

- [x] 1. Update `a2a-adapter.mjs` to detect `timeoutSignal.aborted`, cancel active A2A tasks on timeout, and return `summary: ""` on timeout.
- [x] 2. Update `durable-comment-wakes.mjs` to return `summary: ""` on lock-held exits, deduplicate `(request was dispatched to A2A peer)`, and propagate `timedOut`.
- [x] 3. Add unit tests in `a2a-adapter.test.mjs` and `durable-comment-wakes.test.mjs` covering `AbortError` deadline detection, timeout `tasks/cancel`, quiet lock-wait summary, and single dispatch annotation.
- [x] 4. Validate OpenSpec (`--strict`), pass full Node and Python test suites, reload Paperclip, and push to `main`.
