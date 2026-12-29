export const MAX_JSON_BYTES = 1024 * 1024;
export const MAX_SSE_BYTES = 4 * 1024 * 1024;
export const MAX_POLLS = 250;
export const DEFAULT_READ_MAX_ATTEMPTS = 3;
export const DEFAULT_READ_RETRY_BASE_MS = 250;

const TRANSIENT_HTTP_CODES = new Set(['HTTP_429', 'HTTP_502', 'HTTP_503', 'HTTP_504']);

function defaultDelay(ms, _v, opts) {
  return new Promise((resolve, reject) => {
    if (opts?.signal?.aborted) {
      reject(opts.signal.reason ?? new Error('The operation was aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(opts.signal.reason ?? new Error('The operation was aborted'));
    };
    const timer = setTimeout(() => {
      opts?.signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    opts?.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function isTransientReadError(err, signal) {
  if (signal?.aborted) return false;
  if (err instanceof A2ABoundaryError) {
    return TRANSIENT_HTTP_CODES.has(err.code);
  }
  if (!err || err.name === 'AbortError' || err.name === 'TimeoutError') return false;
  return true;
}

async function withReadRetry(fn, { signal, delay = defaultDelay, maxAttempts = DEFAULT_READ_MAX_ATTEMPTS, baseDelayMs = DEFAULT_READ_RETRY_BASE_MS } = {}) {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxAttempts || !isTransientReadError(err, signal)) {
        throw err;
      }
      await delay(baseDelayMs * (2 ** (attempt - 1)), undefined, { signal });
    }
  }
}

export const A2A_ACTIVE_STATES = new Set(['submitted', 'working']);
export const A2A_TERMINAL_STATES = new Set([
  'completed',
  'failed',
  'canceled',
  'cancelled',
  'rejected',
  'input-required',
  'input_required',
  'auth-required',
  'auth_required',
  'unknown',
]);

export class A2ABoundaryError extends Error {
  constructor(message, code = 'A2A_BOUNDARY_ERROR') {
    super(message);
    this.name = 'A2ABoundaryError';
    this.code = code;
  }
}

export function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function normalizeEndpointUrl(raw, { label = 'Endpoint URL', allowInsecureRemoteHttp = false, appendTrailingSlash = false } = {}) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) throw new A2ABoundaryError(`${label} is required`, 'INVALID_URL');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new A2ABoundaryError(`${label} must be an absolute URL`, 'INVALID_URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new A2ABoundaryError(`${label} must use http or https`, 'INVALID_URL');
  }
  if (!url.hostname) {
    throw new A2ABoundaryError(`${label} requires a host`, 'INVALID_URL');
  }
  if (url.username || url.password) {
    throw new A2ABoundaryError(`${label} must not embed credentials; configure auth fields instead`, 'INVALID_URL');
  }
  if (url.search || url.hash) {
    throw new A2ABoundaryError(`${label} must not contain a query string or fragment`, 'INVALID_URL');
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname) && !allowInsecureRemoteHttp) {
    throw new A2ABoundaryError(`${label} must use HTTPS remotely (or enable allowInsecureRemoteHttp for dev)`, 'INSECURE_HTTP');
  }
  if (appendTrailingSlash && !url.pathname.endsWith('/')) {
    url.pathname += '/';
  }
  return url.toString();
}

export function canonicalCompareUrl(raw) {
  const url = new URL(raw);
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.toString();
}

export function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/[\u0085\u2028\u2029]/g, '\n');
}

export function normalizeTaskState(state) {
  if (typeof state !== 'string') return '';
  const s = state.trim().toLowerCase().replace(/^task_state_/, '').replace(/_/g, '-');
  if (s === 'cancelled') return 'canceled';
  return s;
}

