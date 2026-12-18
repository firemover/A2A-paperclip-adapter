import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { createA2AAdapter, getConfigSchema, normalizeAdapterConfig, sessionCodec } from './a2a-adapter.mjs';
import { createServerAdapter, type as exportedType } from './index.mjs';
import { createMinimalA2AServer } from './examples/minimal-a2a-agent.mjs';

const execFileAsync = promisify(execFile);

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
} = {}) {
  const calls = [];
  const logs = [];
  const controller = new AbortController();

  const fetcher = async (url, opts = {}) => {
    const urlStr = String(url);
    calls.push({ url: urlStr, method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body });

    if (urlStr === `http://127.0.0.1:3100/api/issues/${ISSUE_ID}`) {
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
    if (urlStr.endsWith('/.well-known/agent-card.json')) {
      if (cardOnLegacyPath) return new Response('Not Found', { status: 404 });
      return Response.json(card);
    }
    if (urlStr.endsWith('/.well-known/agent.json')) {
      return Response.json(card);
    }

    // A2A JSON-RPC endpoint — assert Paperclip JWT is NEVER leaked
    const headerValues = Object.values(opts.headers || {}).join(' ');
    assert.doesNotMatch(headerValues, new RegExp(PAPERCLIP_JWT));
    assert.doesNotMatch(String(opts.body || ''), new RegExp(PAPERCLIP_JWT));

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

  const adapter = createA2AAdapter({ fetcher, delay: async () => {} });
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

  return { adapter, ctx, calls, logs, controller };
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

test('supports A2A v1.0 SendMessage and falls back to v0.3 on -32601', async () => {
  const methods = [];
  const f = makeFixture({
    card: { name: 'V1Bot', protocolVersion: '1.0', preferredTransport: 'JSONRPC', url: ENDPOINT, capabilities: { streaming: false } },
    a2aHandler: (rpc) => {
      methods.push(rpc.method);
      if (rpc.method === 'SendMessage') {
        return Response.json({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } });
      }
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { id: 't-v1', status: { state: 'completed', message: { role: 'agent', parts: [{ text: 'V1 fallback answer' }] } } },
      });
    },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.deepEqual(methods, ['SendMessage', 'message/send']);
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
  assert.match(rSelf.summary, /self-authored/);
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

test('ignores internal watchdog wakeReason like issue_disposition_repair without calling A2A', async () => {
  const f = makeFixture({
    context: { wakeReason: 'issue_disposition_repair', issueId: ISSUE_ID },
  });
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0);
  assert.match(r.summary, /issue_disposition_repair/);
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
