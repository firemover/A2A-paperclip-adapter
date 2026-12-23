# Design: Sender Attribution

## Data Sources (verified on Paperclip v2026.1207.0)

- `GET /api/issues/:id`: `identifier`, `title`, `createdByUserId`, `createdByAgentId`, `responsibleUserId`.
- `GET /api/issues/:id/comments`: `id`, `authorType` (`"user"|"agent"|"system"`), `authorUserId`, `authorAgentId`, `onBehalfOfUserId`.
- `GET /api/companies/:companyId/user-directory`: requires only `assertCompanyAccess(req, companyId)` (unlike `/members`, which requires `users:manage_permissions`). Returns `{ users: [{ principalId, status, membershipRole, user: { id, email, name } }] }`.
- `GET /api/companies/:companyId/agents`: resolves agent IDs to display names.

## Decisions

1. **No email leakage in attribution**: Expose `{ type, id, name, role? }` (for users) or `{ type, id, name, onBehalfOfUserId? }` (for agents) without forwarding user emails unnecessarily.
2. **Every-turn attribution**: Unlike static role instructions and company roster (which are omitted when `hasExistingContext` is `true`), `## Source Attribution (Paperclip)` is emitted on **every** turn so the peer always sees who wrote the latest comment.
3. **Immutable verified snapshot body**: On the durable journal path, `verifiedComment.body` is never replaced; only missing author fields (`authorUserId`, `authorType`, `onBehalfOfUserId`, `authorAgentId`) are enriched from the authoritative `/issues/:id/comments` readback. This avoids any live SQLite journal schema migration.
4. **Trust boundary note**: The attribution block reports Paperclip's own API fields faithfully. It does not claim cryptographic end-to-end user signatures; peers that require authorization decisions must trust the Paperclip host/adapter boundary and match on the stable `id` (never on display name alone).