export function buildAuthHeaders({ authType = 'none', authToken = '', authUsername = '', authHeaderName = 'X-API-Key', extraHeaders = {} } = {}) {
  const headers = {};
  if (extraHeaders && typeof extraHeaders === 'object' && !Array.isArray(extraHeaders)) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      const key = String(k).trim();
      if (!key || /[\r\n:]/.test(key)) continue;
      const lower = key.toLowerCase();
      if (lower === 'content-type' || lower === 'accept' || lower === 'host' || lower === 'content-length') continue;
      if (authType !== 'none' && lower === 'authorization') continue;
      if (typeof v === 'string' && !/[\r\n]/.test(v)) {
        headers[key] = v;
      }
    }
  }
  const token = typeof authToken === 'string' ? authToken.trim() : '';
  if (authType === 'bearer') {
    if (!token) throw new A2ABoundaryError('Bearer auth requires authToken', 'MISSING_AUTH');
    headers.Authorization = `Bearer ${token}`;
  } else if (authType === 'basic') {
    if (!token) throw new A2ABoundaryError('Basic auth requires authToken (password)', 'MISSING_AUTH');
    const user = typeof authUsername === 'string' && authUsername.trim() ? authUsername.trim() : 'paperclip';
    headers.Authorization = `Basic ${Buffer.from(`${user}:${token}`, 'utf8').toString('base64')}`;
  } else if (authType === 'api_key') {
    if (!token) throw new A2ABoundaryError('API Key auth requires authToken', 'MISSING_AUTH');
    const headerName = typeof authHeaderName === 'string' && authHeaderName.trim() ? authHeaderName.trim() : 'X-API-Key';
    if (/[\r\n:]/.test(headerName)) throw new A2ABoundaryError('Invalid authHeaderName', 'INVALID_CONFIG');
    headers[headerName] = token;
  }
  return headers;
}

export async function readBoundedJson(response, action, signal, maxBytes = MAX_JSON_BYTES) {
  if (!response.ok) {
    let detail = '';
    try {
      const text = await response.text();
      if (text) detail = ` (${text.slice(0, 200).replace(/\s+/g, ' ').trim()})`;
    } catch {
      // ignore body read error on non-OK status
    }
    throw new A2ABoundaryError(`${action}: HTTP ${response.status}${detail}`, `HTTP_${response.status}`);
  }
  if (!response.body) {
    throw new A2ABoundaryError(`${action}: empty response`, 'EMPTY_RESPONSE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new A2ABoundaryError(`${action}: response exceeded ${maxBytes} bytes`, 'RESPONSE_TOO_LARGE');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new A2ABoundaryError(`${action}: invalid JSON`, 'INVALID_JSON');
  }
}

export function extractTextFromParts(parts, { strictTextOnly = false } = {}) {
  if (!Array.isArray(parts) || parts.length === 0) return '';
  const segments = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') {
      if (strictTextOnly) return null;
      continue;
    }
    const kind = part.kind ?? part.type;
    if (kind === 'text' || (kind === undefined && typeof part.text === 'string')) {
      if (typeof part.text !== 'string') {
        if (strictTextOnly) return null;
        continue;
      }
      segments.push(normalizeLineEndings(part.text));
    } else if (strictTextOnly) {
      return null;
    } else if (kind === 'data' && part.data !== undefined) {
      try {
        segments.push('```json\n' + JSON.stringify(part.data, null, 2) + '\n```');
      } catch {
        segments.push('[structured data]');
      }
    } else if (kind === 'file' && part.file) {
      const fileName = part.file.name || part.file.uri || 'attachment';
      const mime = part.file.mimeType ? ` (${part.file.mimeType})` : '';
      segments.push(`[File: ${fileName}${mime}]`);
    }
  }
  return segments.join('\n');
}

export function extractAnswerFromResult(res) {
  if (!res || typeof res !== 'object') return '';

  // 1. Direct A2A Message result (kind === 'message' or has role + parts without status)
  if (res.kind === 'message' || (res.role === 'agent' && Array.isArray(res.parts) && !res.status)) {
    return extractTextFromParts(res.parts).trim();
  }

  // 2. Task artifacts (preferred in A2A)
  if (Array.isArray(res.artifacts) && res.artifacts.length > 0) {
    const artifactTexts = [];
    for (const artifact of res.artifacts) {
      const text = extractTextFromParts(artifact?.parts);
      if (text) artifactTexts.push(text);
    }
    const combined = artifactTexts.join('\n\n').trim();
    if (combined) return combined;
  }

  // 3. Task status.message (common for input-required, concise replies, or simple agents)
  if (res.status?.message?.parts) {
    const statusText = extractTextFromParts(res.status.message.parts).trim();
    if (statusText) return statusText;
  }

  // 4. Last agent message in Task.history
  if (Array.isArray(res.history) && res.history.length > 0) {
    const agentMsgs = res.history.filter(m => m?.role === 'agent' && Array.isArray(m?.parts));
    const last = agentMsgs.at(-1);
    if (last) {
      const historyText = extractTextFromParts(last.parts).trim();
      if (historyText) return historyText;
    }
  }

  return '';
}

