# Continuum A2A adapter for Paperclip

Configurable Paperclip adapter package for one operator-selected A2A peer. It is intentionally limited to the tested `a2a-jsonrpc-task-v1` profile described in [CONTRACT.md](CONTRACT.md); it does not claim compatibility with every A2A agent.

## Files

- `bridge.mjs` — shared adapter factory, profile validation and dispatch flow
- `dispatch-state.mjs` — durable single-dispatch reservation and recipient fingerprint
- `peer-template/` — generic Paperclip external-adapter entrypoint and credential-free profile example
- `binding.json.example` — placeholder format for local Paperclip company/agent UUID bindings
- `bridge.test.mjs` — mock-based security and behavior tests

## Configure a peer

1. Copy `peer-template/` to a sibling directory such as `peer-example/`; the template imports `../bridge.mjs`, so it must remain beside the shared module.
2. Copy `peer.json.example` to `peer.json` in that directory. Set a unique `name`, `adapterType`, `endpoint`, `expectedCardName`, `bindingKey`, and `protocolProfile`. The only supported profile is `a2a-jsonrpc-task-v1`. Optional `receiptPrefixes` lists exact response prefixes that this peer uses for transport acknowledgements; they are part of the approval fingerprint.
3. Create `binding.local.json` from `binding.json.example`, add the trusted Paperclip `companyId` and UUID under the chosen `bindingKey`, and restrict the file to the service user (`chmod 600`). This file is local operator configuration and is ignored by Git. Never commit real company or agent identifiers.
4. Optionally set `CONTINUUM_PAPERCLIP_API_URL` for the Paperclip API base (default `http://127.0.0.1:3100/api`). Remote Paperclip API URLs must use HTTPS. Credentials, query strings, and fragments are rejected; plain HTTP is allowed only for loopback.
5. Install the peer directory in Paperclip using **Settings → Adapters → Install from local directory**. The resulting adapter can only run on a local Paperclip execution target.
6. Create an operator approval for the exact issue brief and the normalized profile fingerprint. The approval is invalidated when the recipient profile changes. A prior or uncertain dispatch must be reconciled, never blindly resent.

The configured A2A endpoint is static. Discovery reads the Agent Card to check its declared name; discovery cannot change the approved endpoint or establish cryptographic identity. The A2A request carries no Paperclip JWT or other authorization header. Do not put secrets in issue text.

## Supported protocol subset

The adapter sends a nonblocking JSON-RPC `message/send` request with one text part, then polls the returned task using `tasks/get`. It accepts `submitted` and `working` while polling, and publishes only a completed task with bounded, nonempty text artifact content that is not an echo, `pong`, or configured receipt. Other transports, streaming, auth schemes, task shapes, result types, and protocol negotiation are unsupported and must fail closed.

## Tests

```bash
node --test bridge.test.mjs
```

Tests use mocked Paperclip and A2A responses; they do not prove compatibility with a live peer or prove the external adapter host's runtime behavior.
