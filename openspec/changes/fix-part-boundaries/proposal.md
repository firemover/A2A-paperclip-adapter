## Why
A CR at a part boundary can combine with the inserted LF, causing distinct artifact and history text to compare equal and permit a comment. Preserve the existing one-LF-per-boundary rule and eliminate this collision.

## What Changes
Normalize each text part before inserting separators; explicitly document comparison versus publication trimming. Add negative and positive regression tests.

## Impact
Multipart answers ending in CR may now be rejected when their rendered history and artifact differ. No deployed service is modified by this change.
