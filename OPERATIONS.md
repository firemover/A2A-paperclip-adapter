# Production Operations & SRE Runbook (`v1.0.0`)

This guide covers production deployment, durable comment queue management, `systemd` supervision, Paperclip `v2026.1207.0+` disposition behavior, and incident reconciliation for `paperclip-a2a-adapter`.

---

## 1. Production Deployment Checklist

1. **Runtime Prerequisites**:
   - Node.js `>= 20.0.0` (LTS `20`, `22`, or `24` tested in CI).
   - Python `>= 3.10` with standard library `sqlite3` (required only when `commentJournalPath` durable queue mode is enabled).
   - Local POSIX/ext4/xfs filesystem for the SQLite durable journal (never place SQLite journals on NFS/SMB network mounts).

2. **Install & Verify Adapter**:
   ```bash
   paperclip-a2a install --paperclip http://127.0.0.1:3100 --json
   paperclip-a2a doctor --paperclip http://127.0.0.1:3100 --company CON --json
   ```

3. **TLS & Reverse Proxy for Remote A2A Agents**:
   - Loopback peers (`127.0.0.1`, `localhost`, `[::1]`) may use plain HTTP.
   - Remote A2A peers **must** terminate TLS (`https://`) with long-lived SSE support (`proxy_buffering off`, `proxy_read_timeout 3600s` in Nginx, or Caddy `flush_interval -1`) so `message/stream` status heartbeats arrive in real time.

---

## 2. Timeout & Lease Sizing Rules

Always align Paperclip's run timeout, the adapter's `timeoutSec`, the durable journal's `commentLeaseSec`, and the A2A peer's internal execution deadline:

```text
Peer Internal Timeout  <=  Adapter timeoutSec  <  commentLeaseSec (>= max(300, timeoutSec + 60))
```

- **`timeoutSec`** (default `300`, max `3600`): Total A2A request + polling budget per wake item. When `normalizeAdapterConfig` runs, `commentLeaseSec` is automatically floored to `max(300, timeoutSec + 60)` so an active holder's lock never expires while a valid A2A poll is still in flight.
- **Transient Network Retries**: Read-only operations (`discoverAgentCard` and `tasks/get` polling) automatically retry up to 3 times on HTTP `429`/`502`/`503`/`504` or socket resets. `message/send` and `message/stream` are **never** auto-retried to preserve at-most-once delivery.

---

## 3. Paperclip `v2026.1207.0+` Issue Disposition Behavior

In Paperclip `v2026.1207.0+`:
- Moving an issue to `in_review` as an agent requires an active review path (such as a linked pending approval created via `paperclip-actions` `request_approval`, a human `assigneeUserId`, or a scheduled monitor).
- If `completeStatus` is `"in_review"` and no review path exists on the issue, Paperclip returns `HTTP 422 invalid_issue_disposition`. **`paperclip-a2a-adapter` v1.0.0+ automatically detects this response and settles the issue status to `"done"`** so the run succeeds cleanly without triggering false recovery holds.
- When a user later posts a new comment on a `"done"` issue, Paperclip automatically reopens the issue and wakes the A2A agent with `issue_reopened_via_comment`, resuming the stored `contextId` session seamlessly.

---

## 4. Enabling the Durable SQLite Comment Queue & Recovery Worker

For high-concurrency or mission-critical agents where overlapping comments and assignments must be serialized and never lost across restarts:

### Step 1: Choose a future cutover timestamp and initialize the journal
```bash
CUTOVER="$(date -u -d '+2 minutes' +'%Y-%m-%dT%H:%M:%SZ')"
mkdir -p ~/.local/share/paperclip-a2a
paperclip-a2a init-journal \
  --path "$HOME/.local/share/paperclip-a2a/comment-journal.sqlite" \
  --cutover "$CUTOVER" \
  --json
```
*(Wait until `$CUTOVER` passes before enabling it on the agent; comments created prior to `commentCutover` are quarantined automatically.)*

