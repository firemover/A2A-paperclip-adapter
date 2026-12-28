import test from 'node:test';
import assert from 'node:assert/strict';
import { queryJournal, scanOnce, validateConfig } from './recovery-worker.mjs';

const config = { apiUrl: 'http://127.0.0.1:3100/api', company: 'co', agent: 'ag', path: '/tmp/test.db', cutover: '2026-01-01T00:00:00Z', tokenFile: '/tmp/credential' };

test('scans on startup, schedules recovery-only wake and backs off even on 202 skipped', async () => {
  const backoff = new Map(), requests = [];
  let time = 0;
  const env = { backoff, now: () => time, journal: async input => { assert.equal(input.op, 'list_recovery_candidates'); return [['co','ag','issue']]; }, tokenReader: async () => 'secret', fetcher: async (...args) => { requests.push(args); return { ok:true, status:202 }; } };
  await scanOnce(config, env);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], 'http://127.0.0.1:3100/api/agents/ag/wakeup');
  assert.deepEqual(JSON.parse(requests[0][1].body), { source:'on_demand', reason:'a2a_journal_recovery', payload:{issueId:'issue'} });
  await scanOnce(config, env); assert.equal(requests.length, 1);
  time = 5000; await scanOnce(config, env); assert.equal(requests.length, 2);
});

test('failures are bounded and unrelated issues are still attempted', async () => {
  const seen = [];
  await scanOnce(config, { journal: async () => [['co','ag','one'],['co','ag','two']], tokenReader: async () => 'secret', log: () => {}, fetcher: async (_url, req) => { const issue = JSON.parse(req.body).payload.issueId; seen.push(issue); if (issue === 'one') throw Error('unavailable'); return {ok:true}; } });
  assert.deepEqual(seen, ['one','two']);
});

test('rejects unsafe cleartext and unexpected tenant prefixes', async () => {
  assert.throws(() => validateConfig({ ...config, apiUrl:'http://example.com/api' }), /loopback/);
  await assert.rejects(() => scanOnce(config, { journal: async () => [['other','ag','issue']] }), /Invalid recovery prefix/);
});

test('queryJournal honors PAPERCLIP_A2A_PYTHON and reports a clear error when missing', async () => {
  const prev = process.env.PAPERCLIP_A2A_PYTHON;
  process.env.PAPERCLIP_A2A_PYTHON = 'nonexistent-python-for-a2a-test-999';
  try {
    await assert.rejects(
      () => queryJournal({ op: 'list_open', path: '/tmp/x.db', cutover: '2026-01-01T00:00:00Z' }),
      /Python 3.*nonexistent-python-for-a2a-test-999/,
    );
  } finally {
    if (prev === undefined) delete process.env.PAPERCLIP_A2A_PYTHON;
    else process.env.PAPERCLIP_A2A_PYTHON = prev;
  }
});

test('validateConfig requires absolute journal and tokenFile paths', () => {
  assert.throws(() => validateConfig({ ...config, path: 'relative/test.db' }), /Missing recovery configuration/);
  assert.throws(() => validateConfig({ ...config, tokenFile: 'relative/token' }), /Missing recovery configuration/);
  assert.equal(validateConfig(config).apiUrl, 'http://127.0.0.1:3100/api');
});
