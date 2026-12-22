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
    config: { commentJournalPath: path, commentCutover: cutover, timeoutSec: 10, paperclipApiUrl: 'http://example.invalid' },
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
