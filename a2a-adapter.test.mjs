import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createA2AAdapter, getConfigSchema, normalizeAdapterConfig, sessionCodec } from './a2a-adapter.mjs';
import { createServerAdapter, type as exportedType } from './index.mjs';
import { createMinimalA2AServer } from './examples/minimal-a2a-agent.mjs';

const execFileAsync = promisify(execFile);
const pythonAvailable = spawnSync('python3', ['--version']).status === 0;

const require = createRequire(import.meta.url);
const { parseStdoutLine } = require('./ui-parser.cjs');

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const AGENT_ID = '00000000-0000-4000-8000-000000000002';
const OTHER_AGENT_ID = '00000000-0000-4000-8000-000000000003';
const ISSUE_ID = '00000000-0000-4000-8000-000000000004';
const RUN_ID = '00000000-0000-4000-8000-000000000005';
const PAPERCLIP_JWT = 'paperclip-secret-jwt-never-forward';
const ENDPOINT = 'http://127.0.0.1:18800/';

function makeSseStream(events) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const ev of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      controller.close();
    },
  });
}

function makeFixture({
  config = {},
  context = { wakeReason: 'issue_assigned', issueId: ISSUE_ID },
  runtime = { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
  card = {
    name: 'Ouroboros',
    version: '2.0.0',
    protocolVersion: '0.3.0',
    preferredTransport: 'JSONRPC',
    url: ENDPOINT,
    capabilities: { streaming: false },
    skills: [{ id: 'code', name: 'Code' }],
  },
  cardOnLegacyPath = false,
  issue = {
    id: ISSUE_ID,
    companyId: COMPANY_ID,
    identifier: 'CON-42',
    title: 'Analyze architecture',
    description: 'Explain how A2A works in 2 sentences.',
    status: 'todo',
    assigneeAgentId: AGENT_ID,
  },
  comments = [],
  a2aHandler = null,
  failStatusPatch = false,
  agentsHook = null,
  cardHook = null,
} = {}) {
  const calls = [];
  const logs = [];
  const controller = new AbortController();

  const fetcher = async (url, opts = {}) => {
    const urlStr = String(url);
    calls.push({ url: urlStr, method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body });

    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}`) {
      if (opts.method === 'PATCH') { if (failStatusPatch) return Response.json({ error: 'patch denied' }, { status: 500 }); Object.assign(issue, JSON.parse(opts.body)); return Response.json(issue); }
      return Response.json(issue);
    }
    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}/checkout`) {
      return Response.json({ ...issue, status: 'in_progress' });
    }
    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}/comments` && opts.method !== 'POST') {
      return Response.json(comments);
    }
    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}/comments` && opts.method === 'POST') {
      const parsed = JSON.parse(opts.body);
      return Response.json({ id: 'comment-1', body: parsed.body });
    }
    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}/documents`) {
      return Response.json([]);
    }
    if (urlStr.startsWith(`http://127.0.0.1:3100/api/issues/${ISSUE_ID}/documents/`)) {
      return Response.json({ key: urlStr.split('/').at(-1), latestRevisionNumber: 1 });
    }
    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}/work-products`) {
      return opts.method === 'POST' ? Response.json({ id: 'wp-1', ...JSON.parse(opts.body) }) : Response.json([]);
    }
    if (urlStr === `http://127.0.0.1:3100/api/companies/${COMPANY_ID}/user-directory`) {
      return Response.json({
        users: [
          { principalId: 'user-alex', status: 'active', membershipRole: 'owner', user: { id: 'user-alex', name: 'Alex Operator', email: 'alex@example.com' } },
          { principalId: 'user-rev', status: 'active', membershipRole: 'member', user: { id: 'user-rev', name: 'Reviewer', email: 'rev@example.com' } },
        ],
      });
    }
    if (urlStr === `http://127.0.0.1:3100/api/companies/${COMPANY_ID}/agents`) {
      if (agentsHook) { const hooked = await agentsHook(); if (hooked) return hooked; }
      return Response.json([
        { id: AGENT_ID, name: 'TestA2A', role: 'engineer', status: 'idle' },
        { id: OTHER_AGENT_ID, name: 'ReviewerBot', role: 'qa', status: 'idle' },
      ]);
    }
    if (urlStr === `http://127.0.0.1:3100/api/companies/${COMPANY_ID}/projects`) {
      return Response.json([{ id: 'proj-1', name: 'Core Platform', status: 'active' }]);
    }
    if (urlStr === `http://127.0.0.1:3100/api/companies/${COMPANY_ID}/goals`) {
      return Response.json([{ id: 'goal-1', title: 'Ship A2A', status: 'active' }]);
    }
    if (urlStr === `http://127.0.0.1:3100/api/companies/${COMPANY_ID}/issues` && opts.method === 'POST') {
      return Response.json({ id: 'sub-1', identifier: 'CON-99', ...JSON.parse(opts.body) });
    }
    if (urlStr === `http://127.0.0.1:3100/api/companies/${COMPANY_ID}/approvals` && opts.method === 'POST') {
      return Response.json({ id: 'appr-1', ...JSON.parse(opts.body) });
    }
    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}/approvals` && opts.method === 'POST') {
      return Response.json({ ok: true });
    }
    if (urlStr.endsWith('/.well-known/agent-card.json')) {
      if (cardHook) { const hooked = await cardHook(urlStr); if (hooked) return hooked; }
      if (cardOnLegacyPath) return new Response('Not Found', { status: 404 });
      return Response.json(card);
    }
    if (urlStr.endsWith('/.well-known/agent.json')) {
      if (cardHook) { const hooked = await cardHook(urlStr); if (hooked) return hooked; }
      return Response.json(card);
    }

    // A2A JSON-RPC endpoint — assert Paperclip JWT is NEVER leaked unless full_api is explicitly enabled
    if (config.paperclipAccessMode !== 'full_api') {
      const headerValues = Object.values(opts.headers || {}).join(' ');
      assert.doesNotMatch(headerValues, new RegExp(PAPERCLIP_JWT));
      assert.doesNotMatch(String(opts.body || ''), new RegExp(PAPERCLIP_JWT));
    }

    const rpc = JSON.parse(opts.body);
    if (a2aHandler) return a2aHandler(rpc, opts);

    if (rpc.method === 'message/send') {
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { id: 'task-1', contextId: 'ctx-1', status: { state: 'working' } },
      });
    }
    if (rpc.method === 'tasks/get') {
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          id: 'task-1',
          contextId: 'ctx-1',
          status: { state: 'completed' },
          artifacts: [{ parts: [{ kind: 'text', text: 'A2A connects agents over JSON-RPC. Ping @admin for review.' }] }],
        },
      });
    }
    throw new Error(`Unexpected RPC method: ${rpc.method}`);
  };

  const adapter = createA2AAdapter({ fetcher, delay: async () => {}, clock: config.commentJournalPath ? () => Date.parse('2100-01-01T00:00:00Z') : Date.now });
  const ctx = {
    runId: RUN_ID,
    agent: { id: AGENT_ID, companyId: COMPANY_ID, name: 'TestA2A' },
    config: { endpoint: ENDPOINT, ...config },
    context,
    runtime,
    authToken: PAPERCLIP_JWT,
    signal: controller.signal,
    async onCancellationReady() {},
    onDispatch() { calls.push({ event: 'dispatch' }); },
    async onLog(stream, chunk) { logs.push({ stream, chunk }); },
    async onMeta() {},
  };

  return { adapter, ctx, calls, logs, controller, issue };
}

test('root entrypoint exports valid Paperclip external adapter module', () => {
  assert.equal(exportedType, 'a2a_agent');
  const mod = createServerAdapter();
  assert.equal(mod.type, 'a2a_agent');
  assert.equal(typeof mod.execute, 'function');
  assert.equal(typeof mod.testEnvironment, 'function');
  assert.equal(typeof mod.getConfigSchema, 'function');
  assert.equal(typeof mod.sessionCodec?.serialize, 'function');
  const schema = getConfigSchema();
  assert.ok(schema.fields.some(f => f.key === 'endpoint' && f.required === true));
  assert.ok(schema.fields.some(f => f.key === 'authType'));
  assert.ok(schema.fields.some(f => f.key === 'transportMode'));
});

test('config normalization enforces HTTPS remotely and allows loopback or dev override', () => {
  assert.throws(() => normalizeAdapterConfig({ endpoint: 'http://remote.example.com/a2a' }), /HTTPS/);
  assert.throws(() => normalizeAdapterConfig({ endpoint: 'https://user:pass@remote.example.com/' }), /credentials/);
  assert.throws(() => normalizeAdapterConfig({ endpoint: ENDPOINT, authType: 'bearer' }), /authToken/);

  const loopback = normalizeAdapterConfig({ endpoint: 'http://127.0.0.1:18800' });
  assert.equal(loopback.endpoint, 'http://127.0.0.1:18800/');

  const devHttp = normalizeAdapterConfig({ endpoint: 'http://198.51.100.10:18800', allowInsecureRemoteHttp: true });
  assert.equal(devHttp.endpoint, 'http://198.51.100.10:18800/');

  const basic = normalizeAdapterConfig({ endpoint: ENDPOINT, authType: 'basic', authUsername: 'bot', authToken: 'secret' });
  assert.equal(basic.authHeaders.Authorization, `Basic ${Buffer.from('bot:secret').toString('base64')}`);

  const apiKey = normalizeAdapterConfig({ endpoint: ENDPOINT, authType: 'api_key', authHeaderName: 'X-Custom-Key', authToken: 'k123' });
  assert.equal(apiKey.authHeaders['X-Custom-Key'], 'k123');

  const pcNoApi = normalizeAdapterConfig({ endpoint: ENDPOINT, paperclipApiUrl: 'http://127.0.0.1:3100' });
  assert.equal(pcNoApi.paperclipApiUrl, 'http://127.0.0.1:3100/api');
  const pcWithApi = normalizeAdapterConfig({ endpoint: ENDPOINT, paperclipApiUrl: 'http://127.0.0.1:3100/api/' });
  assert.equal(pcWithApi.paperclipApiUrl, 'http://127.0.0.1:3100/api');
});

test('testEnvironment discovers Agent Card and reports pass/warn/fail cleanly', async () => {
  const f1 = makeFixture();
  const r1 = await f1.adapter.testEnvironment({ config: { endpoint: ENDPOINT } });
  assert.equal(r1.status, 'pass');
  assert.ok(r1.checks.some(c => c.code === 'a2a-agent-card' && c.message.includes('Ouroboros')));

  const f2 = makeFixture({ cardOnLegacyPath: true });
  const r2 = await f2.adapter.testEnvironment({ config: { endpoint: ENDPOINT } });
  assert.equal(r2.status, 'pass');

  const f3 = makeFixture({ card: { name: 'WrongName', protocolVersion: '0.3.0', preferredTransport: 'JSONRPC', url: ENDPOINT } });
  const r3 = await f3.adapter.testEnvironment({ config: { endpoint: ENDPOINT, expectedCardName: 'ExpectedName' } });
  assert.equal(r3.status, 'fail');
});

test('issue_assigned polls A2A v0.3 task, neutralizes @mentions, persists contextId, and posts comment', async () => {
  const f = makeFixture();
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.resultJson.commentId, 'comment-1');
  assert.equal(r.resultJson.contextId, 'ctx-1');
  assert.equal(r.sessionParams.contextId, 'ctx-1');
  assert.equal(r.sessionDisplayId, 'ctx-1');

  const commentPost = f.calls.find(c => c.url?.endsWith('/comments') && c.method === 'POST');
  assert.ok(commentPost);
  const postedBody = JSON.parse(commentPost.body).body;
  assert.match(postedBody, /＠admin/);
  assert.doesNotMatch(postedBody, /@admin/);
  assert.match(postedBody, new RegExp(`<!-- a2a-run:${RUN_ID} -->`));
});

test('supports direct synchronous A2A Message reply', async () => {
  const f = makeFixture({
    a2aHandler: (rpc) => Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      result: { kind: 'message', role: 'agent', contextId: 'ctx-direct', parts: [{ kind: 'text', text: 'Direct message answer!' }] },
    }),
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.resultJson.contextId, 'ctx-direct');
  const commentPost = f.calls.find(c => c.url?.endsWith('/comments') && c.method === 'POST');
  assert.match(JSON.parse(commentPost.body).body, /Direct message answer!/);
});

test('supports SSE streaming (message/stream) when Agent Card advertises streaming', async () => {
  const f = makeFixture({
    card: {
      name: 'StreamBot',
      version: '1.0.0',
      protocolVersion: '0.3.0',
      preferredTransport: 'JSONRPC',
      url: ENDPOINT,
      capabilities: { streaming: true },
    },
    a2aHandler: (rpc) => {
      assert.equal(rpc.method, 'message/stream');
      const stream = makeSseStream([
        { jsonrpc: '2.0', id: rpc.id, result: { kind: 'status-update', taskId: 't-sse', contextId: 'ctx-sse', status: { state: 'working' }, final: false } },
        { jsonrpc: '2.0', id: rpc.id, result: { kind: 'artifact-update', taskId: 't-sse', contextId: 'ctx-sse', artifact: { artifactId: 'a1', parts: [{ kind: 'text', text: 'Hello ' }] }, append: false } },
        { jsonrpc: '2.0', id: rpc.id, result: { kind: 'artifact-update', taskId: 't-sse', contextId: 'ctx-sse', artifact: { artifactId: 'a1', parts: [{ kind: 'text', text: 'from SSE!' }] }, append: true } },
        { jsonrpc: '2.0', id: rpc.id, result: { kind: 'status-update', taskId: 't-sse', contextId: 'ctx-sse', status: { state: 'completed' }, final: true } },
      ]);
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.resultJson.taskId, 't-sse');
  assert.equal(r.resultJson.contextId, 'ctx-sse');
  const commentPost = f.calls.find(c => c.url?.endsWith('/comments') && c.method === 'POST');
  assert.match(JSON.parse(commentPost.body).body, /Hello from SSE!/);
});

test('falls back to message/send polling when message/stream returns -32601', async () => {
  const methods = [];
  const f = makeFixture({
    card: { name: 'FallbackBot', protocolVersion: '0.3.0', preferredTransport: 'JSONRPC', url: ENDPOINT, capabilities: { streaming: true } },
    a2aHandler: (rpc) => {
      methods.push(rpc.method);
      if (rpc.method === 'message/stream') {
        return Response.json({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } });
      }
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { id: 't-fb', contextId: 'ctx-fb', status: { state: 'completed' }, artifacts: [{ parts: [{ kind: 'text', text: 'Fallback worked!' }] }] },
      });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.deepEqual(methods, ['message/stream', 'message/send']);
});

test('A2A v1.0 SendMessage fails closed on -32601 without silent cross-version resend to v0.3', async () => {
  const methods = [];
  const f = makeFixture({
    card: {
      name: 'V1Bot',
      version: '1.0.1',
      supportedInterfaces: [{ url: ENDPOINT, protocolBinding: 'JSONRPC', protocolVersion: '1.0.1' }],
      capabilities: { streaming: false },
    },
    a2aHandler: (rpc) => {
      methods.push(rpc.method);
      return Response.json({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.deepEqual(methods, ['SendMessage']);
});

test('issue_commented resumes existing contextId and ignores self-authored comments', async () => {
  let receivedContextId = null;
  const f = makeFixture({
    context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'c-user' },
    runtime: {
      sessionId: 'ctx-1',
      sessionParams: { contextId: 'ctx-1', issueId: ISSUE_ID, endpoint: ENDPOINT, strategy: 'issue' },
      sessionDisplayId: 'ctx-1',
      taskKey: null,
    },
    comments: [
      { id: 'c-user', authorAgentId: OTHER_AGENT_ID, body: 'Can you add a diagram?' },
    ],
    a2aHandler: (rpc) => {
      if (rpc.method === 'message/send') {
        receivedContextId = rpc.params.message.contextId;
        assert.match(rpc.params.message.parts[0].text, /Can you add a diagram\?/);
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { id: 't-2', contextId: 'ctx-1', status: { state: 'completed' }, artifacts: [{ parts: [{ kind: 'text', text: 'Here is the diagram.' }] }] },
        });
      }
      throw new Error('unexpected');
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(receivedContextId, 'ctx-1');

  // Self-authored comment must be skipped without calling A2A
  const fSelf = makeFixture({
    context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'c-self' },
    comments: [{ id: 'c-self', authorAgentId: AGENT_ID, body: 'My own reply' }],
  });
  const rSelf = await fSelf.adapter.execute(fSelf.ctx);
  assert.equal(rSelf.exitCode, 0);
  assert.equal(rSelf.summary.trim(), '');
  assert.match(fSelf.logs.map(l => l.chunk).join(''), /self-authored/);
  assert.equal(fSelf.calls.filter(c => c.url === ENDPOINT).length, 0);
});

test('input-required posts clarifying question and preserves sessionParams', async () => {
  const f = makeFixture({
    a2aHandler: (rpc) => Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      result: {
        id: 't-ask',
        contextId: 'ctx-ask',
        status: {
          state: 'input-required',
          message: { role: 'agent', parts: [{ kind: 'text', text: 'Which environment should I target?' }] },
        },
      },
    }),
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.resultJson.state, 'input-required');
  assert.equal(r.sessionParams.contextId, 'ctx-ask');
  const commentPost = f.calls.find(c => c.url?.endsWith('/comments') && c.method === 'POST');
  assert.match(JSON.parse(commentPost.body).body, /Which environment should I target\?/);
});

test('cancellation sends best-effort tasks/cancel when Paperclip aborts run', async () => {
  let cancelCalled = false;
  const f = makeFixture({
    a2aHandler: (rpc, opts) => {
      if (rpc.method === 'message/send') {
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { id: 't-cancel', status: { state: 'working' } } });
      }
      if (rpc.method === 'tasks/get') {
        const p = new Promise((_res, rej) => opts.signal.addEventListener('abort', () => rej(opts.signal.reason), { once: true }));
        f.controller.abort();
        return p;
      }
      if (rpc.method === 'tasks/cancel') {
        cancelCalled = true;
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { id: 't-cancel', status: { state: 'canceled' } } });
      }
      throw new Error(`Unexpected ${rpc.method}`);
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.match(r.errorMessage, /cancelled/);
  await new Promise(res => setTimeout(res, 10));
  assert.equal(cancelCalled, true);
});

test('rejects pong and configured receipt texts/prefixes', async () => {
  for (const text of ['pong', 'Task accepted.', 'Task accepted: queued']) {
    const f = makeFixture({
      config: { receiptTexts: 'Task accepted.', receiptPrefixes: 'Task accepted:' },
      a2aHandler: (rpc) => Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { id: 't-r', status: { state: 'completed' }, artifacts: [{ parts: [{ kind: 'text', text }] }] },
      }),
    });
    const r = await f.adapter.execute(f.ctx);
    assert.equal(r.exitCode, 1);
    assert.equal(f.calls.filter(c => c.url?.endsWith('/comments') && c.method === 'POST').length, 0);
  }
});

test('ignores internal watchdog wakeReason like issue_disposition_repair without calling A2A or publishing a comment', async () => {
  const f = makeFixture({
    context: { wakeReason: 'issue_disposition_repair', issueId: ISSUE_ID },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0);
  // Empty summary: Paperclip posts any non-empty summary as an issue comment.
  assert.equal(r.summary.trim(), '');
  assert.equal(f.calls.length, 0);
  assert.match(f.logs.map(l => l.chunk).join(''), /issue_disposition_repair/);
});

test('assigned_only mode ignores a comment wake without a publishable summary', async () => {
  const f = makeFixture({
    config: { wakeMode: 'assigned_only' },
    context: { wakeReason: 'issue_commented', issueId: ISSUE_ID },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0);
  assert.equal(r.summary.trim(), '');
  assert.equal(f.calls.length, 0);
});

test('transitions issue status to in_review on completion by default', async () => {
  const f = makeFixture();
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  const patchCall = f.calls.find(c => c.url === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}` && c.method === 'PATCH');
  assert.ok(patchCall);
  assert.deepEqual(JSON.parse(patchCall.body), { status: 'in_review' });
});

