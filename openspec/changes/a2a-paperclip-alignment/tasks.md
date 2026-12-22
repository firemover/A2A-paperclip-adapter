# Tasks: Paperclip Alignment

- [x] 1.1 Dynamically import `./durable-comment-wakes.mjs${_q}` in `a2a-adapter.mjs` and export `probeCommentJournal` + `initCommentJournal` in `durable-comment-wakes.mjs`.
- [x] 1.2 Expose `commentJournalPath` and `commentCutover` in `getConfigSchema()` and add journal probe in `testEnvironment()`.
- [x] 1.3 Handle coalesced `wakeCommentIds` in default mode without dropping earlier comments, and scope stale-assignment guard strictly to `issue_assigned` wakes.
- [x] 1.4 Add `--comment-journal`, `--comment-cutover`, and `init-journal` to `bin/install.mjs`.
- [x] 1.5 Add unit tests in `a2a-adapter.test.mjs` covering schema fields, manual `in_review` wakes, coalesced `wakeCommentIds`, and failing journal probe in `testEnvironment()`.
- [x] 1.6 Verified on live host (`188.32.114.226:8822`): `openspec validate a2a-paperclip-alignment --strict` valid, `npm test` 110/110 passed, `python3 -m unittest comment_journal_test.py` 15/15 passed, `a2a_agent` hot-reloaded in Paperclip (27 UI fields, live `testEnvironment` pass against Ouroboros and fail-closed on missing journal).
