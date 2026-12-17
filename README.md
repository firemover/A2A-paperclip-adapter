# Continuum A2A adapter for Paperclip

Configurable Paperclip adapter package for one operator-selected A2A peer. It is intentionally limited to the tested `a2a-0.3-jsonrpc-message-send-tasks-get` profile described in [CONTRACT.md](CONTRACT.md); it does not claim compatibility with every A2A agent.

## Files

- `bridge.mjs` — shared adapter factory, profile validation and dispatch flow
- `dispatch-state.mjs` — durable single-dispatch reservation and recipient fingerprint
- `peer-template/` — generic Paperclip external-adapter entrypoint and credential-free profile example
- `binding.json.example` — placeholder format for local Paperclip company/agent UUID bindings
- `bridge.test.mjs` — mock-based security and behavior tests

## Configure a peer

1. Copy `peer-template/` to a sibling directory such as `peer-example/`; the template imports `../bridge.mjs`, so it must remain beside the shared module.
2. Copy `peer.json.example` to `peer.json` in that directory. Set a unique `name`, `adapterType`, `endpoint`, `cardEndpoint` (only when the peer advertises an internal URL through a trusted transport proxy; otherwise omit it), `expectedCardName`, `bindingKey`, and `protocolProfile`. The only supported profile is `a2a-0.3-jsonrpc-message-send-tasks-get`. Optional `receiptTexts` lists exact full responses from this peer that are known transport acknowledgements; matching is exact, never prefix-based, and these values are part of the approval fingerprint.
3. Create `binding.local.json` from `binding.json.example`, add the trusted Paperclip `companyId` and UUID under the chosen `bindingKey`, and restrict the file to the service user (`chmod 600`). This file is local operator configuration and is ignored by Git. Never commit real company or agent identifiers.
4. Optionally set `CONTINUUM_PAPERCLIP_API_URL` for the Paperclip API base (default `http://127.0.0.1:3100/api`). Remote Paperclip API URLs must use HTTPS. Credentials, query strings, and fragments are rejected; plain HTTP is allowed only for loopback.
5. Install the peer directory in Paperclip using **Settings → Adapters → Install from local directory**. The resulting adapter can only run on a local Paperclip execution target.
6. Create an operator approval for the exact issue brief and the normalized profile fingerprint. The approval is invalidated when the recipient profile changes. A prior or uncertain dispatch must be reconciled, never blindly resent.

The configured A2A endpoint is static. Discovery reads the Agent Card and requires its declared name, URL, preferred JSON-RPC transport and protocol version to match that static profile; it cannot change the approved endpoint or establish cryptographic identity. The A2A request carries no Paperclip JWT or other authorization header. Do not put secrets in issue text.

## Supported protocol subset

The adapter implements A2A v0.3.0 JSON-RPC 2.0 (`protocolVersion: 0.3`, `preferredTransport: JSONRPC`): `message/send` with `configuration.blocking: false`, then `tasks/get` polling. It accepts `submitted`/`working`, reads the returned task once with `tasks/get` even when `message/send` reports immediate `completed`, and requires the task ID to stay stable; polling is at most 250 reads and within the configured deadline. It publishes only `completed` with bounded nonempty text whose artifacts contain text parts only, whose `Task.history` echoes the dispatched user message's `messageId` and exact text, and whose artifact text matches the text parts of the last `agent` history message after line-ending normalization (CRLF, CR, NEL, and Unicode line/paragraph separators to LF). Missing or inconsistent history is rejected, while spaces and Unicode normalization remain significant. This is an adapter-specific consistency rule, not a guarantee of A2A v0.3.0 or cryptographic proof: a configured but untrusted peer can fabricate both history and artifact. The integration therefore trusts the operator-selected peer and presents its output for human review; the check catches inconsistent Task representations, not a dishonest peer. Peers that omit these fields are rejected. The answer must also not be an echo, `pong`, an exact configured receipt (`receiptTexts`), or text beginning with a configured receipt marker (`receiptPrefixes`). Configure only stable receipt-specific prefixes: matching any prefix rejects the whole answer, so broad prefixes can reject legitimate replies. Filtering known receipts cannot prove arbitrary output is genuine; unrecognized dynamic stubs remain a limitation. Before dispatch it checks the Agent Card name, endpoint URL and declared transport/version against the static profile. Other transports, streaming, auth schemes, task shapes, result types, and protocol negotiation are unsupported and must fail closed.

## Current Paperclip feature boundary

Supported path: local Paperclip `issue_assigned` run → one statically configured A2A v0.3 peer → bounded text answer as a single issue comment. The adapter verifies local company/agent binding, exact operator-approved brief and recipient profile, checks out and re-reads the issue before dispatch, reserves each issue against blind replay, polls with cancellation/deadline limits, then re-checks approval and unchanged issue content before publishing. Non-assignment wakeups are no-ops; the adapter does not take arbitrary Paperclip actions.

Important gaps (not implied by the generic peer template): attachments; transferring title, labels, priority or other issue fields; writing issue fields or changing status/assignee; an A2A `input-required` human-in-the-loop exchange; remote Paperclip execution targets; inbound webhooks/push, streaming, A2A v1.0, or authenticated A2A. These need separate contract, consent, and live compatibility work. Mock tests do not establish that a real peer supports the history consistency convention, nor do they test live Paperclip plugin installation/execution.

## Tests

```bash
node --test bridge.test.mjs
```

Tests use mocked Paperclip and A2A responses; they do not prove compatibility with a live peer or prove the external adapter host's runtime behavior.