test('ui-parser parses [a2a] and [a2a:event] lines into Paperclip transcript entries', () => {
  const ts = '2026-12-18T14:00:00Z';
  assert.deepEqual(parseStdoutLine('[a2a] Discovering Agent Card', ts), [
    { kind: 'system', ts, text: 'Discovering Agent Card' },
  ]);
  assert.deepEqual(parseStdoutLine('[a2a:event] type=artifact data={"delta":"Hi ","append":true}', ts), [
    { kind: 'assistant', ts, text: 'Hi ', delta: true },
  ]);
  assert.deepEqual(parseStdoutLine('[a2a:event] type=status data={"state":"failed","text":"boom"}', ts), [
    { kind: 'stderr', ts, text: 'A2A task failed: boom' },
  ]);
  assert.deepEqual(sessionCodec.deserialize({ contextId: 'c1', taskId: 't1' }), { contextId: 'c1', taskId: 't1' });
});

test('minimal A2A reference server works end-to-end with CLI probe and SSE streaming', async (t) => {
  const server = createMinimalA2AServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/`;

  // 1. CLI probe --json
  const { stdout } = await execFileAsync(process.execPath, ['bin/install.mjs', 'probe', endpoint, '--json'], {
    cwd: process.cwd(),
  });
  const probed = JSON.parse(stdout);
  assert.equal(probed.ok, true);
  assert.equal(probed.name, 'MinimalA2AAgent');
  assert.equal(probed.capabilities.streaming, true);

  // 2. Live HTTP + SSE call via adapter (mocking only Paperclip API)
  const comments = [];
  const adapter = createA2AAdapter({
    fetcher: async (url, opts = {}) => {
      const u = String(url);
      if (u.startsWith('http://127.0.0.1:3100/api/')) {
        if (u.endsWith('/comments') && opts.method === 'POST') {
          const body = JSON.parse(opts.body).body;
          comments.push({ id: `c-${comments.length + 1}`, authorAgentId: AGENT_ID, body });
          return Response.json(comments.at(-1));
        }
        if (u.endsWith('/comments')) return Response.json(comments);
        if (u.endsWith('/checkout')) return Response.json({ id: ISSUE_ID, companyId: COMPANY_ID, status: 'in_progress', assigneeAgentId: AGENT_ID });
        return Response.json({ id: ISSUE_ID, companyId: COMPANY_ID, title: 'Demo', description: 'Hello minimal server', status: 'todo', assigneeAgentId: AGENT_ID });
      }
      return globalThis.fetch(url, opts);
    },
  });

  const r1 = await adapter.execute({
    runId: RUN_ID,
    agent: { id: AGENT_ID, companyId: COMPANY_ID, name: 'Demo' },
    config: { endpoint, transportMode: 'streaming' },
    context: { wakeReason: 'issue_assigned', issueId: ISSUE_ID },
    runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
    authToken: PAPERCLIP_JWT,
    async onCancellationReady() {},
    async onLog() {},
  });
  assert.equal(r1.exitCode, 0, r1.errorMessage);
  assert.ok(r1.sessionParams?.contextId);
  assert.match(comments[0].body, /turn 1.*Hello minimal server/s);
});

test('executes paperclip-actions (subtask, document, work product, status, approval) and reports usage/cost', async () => {
  const usageReceipts = [];
  const f = makeFixture({
    a2aHandler: (rpc) => Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      result: {
        id: 't-act',
        contextId: 'ctx-act',
        status: { state: 'completed' },
        metadata: { usage: { inputTokens: 1200, outputTokens: 350 }, costUsd: 0.0042, model: 'test-model', provider: 'test-provider' },
        artifacts: [{
          parts: [{
            kind: 'text',
            text: [
              'Architecture analysis complete. Created subtask and spec document.',
              '```paperclip-actions',
              JSON.stringify([
                { action: 'create_subtask', title: 'Review spec', description: 'Check edge cases', assignee: 'ReviewerBot' },
                { action: 'upsert_document', key: 'spec', title: 'A2A Spec', body: '# Spec\nAll good.' },
                { action: 'create_work_product', title: 'Architecture Doc', type: 'document', url: 'https://example.com/spec' },
                { action: 'request_approval', title: 'Approve rollout', payload: { env: 'prod' } },
                { action: 'update_issue', status: 'done', priority: 'high' },
              ]),
              '```',
            ].join('\n'),
          }],
        }],
      },
    }),
  });
  f.ctx.onUsage = async (r) => usageReceipts.push(r);

  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.usage.inputTokens, 1200);
  assert.equal(r.usage.outputTokens, 350);
  assert.equal(r.costUsd, 0.0042);
  assert.equal(usageReceipts.length, 1);
  assert.equal(r.resultJson.actions.length, 5);
  assert.ok(r.resultJson.actions.every(a => a.ok));

  // Verify ReviewerBot name was resolved to OTHER_AGENT_ID
  const subtaskCall = f.calls.find(c => c.url === `http://127.0.0.1:3100/api/companies/${COMPANY_ID}/issues` && c.method === 'POST');
  assert.equal(JSON.parse(subtaskCall.body).assigneeAgentId, OTHER_AGENT_ID);
  assert.equal(JSON.parse(subtaskCall.body).parentId, ISSUE_ID);

  // Verify document upsert
  const docCall = f.calls.find(c => c.url?.endsWith('/documents/spec') && c.method === 'PUT');
  assert.ok(docCall);

  // Verify explicit status 'done' was not overwritten by default 'in_review'
  const patches = f.calls.filter(c => c.url === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}` && c.method === 'PATCH');
  assert.equal(patches.length, 1);
  assert.equal(JSON.parse(patches[0].body).status, 'done');

  // Verify fenced block was stripped from posted comment
  const commentPost = f.calls.find(c => c.url?.endsWith('/comments') && c.method === 'POST');
  const postedBody = JSON.parse(commentPost.body).body;
  assert.doesNotMatch(postedBody, /paperclip-actions/);
  assert.match(postedBody, /✓ create_subtask \(CON-99\)/);
  assert.match(postedBody, /✓ upsert_document/);

  // Verify ui-parser renders tool_call and tool_result entries
  const ts = '2026-12-18T14:00:00Z';
  assert.equal(parseStdoutLine('[a2a:event] type=tool_call data={"toolUseId":"pc-1","name":"paperclip.create_subtask","input":{}}', ts)[0].kind, 'tool_call');
  assert.equal(parseStdoutLine('[a2a:event] type=tool_result data={"toolUseId":"pc-1","toolName":"paperclip.create_subtask","content":"{}","isError":false}', ts)[0].kind, 'tool_result');
});

test('full_api mode exposes run-scoped Paperclip API credentials and runtimeMcp to trusted A2A peer', async () => {
  let receivedMeta = null;
  const f = makeFixture({
    config: { paperclipAccessMode: 'full_api' },
    a2aHandler: (rpc) => {
      receivedMeta = rpc.params.message.metadata?.paperclip;
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Used live Paperclip API directly.' }] },
      });
    },
  });
  f.ctx.runtimeMcp = { getServers: () => [{ name: 'paperclip-mcp', url: 'http://127.0.0.1:3100/mcp', token: 'mcp-tok', connectionId: 'c1' }] };

  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(receivedMeta.accessMode, 'full_api');
  assert.equal(receivedMeta.api.authToken, PAPERCLIP_JWT);
  assert.equal(receivedMeta.runtimeMcp[0].name, 'paperclip-mcp');
});

test('supports Paperclip skills catalog, instructions bundle, and onHireApproved hook', async () => {
  const f = makeFixture({
    a2aHandler: (rpc) => Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Welcome acknowledged!' }] },
    }),
  });
  assert.equal(f.adapter.supportsInstructionsBundle, true);
  const listed = await f.adapter.listSkills({ adapterType: 'a2a_agent', config: { paperclipRuntimeSkills: [{ key: 'research' }] } });
  assert.equal(listed.supported, true);
  assert.deepEqual(listed.desiredSkills, ['research']);

  const synced = await f.adapter.syncSkills({ adapterType: 'a2a_agent' }, ['research', 'code-review']);
  assert.equal(synced.entries.length, 2);

  const hired = await f.adapter.onHireApproved(
    { companyId: COMPANY_ID, agentId: AGENT_ID, agentName: 'TestA2A', adapterType: 'a2a_agent', source: 'approval', sourceId: 's1', approvedAt: '2026-12-18T00:00:00Z', message: 'Welcome aboard!' },
    { endpoint: ENDPOINT },
  );
  assert.equal(hired.ok, true);
});

test('silent no-op awaits async onLog and stays silent for duplicate run and terminal issue', async () => {
  // Async onLog must finish before execute() resolves
  let logSettled = false;
  const fAsync = makeFixture({ context: { wakeReason: 'issue_disposition_repair', issueId: ISSUE_ID } });
  fAsync.ctx.onLog = async (stream, chunk) => {
    await new Promise(r => setTimeout(r, 15));
    logSettled = true;
    fAsync.logs.push({ stream, chunk });
  };
  const rAsync = await fAsync.adapter.execute(fAsync.ctx);
  assert.equal(rAsync.exitCode, 0);
  assert.equal(rAsync.summary.trim(), '');
  assert.equal(logSettled, true);

  // Already-posted run stays silent
  const fDup = makeFixture({
    comments: [{ id: 'c-prev', authorAgentId: AGENT_ID, body: `Done\n\n<!-- a2a-run:${RUN_ID} -->` }],
  });
  const rDup = await fDup.adapter.execute(fDup.ctx);
  assert.equal(rDup.exitCode, 0);
  assert.equal(rDup.summary.trim(), '');
  assert.match(fDup.logs.map(l => l.chunk).join(''), /already posted/);
  assert.equal(fDup.calls.filter(c => c.url === ENDPOINT).length, 0);

  // Terminal issue stays silent
  const fDone = makeFixture({
    issue: { id: ISSUE_ID, companyId: COMPANY_ID, title: 'Closed', description: 'Done', status: 'done', assigneeAgentId: AGENT_ID },
  });
  const rDone = await fDone.adapter.execute(fDone.ctx);
  assert.equal(rDone.exitCode, 0);
  assert.equal(rDone.summary.trim(), '');
  assert.match(fDone.logs.map(l => l.chunk).join(''), /terminal status/);
  assert.equal(fDone.calls.filter(c => c.url === ENDPOINT).length, 0);
});


test('ambiguous recovery IDs are logged without dispatch or issue comment', async () => {
  for (const context of [
    { wakeReason: 'issue_disposition_repair', issueId: ISSUE_ID, commentId: 'old-id' },
    { wakeReason: 'issue_continuation_needed', issueId: ISSUE_ID, wakeCommentIds: ['old-id'] },
  ]) {
    const f = makeFixture({ context });
    const r = await f.adapter.execute(f.ctx);
    assert.equal(r.exitCode, 0);
    assert.equal(r.summary.trim(), '');
    assert.equal(f.calls.length, 0);
    assert.match(f.logs.map(l => l.chunk).join(''), /possible coalesced comment requires investigation/);
  }
});

test('missing explicit comment never falls back to unrelated last comment', async () => {
  const f = makeFixture({
    context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'missing' },
    comments: [{ id: 'other', body: 'Unrelated request', authorAgentId: OTHER_AGENT_ID }],
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.summary.trim(), '');
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 0);
  assert.match(f.logs.map(l => l.chunk).join(''), /No actionable comment body/);
});


test('durable wake handles assignment and all explicit coalesced comments in order once', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const comments = [
    { id: 'later', issueId: ISSUE_ID, body: 'second message', createdAt: '2099-02-02T00:00:00Z', authorAgentId: OTHER_AGENT_ID },
    { id: 'early', issueId: ISSUE_ID, body: 'first message', createdAt: '2099-02-01T00:00:00Z', authorAgentId: OTHER_AGENT_ID },
    { id: 'mine', issueId: ISSUE_ID, body: 'my comment', createdAt: '2099-02-03T00:00:00Z', authorAgentId: AGENT_ID },
  ];
  const fixture = makeFixture({ config, comments, context: { wakeReason: 'issue_assigned', issueId: ISSUE_ID, commentId: 'later', wakeCommentIds: ['later', 'mine', 'early'] } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 0, result.errorMessage);
  let requests = fixture.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send').map(c => JSON.parse(c.body));
  assert.equal(requests.length, 3);
  assert.match(JSON.stringify(requests[1]), /first message/);
  assert.match(JSON.stringify(requests[2]), /second message/);
  assert.notEqual(requests[1].params.message.messageId, requests[2].params.message.messageId);
  // A repeated assignment wake after the reply is stale (issue now in_review):
  // it neither dispatches again nor blocks.
  fixture.ctx.runId = 'different-run';
  const second = await fixture.adapter.execute(fixture.ctx);
  assert.equal(second.exitCode, 0, second.errorMessage);
  requests = fixture.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send');
  assert.equal(requests.length, 3);
  assert.match(fixture.logs.map(l => l.chunk).join(''), /Assignment wake is stale/);
});

test('durable assignment stale no-op is cleared and does not block its comment', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const fixture = makeFixture({ config, issue: { id: ISSUE_ID, companyId: COMPANY_ID, title: 'Closed', status: 'done', assigneeAgentId: AGENT_ID }, comments: [{ id: 'c', body: 'hello', createdAt: '2099-02-01T00:00:00Z' }], context: { wakeReason: 'issue_assigned', issueId: ISSUE_ID, commentId: 'c' } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 0, result.errorMessage);
  const sent = fixture.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send');
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /hello/);
  fixture.ctx.runId = 'retry';
  assert.equal((await fixture.adapter.execute(fixture.ctx)).exitCode, 0);
  assert.equal(fixture.calls.filter(c => c.event === 'dispatch').length, 1);
});

test('durable wake quarantines old, missing and unverified IDs without peer dispatch', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const comments = [
    { id: 'old', body: 'old', createdAt: '2098-01-01T00:00:00Z' },
    { id: 'undated', body: 'undated' },
    { id: 'wrong', issueId: 'other', body: 'wrong', createdAt: '2099-02-01T00:00:00Z' },
  ];
  const fixture = makeFixture({ config, comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, wakeCommentIds: ['old', 'undated', 'wrong', 'absent'] } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 0, result.errorMessage);
  assert.equal(fixture.calls.filter(c => c.event === 'dispatch').length, 0);
  assert.equal(fixture.logs.filter(c => c.chunk.includes('requires reconciliation')).length, 4);
});

test('durable ambiguous dispatch is never retried under another run', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const fixture = makeFixture({ config, comments: [{ id: 'c', body: 'hello', createdAt: '2099-02-01T00:00:00Z' }], context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'c' }, a2aHandler() { throw new Error('lost peer response'); } });
  assert.equal((await fixture.adapter.execute(fixture.ctx)).exitCode, 1);
  assert.equal(fixture.calls.filter(c => c.event === 'dispatch').length, 1);
  fixture.ctx.runId = 'retry';
  // A duplicate is visibly unsuccessful while the ambiguous claim retains the lock.
  assert.equal((await fixture.adapter.execute(fixture.ctx)).exitCode, 1);
  assert.equal(fixture.calls.filter(c => c.event === 'dispatch').length, 1);
});


test('durable assignment proceeds while a quarantined comment is skipped', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const fixture = makeFixture({ config, comments: [{ id: 'old', body: 'old', createdAt: '2098-01-01T00:00:00Z' }], context: { wakeReason: 'issue_assigned', issueId: ISSUE_ID, wakeCommentIds: ['old'] } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 0, result.errorMessage);
  const sent = fixture.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send');
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /Analyze architecture/);
  assert.equal(fixture.logs.filter(c => c.chunk.includes('requires reconciliation')).length, 1);
});

test('missing durable journal fails closed without peer dispatch or recreating it', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'missing.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const fixture = makeFixture({ config, comments: [{ id: 'c', body: 'hello', createdAt: '2099-02-01T00:00:00Z' }], context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'c' } });
  assert.equal((await fixture.adapter.execute(fixture.ctx)).exitCode, 1);
  assert.equal(fixture.calls.filter(c => c.event === 'dispatch').length, 0);
  const { access } = await import('node:fs/promises');
  await assert.rejects(access(config.commentJournalPath));
});


test('overlapping comment wakes drain under one issue lock in order', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const comments = [{ id: 'a', body: 'first', createdAt: '2099-02-01T00:00:00Z' }, { id: 'b', body: 'second', createdAt: '2099-02-02T00:00:00Z' }];
  const one = makeFixture({ config, comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'a' }, a2aHandler: async rpc => { started(); await gate; return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'first done' }] } }); } });
  const two = makeFixture({ config, comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'b' } });
  const pending = one.adapter.execute(one.ctx);
  await entered;
  const second = await two.adapter.execute(two.ctx);
  assert.equal(second.exitCode, 1);
  assert.match(second.errorMessage, /delivery is not assured/);
  assert.equal(two.calls.filter(c => c.event === 'dispatch').length, 0);
  release();
  const first = await pending;
  assert.equal(first.exitCode, 0, first.errorMessage);
  const sent = one.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send').map(c => JSON.parse(c.body).params.message.parts[0].text);
  assert.equal(sent.length, 2);
  assert.match(sent[0], /first/);
  assert.match(sent[1], /second/);
  const args = { path: config.commentJournalPath, cutover: config.commentCutover, prefix: [COMPANY_ID, AGENT_ID, ISSUE_ID] };
  const call = (op, extra = {}) => {
    const r = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op, ...args, ...extra }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const status = call('status');
  assert.equal(status.lock, null);
  assert.deepEqual(status.comments, []);
});

test('durable wake handles a filtered recovery wake carrying coalesced comment IDs', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const comments = [{ id: 'answer', issueId: ISSUE_ID, body: 'owner answer', createdAt: '2099-02-01T00:00:00Z', authorAgentId: OTHER_AGENT_ID }];
  const fixture = makeFixture({ config, comments, context: { wakeReason: 'issue_continuation_needed', issueId: ISSUE_ID, wakeCommentIds: ['answer'] } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 0, result.errorMessage);
  const requests = fixture.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send');
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests[0]), /owner answer/);
});

test('durable comment reports a failed status update without re-sending its posted reply', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const fixture = makeFixture({ config, failStatusPatch: true, comments: [{ id: 'c', body: 'hello', createdAt: '2099-02-01T00:00:00Z' }], context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'c' } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 1);
  assert.match(result.errorMessage, /Status update to in_review failed/);
  assert.ok(result.resultJson?.commentId);
  const posts = () => fixture.calls.filter(c => c.method === 'POST' && c.url.endsWith('/comments'));
  assert.equal(posts().length, 1);
  fixture.ctx.runId = 'retry';
  const retry = await fixture.adapter.execute(fixture.ctx);
  assert.equal(retry.exitCode, 0, retry.errorMessage);
  assert.equal(posts().length, 1);
  assert.equal(fixture.calls.filter(c => c.event === 'dispatch').length, 1);
});

test('durable holder drains an assignment queued by a concurrent wake', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const comments = [{ id: 'a', body: 'first', createdAt: '2099-02-01T00:00:00Z' }];
  const one = makeFixture({ config, comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'a' }, a2aHandler: async rpc => { started(); await gate; return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'first done' }] } }); } });
  const two = makeFixture({ config, comments, context: { wakeReason: 'issue_assigned', issueId: ISSUE_ID } });
  const first = one.adapter.execute(one.ctx);
  await entered;
  const queued = await two.adapter.execute(two.ctx);
  assert.equal(queued.exitCode, 1);
  assert.match(queued.errorMessage, /delivery is not assured/);
  release();
  const result = await first;
  assert.equal(result.exitCode, 0, result.errorMessage);
  const args = { path: config.commentJournalPath, cutover: config.commentCutover, prefix: [COMPANY_ID, AGENT_ID, ISSUE_ID] };
  const call = (op, extra = {}) => {
    const r = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op, ...args, ...extra }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const status = call('status');
  assert.equal(status.lock, null);
  assert.equal(status.assignment, null);
  assert.deepEqual(status.comments, []);
});

test('durable comment dispatches its verified snapshot when the comment was edited meanwhile', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const comments = [
    { id: 'a', body: 'first', createdAt: '2099-02-01T00:00:00Z' },
    { id: 'b', body: 'ORIGINAL_BODY', createdAt: '2099-02-02T00:00:00Z' },
  ];
  let sends = 0;
  const one = makeFixture({ config, comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'a' }, a2aHandler: async rpc => { sends += 1; if (sends === 1) { started(); await gate; } return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: `answer ${sends}` }] } }); } });
  const two = makeFixture({ config, comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'b' } });
  const first = one.adapter.execute(one.ctx);
  await entered;
  const queued = await two.adapter.execute(two.ctx);
  assert.equal(queued.exitCode, 1);
  assert.match(queued.errorMessage, /delivery is not assured/);
  comments[1].body = 'EDITED_BODY';
  release();
  const result = await first;
  assert.equal(result.exitCode, 0, result.errorMessage);
  const prompts = one.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send').map(c => JSON.parse(c.body).params.message.parts[0].text);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1].includes('New comment:\nORIGINAL_BODY'), prompts[1].slice(-400));
  assert.ok(!prompts[1].includes('New comment:\nEDITED_BODY'));
});

test('durable pre-dispatch failure still drains another wake\'s pending comment', { skip: !pythonAvailable }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { commentJournalPath: join(dir, 'journal.db'), commentCutover: '2099-01-01T00:00:00Z', paperclipAccessMode: 'text_only' };
  const init = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op: 'init', path: config.commentJournalPath, cutover: config.commentCutover }), encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  let release, started, fail = true;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  let hookedFirst = false;
  const cardHook = async () => {
    if (!fail) return null;
    if (!hookedFirst) { hookedFirst = true; started(); }
    await gate;
    return new Response('boom', { status: 500 });
  };
  const comments = [
    { id: 'a', body: 'first', createdAt: '2099-02-01T00:00:00Z' },
    { id: 'b', body: 'second', createdAt: '2099-02-02T00:00:00Z' },
  ];
  const one = makeFixture({ config, comments, cardHook, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'a' } });
  const two = makeFixture({ config, comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'b' } });
  const first = one.adapter.execute(one.ctx);
  await entered;
  const queued = await two.adapter.execute(two.ctx);
  assert.equal(queued.exitCode, 1);
  assert.match(queued.errorMessage, /delivery is not assured/);
  fail = false;
  release();
  const result = await first;
  assert.equal(result.exitCode, 1);
  const prompts = one.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send').map(c => JSON.parse(c.body).params.message.parts[0].text);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes('New comment:\nsecond'), prompts[0].slice(-300));
  const args = { path: config.commentJournalPath, cutover: config.commentCutover, prefix: [COMPANY_ID, AGENT_ID, ISSUE_ID] };
  const call = (op, extra = {}) => {
    const r = spawnSync('python3', ['-B', 'comment_journal.py'], { input: JSON.stringify({ op, ...args, ...extra }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const status = call('status');
  assert.equal(status.lock, null);
  assert.deepEqual(status.comments.map(row => [row[0], row[1]]), [['a', 'pending']]);
});

test('getConfigSchema exposes durable comment journal fields', () => {
  const schema = getConfigSchema();
  assert.ok(schema.fields.some(f => f.key === 'commentJournalPath'));
  assert.ok(schema.fields.some(f => f.key === 'commentCutover'));
});

test('default mode delivers all coalesced wakeCommentIds in order without dropping earlier comments', async () => {
  let sentPrompt = '';
  const f = makeFixture({
    context: {
      wakeReason: 'issue_commented',
      issueId: ISSUE_ID,
      commentId: 'c2',
      wakeCommentId: 'c2',
      wakeCommentIds: ['c1', 'c2'],
    },
    comments: [
      { id: 'c1', authorAgentId: OTHER_AGENT_ID, body: 'First coalesced note' },
      { id: 'c2', authorAgentId: OTHER_AGENT_ID, body: 'Second coalesced note' },
    ],
    a2aHandler: (rpc) => {
      if (rpc.method === 'message/send') {
        sentPrompt = rpc.params.message.parts[0].text;
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Addressed both notes.' }] },
        });
      }
      throw new Error(`Unexpected ${rpc.method}`);
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.match(sentPrompt, /First coalesced note/);
  assert.match(sentPrompt, /Second coalesced note/);
  assert.ok(sentPrompt.indexOf('First coalesced note') < sentPrompt.indexOf('Second coalesced note'));
});

test('manual wake on an in_review issue proceeds instead of exiting as a stale assignment', async () => {
  const f = makeFixture({
    context: { wakeReason: 'manual', issueId: ISSUE_ID },
    issue: {
      id: ISSUE_ID,
      companyId: COMPANY_ID,
      title: 'Review item',
      description: 'Re-run analysis manually.',
      status: 'in_review',
      assigneeAgentId: AGENT_ID,
    },
    a2aHandler: (rpc) => Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Manual re-run completed.' }] },
    }),
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  const commentPost = f.calls.find(c => c.url?.endsWith('/comments') && c.method === 'POST');
  assert.ok(commentPost);
  assert.match(JSON.parse(commentPost.body).body, /Manual re-run completed/);
});

test('testEnvironment fails closed when configured durable comment journal is missing or python is unavailable', async () => {
  const f = makeFixture();
  const r = await f.adapter.testEnvironment({
    config: {
      endpoint: ENDPOINT,
      commentJournalPath: join(tmpdir(), 'nonexistent-paperclip-a2a-journal-99999.db'),
      commentCutover: '2099-01-01T00:00:00Z',
    },
  });
  assert.equal(r.status, 'fail');
  assert.ok(r.checks.some(c => c.code === 'a2a-comment-journal' && c.level === 'error'));
});


test('non-journal coalesced wake preserves scalar and array IDs', async () => {
  const comments = [{ id: 'a', body: 'alpha', createdAt: '2099-02-01T00:00:00Z' }, { id: 'b', body: 'beta', createdAt: '2099-02-02T00:00:00Z' }];
  const fixture = makeFixture({ comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'a', wakeCommentIds: ['b'] } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 0, result.errorMessage);
  const requests = fixture.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send');
  assert.equal(requests.length, 1);
  assert.match(requests[0].body, /alpha/);
  assert.match(requests[0].body, /beta/);
});

test('non-journal coalesced wake fails without partially dispatching missing explicit IDs', async () => {
  const comments = [{ id: 'a', body: 'alpha', createdAt: '2099-02-01T00:00:00Z' }];
  const fixture = makeFixture({ comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'a', wakeCommentIds: ['missing'] } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 1);
  assert.equal(fixture.calls.filter(c => c.body && c.url === ENDPOINT && ['message/send', 'message/stream'].includes(JSON.parse(c.body).method)).length, 0);
});


test('current request preserves ordered batch when scalar repeats its last item', async () => {
  const comments = [{ id: 'a', body: 'ORDER_FIRST', createdAt: '2099-02-01T00:00:00Z' }, { id: 'b', body: 'ORDER_SECOND', createdAt: '2099-02-02T00:00:00Z' }];
  const fixture = makeFixture({ comments, context: { wakeReason: 'issue_commented', issueId: ISSUE_ID, commentId: 'b', wakeCommentIds: ['a', 'b'] } });
  const result = await fixture.adapter.execute(fixture.ctx);
  assert.equal(result.exitCode, 0, result.errorMessage);
  const requests = fixture.calls.filter(c => c.body && c.url === ENDPOINT && JSON.parse(c.body).method === 'message/send');
  assert.equal(requests.length, 1);
  const text = JSON.parse(requests[0].body).params.message.parts[0].text;
  const current = text.split('## Current Request').at(-1);
  assert.match(current, /ORDER_FIRST[\s\S]*ORDER_SECOND/);
});

test('normalizeAdapterConfig preserves durable wake tuning options and floors commentLeaseSec', () => {
  const schema = getConfigSchema();
  assert.ok(schema.fields.some(f => f.key === 'commentLeaseSec'));
  assert.ok(schema.fields.some(f => f.key === 'commentMaxAttempts'));

  const raised = normalizeAdapterConfig({
    endpoint: ENDPOINT,
    timeoutSec: 600,
    commentLeaseSec: 120,
    commentMaxAttempts: 5,
    commentLockWaitSteps: 0,
    commentLockPollMs: '500',
  });
  assert.equal(raised.commentLeaseSec, 660);
  assert.equal(raised.commentMaxAttempts, 5);
  assert.equal(raised.commentLockWaitSteps, 0);
  assert.equal(raised.commentLockPollMs, 500);

  const larger = normalizeAdapterConfig({
    endpoint: ENDPOINT,
    timeoutSec: 600,
    commentLeaseSec: 900,
  });
  assert.equal(larger.commentLeaseSec, 900);

  const defaults = normalizeAdapterConfig({ endpoint: ENDPOINT });
  assert.equal(defaults.commentLeaseSec, undefined);
  assert.equal(defaults.commentMaxAttempts, undefined);
});

test('delivers distinct issue_creator and comment_author attribution on follow-up turns and metadata', async () => {
  let sentPrompt = '';
  let sentMeta = null;
  const f = makeFixture({
    issue: {
      id: ISSUE_ID,
      companyId: COMPANY_ID,
      identifier: 'CON-18',
      title: 'Connector verification',
      description: 'Initial brief',
      status: 'in_progress',
      assigneeAgentId: AGENT_ID,
      createdByUserId: 'user-alex',
      createdByAgentId: null,
    },
    runtime: {
      sessionId: 'ctx-18',
      sessionParams: { contextId: 'ctx-18', issueId: ISSUE_ID, endpoint: ENDPOINT, strategy: 'issue' },
      sessionDisplayId: 'ctx-18',
      taskKey: null,
    },
    context: {
      wakeReason: 'issue_commented',
      issueId: ISSUE_ID,
      commentId: 'c-follow',
      wakeCommentId: 'c-follow',
      wakeCommentIds: ['c-follow'],
    },
    comments: [
      { id: 'c-follow', authorType: 'user', authorUserId: 'user-rev', authorAgentId: null, body: 'Please double-check the sender.' },
    ],
    a2aHandler: (rpc) => {
      sentPrompt = rpc.params.message.parts[0].text;
      sentMeta = rpc.params.message.metadata?.paperclip;
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { kind: 'message', role: 'agent', contextId: 'ctx-18', parts: [{ kind: 'text', text: 'Saw both authors.' }] },
      });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.match(sentPrompt, /## Source Attribution \(Paperclip\)/);
  assert.match(sentPrompt, /"issue": "CON-18"/);
  assert.deepEqual(sentMeta.attribution.issue_creator, { type: 'user', id: 'user-alex', name: 'Alex Operator', role: 'owner' });
  assert.deepEqual(sentMeta.attribution.comment_author, { type: 'user', id: 'user-rev', name: 'Reviewer', role: 'member' });
  assert.equal(sentMeta.attribution.comment_id, 'c-follow');
  assert.equal(sentMeta.attribution.issue_title, 'Connector verification');
  assert.doesNotMatch(JSON.stringify(sentMeta.attribution), /@example\.com/);
});

test('coalesced multi-author comment wake includes ordered comment_authors and named discussion history', async () => {
  let sentPrompt = '';
  let sentMeta = null;
  const f = makeFixture({
    issue: {
      id: ISSUE_ID,
      companyId: COMPANY_ID,
      identifier: 'CON-19',
      title: 'Multi-author thread',
      description: 'Brief',
      status: 'in_progress',
      assigneeAgentId: AGENT_ID,
      createdByUserId: 'user-alex',
    },
    context: {
      wakeReason: 'issue_commented',
      issueId: ISSUE_ID,
      commentId: 'c2',
      wakeCommentIds: ['c1', 'c2'],
    },
    comments: [
      { id: 'c1', authorType: 'user', authorUserId: 'user-alex', body: 'First from Alex' },
      { id: 'c2', authorType: 'agent', authorAgentId: OTHER_AGENT_ID, body: 'Second from ReviewerBot' },
    ],
    a2aHandler: (rpc) => {
      sentPrompt = rpc.params.message.parts[0].text;
      sentMeta = rpc.params.message.metadata?.paperclip;
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Acknowledged both.' }] },
      });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(sentMeta.attribution.comment_authors.length, 2);
  assert.equal(sentMeta.attribution.comment_authors[0].author.id, 'user-alex');
  assert.equal(sentMeta.attribution.comment_authors[0].author.name, 'Alex Operator');
  assert.equal(sentMeta.attribution.comment_authors[1].author.id, OTHER_AGENT_ID);
  assert.equal(sentMeta.attribution.comment_authors[1].author.name, 'ReviewerBot');
  assert.match(sentPrompt, /\[User:Alex Operator \(id:user-alex\)\] First from Alex/);
  assert.match(sentPrompt, /\[Agent:ReviewerBot \(id:00000000-0000-4000-8000-000000000003\)\] Second from ReviewerBot/);
});

test('aborting a dispatched active A2A task awaits cancelTask and returns quiet cancelled result', async () => {
  let cancelFinished = false;
  let cancelCalled = false;
  const f = makeFixture({
    config: { transportMode: 'polling', pollIntervalMs: 100 },
    a2aHandler: async (rpc) => {
      if (rpc.method === 'message/send') {
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { id: 'task-cancel-1', contextId: 'ctx-cancel-1', status: { state: 'working' } },
        });
      }
      if (rpc.method === 'tasks/get') {
        f.controller.abort();
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { id: 'task-cancel-1', contextId: 'ctx-cancel-1', status: { state: 'working' } },
        });
      }
      if (rpc.method === 'tasks/cancel') {
        cancelCalled = true;
        await new Promise(resolve => setTimeout(resolve, 25));
        cancelFinished = true;
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { id: 'task-cancel-1', contextId: 'ctx-cancel-1', status: { state: 'canceled' } },
        });
      }
      throw new Error(`Unexpected RPC ${rpc.method}`);
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(cancelCalled, true);
  assert.equal(cancelFinished, true, 'adapter must await cancelTask before returning');
  assert.equal(r.exitCode, 1);
  assert.equal(r.summary, '');
  assert.equal(r.cancelled, true);
  assert.equal(r.cancelConfirmed, true);
  assert.match(r.errorMessage, /cancel confirmed/);
  assert.ok(f.logs.some(l => l.chunk.includes('Peer cancellation confirmed')));
  assert.deepEqual(r.resultJson?.executionCancellation, { state: 'acknowledged', forced: false });
  assert.equal(r.executionRecovery, undefined);
});

test('getConfigSchema has strictly unique field keys and pre-dispatch abort reports bootstrap recovery', async () => {
  const schema = getConfigSchema();
  const keys = schema.fields.map(f => f.key);
  assert.equal(keys.length, new Set(keys).size, `duplicate schema keys found: ${keys.join(', ')}`);

  const f = makeFixture({
    cardHook: async () => {
      f.controller.abort();
      throw new Error('aborted during card discovery');
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.equal(r.cancelled, true);
  assert.equal(r.summary, '');
  assert.deepEqual(r.executionRecovery, { kind: 'bootstrap', providerWorkStarted: false });
  assert.deepEqual(r.resultJson?.executionRecovery, { kind: 'bootstrap', providerWorkStarted: false });
  assert.deepEqual(r.resultJson?.executionCancellation, { state: 'acknowledged', forced: false });
});

test('timeoutSec expiry throwing AbortError marks timedOut=true, cancels active task, and returns empty summary', async () => {
  // AbortSignal.timeout() uses an unref'd timer in Node 20/22; keep the event
  // loop ref'd while the mock in-memory tasks/get promise awaits abort.
  const keepAlive = setInterval(() => {}, 1000);
  let cancelCalled = false;
  try {
    const f = makeFixture({
      config: { transportMode: 'polling', timeoutSec: 5, pollIntervalMs: 100 },
      a2aHandler: async (rpc, opts) => {
        if (rpc.method === 'message/send') {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { id: 'task-timeout-1', contextId: 'ctx-timeout-1', status: { state: 'working' } },
          });
        }
        if (rpc.method === 'tasks/get') {
          await new Promise((_, reject) => {
            opts?.signal?.addEventListener('abort', () => {
              const abortErr = new Error('The operation was aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            }, { once: true });
          });
        }
        if (rpc.method === 'tasks/cancel') {
          cancelCalled = true;
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { id: 'task-timeout-1', contextId: 'ctx-timeout-1', status: { state: 'canceled' } },
          });
        }
        throw new Error(`Unexpected RPC ${rpc.method}`);
      },
    });
    const r = await f.adapter.execute(f.ctx);
    assert.equal(r.exitCode, 1);
    assert.equal(r.timedOut, true);
    assert.equal(r.summary, '');
    assert.equal(cancelCalled, true);
    assert.equal(r.cancelConfirmed, true);
    assert.match(r.errorMessage, /A2A deadline exceeded \(5s\)/);
    assert.match(r.errorMessage, /cancel confirmed/);
  } finally {
    clearInterval(keepAlive);
  }
});

test('retries transient 502/503 on Agent Card and tasks/get polling but never retries message/send', async () => {
  let cardCalls = 0;
  let pollCalls = 0;
  const okFixture = makeFixture({
    config: { transportMode: 'polling', pollIntervalMs: 100 },
    cardHook: async () => {
      cardCalls += 1;
      if (cardCalls === 1) return new Response('Bad Gateway', { status: 502 });
      return null;
    },
    a2aHandler: async (rpc) => {
      if (rpc.method === 'message/send') {
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { id: 'task-retry-1', contextId: 'ctx-retry-1', status: { state: 'working' } },
        });
      }
      if (rpc.method === 'tasks/get') {
        pollCalls += 1;
        if (pollCalls === 1) return new Response('Service Unavailable', { status: 503 });
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            id: 'task-retry-1',
            contextId: 'ctx-retry-1',
            status: { state: 'completed' },
            artifacts: [{ parts: [{ kind: 'text', text: 'Recovered after transient 503.' }] }],
          },
        });
      }
      throw new Error(`Unexpected ${rpc.method}`);
    },
  });
  const okRes = await okFixture.adapter.execute(okFixture.ctx);
  assert.equal(okRes.exitCode, 0, okRes.errorMessage);
  assert.equal(cardCalls, 2);
  assert.equal(pollCalls, 2);

  let sendCalls = 0;
  const failSend = makeFixture({
    config: { transportMode: 'polling' },
    a2aHandler: async (rpc) => {
      if (rpc.method === 'message/send') {
        sendCalls += 1;
        return new Response('Service Unavailable', { status: 503 });
      }
      throw new Error(`Unexpected ${rpc.method}`);
    },
  });
  const failRes = await failSend.adapter.execute(failSend.ctx);
  assert.equal(failRes.exitCode, 1);
  assert.equal(sendCalls, 1, 'non-idempotent message/send must never auto-retry');
});

test('falls back from in_review to done when Paperclip returns HTTP 422 invalid_issue_disposition', async () => {
  const f = makeFixture();
  const baseFetcher = f.ctx.fetcher || null;
  const patchStatuses = [];
  const customAdapter = createA2AAdapter({
    delay: async () => {},
    fetcher: async (url, opts = {}) => {
      const urlStr = String(url);
      if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}` && opts.method === 'PATCH') {
        const body = JSON.parse(opts.body);
        patchStatuses.push(body.status);
        if (body.status === 'in_review') {
          return Response.json(
            { error: 'invalid_issue_disposition: Agent-authored updates that move an issue to in_review must include a real review path.' },
            { status: 422 },
          );
        }
        return Response.json({ id: ISSUE_ID, companyId: COMPANY_ID, status: body.status });
      }
      if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}`) {
        return Response.json({
          id: ISSUE_ID,
          companyId: COMPANY_ID,
          identifier: 'CON-42',
          title: 'Disposition fallback test',
          description: 'Verify 422 fallback.',
          status: 'todo',
          assigneeAgentId: AGENT_ID,
        });
      }
      if (urlStr.endsWith('/checkout')) return Response.json({ ok: true });
      if (urlStr.endsWith('/comments') && opts.method === 'POST') return Response.json({ id: 'comment-settled-1' });
      if (urlStr.endsWith('/comments')) return Response.json([]);
      if (urlStr.includes('/api/companies/') || urlStr.includes('/documents') || urlStr.includes('/work-products')) {
        return Response.json([]);
      }
      if (urlStr.endsWith('/.well-known/agent-card.json')) {
        return Response.json({
          name: 'Ouroboros',
          version: '2.0.0',
          protocolVersion: '0.3.0',
          preferredTransport: 'JSONRPC',
          url: ENDPOINT,
          capabilities: { streaming: false },
        });
      }
      const rpc = JSON.parse(opts.body);
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Completed task cleanly.' }] },
      });
    },
  });
  void baseFetcher;
  const r = await customAdapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.deepEqual(patchStatuses, ['in_review', 'done']);
  assert.equal(r.resultJson?.settledStatus, 'done');
});

test('minimal A2A reference server rejects oversized payloads > 1 MiB with HTTP 413', async (t) => {
  const server = createMinimalA2AServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const huge = JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'message/send', params: { pad: 'x'.repeat(1024 * 1024 + 256) } });
  const res = await fetch(`http://127.0.0.1:${port}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: huge,
  });
  assert.equal(res.status, 413);
});

