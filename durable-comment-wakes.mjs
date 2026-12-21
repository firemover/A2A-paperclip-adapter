// Opt-in orchestration for explicit comment wake IDs. The SQLite subprocess
// journal never releases a claimed event automatically after an uncertain run.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const journalScript = fileURLToPath(new URL('./comment_journal.py', import.meta.url));

function journal(input) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-B', journalScript], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`Comment journal failed: ${stderr.slice(-1000)}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Invalid comment journal response')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

export async function processDurableComments({ ctx, config, issueId, wakeReason, fetcher, readBoundedJson, executeAssignment, executeOne, log, clock = Date.now }) {
  const context = ctx.context || {};
  const scalar = config.wakeMode === 'assigned_only' ? [] : [context.commentId, context.wakeCommentId].filter(x => x != null);
  const list = config.wakeMode === 'assigned_only' || context.wakeCommentIds == null ? [] : context.wakeCommentIds;
  if (!Array.isArray(list)) throw new Error('wakeCommentIds must be an array');
  const rawIds = [...scalar, ...list];
  if (rawIds.length > 100 || rawIds.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 256)) throw new Error('Invalid or excessive explicit comment IDs');
  const ids = [...new Set(rawIds)];
  const commentReason = ['issue_commented', 'issue_mentioned', 'issue_reopened_via_comment'].includes(wakeReason);
  if (!ids.length) {
    if (commentReason) throw new Error('Comment wake has no explicit comment ID; quarantined from dispatch');
    if (!executeAssignment) return null;
  }
  if (!issueId || !ctx.agent?.id || !ctx.agent?.companyId || !ctx.authToken) throw new Error('Comment wake missing issue, company, agent, or scoped authentication');
  if (clock() < Date.parse(config.commentCutover)) throw new Error('Comment journal cutover has not yet been reached; no dispatch');
  const prefix = [ctx.agent.companyId, ctx.agent.id, issueId];
  const args = { path: config.commentJournalPath, cutover: config.commentCutover };
  await journal({ op: 'register_batch', ...args, prefix, ids, assignment: !!executeAssignment });
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(config.timeoutSec * 1000)]) : AbortSignal.timeout(config.timeoutSec * 1000);
  const get = async path => {
    const response = await fetcher(`${config.paperclipApiUrl}${path}`, {
      headers: { Authorization: `Bearer ${ctx.authToken}`, 'X-Paperclip-Run-Id': ctx.runId || '' },
      redirect: 'error', signal,
    });
    return readBoundedJson(response, `Paperclip ${path}`, signal);
  };
  const encoded = encodeURIComponent(issueId);
  const issue = await get(`/issues/${encoded}`);
  if (issue?.id !== issueId || issue?.companyId !== ctx.agent.companyId) throw new Error('Issue identity or company mismatch');
  const comments = await get(`/issues/${encoded}/comments`);
  if (!Array.isArray(comments)) throw new Error('Invalid comments response');
  const keyed = new Map();
  for (const id of ids) {
    const matches = comments.filter(c => c?.id === id);
    keyed.set(id, matches.length === 1 ? matches[0] : null);
  }
  const items = ids.map(id => ({ id, comment: keyed.get(id) }));
  const orderTime = comment => {
    const value = comment?.createdAt;
    if (typeof value !== 'string') return null;
    const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
    if (!match) return null;
    const milliseconds = Date.parse(`${match[1]}${match[3]}`);
    if (!Number.isFinite(milliseconds)) return null;
    return BigInt(milliseconds) * 1000n + BigInt((match[2] || '').padEnd(6, '0'));
  };
  items.sort((a, b) => {
    const ta = orderTime(a.comment), tb = orderTime(b.comment);
    if (ta === null || tb === null) return ta === tb ? a.id.localeCompare(b.id) : ta === null ? -1 : 1;
    return ta < tb ? -1 : ta > tb ? 1 : a.id.localeCompare(b.id);
  });
  const batch = items.map(({ id, comment }) => ({ id, createdAt: orderTime(comment) === null ? null : comment.createdAt,
    verified: !!comment && (comment.issueId == null || comment.issueId === issueId) &&
      (comment.companyId == null || comment.companyId === ctx.agent.companyId) &&
      typeof comment.body === 'string' && !!comment.body.trim() }));
  const acquired = await journal({ op: 'begin_batch', ...args, prefix, items: batch, assignment: !!executeAssignment });
  if (!acquired) return { exitCode: 1, signal: null, timedOut: false, summary: 'Comment wake requires reconciliation', errorMessage: 'Issue has an active or unknown batch; IDs recorded but not dispatched' };
  const batchToken = acquired.token;
  const blocked = acquired.states.findIndex(([state]) => state === 'quarantined' || state === 'claimed');
  if (blocked !== -1) {
    await log(`[a2a] Comment ${items[blocked].id} requires reconciliation: ${acquired.states[blocked].join(' ')}`);
    return { exitCode: 1, signal: null, timedOut: false, summary: 'Comment wake requires reconciliation', errorMessage: 'Batch contains a quarantined or unknown event; lock retained' };
  }
  let lastResult = null, unresolved = false, uncertain = false;
  let assignment = null;
  if (executeAssignment) {
    const [state, token] = await journal({ op: 'claim_assignment', ...args, prefix, batchToken, batchIds: ids });
    if (state !== 'claimed') return { exitCode: 1, signal: null, timedOut: false, summary: 'Assignment requires reconciliation', errorMessage: `Assignment is ${state}; cannot establish whether this is a replay or new assignment; lock retained` };
    assignment = await executeAssignment();
    if (assignment?.exitCode !== 0) return assignment;
    if (!await journal({ op: 'complete_assignment', ...args, prefix, token })) throw new Error('Assignment claim could not be completed; reconciliation required');
  }
  let lastSessionParams = assignment?.sessionParams || null;
  for (const { id, comment } of items) {
    const key = [...prefix, id];
    const [state, token, reason] = await journal({ op: 'claim_pending', ...args, key, batchToken, batchIds: ids });
    if (state === 'completed') continue;
    if (state !== 'claimed') {
      await log(`[a2a] Comment ${id} requires reconciliation: ${state}${reason ? ` (${reason})` : ''}`);
      // Do not execute later events while an earlier event is unresolved.
      unresolved = true;
      uncertain = true;
      break;
    }
    // Once claimed, even an error before network send is conservatively unknown.
    if (comment.authorAgentId === ctx.agent.id) {
      await log(`[a2a] Skipped self-authored comment ${id}`);
    } else {
      lastResult = await executeOne(id, lastSessionParams);
      if (lastResult.exitCode !== 0 || !lastResult.resultJson?.commentId) {
        unresolved = true;
        uncertain = true;
        break;
      }
      lastSessionParams = lastResult.sessionParams || lastSessionParams;
    }
    if (!await journal({ op: 'complete', path: config.commentJournalPath, cutover: config.commentCutover, key, token })) {
      throw new Error('Comment claim could not be completed; reconciliation required');
    }
  }
  if (uncertain) return { exitCode: 1, signal: null, timedOut: false, summary: 'Comment wake requires reconciliation', errorMessage: 'An external outcome is unknown; batch lock retained', ...(lastSessionParams ? { sessionParams: lastSessionParams } : {}) };
  if (!await journal({ op: 'end_batch', ...args, prefix, batchToken })) return { exitCode: 1, signal: null, timedOut: false, summary: 'Comment wake requires reconciliation', errorMessage: 'Additional queued or unresolved events; issue lock retained; inspect operator queue', ...(lastSessionParams ? { sessionParams: lastSessionParams } : {}) };
  if (unresolved) return { exitCode: 1, signal: null, timedOut: false, summary: 'Comment wake requires reconciliation', errorMessage: 'One or more comment events are quarantined' };
  return lastResult || assignment || { exitCode: 0, signal: null, timedOut: false, summary: '', errorMessage: null };
}
