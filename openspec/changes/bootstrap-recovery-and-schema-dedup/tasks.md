# Tasks

- [x] 1. Remove duplicate `commentJournalPath` and `commentCutover` entries from `getConfigSchema()` in `a2a-adapter.mjs` and emit `resultJson.executionRecovery` / `resultJson.executionCancellation` on pre-dispatch exits.
- [x] 2. Track `anyWorkDispatched` in `durable-comment-wakes.mjs` and attach pre-dispatch bootstrap recovery metadata on lock-wait, abort, and pre-dispatch failure exits only when no work was dispatched in the run.
- [x] 3. Add unit tests for config schema key uniqueness and pre-dispatch vs mid-batch durable bootstrap recovery metadata.
- [x] 4. Validate OpenSpec (`--strict`), pass Node and Python test suites, update `Ouroboros A2A` `completeStatus` to `in_review`, reload Paperclip, and push to `main`.