export function detectProtocolFamily(card, protocolMode = 'auto') {
  if (protocolMode === 'a2a-0.3') return '0.3';
  if (protocolMode === 'a2a-1.0') return '1.0';
  if (Array.isArray(card?.supportedInterfaces)) {
    const versions = card.supportedInterfaces.filter(i => i?.protocolBinding === 'JSONRPC').map(i => i.protocolVersion);
    if (versions.includes('1.0')) return '1.0';
    if (versions.includes('0.3')) return '0.3';
    throw new A2ABoundaryError('No supported JSONRPC interface', 'UNSUPPORTED_TRANSPORT');
  }
  const versions = [];
  if (typeof card?.protocolVersion === 'string') versions.push(card.protocolVersion);
  if (Array.isArray(card?.protocolVersions)) {
    for (const v of card.protocolVersions) {
      if (typeof v === 'string') versions.push(v);
    }
  }
  if (versions.some(v => v.startsWith('0.3') || v.startsWith('0.2'))) return '0.3';
  if (versions.some(v => v.startsWith('1.'))) return '1.0';
  return '0.3';
}

export function rpcMethodsForProtocol(family) {
  if (family === '1.0') {
    return {
      send: 'SendMessage',
      stream: 'SendStreamingMessage',
      get: 'GetTask',
      cancel: 'CancelTask',
    };
  }
  return {
    send: 'message/send',
    stream: 'message/stream',
    get: 'tasks/get',
    cancel: 'tasks/cancel',
  };
}

export async function discoverAgentCard({
  endpoint,
  cardUrl = '',
  expectedCardName = '',
  authHeaders = {},
  fetcher = globalThis.fetch,
  delay = defaultDelay,
  signal,
  allowInsecureRemoteHttp = false,
}) {
  const normalizedEndpoint = normalizeEndpointUrl(endpoint, {
    label: 'A2A endpoint',
    allowInsecureRemoteHttp,
    appendTrailingSlash: true,
  });

  const candidates = [];
  if (cardUrl && typeof cardUrl === 'string' && cardUrl.trim()) {
    candidates.push(normalizeEndpointUrl(cardUrl, {
      label: 'Agent Card URL',
      allowInsecureRemoteHttp,
      appendTrailingSlash: false,
    }));
  } else {
    candidates.push(new URL('.well-known/agent-card.json', normalizedEndpoint).toString());
    candidates.push(new URL('.well-known/agent.json', normalizedEndpoint).toString());
  }

  let lastError = null;
  let card = null;
  let resolvedCardUrl = null;

  for (const candidateUrl of candidates) {
    try {
      const fetched = await withReadRetry(async () => {
        const response = await fetcher(candidateUrl, {
          method: 'GET',
          headers: { Accept: 'application/json', ...authHeaders },
          redirect: 'error',
          signal,
        });
        if (response.status === 404 && candidates.length > 1 && candidateUrl !== candidates.at(-1)) {
          return { notFoundFallback: true, card: null };
        }
        const parsed = await readBoundedJson(response, 'Agent Card', signal);
        return { notFoundFallback: false, card: parsed };
      }, { signal, delay });
      if (fetched.notFoundFallback) {
        continue;
      }
      card = fetched.card;
      resolvedCardUrl = candidateUrl;
      break;
    } catch (err) {
      lastError = err;
      if (err instanceof A2ABoundaryError && err.code === 'HTTP_404' && candidateUrl !== candidates.at(-1)) {
        continue;
      }
      throw err;
    }
  }

  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    throw lastError ?? new A2ABoundaryError('Peer Agent Card could not be retrieved', 'CARD_UNAVAILABLE');
  }

  if (expectedCardName && card.name !== expectedCardName) {
    throw new A2ABoundaryError(
      `Peer Agent Card name "${card.name ?? ''}" does not match expected "${expectedCardName}"`,
      'CARD_NAME_MISMATCH',
    );
  }

  const transport = typeof card.preferredTransport === 'string' ? card.preferredTransport.toUpperCase() : 'JSONRPC';
  if (transport !== 'JSONRPC' && transport !== 'JSON-RPC') {
    const hasJsonRpcInterface = Array.isArray(card.additionalInterfaces) &&
      card.additionalInterfaces.some(i => String(i?.transport || '').toUpperCase().replace('-', '') === 'JSONRPC');
    if (!hasJsonRpcInterface) {
      throw new A2ABoundaryError(`Peer Agent Card transport "${card.preferredTransport}" is not JSONRPC`, 'UNSUPPORTED_TRANSPORT');
    }
  }

  return {
    card,
    resolvedCardUrl,
    endpoint: normalizedEndpoint,
    capabilities: {
      streaming: Boolean(card.capabilities?.streaming),
      pushNotifications: Boolean(card.capabilities?.pushNotifications),
      stateTransitionHistory: Boolean(card.capabilities?.stateTransitionHistory),
    },
    skills: Array.isArray(card.skills) ? card.skills : [],
    securitySchemes: card.securitySchemes && typeof card.securitySchemes === 'object' ? card.securitySchemes : {},
  };
}