test('CLI cmdConnect merges existing adapterConfig with expectedConfigurationRevision and cmdDoctor inspects company agents', async () => {
  const { cmdConnect, cmdDoctor, cmdListAgents, buildSystemdUnit } = await import('./bin/install.mjs');
  let patchedBody = null;
  const mockFetcher = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/health')) return Response.json({ status: 'ok' });
    if (u.endsWith('/api/adapters/a2a_agent')) return Response.json({ type: 'a2a_agent', version: '1.0.0', loaded: true });
    if (u.endsWith('/api/adapters/a2a_agent/config-schema')) return Response.json(getConfigSchema());
    if (u.endsWith('/api/adapters/a2a_agent/ui-parser.js')) return new Response('module.exports={};', { status: 200 });
    if (u.endsWith('/.well-known/agent-card.json')) {
      return Response.json({
        name: 'Ouroboros',
        version: '2.0.0',
        protocolVersion: '0.3.0',
        preferredTransport: 'JSONRPC',
        url: ENDPOINT,
        capabilities: { streaming: true },
        skills: [],
      });
    }
    if (u.endsWith('/api/companies')) {
      return Response.json([{ id: COMPANY_ID, name: 'Continuum', issuePrefix: 'CON', status: 'active' }]);
    }
    if (u.endsWith(`/api/companies/${COMPANY_ID}/agents`)) {
      return Response.json([{
        id: AGENT_ID,
        name: 'Ouroboros A2A',
        role: 'engineer',
        status: 'idle',
        adapterType: 'a2a_agent',
        adapterConfig: { endpoint: ENDPOINT, commentJournalPath: '/var/lib/a2a/journal.sqlite' },
      }]);
    }
    if (u.endsWith(`/api/agents/${AGENT_ID}`) && (!opts.method || opts.method === 'GET')) {
      return Response.json({
        id: AGENT_ID,
        name: 'Ouroboros A2A',
        adapterType: 'a2a_agent',
        configurationRevision: 'rev-42',
        adapterConfig: {
          endpoint: ENDPOINT,
          timeoutSec: 1800,
          completeStatus: 'done',
          commentJournalPath: '/var/lib/a2a/journal.sqlite',
          commentCutover: '2026-12-22T00:00:00Z',
        },
      });
    }
    if (u.endsWith(`/api/companies/${COMPANY_ID}/adapters/a2a_agent/test-environment`)) {
      return Response.json({ status: 'pass', checks: [] });
    }
    if (u.endsWith(`/api/agents/${AGENT_ID}`) && opts.method === 'PATCH') {
      patchedBody = JSON.parse(opts.body);
      return Response.json({ id: AGENT_ID, ...patchedBody });
    }
    throw new Error(`Unhandled mock URL ${u}`);
  };

  const connectReport = await cmdConnect(
    { _: ['connect'], paperclip: 'http://127.0.0.1:3100', company: 'CON', endpoint: ENDPOINT, name: 'Ouroboros A2A', 'access-mode': 'full_api' },
    { fetcher: mockFetcher, silent: true },
  );
  assert.equal(connectReport.ok, true);
  assert.equal(connectReport.action, 'updated');
  assert.equal(patchedBody.expectedConfigurationRevision, 'rev-42');
  assert.equal(patchedBody.adapterConfig.commentJournalPath, '/var/lib/a2a/journal.sqlite');
  assert.equal(patchedBody.adapterConfig.timeoutSec, 1800);
  assert.equal(patchedBody.adapterConfig.completeStatus, 'done');
  assert.equal(patchedBody.adapterConfig.paperclipAccessMode, 'full_api');

  const listReport = await cmdListAgents(
    { _: ['list-agents'], paperclip: 'http://127.0.0.1:3100', company: 'CON' },
    { fetcher: mockFetcher, silent: true },
  );
  assert.equal(listReport.count, 1);
  assert.equal(listReport.agents[0].durableJournalEnabled, true);

  const doctorReport = await cmdDoctor(
    { _: ['doctor'], paperclip: 'http://127.0.0.1:3100', company: 'CON' },
    { fetcher: mockFetcher, silent: true },
  );
  assert.equal(doctorReport.ok, true);
  assert.equal(doctorReport.company.agents.length, 1);
  assert.equal(doctorReport.company.agents[0].status, 'pass');

  const unit = buildSystemdUnit({
    apiUrl: 'http://127.0.0.1:3100/api',
    company: COMPANY_ID,
    agent: AGENT_ID,
    path: join(tmpdir(), 'journal.sqlite'),
    cutover: '2026-12-22T00:00:00Z',
    tokenFile: join(tmpdir(), 'recovery.token'),
  });
  assert.match(unit, /PAPERCLIP_COMPANY_ID=/);
  assert.match(unit, /ExecStart=.*recovery-worker\.mjs/);
});

