import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { processDurableComments } from './durable-comment-wakes.mjs';

const cutover = '2099-01-01T00:00:00.000Z';
function harness(path) {
  const init = spawnSync('python3', ['-B', fileURLToPath(new URL('./comment_journal.py', import.meta.url))], { input: JSON.stringify({ op: 'init', path, cutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const comments = [];
  let failRead = false;
  const args = {
    ctx: { context: {}, agent: { id: 'agent', companyId: 'company' }, authToken: 'test-token' },
    config: { commentJournalPath: path, commentCutover: cutover, timeoutSec: 10, paperclipApiUrl: 'http://example.invalid', commentLockWaitSteps: 2, commentLockPollMs: 1 },
    issueId: 'issue', wakeReason: 'issue_commented',
    fetcher: async url => { if (failRead) throw Error('read failed'); return url.endsWith('/comments') ? comments : { id: 'issue', companyId: 'company' }; },
    readBoundedJson: async response => response,
    executeAssignment: async () => ({ exitCode: 0 }),
    executeOne: async () => ({ exitCode: 0 }), log: async () => {}, clock: () => Date.parse('2100-01-01T00:00:00.000Z'),
  };
  return { args, comments, fail: value => { failRead = value; } };
}

test('later wake verifies an ID registered before a failed read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover }, { id: 'second', body: 'two', createdAt: cutover });
    h.args.ctx.context.commentId = 'first'; h.fail(true);
    await assert.rejects(processDurableComments(h.args), /read failed/);
    h.fail(false); h.args.ctx.context.commentId = 'second';
    const seen = []; h.args.executeOne = async id => { seen.push(id); return { exitCode: 0 }; };
    await processDurableComments(h.args);
    assert.deepEqual(new Set(seen), new Set(['first', 'second']));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a concurrent registration during the comments read is drained by the lock holder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover }, { id: 'second', body: 'two', createdAt: '2099-01-02T00:00:00.000Z' });
    h.args.ctx.context.commentId = 'first';
    const originalFetcher = h.args.fetcher;
    let registered = false;
    h.args.fetcher = async (url, options) => {
      const response = await originalFetcher(url, options);
      if (!registered && url.endsWith('/comments')) {
        registered = true;
        const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./comment_journal.py', import.meta.url))], {
          input: JSON.stringify({ op: 'register', path, cutover, prefix: ['company', 'agent', 'issue'], ids: ['second'] }),
          encoding: 'utf8',
        });
        assert.equal(result.status, 0, result.stderr);
      }
      return response;
    };
    const seen = [];
    h.args.executeOne = async id => { seen.push(id); return { exitCode: 0 }; };
    await processDurableComments(h.args);
    assert.deepEqual(seen, ['first', 'second']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('late verification read failure is reported and retried by a later wake', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover }, { id: 'second', body: 'two', createdAt: '2099-01-02T00:00:00.000Z' });
    h.args.ctx.context.commentId = 'first';
    const originalFetcher = h.args.fetcher;
    let commentsCalls = 0;
    let failLate = true;
    h.args.fetcher = async (url, options) => {
      const response = await originalFetcher(url, options);
      if (url.endsWith('/comments')) {
        commentsCalls += 1;
        if (commentsCalls === 1) {
          const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./comment_journal.py', import.meta.url))], {
            input: JSON.stringify({ op: 'register', path, cutover, prefix: ['company', 'agent', 'issue'], ids: ['second'] }),
            encoding: 'utf8',
          });
          assert.equal(result.status, 0, result.stderr);
        }
        if (commentsCalls === 2 && failLate) throw new Error('late read failed');
      }
      return response;
    };
    const seen = [];
    h.args.executeOne = async id => { seen.push(id); return { exitCode: 0 }; };
    const first = await processDurableComments(h.args);
    assert.equal(first.exitCode, 1);
    assert.deepEqual(seen, ['first']);
    failLate = false;
    const second = await processDurableComments(h.args);
    assert.equal(second.exitCode, 0);
    assert.deepEqual(seen, ['first', 'second']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('assignment queued during comment drain uses latest session parameters', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover });
    h.args.ctx.context.commentId = 'first';
    let assignmentSession = 'not-called';
    h.args.executeOne = async id => {
      assert.equal(id, 'first');
      const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./comment_journal.py', import.meta.url))], {
        input: JSON.stringify({ op: 'request_assignment', path, cutover, prefix: ['company', 'agent', 'issue'] }),
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      return { exitCode: 0, sessionParams: { sessionId: 's1' } };
    };
    h.args.executeAssignment = async ({ sessionParams }) => {
      assignmentSession = sessionParams;
      return { exitCode: 0 };
    };
    const result = await processDurableComments(h.args);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(assignmentSession, { sessionId: 's1' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('posted reply with later failure chains its session to subsequent events and result', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover }, { id: 'second', body: 'two', createdAt: '2099-01-02T00:00:00.000Z' });
    h.args.ctx.context.wakeCommentIds = ['first', 'second'];
    const calls = [];
    h.args.executeOne = async (id, _comment, session) => {
      calls.push([id, session]);
      return id === 'first' ? { exitCode: 1, errorMessage: 'status failed', resultJson: { commentId: 'reply' }, sessionParams: { sessionId: 's1' } } : { exitCode: 0, sessionParams: { sessionId: 's2' } };
    };
    const result = await processDurableComments(h.args);
    assert.deepEqual(calls, [['first', null], ['second', { sessionId: 's1' }]]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.sessionParams, { sessionId: 's2' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('duplicate wake is not acknowledged while a claimed request may fail before dispatch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover });
    h.args.ctx.context.commentId = 'first';
    let entered, resume;
    const claimed = new Promise(resolve => { entered = resolve; });
    const barrier = new Promise(resolve => { resume = resolve; });
    h.args.executeOne = async () => { entered(); await barrier; return { exitCode: 1, errorMessage: 'pre-dispatch failure' }; };
    const first = processDurableComments(h.args);
    await claimed;
    const duplicate = await processDurableComments(h.args);
    assert.equal(duplicate.exitCode, 1);
    assert.match(duplicate.errorMessage, /inspect the journal/i);
    resume();
    assert.equal((await first).exitCode, 1);
    h.args.executeOne = async () => ({ exitCode: 0 });
    assert.equal((await processDurableComments(h.args)).exitCode, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('issue session survives a completed event and overrides stale host session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.args.config.sessionStrategy = 'issue';
    h.args.ctx.runtime = { sessionParams: { sessionId: 'stale' } };
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover }, { id: 'second', body: 'two', createdAt: cutover });
    h.args.ctx.context.commentId = 'first';
    h.args.executeOne = async () => ({ exitCode: 0, sessionParams: { sessionId: 'new' } });
    await processDurableComments(h.args);
    let received;
    h.args.ctx.context.commentId = 'second';
    h.args.executeOne = async (_id, _comment, session) => { received = session; return { exitCode: 0 }; };
    const result = await processDurableComments(h.args);
    assert.deepEqual(received, { sessionId: 'new' });
    assert.deepEqual(result.sessionParams, { sessionId: 'new' });
    h.args.ctx.context.commentId = 'first';
    const replay = await processDurableComments(h.args);
    assert.deepEqual(replay.sessionParams, { sessionId: 'new' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('duplicate assignment is not acknowledged while an earlier attempt is claimed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.args.wakeReason = 'issue_assigned';
    h.args.isAssignmentWake = true;
    let entered, resume;
    const claimed = new Promise(resolve => { entered = resolve; });
    const barrier = new Promise(resolve => { resume = resolve; });
    h.args.executeAssignment = async () => { entered(); await barrier; return { exitCode: 1, errorMessage: 'pre-dispatch failure' }; };
    const first = processDurableComments(h.args);
    await claimed;
    const duplicate = await processDurableComments(h.args);
    assert.equal(duplicate.exitCode, 1);
    resume();
    assert.equal((await first).exitCode, 1);
    h.args.executeAssignment = async () => ({ exitCode: 0 });
    assert.equal((await processDurableComments(h.args)).exitCode, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('new wake behind an orphaned lock reports failure rather than silent success', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    const prefix = ['company', 'agent', 'issue'];
    function op(input) {
      const p = spawnSync('python3', ['-B', fileURLToPath(new URL('./comment_journal.py', import.meta.url))], { input: JSON.stringify({ path, cutover, ...input }), encoding: 'utf8' });
      assert.equal(p.status, 0, p.stderr); return JSON.parse(p.stdout);
    }
    op({ op: 'register', prefix, ids: ['first'] });
    const lock = op({ op: 'accept', prefix, items: [{ id: 'first', verified: true, createdAt: cutover, body: 'first' }] }).token;
    const claim = op({ op: 'claim_next', prefix, token: lock });
    assert.equal(op({ op: 'complete_comment', key: [...prefix, 'first'], token: claim.token, session: { contextId: 's1' } }), true);
    // Holder dies here before releasing lock.
    h.comments.push({ id: 'second', body: 'two', createdAt: cutover });
    h.args.ctx.context.commentId = 'second';
    let sent = 0;
    h.args.executeOne = async () => { sent++; return { exitCode: 0 }; };
    assert.equal((await processDurableComments(h.args)).exitCode, 1);
    assert.equal(sent, 0);
    assert.equal(op({ op: 'operator_unlock', prefix, expectedToken: lock }), true);
    assert.equal((await processDurableComments(h.args)).exitCode, 0);
    assert.equal(sent, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('checkpoint from a different peer endpoint is not reused or returned', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.args.config.sessionStrategy = 'issue';
    h.args.config.endpoint = 'https://old.example/a2a';
    h.comments.push({ id: 'a', body: 'one', createdAt: cutover }, { id: 'b', body: 'two', createdAt: cutover });
    h.args.ctx.context.commentId = 'a';
    h.args.executeOne = async () => ({ exitCode: 0, sessionParams: { contextId: 'old', issueId: 'issue', endpoint: 'https://old.example/a2a' } });
    await processDurableComments(h.args);
    h.args.config.endpoint = 'https://new.example/a2a';
    h.args.ctx.context.commentId = 'b';
    let received;
    h.args.executeOne = async (_id, _comment, session) => { received = session; return { exitCode: 0 }; };
    const result = await processDurableComments(h.args);
    assert.equal(received, null);
    assert.equal(result.sessionParams, undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('posted assignment with status failure checkpoints session and drains next comment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.args.config.sessionStrategy = 'issue';
    h.args.isAssignmentWake = true;
    h.args.wakeReason = 'issue_assigned';
    h.args.ctx.context.commentId = 'c';
    h.comments.push({ id: 'c', body: 'next', createdAt: cutover });
    h.args.executeAssignment = async ({ onDispatch }) => { onDispatch(); return { exitCode: 1, errorMessage: 'status failed', resultJson: { commentId: 'reply' }, sessionParams: { contextId: 'assignment' } }; };
    let received;
    h.args.executeOne = async (_id, _comment, session) => { received = session; return { exitCode: 0 }; };
    const result = await processDurableComments(h.args);
    assert.equal(result.exitCode, 1);
    assert.match(result.errorMessage, /status failed/);
    assert.deepEqual(received, { contextId: 'assignment' });
    assert.deepEqual(result.sessionParams, { contextId: 'assignment' });
    h.args.isAssignmentWake = false;
    const replay = await processDurableComments(h.args);
    assert.equal(replay.exitCode, 0);
    assert.deepEqual(replay.sessionParams, { contextId: 'assignment' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function journalOp(input) {
  const r = spawnSync('python3', ['-B', fileURLToPath(new URL('./comment_journal.py', import.meta.url))], { input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function sqliteQuery(path, sql, ...params) {
  const r = spawnSync('python3', ['-c', 'import sqlite3,sys,json; db=sqlite3.connect(sys.argv[1]); print(json.dumps(db.execute(sys.argv[2], sys.argv[3:]).fetchall()))', path, sql, ...params], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function sqliteExec(path, sql, ...params) {
  const r = spawnSync('python3', ['-c', 'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute(sys.argv[2], sys.argv[3:]); db.commit()', path, sql, ...params], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

const prefix = ['company', 'agent', 'issue'];
const expired = "UPDATE issue_leases SET expires_at='2000-01-01T00:00:00.000000+00:00' WHERE company=? AND agent=? AND issue=?";

test('pending event behind an expired lock is delivered automatically by the next wake (lease takeover)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.args.config.commentLockWaitSteps = 2;
    h.args.config.commentLockPollMs = 1;
    const held = journalOp({ op: 'acquire', path, cutover, prefix, leaseSec: 300 });
    assert.ok(held.token);
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover });
    h.args.ctx.context.commentId = 'first';
    const first = await processDurableComments(h.args);
    assert.equal(first.exitCode, 1);
    assert.match(first.errorMessage, /Issue lock is held/);
    sqliteExec(path, expired, ...prefix);
    const seen = [];
    h.args.executeOne = async id => { seen.push(id); return { exitCode: 0 }; };
    const second = await processDurableComments(h.args);
    assert.deepEqual(seen, ['first']);
    assert.equal(second.exitCode, 0);
    assert.deepEqual(sqliteQuery(path, 'SELECT token FROM issue_locks'), []);
    assert.equal(sqliteQuery(path, "SELECT state FROM comments WHERE comment='first'")[0][0], 'completed');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('claimed event blocks lease takeover and automatic repetition', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.args.config.commentLockWaitSteps = 2;
    h.args.config.commentLockPollMs = 1;
    const held = journalOp({ op: 'acquire', path, cutover, prefix, leaseSec: 300 });
    assert.ok(held.token);
    journalOp({ op: 'register', path, cutover, prefix, ids: ['claimed-1'] });
    journalOp({ op: 'accept', path, cutover, prefix, items: [{ id: 'claimed-1', verified: true, createdAt: cutover, body: 'x', author: 'other' }] });
    const claimed = journalOp({ op: 'claim_next', path, cutover, prefix, token: held.token });
    assert.equal(claimed.kind, 'comment');
    sqliteExec(path, expired, ...prefix);
    let called = 0;
    h.args.executeOne = async () => { called += 1; return { exitCode: 0 }; };
    h.comments.push({ id: 'second', body: 'two', createdAt: cutover });
    h.args.ctx.context.commentId = 'second';
    const res = await processDurableComments(h.args);
    assert.equal(res.exitCode, 1);
    assert.match(res.errorMessage, /Issue lock is held/);
    assert.equal(called, 0);
    assert.equal(sqliteQuery(path, "SELECT state FROM comments WHERE comment='claimed-1'")[0][0], 'claimed');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('repeatedly failing pending comment is quarantined after bounded attempts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.args.config.commentMaxAttempts = 2;
    h.comments.push({ id: 'flaky', body: 'x', createdAt: cutover });
    h.args.ctx.context.commentId = 'flaky';
    let calls = 0;
    h.args.executeOne = async () => { calls += 1; return { exitCode: 1, errorMessage: 'boom' }; };
    const first = await processDurableComments(h.args);
    assert.equal(first.exitCode, 1);
    const second = await processDurableComments(h.args);
    assert.equal(second.exitCode, 1);
    assert.equal(calls, 2);
    assert.equal(sqliteQuery(path, "SELECT state FROM comments WHERE comment='flaky'")[0][0], 'quarantined');
    const third = await processDurableComments(h.args);
    assert.equal(third.exitCode, 0);
    assert.equal(calls, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('recovery-only wake drains previously registered work and cannot synthesize assignment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-recovery-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.comments.push({ id: 'later', body: 'hello', createdAt: cutover });
    const registered = spawnSync('python3', ['-B', fileURLToPath(new URL('./comment_journal.py', import.meta.url))], {
      input: JSON.stringify({ op: 'register', path, cutover, prefix: ['company', 'agent', 'issue'], ids: ['later'] }), encoding: 'utf8',
    });
    assert.equal(registered.status, 0, registered.stderr);
    h.args.wakeReason = 'a2a_journal_recovery';
    h.args.fetcher = async url => url.endsWith('/comments') ? h.comments : { id: 'issue', companyId: 'company', assigneeAgentId: 'agent' };
    const seen = [];
    h.args.executeOne = async id => { seen.push(id); return { exitCode: 0 }; };
    h.args.executeAssignment = async () => { throw Error('recovery invented assignment'); };
    const result = await processDurableComments(h.args);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(seen, ['later']);
    h.args.ctx.context.commentId = 'other';
    await assert.rejects(processDurableComments(h.args), /cannot register new work/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('recovery rejects an issue reassigned away from the agent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-recovery-'));
  try {
    const h = harness(join(dir, 'journal.db'));
    h.args.wakeReason = 'a2a_journal_recovery';
    h.args.fetcher = async () => ({ id: 'issue', companyId: 'company', assigneeAgentId: 'other' });
    await assert.rejects(processDurableComments(h.args), /no longer assigned/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('configured comment lease below the wake timeout is raised to timeout + 60', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-test-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.args.config.timeoutSec = 1800;
    h.args.config.commentLeaseSec = 900;
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover });
    h.args.ctx.context.commentId = 'first';
    await processDurableComments(h.args);
    const q = spawnSync('python3', ['-B', '-c', 'import sqlite3,sys;r=sqlite3.connect(sys.argv[1]).execute("select expires_at from issue_leases").fetchall();print(r[-1][0] if r else "")', path], { encoding: 'utf8' });
    const expires = Date.parse((q.stdout || '').trim());
    assert.ok(Number.isFinite(expires), `no lease row: ${q.stderr}`);
    assert.ok(expires - Date.now() > 1700 * 1000, 'lease was not raised above timeout');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('pre-dispatch abort stops durable drain, returns event to pending, and releases lock quietly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-abort-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    const controller = new AbortController();
    h.args.ctx.signal = controller.signal;
    h.comments.push(
      { id: 'first', body: 'one', createdAt: cutover },
      { id: 'second', body: 'two', createdAt: '2099-01-02T00:00:00.000Z' },
    );
    h.args.ctx.context.wakeCommentIds = ['first', 'second'];
    const seen = [];
    h.args.executeOne = async id => {
      seen.push(id);
      controller.abort();
      return { exitCode: 1, cancelled: true, summary: '', errorMessage: 'Paperclip cancelled the run' };
    };
    const res = await processDurableComments(h.args);
    assert.deepEqual(seen, ['first']);
    assert.equal(res.exitCode, 1);
    assert.equal(res.cancelled, true);
    assert.equal(res.summary, '');
    assert.deepEqual(res.executionRecovery, { kind: 'bootstrap', providerWorkStarted: false });
    assert.deepEqual(res.resultJson?.executionRecovery, { kind: 'bootstrap', providerWorkStarted: false });
    assert.deepEqual(res.resultJson?.executionCancellation, { state: 'acknowledged', forced: false });
    assert.deepEqual(sqliteQuery(path, 'SELECT token FROM issue_locks'), []);
    const states = sqliteQuery(path, 'SELECT comment, state FROM comments ORDER BY comment');
    assert.deepEqual(states, [['first', 'pending'], ['second', 'pending']]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('mid-batch pre-dispatch abort after first event completed omits providerWorkStarted=false', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-abort-mid-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    const controller = new AbortController();
    h.args.ctx.signal = controller.signal;
    h.comments.push(
      { id: 'first', body: 'one', createdAt: cutover },
      { id: 'second', body: 'two', createdAt: '2099-01-02T00:00:00.000Z' },
    );
    h.args.ctx.context.wakeCommentIds = ['first', 'second'];
    const seen = [];
    h.args.executeOne = async (id, _comment, _session, onDispatch) => {
      seen.push(id);
      if (id === 'first') {
        onDispatch();
        return { exitCode: 0 };
      }
      controller.abort();
      return { exitCode: 1, cancelled: true, summary: '', errorMessage: 'Paperclip cancelled the run' };
    };
    const res = await processDurableComments(h.args);
    assert.deepEqual(seen, ['first', 'second']);
    assert.equal(res.exitCode, 1);
    assert.equal(res.cancelled, true);
    assert.equal(res.summary, '');
    assert.equal(res.executionRecovery, undefined);
    assert.equal(res.resultJson?.executionRecovery, undefined);
    assert.deepEqual(sqliteQuery(path, 'SELECT token FROM issue_locks'), []);
    const states = sqliteQuery(path, 'SELECT comment, state FROM comments ORDER BY comment');
    assert.deepEqual(states, [['first', 'completed'], ['second', 'pending']]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('dispatched abort keeps claim for reconciliation while returning empty summary and logging details', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-abort-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    const controller = new AbortController();
    h.args.ctx.signal = controller.signal;
    const logs = [];
    h.args.log = async line => { logs.push(line); };
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover });
    h.args.ctx.context.commentId = 'first';
    h.args.executeOne = async (_id, _comment, _session, onDispatch) => {
      onDispatch();
      controller.abort();
      return { exitCode: 1, cancelled: true, cancelConfirmed: true, summary: '', errorMessage: 'Paperclip cancelled the run' };
    };
    const res = await processDurableComments(h.args);
    assert.equal(res.exitCode, 1);
    assert.equal(res.summary, '');
    assert.equal(res.cancelled, true);
    assert.equal(res.cancelConfirmed, true);
    assert.match(res.errorMessage, /dispatched to A2A peer/);
    assert.ok(logs.some(l => l.includes('requires reconciliation')));
    assert.equal(sqliteQuery(path, "SELECT state FROM comments WHERE comment='first'")[0][0], 'claimed');
    assert.equal(sqliteQuery(path, 'SELECT COUNT(*) FROM issue_locks')[0][0], 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('lock-held exit returns empty summary and dispatched timeout preserves timedOut without duplicate suffix', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wake-hygiene-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.comments.push({ id: 'first', body: 'one', createdAt: cutover }, { id: 'second', body: 'two', createdAt: '2099-01-02T00:00:00.000Z' });
    h.args.ctx.context.commentId = 'first';
    h.args.executeOne = async (_id, _comment, _session, onDispatch) => {
      onDispatch();
      return {
        exitCode: 1,
        timedOut: true,
        summary: '',
        errorMessage: 'A2A deadline exceeded (1800s) (request was dispatched to A2A peer; cancel confirmed)',
      };
    };
    const timed = await processDurableComments(h.args);
    assert.equal(timed.exitCode, 1);
    assert.equal(timed.timedOut, true);
    assert.equal(timed.summary, '');
    assert.equal(timed.errorMessage.split('(request was dispatched to A2A peer').length - 1, 1, timed.errorMessage);

    h.args.ctx.context.commentId = 'second';
    const busy = await processDurableComments(h.args);
    assert.equal(busy.exitCode, 1);
    assert.equal(busy.summary, '');
    assert.match(busy.errorMessage, /Issue lock is held/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('CLI journal-status, journal-resolve, journal-unlock, and journal-clear-session operate end-to-end', async () => {
  const { cmdJournalStatus, cmdJournalResolve, cmdJournalUnlock, cmdJournalClearSession } = await import('./bin/install.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'wake-cli-'));
  try {
    const path = join(dir, 'journal.db');
    const h = harness(path);
    h.args.config.sessionStrategy = 'issue';
    h.comments.push(
      { id: 'done-1', body: 'first', createdAt: cutover },
      { id: 'stuck-2', body: 'second', createdAt: '2099-01-02T00:00:00.000Z' },
    );
    h.args.ctx.context.wakeCommentIds = ['done-1', 'stuck-2'];
    h.args.executeOne = async (id, _comment, _session, onDispatch) => {
      onDispatch();
      if (id === 'done-1') return { exitCode: 0, sessionParams: { contextId: 'ctx-saved', issueId: 'issue' } };
      return { exitCode: 1, summary: '', errorMessage: 'peer crashed mid-flight' };
    };
    const runRes = await processDurableComments(h.args);
    assert.equal(runRes.exitCode, 1);

    const status1 = await cmdJournalStatus({ path, cutover }, { silent: true });
    assert.equal(status1.openCount, 1);
    const entry1 = status1.entries[0];
    assert.ok(entry1.lock);
    assert.equal(entry1.comments.length, 1);
    assert.equal(entry1.comments[0].commentId, 'stuck-2');
    assert.equal(entry1.comments[0].state, 'claimed');

    const resolved = await cmdJournalResolve({
      path,
      cutover,
      'company-id': 'company',
      'agent-id': 'agent',
      'issue-id': 'issue',
      kind: 'comment',
      'event-id': 'stuck-2',
      from: 'claimed',
      to: 'pending',
    }, { silent: true });
    assert.equal(resolved.changed, true);

    const unlocked = await cmdJournalUnlock({
      path,
      cutover,
      'company-id': 'company',
      'agent-id': 'agent',
      'issue-id': 'issue',
      token: entry1.lock,
    }, { silent: true });
    assert.equal(unlocked.unlocked, true);

    const cleared = await cmdJournalClearSession({
      path,
      cutover,
      'company-id': 'company',
      'agent-id': 'agent',
      'issue-id': 'issue',
    }, { silent: true });
    assert.equal(cleared.cleared, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
