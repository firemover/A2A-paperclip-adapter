#!/usr/bin/env node
/**
 * Minimal A2A v0.3 JSON-RPC + SSE reference agent server (zero dependencies).
 *
 * Usage:
 *   PORT=18900 AGENT_NAME="DemoAgent" node examples/minimal-a2a-agent.mjs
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
const BASE_URL = process.env.AGENT_PUBLIC_URL || `http://${HOST}:${PORT}/`;
export const MAX_BODY_BYTES = 1024 * 1024;
export const MAX_STORED_ITEMS = 500;

const tasks = new Map();
const contexts = new Map();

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
async function handlePrompt(text, history) {
  const turn = history.length + 1;
  const previous = history.at(-1)?.assistant;
  const lines = [`[${AGENT_NAME} · turn ${turn}] Received: ${text}`];
  if (previous) {
    lines.push(`Previous reply in this session: ${previous}`);
  }
  return lines.join('\n');
}

function getAgentCard() {
  return {
    name: AGENT_NAME,
    description: 'Minimal A2A v0.3 JSON-RPC + SSE agent compatible with Paperclip a2a_agent.',
    url: BASE_URL.endsWith('/') ? BASE_URL : `${BASE_URL}/`,
    version: '1.0.0',
    protocolVersion: '0.3.0',
    preferredTransport: 'JSONRPC',
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    ...(BEARER_TOKEN
      ? { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }
      : {}),
    skills: [
      {
        id: 'general-assistant',
        name: 'General Assistant',
        description: 'Handles text assignments and multi-turn follow-up comments from Paperclip.',
        tags: ['paperclip', 'a2a'],
      },
    ],
  };
}

function checkAuth(req) {
  if (!BEARER_TOKEN) return true;
  return req.headers.authorization === `Bearer ${BEARER_TOKEN}`;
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

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

export function createMinimalA2AServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);

    if (req.method === 'GET' && (url.pathname === '/.well-known/agent-card.json' || url.pathname === '/.well-known/agent.json')) {
      return sendJson(res, 200, getAgentCard());
    }

    if (req.method !== 'POST' || url.pathname !== '/') {
      return sendJson(res, 404, { error: 'Not Found' });
    }

    if (!checkAuth(req)) {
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

    if (method === 'tasks/get' || method === 'GetTask') {
      const task = tasks.get(params?.id);
      if (!task) {
        return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32001, message: 'Task not found' } });
      }
      return sendJson(res, 200, { jsonrpc: '2.0', id, result: task });
    }

    if (method === 'tasks/cancel' || method === 'CancelTask') {
      const task = tasks.get(params?.id);
      if (!task) {
        return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32001, message: 'Task not found' } });
      }
      task.status = { state: 'canceled' };
      return sendJson(res, 200, { jsonrpc: '2.0', id, result: task });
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

      const agentMessage = {
        role: 'agent',
        messageId: randomUUID(),
        contextId,
        parts: [{ kind: 'text', text: replyText }],
      };

      const task = {
        id: taskId,
        contextId,
        status: { state: 'completed', message: agentMessage },
        history: [message, agentMessage],
        artifacts: [{ artifactId: 'reply', parts: [{ kind: 'text', text: replyText }] }],
      };
      setBounded(tasks, taskId, task);

      if (method === 'message/stream' || method === 'SendStreamingMessage') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const writeEvent = (result) => res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`);
        writeEvent({ kind: 'status-update', taskId, contextId, status: { state: 'working' }, final: false });
        writeEvent({ kind: 'artifact-update', taskId, contextId, artifact: { artifactId: 'reply', parts: [{ kind: 'text', text: replyText }] }, append: false });
        writeEvent({ kind: 'status-update', taskId, contextId, status: { state: 'completed' }, final: true });
        return res.end();
      }

      return sendJson(res, 200, { jsonrpc: '2.0', id, result: task });
    }

    return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = createMinimalA2AServer();
  server.listen(PORT, HOST, () => {
    console.log(`${AGENT_NAME} A2A server listening at http://${HOST}:${PORT}/`);
    console.log(`Agent Card: http://${HOST}:${PORT}/.well-known/agent-card.json`);
  });
}
