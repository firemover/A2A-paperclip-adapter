# Security Policy & Trust Architecture

## Supported Versions

| Version | Supported |
|---|---|
| `1.0.x` | Yes |
| `< 1.0.0` | Upgrade to `1.0.0+` |

---

## Trust Model & Capability Isolation

`paperclip-a2a-adapter` (`a2a_agent`) bridges Paperclip's multi-tenant control plane with external Agent2Agent (A2A v0.3 / v1.0) servers. Operators explicitly choose one of three isolation tiers per agent via `paperclipAccessMode`:

| Mode | Paperclip Run JWT Sent to Peer? | Capabilities Available to A2A Peer | Recommended For |
|---|---|---|---|
| **`text_only`** | **Never** | Read-only prompt brief + text reply only | Third-party or untrusted external A2A endpoints |
| **`actions`** *(default)* | **Never** | Company/issue context, verified `Source Attribution`, structured `paperclip-actions` executed locally by the adapter under run-scoped authority | General-purpose internal and partner AI agents |
| **`full_api`** | **Yes (run-scoped)** | Everything in `actions` plus direct run-scoped Paperclip REST API token & `runtimeMcp` endpoints | First-party autonomous agents on trusted infrastructure |

### Core Security Controls

1. **Credential Boundary Isolation**:
   - In `text_only` and `actions` modes, Paperclip's `ctx.authToken` never leaves the Paperclip host.
   - Outbound A2A credentials (`bearer`, `basic`, `api_key`) are marked `secret: true` in `getConfigSchema()` so Paperclip redacts them in UI/API reads and preserves them across `expectedConfigurationRevision` updates.
   - URLs embedding inline `username:password@` credentials, query strings, or fragments are rejected fail-closed (`INVALID_URL`).

2. **Transport & SSRF Hardening**:
   - Non-loopback A2A endpoints and Paperclip API URLs **must** use `https:` unless `allowInsecureRemoteHttp` is explicitly enabled for local development.
   - All HTTP requests set `redirect: "error"` to prevent open-redirect credential leakage or SSRF pivot chains.
   - Bounded response readers cap JSON payloads at `1 MiB` (`MAX_JSON_BYTES`) and SSE streams at `4 MiB` (`MAX_SSE_BYTES`) to prevent memory exhaustion.

3. **Authoritative Sender Attribution Without PII Leakage**:
   - Issue creators and comment authors are resolved from Paperclip's run-scoped `/api/companies/:companyId/user-directory` and `/api/companies/:companyId/agents` endpoints using stable principal IDs (`id`, `name`, `role`, `type`).
   - User email addresses are never included in `Source Attribution` blocks or A2A metadata.
   - Note: `Source Attribution` reflects Paperclip's recorded author for the issue/comment. High-privilege peers performing host-level mutations should verify that the connector itself is authenticated and match `comment_author.id` against an explicit allowlist of authorized Paperclip user IDs.

4. **Loop & Replay Protection**:
   - Self-authored comments (`authorAgentId === ctx.agent.id`) are ignored silently.
   - `@mentions` in agent replies are neutralized (`@` → `＠`) by default (`neutralizeMentions: true`) to prevent recursive agent mention storms.
   - Hidden `<!-- a2a-run:... -->` markers ensure post-reply idempotency across retries.
   - In durable comment journal mode, SQLite files are initialized with mode `0600` (`O_CREAT | O_EXCL`), verified comment snapshots prevent edit-after-verify TOCTOU races, and dispatched claims are never replayed automatically without operator reconciliation.

---

## Reporting a Vulnerability

Do **not** open public GitHub issues for suspected security vulnerabilities or credential leaks. Report vulnerabilities privately to the repository maintainers via GitHub Security Advisories or direct maintainer contact, including:
- Affected version and configuration mode (`text_only`, `actions`, or `full_api`),
- Minimal reproduction steps,
- Impact assessment.