export function createA2AClient({
  endpoint,
  authHeaders = {},
  protocolFamily = '0.3',
  fetcher = globalThis.fetch,
  delay = defaultDelay,
  runId = 'a2a',
  pollIntervalMs = 1200,
  maxPolls = MAX_POLLS,
  onEvent = null,
}) {
  let seq = 0;
  const activeProtocol = protocolFamily;
  const v1 = activeProtocol === '1.0';
  function unwrap(result, stream = false) {
    if (!v1) return result;
    const types = { task: 'task', message: 'message', ...(stream ? {statusUpdate:'status-update', artifactUpdate:'artifact-update'} : {}) };
    const keys = Object.keys(types).filter(k => result?.[k] != null);
    const key = keys[0], value = result?.[key];
    if (keys.length !== 1 || typeof value !== 'object' || Array.isArray(value) ||
        (key === 'message' && (value.role !== 'ROLE_AGENT' || !Array.isArray(value.parts))) ||
        (key === 'task' && (!value.id || !value.status?.state))) {
      throw new A2ABoundaryError('Invalid A2A 1.0 response', 'INVALID_TASK');
    }
    return { ...value, kind: types[key] };
  }

  const nextId = (method) => `${runId}:${method}:${++seq}`;

  async function rpc(method, params, signal) {
    const id = nextId(method);
    const response = await fetcher(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeaders,
        ...(v1 ? { 'A2A-Version': '1.0' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      redirect: 'error',
      signal,
    });
    const envelope = await readBoundedJson(response, `A2A ${method}`, signal);
    if (envelope?.jsonrpc !== '2.0' || envelope?.id !== id) {
      throw new A2ABoundaryError(`A2A ${method} returned unmatched JSON-RPC 2.0 envelope`, 'RPC_MISMATCH');
    }
    if (envelope.error) {
      const code = envelope.error.code ?? 'RPC_ERROR';
      const msg = envelope.error.message || 'Unknown JSON-RPC error';
      const err = new A2ABoundaryError(`A2A ${method} error (${code}): ${msg}`, String(code));
      err.rpcCode = envelope.error.code;
      throw err;
    }
    if (envelope.result === undefined || envelope.result === null) {
      throw new A2ABoundaryError(`A2A ${method} returned empty result`, 'EMPTY_RESULT');
    }
    return envelope.result;
  }

  async function rpcWithFallback(op, params, signal) {
    const methods = rpcMethodsForProtocol(activeProtocol);
    const result = await rpc(methods[op], params, signal);
    return op === 'send' ? unwrap(result) : result;
  }

  async function streamMessage(params, signal) {
    const methods = rpcMethodsForProtocol(activeProtocol);
    const id = nextId(methods.stream);
    const response = await fetcher(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        ...authHeaders,
        ...(v1 ? { 'A2A-Version': '1.0' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: methods.stream, params }),
      redirect: 'error',
      signal,
    });

    if (!response.ok) {
      throw new A2ABoundaryError(`A2A ${methods.stream}: HTTP ${response.status}`, `HTTP_${response.status}`);
    }

    const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      // Peer returned a plain JSON-RPC response instead of SSE
      const envelope = await readBoundedJson(response, `A2A ${methods.stream}`, signal);
      if (envelope?.error) {
        const err = new A2ABoundaryError(
          `A2A ${methods.stream} error (${envelope.error.code}): ${envelope.error.message}`,
          String(envelope.error.code),
        );
        err.rpcCode = envelope.error.code;
        throw err;
      }
      return { streamed: false, result: unwrap(envelope?.result) };
    }

    if (!response.body) {
      throw new A2ABoundaryError(`A2A ${methods.stream}: empty SSE body`, 'EMPTY_RESPONSE');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let totalBytes = 0;
    let taskId = null;
    let contextId = null;
    let state = 'working';
    const artifactChunks = new Map();
    let statusMessageText = '';
    let directMessageText = '';
    let finalTask = null;

    const processEventData = async (rawData) => {
      const trimmed = rawData.trim();
      if (!trimmed || trimmed === '[DONE]') return;
      let envelope;
      try {
        envelope = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (envelope?.error) {
        const err = new A2ABoundaryError(
          `A2A stream error (${envelope.error.code}): ${envelope.error.message}`,
          String(envelope.error.code),
        );
        err.rpcCode = envelope.error.code;
        throw err;
      }
      if (v1 && (envelope?.id !== id || envelope?.jsonrpc !== '2.0')) {
        throw new A2ABoundaryError('Unmatched stream response', 'RPC_MISMATCH');
      }
      const ev = unwrap(envelope?.result ?? envelope, true);
      if (!ev || typeof ev !== 'object') return;

      if (ev.taskId && !taskId) taskId = ev.taskId;
      if (ev.id && ev.kind !== 'message' && !taskId) taskId = ev.id;
      if (ev.contextId) contextId = ev.contextId;

      if (ev.kind === 'status-update' || (ev.status && !ev.artifacts && ev.kind !== 'task')) {
        const nextState = normalizeTaskState(ev.status?.state);
        if (nextState) state = nextState;
        const msgText = extractTextFromParts(ev.status?.message?.parts);
        if (msgText) statusMessageText = msgText;
        await onEvent?.({ type: 'status', taskId, contextId, state, text: msgText, final: Boolean(ev.final) });
      } else if (ev.kind === 'artifact-update' || ev.artifact) {
        const art = ev.artifact;
        const artId = art?.artifactId || 'default';
        const chunk = extractTextFromParts(art?.parts);
        if (chunk) {
          const prev = artifactChunks.get(artId) || '';
          artifactChunks.set(artId, ev.append ? prev + chunk : chunk);
          await onEvent?.({ type: 'artifact', taskId, contextId, artifactId: artId, delta: chunk, append: Boolean(ev.append) });
        }
      } else if (ev.kind === 'message') {
        const msgText = extractTextFromParts(ev.parts);
        if (msgText) directMessageText = msgText;
        state = 'completed';
        await onEvent?.({ type: 'message', contextId, text: msgText });
      } else if (ev.kind === 'task' || (ev.id && ev.status)) {
        finalTask = ev;
        if (ev.id) taskId = ev.id;
        if (ev.contextId) contextId = ev.contextId;
        const nextState = normalizeTaskState(ev.status?.state);
        if (nextState) state = nextState;
        await onEvent?.({ type: 'task', taskId, contextId, state });
      }
    };

    try {
      for (;;) {
        signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_SSE_BYTES) {
          await reader.cancel();
          throw new A2ABoundaryError(`A2A stream exceeded ${MAX_SSE_BYTES} bytes`, 'STREAM_TOO_LARGE');
        }
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const dataLines = frame
            .split('\n')
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, ''));
          if (dataLines.length > 0) {
            await processEventData(dataLines.join('\n'));
          }
        }
      }
      if (buffer.trim()) {
        const dataLines = buffer
          .split('\n')
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).replace(/^ /, ''));
        if (dataLines.length > 0) {
          await processEventData(dataLines.join('\n'));
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (v1 && taskId && (!finalTask || A2A_ACTIVE_STATES.has(normalizeTaskState(finalTask.status?.state)))) {
      finalTask = await rpcWithFallback('get', {id: taskId}, signal);
      if (finalTask?.id !== taskId) throw new A2ABoundaryError('Stream identity mismatch', 'TASK_ID_MISMATCH');
    }
    if (finalTask) {
      return { streamed: true, result: finalTask, taskId, contextId, state };
    }

    const artifacts = [...artifactChunks.entries()].map(([artifactId, text]) => ({
      artifactId,
      parts: [{ kind: 'text', text }],
    }));
    const synthesized = {
      id: taskId,
      contextId,
      status: {
        state,
        ...(statusMessageText ? { message: { role: 'agent', parts: [{ kind: 'text', text: statusMessageText }] } } : {}),
      },
      ...(artifacts.length > 0 ? { artifacts } : {}),
    };
    if (directMessageText && !artifacts.length && !statusMessageText) {
      return {
        streamed: true,
        result: { kind: 'message', role: 'agent', contextId, parts: [{ kind: 'text', text: directMessageText }] },
        taskId,
        contextId,
        state: 'completed',
      };
    }
    return { streamed: true, result: synthesized, taskId, contextId, state };
  }

  async function cancelTask(taskId) {
    if (!taskId) return false;
    try {
      const cancelSignal = AbortSignal.timeout(5000);
      await rpcWithFallback('cancel', { id: taskId }, cancelSignal);
      return true;
    } catch {
      return false;
    }
  }

  async function sendAndAwait({
    message,
    useStreaming = false,
    signal,
    onTaskCreated = null,
  }) {
    const sendParams = v1 ? {
      message: { ...message, role: 'ROLE_USER', parts: message.parts.map(({kind, ...part}) => {
        if (typeof part.text !== 'string' || (kind && kind !== 'text')) {
          throw new A2ABoundaryError('Expected text part', 'INVALID_PART');
        }
        return part;
      }) },
      configuration: { returnImmediately: true },
    } : {
      message,
      configuration: { blocking: false },
    };

    let currentResult = null;
    let taskId = null;
    let contextId = message.contextId || null;

    if (useStreaming) {
      try {
        const streamed = await streamMessage(sendParams, signal);
        currentResult = streamed.result;
        taskId = streamed.taskId || currentResult?.id || null;
        contextId = streamed.contextId || currentResult?.contextId || contextId;
        if (taskId) await onTaskCreated?.(taskId, contextId);
      } catch (err) {
        // Fallback to polling if peer doesn't implement streaming (-32601 or HTTP 404/405/501)
        const canFallback =
          err?.rpcCode === -32601 ||
          err?.code === 'HTTP_404' ||
          err?.code === 'HTTP_405' ||
          err?.code === 'HTTP_501';
        if (!canFallback) throw err;
        await onEvent?.({ type: 'fallback', reason: err.message });
        currentResult = null;
      }
    }

    if (!currentResult) {
      currentResult = await rpcWithFallback('send', sendParams, signal);
      // Direct Message reply (synchronous)
      if (currentResult.kind === 'message' || (currentResult.role === 'agent' && Array.isArray(currentResult.parts) && !currentResult.status)) {
        return {
          kind: 'message',
          state: 'completed',
          taskId: null,
          contextId: currentResult.contextId || contextId,
          answer: extractAnswerFromResult(currentResult),
          raw: currentResult,
        };
      }
      taskId = currentResult.id || null;
      contextId = currentResult.contextId || contextId;
      if (taskId) await onTaskCreated?.(taskId, contextId);
    }

    // Direct Message from stream
    if (currentResult.kind === 'message' || (currentResult.role === 'agent' && Array.isArray(currentResult.parts) && !currentResult.status)) {
      return {
        kind: 'message',
        state: 'completed',
        taskId: null,
        contextId: currentResult.contextId || contextId,
        answer: extractAnswerFromResult(currentResult),
        raw: currentResult,
      };
    }

    let state = normalizeTaskState(currentResult?.status?.state);
    if (!taskId && !state) {
      throw new A2ABoundaryError('A2A peer returned neither a Message nor a valid Task', 'INVALID_TASK');
    }

    // If streaming ended while task is still active, or message/send returned submitted/working, poll tasks/get
    let polls = 0;
    while (A2A_ACTIVE_STATES.has(state) && taskId && polls < maxPolls) {
      await delay(pollIntervalMs, undefined, { signal });
      const polled = await withReadRetry(
        () => rpcWithFallback('get', { id: taskId }, signal),
        { signal, delay },
      );
      polls += 1;
      if (polled?.id && polled.id !== taskId) {
        throw new A2ABoundaryError('A2A task identity changed while polling', 'TASK_ID_MISMATCH');
      }
      currentResult = polled;
      contextId = polled.contextId || contextId;
      const nextState = normalizeTaskState(polled?.status?.state);
      if (nextState && nextState !== state) {
        state = nextState;
        await onEvent?.({ type: 'status', taskId, contextId, state });
      } else if (nextState) {
        state = nextState;
      }
    }

    if (A2A_ACTIVE_STATES.has(state)) {
      throw new A2ABoundaryError(`A2A task exceeded maximum polling attempts (${maxPolls})`, 'MAX_POLLS_EXCEEDED');
    }

    if (!A2A_TERMINAL_STATES.has(state)) {
      throw new A2ABoundaryError(`A2A returned unsupported task state "${state || 'missing'}"`, 'UNSUPPORTED_STATE');
    }

    return {
      kind: 'task',
      state,
      taskId,
      contextId: currentResult.contextId || contextId,
      answer: extractAnswerFromResult(currentResult),
      raw: currentResult,
    };
  }

  return {
    rpc,
    rpcWithFallback,
    streamMessage,
    sendAndAwait,
    cancelTask,
  };
}
