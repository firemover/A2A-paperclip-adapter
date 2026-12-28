// Opt-in durable comment queue. A single issue lock serializes workers; the
// holder drains every pending verified event. Claims are never retried
// automatically because a claim may also hide a dispatched request whose
// response never arrived.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { canonicalCompareUrl } = await import(`./a2a-client.mjs${new URL(import.meta.url).search}`);

const journalScript = fileURLToPath(new URL('./comment_journal.py', import.meta.url));

function pythonCommand() {
  return (process.env.PAPERCLIP_A2A_PYTHON || 'python3').trim() || 'python3';
}

function journal(input) {
  return new Promise((resolve, reject) => {
    const py = pythonCommand();
    const child = spawn(py, ['-B', journalScript], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', err => {
      if (err?.code === 'ENOENT') {
        reject(new Error(`Comment journal requires Python 3 ("${py}" not found in PATH)`));
      } else {
        reject(err);
      }
    });
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`Comment journal failed: ${stderr.slice(-1000) || `exit code ${code}`}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Invalid comment journal response')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

export async function probeCommentJournal({ path, cutover }) {
  const open = await journal({ op: 'list_open', path, cutover });
  return { ok: true, openCount: Array.isArray(open) ? open.length : 0 };
}

export async function initCommentJournal({ path, cutover }) {
  await journal({ op: 'init', path, cutover });
  return { ok: true, path, cutover };
}

export async function getCommentJournalStatus({ path, cutover, prefix = null }) {
  const prefixes = prefix ? [prefix] : await journal({ op: 'list_open', path, cutover });
  const entries = [];
  for (const p of Array.isArray(prefixes) ? prefixes : []) {
    const status = await journal({ op: 'status', path, cutover, prefix: p });
    entries.push({
      company: p[0],
      agent: p[1],
      issue: p[2],
      lock: status?.lock || null,
      assignment: status?.assignment
        ? { state: status.assignment[0], token: status.assignment[1] || null }
        : null,
      comments: Array.isArray(status?.comments)
        ? status.comments.map(row => ({
            commentId: row[0],
            state: row[1],
            reason: row[2] || null,
            createdAt: row[3] || null,
            token: row[4] || null,
          }))
        : [],
    });
  }
  return { ok: true, path, cutover, openCount: entries.length, entries };
}

export async function resolveCommentJournalEvent({ path, cutover, prefix, kind, eventId = null, expectedState, newState }) {
  const changed = Boolean(
    await journal({
      op: 'operator_resolve',
      path,
      cutover,
      prefix,
      kind,
      ...(eventId ? { eventId } : {}),
      expectedState,
      newState,
    }),
  );
  return { ok: changed, changed, prefix, kind, eventId: eventId || null, expectedState, newState };
}

export async function unlockCommentJournal({ path, cutover, prefix, expectedToken }) {
  const unlocked = Boolean(await journal({ op: 'operator_unlock', path, cutover, prefix, expectedToken }));
  return { ok: unlocked, unlocked, prefix };
}

export async function clearCommentJournalSession({ path, cutover, prefix }) {
  const cleared = Boolean(await journal({ op: 'operator_clear_session', path, cutover, prefix }));
  return { ok: cleared, cleared, prefix };
}

const DEFAULT_LEASE_SEC = 300;
const DEFAULT_LOCK_WAIT_STEPS = 15;
const DEFAULT_LOCK_POLL_MS = 200;
const DEFAULT_MAX_ATTEMPTS = 3;

export async function processDurableComments({ ctx, config, issueId, wakeReason, isAssignmentWake = false, fetcher, readBoundedJson, executeAssignment, executeOne, log, clock = Date.now }) {
  const context = ctx.context || {};
  const scalar = config.wakeMode === 'assigned_only' ? [] : [context.commentId, context.wakeCommentId].filter(x => x != null);
  const list = config.wakeMode === 'assigned_only' || context.wakeCommentIds == null ? [] : context.wakeCommentIds;
  if (!Array.isArray(list)) throw new Error('wakeCommentIds must be an array');
  const rawIds = [...scalar, ...list];
  if (rawIds.length > 100 || rawIds.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 256)) throw new Error('Invalid or excessive explicit comment IDs');
  const ids = [...new Set(rawIds)];
  const commentReason = ['issue_commented', 'issue_mentioned', 'issue_reopened_via_comment'].includes(wakeReason);
  const recoveryWake = wakeReason === 'a2a_journal_recovery';
  if (recoveryWake && (ids.length || isAssignmentWake)) throw new Error('Recovery wake cannot register new work');
  if (!ids.length) {
    if (commentReason) throw new Error('Comment wake has no explicit comment ID; quarantined from dispatch');
    if (!isAssignmentWake && !recoveryWake) return null;
  }
  if (!issueId || !ctx.agent?.id || !ctx.agent?.companyId || !ctx.authToken) throw new Error('Comment wake missing issue, company, agent, or scoped authentication');
  if (clock() < Date.parse(config.commentCutover)) throw new Error('Comment journal cutover has not yet been reached; no dispatch');
  const prefix = [ctx.agent.companyId, ctx.agent.id, issueId];
  const args = { path: config.commentJournalPath, cutover: config.commentCutover };
  const defaultLeaseSec = Math.max(DEFAULT_LEASE_SEC, (Number.isFinite(config.timeoutSec) ? config.timeoutSec : 0) + 60);
  const configuredLeaseSec = Number.isInteger(config.commentLeaseSec) && config.commentLeaseSec > 0 ? config.commentLeaseSec : 0;
  // A configured lease can never drop below the wake's own timeout plus a margin, or the lock expires mid-flight.
  const leaseSec = Math.max(defaultLeaseSec, configuredLeaseSec);
  const maxAttempts = Number.isInteger(config.commentMaxAttempts) && config.commentMaxAttempts > 0 ? config.commentMaxAttempts : DEFAULT_MAX_ATTEMPTS;
  const lockWaitSteps = Number.isInteger(config.commentLockWaitSteps) && config.commentLockWaitSteps >= 0 ? config.commentLockWaitSteps : DEFAULT_LOCK_WAIT_STEPS;
  const lockPollMs = Number.isInteger(config.commentLockPollMs) && config.commentLockPollMs > 0 ? config.commentLockPollMs : DEFAULT_LOCK_POLL_MS;
  await journal({ op: 'register', ...args, prefix, ids });
  if (isAssignmentWake) await journal({ op: 'request_assignment', ...args, prefix });
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(config.timeoutSec * 1000)]) : AbortSignal.timeout(config.timeoutSec * 1000);
  const get = async path => {
    const response = await fetcher(`${config.paperclipApiUrl}${path}`, {
      headers: { Authorization: `Bearer ${ctx.authToken}`, 'X-Paperclip-Run-Id': ctx.runId || '' },
      redirect: 'error', signal,
    });
    return readBoundedJson(response, `Paperclip ${path}`, signal);
  };
  const encoded = encodeURIComponent(issueId);
  const verifyAwaiting = async verificationIds => {
    const issue = await get(`/issues/${encoded}`);
    if (issue?.id !== issueId || issue?.companyId !== ctx.agent.companyId) throw new Error('Issue identity or company mismatch');
    if (recoveryWake && issue.assigneeAgentId !== ctx.agent.id) throw new Error('Recovery issue is no longer assigned to this agent');
    const comments = await get(`/issues/${encoded}/comments`);
    if (!Array.isArray(comments)) throw new Error('Invalid comments response');
    const items = verificationIds.map(id => {
      const matches = comments.filter(c => c?.id === id);
      const comment = matches.length === 1 ? matches[0] : null;
      return {
        id,
        verified: !!comment && (comment.issueId == null || comment.issueId === issueId) &&
          (comment.companyId == null || comment.companyId === ctx.agent.companyId) &&
          typeof comment.body === 'string' && !!comment.body.trim(),
        createdAt: typeof comment?.createdAt === 'string' ? comment.createdAt : null,
        body: typeof comment?.body === 'string' ? comment.body : null,
        author: typeof comment?.authorAgentId === 'string' ? comment.authorAgentId : null,
      };
    });
    return journal({ op: 'accept', ...args, prefix, items, leaseSec });
  };
  // Snapshot registered IDs before fetching comments; later arrivals stay
  // awaiting verification rather than being judged against an older response.
  const verificationIds = await journal({ op: 'awaiting_verification', ...args, prefix });
  const accepted = await verifyAwaiting(verificationIds);
  for (const [id, state, reason] of accepted.quarantined || []) {
    await log(`[a2a] Comment ${id} requires reconciliation: ${state}${reason ? ` (${reason})` : ''}`);
  }
  let lock = accepted.token;
  if (!lock) {
    // Bounded wait: the holder may finish or its lease may expire. Takeover
    // is possible only when the lock is expired and nothing is claimed.
    for (let step = 0; step < lockWaitSteps && !lock; step += 1) {
      await new Promise(resolve => setTimeout(resolve, lockPollMs));
      const acquired = await journal({ op: 'acquire', ...args, prefix, leaseSec });
      if (acquired?.token) lock = acquired.token;
    }
  }
  if (!lock) {
    await log('[a2a] Wake recorded but issue lock is held; bounded wait expired and delivery is not assured');
    const bootstrapRecovery = { kind: 'bootstrap', providerWorkStarted: false };
    return {
      exitCode: 1,
      signal: null,
      timedOut: false,
      summary: '',
      errorMessage: 'Issue lock is held after the bounded wait; this wake is recorded but delivery is not assured. Inspect the journal; retry only after confirming dispatch did not occur, or reconcile the claim.',
      executionRecovery: bootstrapRecovery,
      resultJson: {
        executionRecovery: bootstrapRecovery,
        ...(ctx.signal?.aborted ? { executionCancellation: { state: 'acknowledged', forced: false } } : {}),
      },
    };
  }

  let anyWorkDispatched = false;
  let lastResult = null;
  let lastSessionParams = config.sessionStrategy === 'issue' ? await journal({ op: 'load_session', ...args, prefix, token: lock }) : null;
  if (lastSessionParams) {
    let matches = false;
    try {
      matches = (!lastSessionParams.issueId || lastSessionParams.issueId === issueId) &&
        (!lastSessionParams.endpoint || canonicalCompareUrl(lastSessionParams.endpoint) === canonicalCompareUrl(config.endpoint));
    } catch {
      await log('[a2a] Stored issue session has an invalid endpoint');
    }
    if (!matches) {
      await log('[a2a] Ignoring issue session checkpoint for a different or invalid endpoint or issue');
      lastSessionParams = null;
    }
  }
  let finalResult = null;
  let failureResult = null;
  const excludedIds = [];
  let excludeAssignment = false;
  const formatDispatchedFailure = (raw, fallback) => {
    const base = raw || fallback;
    return base.includes('(request was dispatched to A2A peer')
      ? base
      : `${base} (request was dispatched to A2A peer)`;
  };
  const reconcile = async (message, extra = {}) => {
    await log(`[a2a] Comment wake requires reconciliation: ${message}`, 'stderr');
    return {
      exitCode: 1, signal: null, timedOut: false,
      // Keep summary empty so Paperclip's legacy_adapter_summary_compatibility
      // does not post noisy reconciliation comments into the issue thread.
      summary: '', errorMessage: message,
      ...extra,
      ...(lastSessionParams ? { sessionParams: lastSessionParams } : {}),
    };
  };
  const withBootstrapIfIdle = (base, isCancelled = false) => {
    if (anyWorkDispatched) return base;
    const bootstrapRecovery = { kind: 'bootstrap', providerWorkStarted: false };
    return {
      ...base,
      executionRecovery: base.executionRecovery || bootstrapRecovery,
      resultJson: {
        ...(base.resultJson || {}),
        executionRecovery: base.resultJson?.executionRecovery || bootstrapRecovery,
        ...(isCancelled
          ? { executionCancellation: base.resultJson?.executionCancellation || { state: 'acknowledged', forced: false } }
          : {}),
      },
    };
  };
  const abortedExit = async (message = 'Run cancelled before next queued event', extra = {}) => {
    await log(`[a2a] ${message}`);
    try {
      // Release this worker's lock only when no event is claimed; pending items
      // remain safely queued for the next wake without waiting for lease expiry.
      await journal({ op: 'operator_unlock', ...args, prefix, expectedToken: lock });
    } catch {
      // Lock release is best-effort on abort; unexpired lease expires naturally if nothing is claimed.
    }
    return withBootstrapIfIdle({
      exitCode: 1, signal: null, timedOut: false, cancelled: true,
      summary: '', errorMessage: message,
      ...extra,
      ...(lastSessionParams ? { sessionParams: lastSessionParams } : {}),
    }, true);
  };

  while (true) {
    if (ctx.signal?.aborted) {
      return await abortedExit('Run cancelled before next queued event');
    }
    if (!await journal({ op: 'renew_lock', ...args, prefix, token: lock, leaseSec })) {
      await log('[a2a] Issue lock was lost or expired before the next claim');
      return await reconcile('Issue lock was lost or expired during wake processing; delivery is not assured');
    }
    const next = await journal({ op: 'claim_next', ...args, prefix, token: lock, exclude: excludedIds, excludeAssignment });
    if (!next) {
      const lateIds = await journal({ op: 'awaiting_verification', ...args, prefix });
      if (lateIds.length) {
        try {
          const late = await verifyAwaiting(lateIds);
          for (const [id, state, reason] of late.quarantined || []) {
            await log(`[a2a] Comment ${id} requires reconciliation: ${state}${reason ? ` (${reason})` : ''}`);
          }
          continue;
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          await log(`[a2a] Pending comment verification failed: ${detail}`);
          failureResult = failureResult || { exitCode: 1, signal: null, timedOut: false, summary: 'Comment wake verification failed', errorMessage: detail };
        }
      }
      const ended = await journal({ op: 'end', ...args, prefix, token: lock });
      if (ended.released) break;
      if (failureResult) {
        // Atomically release only if all remaining pending work is excluded.
        const released = await journal({ op: 'abandon', ...args, prefix, token: lock, exclude: excludedIds, excludeAssignment });
        if (released) {
          const settledFailure = withBootstrapIfIdle(failureResult, Boolean(ctx.signal?.aborted || failureResult?.cancelled));
          return lastSessionParams ? { ...settledFailure, sessionParams: lastSessionParams } : settledFailure;
        }
        if (ended.claimed > 0) return await reconcile('Claimed events remain unresolved; issue lock retained');
        continue;
      }
      if (ended.pending > 0) continue;
      await log(`[a2a] Issue has ${ended.claimed} claimed event(s) requiring reconciliation`);
      return await reconcile('Claimed events remain unresolved; issue lock retained');
    }
    let dispatched = false;
    const onDispatch = () => {
      dispatched = true;
      anyWorkDispatched = true;
    };
    let res;
    if (next.kind === 'assignment') {
      try {
        res = await executeAssignment({ onDispatch, sessionParams: lastSessionParams });
      } catch (err) {
        res = { exitCode: 1, signal: null, timedOut: false, errorMessage: err instanceof Error ? err.message : String(err) };
      }
      if (res?.exitCode === 0) {
        anyWorkDispatched = true;
        if (!await journal({ op: 'complete_assignment', ...args, prefix, token: next.token, session: config.sessionStrategy === 'issue' ? (res.sessionParams || null) : null })) throw new Error('Assignment claim could not be completed');
        lastResult = res;
        lastSessionParams = res.sessionParams || lastSessionParams;
        continue;
      }
      if (res?.resultJson?.commentId) {
        // The reply exists even though a later operation failed; do not resend it.
        if (!await journal({ op: 'complete_assignment', ...args, prefix, token: next.token, session: config.sessionStrategy === 'issue' ? (res.sessionParams || null) : null })) throw new Error('Assignment claim could not be completed');
        lastResult = res;
        finalResult = res;
        lastSessionParams = res.sessionParams || lastSessionParams;
        continue;
      }
      if (!dispatched) {
        // Keep draining other pending events; this request is retried by a later wake.
        await journal({ op: 'release_assignment', ...args, prefix, token: next.token, maxAttempts });
        excludeAssignment = true;
        if (ctx.signal?.aborted || res?.cancelled) {
          return await abortedExit(res?.errorMessage || 'Assignment run cancelled before dispatch', {
            ...(res?.cancelConfirmed !== undefined ? { cancelConfirmed: Boolean(res.cancelConfirmed) } : {}),
          });
        }
        failureResult = failureResult || res || { exitCode: 1, signal: null, timedOut: false, errorMessage: 'Assignment execution failed' };
        continue;
      }
      return await reconcile(formatDispatchedFailure(res?.errorMessage, 'Assignment execution failed'), {
        ...(res?.timedOut ? { timedOut: true } : {}),
        ...(res?.cancelled ? { cancelled: true, cancelConfirmed: Boolean(res.cancelConfirmed) } : {}),
      });
    }
    const id = next.id;
    const comment = { id, body: typeof next.body === 'string' ? next.body : null, authorAgentId: next.author ?? null };
    if (comment.authorAgentId === ctx.agent.id) {
      await log(`[a2a] Skipped self-authored comment ${id}`);
      await journal({ op: 'complete_comment', ...args, key: [...prefix, id], token: next.token });
      continue;
    }
    try {
      res = await executeOne(id, comment, lastSessionParams, onDispatch);
    } catch (err) {
      res = { exitCode: 1, signal: null, timedOut: false, errorMessage: err instanceof Error ? err.message : String(err) };
    }
    if (res?.exitCode === 0) {
      anyWorkDispatched = true;
      if (!await journal({ op: 'complete_comment', ...args, key: [...prefix, id], token: next.token, session: config.sessionStrategy === 'issue' ? (res.sessionParams || null) : null })) throw new Error('Comment claim could not be completed');
      lastResult = res;
      lastSessionParams = res.sessionParams || lastSessionParams;
      continue;
    }
    if (res?.resultJson?.commentId) {
      // The reply was confirmed posted; a later failure (for example a status
      // PATCH) is reported but does not make this comment event retryable.
      if (!await journal({ op: 'complete_comment', ...args, key: [...prefix, id], token: next.token, session: config.sessionStrategy === 'issue' ? (res.sessionParams || null) : null })) throw new Error('Comment claim could not be completed');
      lastResult = res;
      finalResult = res;
      lastSessionParams = res.sessionParams || lastSessionParams;
      continue;
    }
    if (!dispatched) {
      await journal({ op: 'release_comment', ...args, key: [...prefix, id], token: next.token, maxAttempts });
      excludedIds.push(id);
      if (ctx.signal?.aborted || res?.cancelled) {
        return await abortedExit(res?.errorMessage || 'Comment run cancelled before dispatch', {
          ...(res?.cancelConfirmed !== undefined ? { cancelConfirmed: Boolean(res.cancelConfirmed) } : {}),
        });
      }
      failureResult = failureResult || res || { exitCode: 1, signal: null, timedOut: false, errorMessage: 'Comment execution failed' };
      continue;
    }
    return await reconcile(formatDispatchedFailure(res?.errorMessage, 'Comment execution failed'), {
      ...(res?.timedOut ? { timedOut: true } : {}),
      ...(res?.cancelled ? { cancelled: true, cancelConfirmed: Boolean(res.cancelConfirmed) } : {}),
    });
  }
  if (failureResult) {
    const settledFailure = withBootstrapIfIdle(failureResult, Boolean(ctx.signal?.aborted || failureResult?.cancelled));
    return lastSessionParams ? { ...settledFailure, sessionParams: lastSessionParams } : settledFailure;
  }
  if (finalResult) return lastSessionParams ? { ...finalResult, sessionParams: lastSessionParams } : finalResult;
  const result = lastResult || { exitCode: 0, signal: null, timedOut: false, summary: '', errorMessage: null };
  return lastSessionParams ? { ...result, sessionParams: lastSessionParams } : result;
}
