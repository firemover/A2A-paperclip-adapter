# Tasks: Paperclip Alignment

- [x] 1.1 Dynamically import `./durable-comment-wakes.mjs${_q}` in `a2a-adapter.mjs` and export `probeCommentJournal` + `initCommentJournal` in `durable-comment-wakes.mjs`.
- [x] 1.2 Expose `commentJournalPath` and `commentCutover` in `getConfigSchema()` and add journal probe in `testEnvironment()`.
- [x] 1.3 Handle coalesced `wakeCommentIds` in default mode without dropping earlier comments, and scope stale-assignment guard strictly to `issue_assigned` wakes.
- [x] 1.4 Add `--comment-journal`, `--comment-cutover`, and `init-journal` to `bin/install.mjs`.
- [x] 1.5 Add unit tests in `a2a-adapter.test.mjs` covering schema fields, manual `in_review` wakes, coalesced `wakeCommentIds`, and failing journal probe in `testEnvironment()`.
- [ ] 1.6 When host `100.64.163.60` returns online, pull `main`, run `openspec validate a2a-paperclip-alignment --strict`, `npm test`, `python3 -m unittest comment_journal_test.py`, and hot-reload `a2a_agent` in Paperclip.
