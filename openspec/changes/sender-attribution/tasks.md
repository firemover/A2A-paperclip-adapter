# Tasks: Sender Attribution

- [x] 1.1 Fetch `/companies/:companyId/user-directory` in `gatherPaperclipContext()` and add `resolveActor()` and `buildSourceAttribution()` in `paperclip-bridge.mjs`.
- [x] 1.2 Render `## Source Attribution (Paperclip)` on every turn in `formatContextBlock()`, expose `metadata.paperclip.attribution` in `buildPaperclipMetadata()`, and show resolved author name+ID in `## Recent Issue Discussion`.
- [x] 1.3 Wire `attribution` in `a2a-adapter.mjs` (preserving immutable `verifiedComment.body` on the durable queue path while enriching missing author fields from Paperclip comments readback).
- [x] 1.4 Add regression tests in `a2a-adapter.test.mjs`, run `openspec validate sender-attribution --strict` (valid), Node (134/134) + Python (22/22) test suites, hot-reload `a2a_agent` in Paperclip (29 UI fields), and push to `origin/main`.
