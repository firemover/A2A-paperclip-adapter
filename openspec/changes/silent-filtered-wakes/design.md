# Design: Silent filtered wakes

## Decision

Return `makeResult(0, '')` from both filtered-wake branches and emit the explanatory sentence through `log()` before returning.

## Why empty, not a marker

Paperclip `readCommentText` returns null for a non-string or a blank string, and the legacy comment path only fires when that text is non-empty and does not match `NARRATION_OPENERS`. An empty summary is the one result this installed Paperclip (`c0f1328`, v2026.1117.0) already treats as "no comment". A prefixed sentence would still be published, because the narration filter only matches English openers such as `let me` and `checking`.

## Why the log line

Operators still need to see why a run exited 0 without work. `ctx.onLog` writes to the run transcript, which Paperclip does not post as an issue comment. The fixture records those chunks, so the test can prove the reason survived.

## What does not change

- `wakeMode=all` still dispatches every wake, including `issue_disposition_repair`.
- A real assignment, comment, mention, reopen, or a manual wake that names an issue still runs the full path and still returns the agent's summary.
- `bridge.mjs` is untouched.
