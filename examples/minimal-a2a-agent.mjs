#!/usr/bin/env node
/**
 * Minimal dual-stack A2A v1.0.1 + v0.3.0 JSON-RPC + SSE reference agent server (zero dependencies).
 *
 * Usage:
 *   PORT=18900 AGENT_NAME="DemoAgent" node examples/minimal-a2a-agent.mjs
 *
 * Protocol profile:
 *   A2A_PROTOCOL_VERSION=dual (default: advertises 1.0 + 0.3 in supportedInterfaces)
 *   A2A_PROTOCOL_VERSION=1.0  (pure A2A v1.0.1 Agent Card & wire framing)
 *   A2A_PROTOCOL_VERSION=0.3  (legacy A2A v0.3.0 Agent Card & wire framing)
 *
 * Optional auth:
 *   A2A_BEARER_TOKEN=secret-token PORT=18900 node examples/minimal-a2a-agent.mjs
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PORT = Number(process.env.PORT || 18900);
const HOST = process.env.HOST || '127.0.0.1';
const AGENT_NAME = process.env.AGENT_NAME || 'MinimalA2AAgent';
const BEARER_TOKEN = process.env.A2A_BEARER_TOKEN || '';
const DEFAULT_PROTOCOL_MODE = process.env.A2A_PROTOCOL_VERSION || 'dual';
export const MAX_BODY_BYTES = 1024 * 1024;
export const MAX_STORED_ITEMS = 500;

function setBounded(map, key, value, maxSize = MAX_STORED_ITEMS) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

/**
 * Replace this function with your own AI agent / LLM / tool loop.
 * `history` holds previous turns for the same `contextId`.
 */
async function defaultHandlePrompt(text, history) {
  const turn = history.length + 1;
  const previous = history.at(-1)?.assistant;
  const lines = [`[${AGENT_NAME} · turn ${turn}] Received: ${text}`];
  if (previous) {
    lines.push(`Previous reply in this session: ${previous}`);
  }
  return lines.join('\n');
}

function buildAgentCard({ baseUrl, agentName, bearerToken, protocolMode }) {
  const normalizedUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const capabilities = {
    streaming: true,
    pushNotifications: false,
    stateTransitionHistory: true,
  };
  const skills = [
    {
      id: 'general-assistant',
      name: 'General Assistant',
      description: 'Handles text assignments and multi-turn follow-up comments from Paperclip.',
      tags: ['paperclip', 'a2a'],
    },
  ];
  const security = bearerToken
    ? { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }
    : {};

  if (protocolMode === '1.0') {
    return {
      name: agentName,
      description: 'Minimal A2A v1.0.1 JSON-RPC + SSE agent compatible with Paperclip a2a_agent.',
      version: '1.1.0',
      supportedInterfaces: [
        { url: normalizedUrl, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      ],
      capabilities,
      defaultInputModes: ['text/plain'],
      defaultOutputModes: ['text/plain'],
      ...security,
      skills,
    };
  }

  if (protocolMode === '0.3') {
    return {
      name: agentName,
      description: 'Minimal A2A v0.3.0 JSON-RPC + SSE agent compatible with Paperclip a2a_agent.',
      url: normalizedUrl,
      version: '1.1.0',
      protocolVersion: '0.3.0',
      preferredTransport: 'JSONRPC',
      capabilities,
      defaultInputModes: ['text/plain'],
      defaultOutputModes: ['text/plain'],
      ...security,
      skills,
    };
  }

  // Dual-stack (1.0 preferred via supportedInterfaces, 0.3 fallback + legacy fields)
  return {
    name: agentName,
    description: 'Minimal dual-stack A2A v1.0.1 / v0.3.0 JSON-RPC + SSE agent compatible with Paperclip a2a_agent.',
    url: normalizedUrl,
    version: '1.1.0',
    protocolVersion: '0.3.0',
    preferredTransport: 'JSONRPC',
    supportedInterfaces: [
      { url: normalizedUrl, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      { url: normalizedUrl, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
    ],
    capabilities,
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    ...security,
    skills,
  };
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.resume();
        const err = new Error(`Request body exceeded ${maxBytes} bytes`);
        err.code = 'BODY_TOO_LARGE';
        rejectBody(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        rejectBody(err);
      }
    });
    req.on('error', err => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    });
  });
}

function extractUserText(message) {
  if (!Array.isArray(message?.parts)) return '';
  return message.parts
    .filter(p => (p?.kind === 'text' || p?.type === 'text' || typeof p?.text === 'string') && typeof p.text === 'string')
    .map(p => p.text)
    .join('\n')
    .trim();
}

function sendJson(res, status, payload, isV1 = false) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': isV1 ? 'application/a2a+json' : 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function formatStoredTask(record, isV1) {
  if (isV1) {
    const stateMap = {
      completed: 'TASK_STATE_COMPLETED',
      canceled: 'TASK_STATE_CANCELED',
      working: 'TASK_STATE_WORKING',
    };
    const agentMsg = {
      messageId: record.agentMessageId,
      role: 'ROLE_AGENT',
      contextId: record.contextId,
      parts: [{ text: record.replyText }],
    };
    const userMsg = {
      messageId: record.userMessageId,
      role: 'ROLE_USER',
      contextId: record.contextId,
      parts: [{ text: record.userText }],
    };
    return {
      id: record.id,
      contextId: record.contextId,
      status: { state: stateMap[record.state] || 'TASK_STATE_COMPLETED', message: agentMsg },
      history: [userMsg, agentMsg],
      artifacts: [{ artifactId: 'reply', parts: [{ text: record.replyText }] }],
    };
  }
  const agentMsg = {
    role: 'agent',
    messageId: record.agentMessageId,
    contextId: record.contextId,
    parts: [{ kind: 'text', text: record.replyText }],
  };
  return {
    id: record.id,
    contextId: record.contextId,
    status: { state: record.state, message: agentMsg },
    history: [record.rawUserMessage, agentMsg],
    artifacts: [{ artifactId: 'reply', parts: [{ kind: 'text', text: record.replyText }] }],
  };
}