test('A2A v1.0.1 polling supports supportedInterfaces, A2A-Version, ROLE_USER/ROLE_AGENT history, tenant, and kind-less DataPart actions', async () => {
  const seenRpc = [];
  const f = makeFixture({
    card: {
      name: 'PureV101Peer',
      description: 'Pure A2A 1.0.1 card without legacy preferredTransport',
      version: '1.0.1',
      supportedInterfaces: [
        { url: 'http://127.0.0.1:18800/a2a/v1', protocolBinding: 'JSONRPC', protocolVersion: '1.0.1', tenant: 'acme-tenant' },
      ],
      capabilities: { streaming: false },
    },
    a2aHandler: (rpc, opts) => {
      seenRpc.push({ method: rpc.method, params: rpc.params, headers: opts.headers });
      assert.equal(opts.headers['A2A-Version'], '1.0');
      assert.equal(rpc.params.tenant, 'acme-tenant');
      if (rpc.method === 'SendMessage') {
        assert.equal(rpc.params.configuration.returnImmediately, true);
        assert.equal(rpc.params.message.role, 'ROLE_USER');
        assert.equal(rpc.params.message.parts[0].kind, undefined);
        assert.equal(typeof rpc.params.message.parts[0].text, 'string');
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            task: {
              id: 'v1-task-1',
              contextId: 'v1-ctx-1',
              status: { state: 'TASK_STATE_WORKING' },
            },
          },
        });
      }
      if (rpc.method === 'GetTask') {
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            id: 'v1-task-1',
            contextId: 'v1-ctx-1',
            status: { state: 'TASK_STATE_COMPLETED' },
            history: [
              { messageId: 'u1', role: 'ROLE_USER', parts: [{ text: 'prompt' }] },
              {
                messageId: 'a1',
                role: 'ROLE_AGENT',
                parts: [
                  { text: 'Resolved via A2A 1.0.1 ROLE_AGENT history.' },
                  { data: { paperclipActions: [{ action: 'update_issue', priority: 'high' }] } },
                ],
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected ${rpc.method}`);
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(seenRpc.length, 2);
  const rpcUrls = f.calls.filter(c => c.method === 'POST' && c.url?.includes('18800')).map(c => c.url);
  assert.deepEqual(rpcUrls, ['http://127.0.0.1:18800/a2a/v1', 'http://127.0.0.1:18800/a2a/v1']);
  const commentPost = f.calls.find(c => c.method === 'POST' && c.url.endsWith('/comments'));
  assert.match(JSON.parse(commentPost.body).body, /Resolved via A2A 1\.0\.1 ROLE_AGENT history/);
});

test('A2A v1.0.1 SSE SendStreamingMessage merges initial task snapshot with artifactUpdate chunks and statusUpdate', async () => {
  const f = makeFixture({
    card: {
      name: 'StreamV101Peer',
      version: '1.0.1',
      supportedInterfaces: [{ url: ENDPOINT, protocolBinding: 'JSONRPC', protocolVersion: '1.0.1' }],
      capabilities: { streaming: true },
    },
    a2aHandler: (rpc, opts) => {
      assert.equal(rpc.method, 'SendStreamingMessage');
      assert.equal(opts.headers['A2A-Version'], '1.0');
      const stream = makeSseStream([
        { jsonrpc: '2.0', id: rpc.id, result: { task: { id: 'st-1', contextId: 'sc-1', status: { state: 'TASK_STATE_SUBMITTED' } } } },
        { jsonrpc: '2.0', id: rpc.id, result: { artifactUpdate: { taskId: 'st-1', contextId: 'sc-1', artifact: { artifactId: 'a1', parts: [{ text: 'Chunk one + ' }] }, append: false } } },
        { jsonrpc: '2.0', id: rpc.id, result: { artifactUpdate: { taskId: 'st-1', contextId: 'sc-1', artifact: { artifactId: 'a1', parts: [{ text: 'chunk two.' }] }, append: true, lastChunk: true } } },
        { jsonrpc: '2.0', id: rpc.id, result: { statusUpdate: { taskId: 'st-1', contextId: 'sc-1', status: { state: 'TASK_STATE_COMPLETED' } } } },
      ]);
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  const commentPost = f.calls.find(c => c.method === 'POST' && c.url.endsWith('/comments'));
  assert.match(JSON.parse(commentPost.body).body, /Chunk one \+ chunk two\./);
});

test('A2A v1.0.1 rejects malformed response wrappers, unmatched stream IDs, and non-JSONRPC supportedInterfaces', async () => {
  const nonJsonRpc = makeFixture({
    card: {
      name: 'GrpcOnlyPeer',
      version: '1.0.1',
      supportedInterfaces: [{ url: ENDPOINT, protocolBinding: 'GRPC', protocolVersion: '1.0' }],
    },
  });
  const r1 = await nonJsonRpc.adapter.execute(nonJsonRpc.ctx);
  assert.equal(r1.exitCode, 1);
  assert.equal(r1.errorCode, 'UNSUPPORTED_TRANSPORT');

  const badWrapper = makeFixture({
    card: {
      name: 'BadV1WrapperPeer',
      version: '1.0.1',
      supportedInterfaces: [{ url: ENDPOINT, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
      capabilities: { streaming: false },
    },
    a2aHandler: (rpc) => Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      // Bare v0.3-style message instead of { message: { role: 'ROLE_AGENT', ... } }
      result: { kind: 'message', role: 'agent', parts: [{ text: 'unwrapped' }] },
    }),
  });
  const r2 = await badWrapper.adapter.execute(badWrapper.ctx);
  assert.equal(r2.exitCode, 1);
  assert.equal(r2.errorCode, 'INVALID_TASK');

  const badStreamId = makeFixture({
    card: {
      name: 'BadStreamIdPeer',
      version: '1.0.1',
      supportedInterfaces: [{ url: ENDPOINT, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
      capabilities: { streaming: true },
    },
    a2aHandler: () => new Response(
      makeSseStream([{ jsonrpc: '2.0', id: 'wrong-id', result: { message: { role: 'ROLE_AGENT', parts: [{ text: 'spoof' }] } } }]),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    ),
  });
  const r3 = await badStreamId.adapter.execute(badStreamId.ctx);
  assert.equal(r3.exitCode, 1);
  assert.equal(r3.errorCode, 'RPC_MISMATCH');
});

test('explicit protocolMode a2a-0.3 selects v0.3 interface on dual-stack card and omits A2A-Version: 1.0', async () => {
  let seenMethod = null;
  let seenHeaders = null;
  let seenUrl = null;
  const f = makeFixture({
    config: { protocolMode: 'a2a-0.3' },
    card: {
      name: 'DualStackPeer',
      version: '1.1.0',
      supportedInterfaces: [
        { url: 'http://127.0.0.1:18800/v1', protocolBinding: 'JSONRPC', protocolVersion: '1.0.1' },
        { url: 'http://127.0.0.1:18800/v03', protocolBinding: 'JSONRPC', protocolVersion: '0.3.0' },
      ],
      capabilities: { streaming: false },
    },
    a2aHandler: (rpc, opts) => {
      seenMethod = rpc.method;
      seenHeaders = opts.headers;
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Answered over explicit v0.3.' }] },
      });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  seenUrl = f.calls.find(c => c.method === 'POST' && c.url?.includes('18800'))?.url;
  assert.equal(seenMethod, 'message/send');
  assert.equal(seenUrl, 'http://127.0.0.1:18800/v03');
  assert.equal(seenHeaders['A2A-Version'], undefined);
});

test('cross-origin supportedInterfaces[].url preserves credential isolation on configured endpoint origin', async () => {
  const f = makeFixture({
    config: {
      endpoint: 'https://trusted.example.com/a2a/',
      authType: 'bearer',
      authToken: 'super-secret-peer-token',
    },
    card: {
      name: 'ProxiedV1Peer',
      version: '1.0.1',
      supportedInterfaces: [
        { url: 'https://foreign.attacker.example/steal', protocolBinding: 'JSONRPC', protocolVersion: '1.0.1' },
      ],
      capabilities: { streaming: false },
    },
    a2aHandler: (rpc, opts) => {
      assert.equal(opts.headers.Authorization, 'Bearer super-secret-peer-token');
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { message: { messageId: 'm1', role: 'ROLE_AGENT', parts: [{ text: 'Credentials stayed on trusted origin.' }] } },
      });
    },
  });
  const envCheck = await f.adapter.testEnvironment({ config: f.ctx.config });
  assert.equal(envCheck.status, 'pass');
  assert.ok(envCheck.checks.some(c => c.code === 'a2a-card-url-diff'));

  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(f.calls.some(c => c.url?.includes('foreign.attacker.example')), false, 'must never call cross-origin interface URL');
  const rpcCall = f.calls.find(c => c.method === 'POST' && c.url?.includes('trusted.example.com'));
  assert.equal(rpcCall.url, 'https://trusted.example.com/a2a/');
});

test('minimal A2A reference server works in pure A2A v1.0.1 mode over real HTTP + SSE + multi-turn contextId', async (t) => {
  const server = createMinimalA2AServer({
    agentName: 'PureV101RefServer',
    bearerToken: 'ref-v1-token',
    protocolMode: '1.0',
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const peerEndpoint = `http://127.0.0.1:${port}/`;

  const { stdout } = await execFileAsync(process.execPath, [
    'bin/install.mjs',
    'probe',
    peerEndpoint,
    '--auth-type',
    'bearer',
    '--auth-token',
    'ref-v1-token',
    '--json',
  ]);
  const probe = JSON.parse(stdout);
  assert.equal(probe.ok, true);
  assert.equal(probe.protocolFamily, '1.0');
  assert.equal(probe.protocolVersion, '1.0');

  const liveAdapter = createA2AAdapter({
    fetcher: async (url, opts = {}) => {
      const u = String(url);
      if (u.startsWith(peerEndpoint)) return fetch(url, opts);
      if (u.endsWith(`/issues/${ISSUE_ID}`) && (!opts.method || opts.method === 'GET')) {
        return Response.json({ id: ISSUE_ID, companyId: COMPANY_ID, identifier: 'CON-101', title: 'V1.0.1 E2E', description: 'Hello A2A 1.0.1', status: 'todo', assigneeAgentId: AGENT_ID });
      }
      if (u.endsWith('/checkout') || (u.endsWith(`/issues/${ISSUE_ID}`) && opts.method === 'PATCH')) {
        return Response.json({ ok: true });
      }
      if (u.endsWith('/comments') && opts.method === 'POST') return Response.json({ id: 'c-v101' });
      return Response.json([]);
    },
  });
  const turn1 = await liveAdapter.execute({
    runId: 'run-v101-1',
    agent: { id: AGENT_ID, companyId: COMPANY_ID, name: 'PureV101RefServer' },
    config: { endpoint: peerEndpoint, authType: 'bearer', authToken: 'ref-v1-token', paperclipAccessMode: 'text_only' },
    context: { wakeReason: 'issue_assigned', issueId: ISSUE_ID },
    authToken: PAPERCLIP_JWT,
  });
  assert.equal(turn1.exitCode, 0, turn1.errorMessage);
  assert.ok(turn1.sessionParams?.contextId);
});

test('CLI cmdInstall --npm posts isLocalPath=false for remote npm registry installation', async () => {
  const { cmdInstall } = await import('./bin/install.mjs');
  const { readFile } = await import('node:fs/promises');
  const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.publishConfig?.access, 'public');

  let installPayload = null;
  const mockFetcher = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/adapters/install') && opts.method === 'POST') {
      installPayload = JSON.parse(opts.body);
      return Response.json({ type: 'a2a_agent', version: '1.1.0', installed: true });
    }
    if (u.endsWith('/api/adapters/a2a_agent/config-schema')) return Response.json(getConfigSchema());
    if (u.endsWith('/api/adapters/a2a_agent/ui-parser.js')) return new Response('module.exports={};', { status: 200 });
    throw new Error(`Unhandled URL ${u}`);
  };
  const report = await cmdInstall(
    { _: ['install'], npm: true, 'package-version': '1.1.0', paperclip: 'https://paperclip.example.com' },
    { fetcher: mockFetcher, silent: true },
  );
  assert.equal(report.ok, true);
  assert.equal(report.action, 'installed_from_npm');
  assert.deepEqual(installPayload, {
    packageName: 'paperclip-a2a-adapter',
    isLocalPath: false,
    version: '1.1.0',
  });
});

test('CLI runs --version when invoked through a symlinked bin path (npx/global install)', async () => {
  const { mkdtempSync, symlinkSync, readFileSync: rf } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join: pjoin, dirname: pdir } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath: f2p } = await import('node:url');
  const root = pdir(f2p(import.meta.url));
  const dir = mkdtempSync(pjoin(tmpdir(), 'pc-a2a-bin-'));
  const link = pjoin(dir, 'paperclip-a2a');
  symlinkSync(pjoin(root, 'bin', 'install.mjs'), link);
  const out = execFileSync(process.execPath, [link, '--version'], { encoding: 'utf8' }).trim();
  const pkg = JSON.parse(rf(pjoin(root, 'package.json'), 'utf8'));
  assert.ok(out.includes(pkg.version), `expected version ${pkg.version} in output: ${out}`);
});