### Step 2: Configure the agent (non-destructive merge)
```bash
paperclip-a2a connect \
  --paperclip http://127.0.0.1:3100 \
  --company CON \
  --name "Ouroboros A2A" \
  --endpoint http://127.0.0.1:18800/ \
  --timeout 1800 \
  --complete-status done \
  --comment-journal "$HOME/.local/share/paperclip-a2a/comment-journal.sqlite" \
  --comment-cutover "$CUTOVER" \
  --json
```

### Step 3: Deploy the standalone recovery coordinator (`systemd`)
Create a `0600` token file containing a Paperclip API token authorized to trigger `/api/agents/:id/wakeup`, then generate and enable the `systemd` unit:

```bash
mkdir -p ~/.config/systemd/user
paperclip-a2a systemd-unit \
  --paperclip http://127.0.0.1:3100 \
  --company-id <COMPANY_UUID> \
  --agent-id <AGENT_UUID> \
  --path "$HOME/.local/share/paperclip-a2a/comment-journal.sqlite" \
  --cutover "$CUTOVER" \
  --token-file "$HOME/.config/paperclip-a2a/recovery.token" \
  > ~/.config/systemd/user/paperclip-a2a-recovery.service

systemctl --user daemon-reload
systemctl --user enable --now paperclip-a2a-recovery.service
systemctl --user status paperclip-a2a-recovery.service
```

---

## 5. Incident Reconciliation Runbook (`claimed` Events)

By design (`comment-wake-safety`), if a run crashes, times out, or is interrupted **after** an A2A request was already dispatched to the peer, the journal keeps that event in `claimed` state and blocks automatic replay so side effects are never duplicated silently.

### Step 1: Inspect open queues
```bash
paperclip-a2a journal-status \
  --path "$HOME/.local/share/paperclip-a2a/comment-journal.sqlite" \
  --cutover "$CUTOVER" \
  --json
```

### Step 2: Check whether the peer already performed the work
- Check the Paperclip issue thread and peer A2A task (`tasks/get`).
- **Case A — Peer did NOT perform the action and you want to replay the comment**:
  ```bash
  paperclip-a2a journal-resolve \
    --path "$HOME/.local/share/paperclip-a2a/comment-journal.sqlite" \
    --cutover "$CUTOVER" \
    --company-id <COMPANY_UUID> \
    --agent-id <AGENT_UUID> \
    --issue-id <ISSUE_UUID> \
    --kind comment \
    --event-id <COMMENT_UUID> \
    --from claimed \
    --to pending \
    --json
  ```
- **Case B — Peer ALREADY performed the action (or newer comments superseded it)**:
  ```bash
  paperclip-a2a journal-resolve \
    --path "$HOME/.local/share/paperclip-a2a/comment-journal.sqlite" \
    --cutover "$CUTOVER" \
    --company-id <COMPANY_UUID> \
    --agent-id <AGENT_UUID> \
    --issue-id <ISSUE_UUID> \
    --kind comment \
    --event-id <COMMENT_UUID> \
    --from claimed \
    --to completed \
    --json
  ```

### Step 3: Release the orphaned issue lock
Once zero `claimed` events remain on the issue:
```bash
paperclip-a2a journal-unlock \
  --path "$HOME/.local/share/paperclip-a2a/comment-journal.sqlite" \
  --cutover "$CUTOVER" \
  --company-id <COMPANY_UUID> \
  --agent-id <AGENT_UUID> \
  --issue-id <ISSUE_UUID> \
  --token <LOCK_TOKEN_FROM_JOURNAL_STATUS> \
  --json
```
If `paperclip-a2a-recovery.service` is running, any `pending` comments will now drain automatically within 5 seconds. If Paperclip placed a board recovery hold on the issue UI (`Press Retry`), click **Retry** on the issue card (or resolve `/api/issues/:id/recovery-actions/resolve`).

---

## 6. Zero-Downtime Upgrades

`index.mjs` propagates Paperclip's `?t=<timestamp>` cache-busting query string across all ES module imports (`a2a-adapter.mjs`, `a2a-client.mjs`, `paperclip-bridge.mjs`, `durable-comment-wakes.mjs`). To upgrade in place without restarting Paperclip:

```bash
git pull --ff-only
npm run test:all
paperclip-a2a install --paperclip http://127.0.0.1:3100 --json
```