export function createMinimalA2AServer({
  agentName = AGENT_NAME,
  bearerToken = BEARER_TOKEN,
  protocolMode = DEFAULT_PROTOCOL_MODE,
  publicUrl = process.env.AGENT_PUBLIC_URL || '',
  handlePrompt = defaultHandlePrompt,
} = {}) {
  const tasks = new Map();
  const contexts = new Map();

  return http.createServer(async (req, res) => {
    const hostHeader = req.headers.host || `${HOST}:${PORT}`;
    const url = new URL(req.url || '/', `http://${hostHeader}`);
    const baseUrl = publicUrl || `http://${hostHeader}/`;

    if (req.method === 'GET' && (url.pathname === '/.well-known/agent-card.json' || url.pathname === '/.well-known/agent.json')) {
      return sendJson(res, 200, buildAgentCard({ baseUrl, agentName, bearerToken, protocolMode }), protocolMode === '1.0');
    }

    if (req.method !== 'POST' || url.pathname !== '/') {
      return sendJson(res, 404, { error: 'Not Found' });
    }

    if (bearerToken && req.headers.authorization !== `Bearer ${bearerToken}`) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let rpc;
    try {
      rpc = await readJsonBody(req);
    } catch (err) {
      if (err?.code === 'BODY_TOO_LARGE') {
        return sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: err.message } });
      }
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }

    const { id, method, params } = rpc || {};
    const v1Methods = new Set(['SendMessage', 'SendStreamingMessage', 'GetTask', 'CancelTask']);
    const v03Methods = new Set(['message/send', 'message/stream', 'tasks/get', 'tasks/cancel']);
    const isV1Call = v1Methods.has(method);

    if ((protocolMode === '1.0' && v03Methods.has(method)) || (protocolMode === '0.3' && isV1Call)) {
      return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, isV1Call);
    }

    if (method === 'tasks/get' || method === 'GetTask') {
      const record = tasks.get(params?.id);
      if (!record) {
        return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32001, message: 'Task not found' } }, isV1Call);
      }
      return sendJson(res, 200, { jsonrpc: '2.0', id, result: formatStoredTask(record, isV1Call) }, isV1Call);
    }

    if (method === 'tasks/cancel' || method === 'CancelTask') {
      const record = tasks.get(params?.id);
      if (!record) {
        return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32001, message: 'Task not found' } }, isV1Call);
      }
      record.state = 'canceled';
      return sendJson(res, 200, { jsonrpc: '2.0', id, result: formatStoredTask(record, isV1Call) }, isV1Call);
    }

    if (method === 'message/send' || method === 'SendMessage' || method === 'message/stream' || method === 'SendStreamingMessage') {
      const message = params?.message || {};
      const userText = extractUserText(message);
      const contextId = message.contextId || randomUUID();
      const taskId = randomUUID();
      const history = contexts.get(contextId) || [];

      const replyText = await handlePrompt(userText, history);
      history.push({ user: userText, assistant: replyText });
      setBounded(contexts, contextId, history);

      const record = {
        id: taskId,
        contextId,
        state: 'completed',
        userText,
        userMessageId: message.messageId || randomUUID(),
        rawUserMessage: message,
        agentMessageId: randomUUID(),
        replyText,
      };
      setBounded(tasks, taskId, record);

      const formattedTask = formatStoredTask(record, isV1Call);

      if (method === 'message/stream' || method === 'SendStreamingMessage') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const writeEvent = (result) => res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`);
        if (isV1Call) {
          writeEvent({
            task: {
              id: taskId,
              contextId,
              status: { state: 'TASK_STATE_WORKING' },
            },
          });
          writeEvent({
            artifactUpdate: {
              taskId,
              contextId,
              artifact: { artifactId: 'reply', parts: [{ text: replyText }] },
              append: false,
              lastChunk: true,
            },
          });
          writeEvent({
            statusUpdate: {
              taskId,
              contextId,
              status: { state: 'TASK_STATE_COMPLETED' },
            },
          });
        } else {
          writeEvent({ kind: 'status-update', taskId, contextId, status: { state: 'working' }, final: false });
          writeEvent({ kind: 'artifact-update', taskId, contextId, artifact: { artifactId: 'reply', parts: [{ kind: 'text', text: replyText }] }, append: false });
          writeEvent({ kind: 'status-update', taskId, contextId, status: { state: 'completed' }, final: true });
        }
        return res.end();
      }

      return sendJson(res, 200, { jsonrpc: '2.0', id, result: isV1Call ? { task: formattedTask } : formattedTask }, isV1Call);
    }

    return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, isV1Call);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = createMinimalA2AServer();
  server.listen(PORT, HOST, () => {
    console.log(`${AGENT_NAME} A2A (${DEFAULT_PROTOCOL_MODE}) server listening at http://${HOST}:${PORT}/`);
    console.log(`Agent Card: http://${HOST}:${PORT}/.well-known/agent-card.json`);
  });
}
