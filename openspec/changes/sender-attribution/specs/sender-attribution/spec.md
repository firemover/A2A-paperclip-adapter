# Spec: Sender Attribution

## ADDED Requirements

### Requirement: Issue and comment author attribution is delivered on every wake
For every issue wake, the adapter SHALL deliver structured Paperclip source attribution in both the prompt (`## Source Attribution (Paperclip)`) and `message.metadata.paperclip.attribution`, including on follow-up turns reusing an existing `contextId`.

#### Scenario: Human creator differs from commenter
- **WHEN** issue `CON-18` was created by user `u1` (`Alexander Chukreev`) and a follow-up comment `c2` was posted by user `u2` (`Reviewer`) while reusing an existing `contextId`
- **THEN** the prompt and `message.metadata.paperclip.attribution` contain `issue: "CON-18"`, `issue_creator.id: "u1"`, `issue_creator.name: "Alexander Chukreev"`, `comment_id: "c2"`, `comment_author.id: "u2"`, and `comment_author.name: "Reviewer"`

### Requirement: Durable comment snapshots keep immutable bodies and enrich authors
When a durable comment wake dispatches a verified comment snapshot, the adapter SHALL keep `verifiedComment.body` immutable and SHALL enrich missing author fields (`authorUserId`, `authorType`, `onBehalfOfUserId`) from the authoritative Paperclip comments readback.

#### Scenario: User comment from durable journal
- **WHEN** a verified comment snapshot has `authorAgentId: null` and the Paperclip readback carries `authorUserId: "u1"`
- **THEN** the adapter dispatches the snapshot's original body with `comment_author` resolved for `u1`

### Requirement: Coalesced comment wakes expose per-comment authors
When multiple comments are batched into a single default-mode wake, `attribution.comment_authors` SHALL list each comment's ID and resolved author in order.

#### Scenario: Two coalesced comments from different authors
- **WHEN** `wakeCommentIds` contains `c1` (from user `u1`) and `c2` (from agent `a2`)
- **THEN** `attribution.comment_authors` contains both entries with their respective IDs and resolved names

### Requirement: Recent Issue Discussion identifies authors by name and ID
In `## Recent Issue Discussion`, each comment SHALL display the resolved user or agent name alongside its stable Paperclip ID instead of a bare `[User]` label.

#### Scenario: Human comment in discussion history
- **WHEN** a comment in history has `authorUserId: "u1"` matching `user-directory` entry `Alexander Chukreev`
- **THEN** the discussion line renders `[User:Alexander Chukreev (id:u1)]`
