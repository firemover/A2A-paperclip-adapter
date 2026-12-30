import { setTimeout as wait } from 'node:timers/promises';
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
const durableChild = Symbol('durable-comment-child');
const _q = new URL(import.meta.url).search;
const { processDurableComments, probeCommentJournal } = await import(`./durable-comment-wakes.mjs${_q}`);
const {
  A2ABoundaryError,
  buildAuthHeaders,
  canonicalCompareUrl,
  createA2AClient,
  detectProtocolFamily,
  discoverAgentCard,
  normalizeEndpointUrl,
  normalizeLineEndings,
  readBoundedJson,
} = await import(`./a2a-client.mjs${_q}`);
const {
  buildPaperclipMetadata,
  buildSourceAttribution,
  executePaperclipActions,
  extractPaperclipActions,
  extractRuntimeSkills,
  extractUsageAndCost,
  formatContextBlock,
  gatherPaperclipContext,
  listA2ASkills,
  readInstructionsBundle,
  syncA2ASkills,
} = await import(`./paperclip-bridge.mjs${_q}`);

export const ADAPTER_TYPE = 'a2a_agent';
export const ADAPTER_LABEL = 'A2A Agent (Universal)';
const DEFAULT_PAPERCLIP_API = 'http://127.0.0.1:3100/api';
const DEFAULT_TIMEOUT_SEC = 300;
const DEFAULT_POLL_INTERVAL_MS = 1200;
const MAX_ANSWER_CHARS = 48000;

const ISSUE_WAKE_REASONS = new Set([
  'issue_assigned',
  'issue_commented',
  'issue_mentioned',
  'issue_reopened_via_comment',
]);

const COMMENT_WAKE_REASONS = new Set([
  'issue_commented',
  'issue_mentioned',
  'issue_reopened_via_comment',
]);

function readString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readBool(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
  }
  return fallback;
}

function readPositiveNumber(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(n, max);
}

function readOptionalInt(value, { min = 1 } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return undefined;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < min) return undefined;
  return n;
}

function parseListField(value) {
  if (Array.isArray(value)) {
    return value.map(x => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  }
  return [];
}

function parseExtraHeaders(value) {
  if (!value) return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new A2ABoundaryError('extraHeaders must be a JSON object', 'INVALID_CONFIG');
      }
      return parsed;
    } catch (err) {
      if (err instanceof A2ABoundaryError) throw err;
      throw new A2ABoundaryError('extraHeaders must be valid JSON', 'INVALID_CONFIG');
    }
  }
  return {};
}

export function getConfigSchema() {
  return {
    fields: [
      {
        key: 'endpoint',
        label: 'A2A Endpoint URL',
        type: 'text',
        required: true,
        group: 'Connection',
        hint: 'Base URL of the A2A agent (e.g. http://127.0.0.1:18800/ or https://agent.example.com/a2a/). Remote endpoints require HTTPS unless dev override is enabled.',
      },
      {
        key: 'cardUrl',
        label: 'Agent Card URL (optional)',
        type: 'text',
        group: 'Connection',
        hint: 'Override /.well-known/agent-card.json if the Agent Card is served at a custom path or proxy URL.',
      },
      {
        key: 'expectedCardName',
        label: 'Expected Agent Card Name (optional)',
        type: 'text',
        group: 'Connection',
        hint: 'Pin the expected Agent Card name. When set, dispatch fails closed if the card name does not match.',
      },
      {
        key: 'authType',
        label: 'Authentication',
        type: 'select',
        default: 'none',
        group: 'Authentication',
        options: [
          { value: 'none', label: 'None' },
          { value: 'bearer', label: 'Bearer Token' },
          { value: 'basic', label: 'HTTP Basic' },
          { value: 'api_key', label: 'API Key Header' },
        ],
        hint: 'Credentials sent to the A2A agent. Paperclip JWT is never forwarded to external A2A agents.',
      },
      {
        key: 'authToken',
        label: 'Auth Token / Password / API Key',
        type: 'text',
        group: 'Authentication',
        meta: { secret: true },
        hint: 'Secret credential for Bearer, Basic password, or API Key auth.',
      },
      {
        key: 'authUsername',
        label: 'Basic Auth Username (optional)',
        type: 'text',
        group: 'Authentication',
        hint: 'Used only when Authentication is HTTP Basic. Defaults to "paperclip".',
      },
      {
        key: 'authHeaderName',
        label: 'API Key Header Name',
        type: 'text',
        default: 'X-API-Key',
        group: 'Authentication',
        hint: 'Header name used when Authentication is API Key Header.',
      },
      {
        key: 'protocolMode',
        label: 'A2A Protocol Version',
        type: 'select',
        default: 'auto',
        group: 'Protocol & Execution',
        options: [
          { value: 'auto', label: 'Auto-detect from Agent Card' },
          { value: 'a2a-0.3', label: 'A2A v0.3 JSON-RPC' },
          { value: 'a2a-1.0', label: 'A2A v1.0 JSON-RPC' },
        ],
      },
      {
        key: 'transportMode',
        label: 'Transport Mode',
        type: 'select',
        default: 'auto',
        group: 'Protocol & Execution',
        options: [
          { value: 'auto', label: 'Auto (SSE streaming if supported, else polling)' },
          { value: 'streaming', label: 'Prefer SSE Streaming (message/stream)' },
          { value: 'polling', label: 'Polling only (message/send + tasks/get)' },
        ],
      },
      {
        key: 'sessionStrategy',
        label: 'Session Continuity',
        type: 'select',
        default: 'issue',
        group: 'Protocol & Execution',
        options: [
          { value: 'issue', label: 'Per Issue (reuse A2A contextId across comments)' },
          { value: 'agent', label: 'Per Agent (shared A2A contextId)' },
          { value: 'run', label: 'Per Run (fresh A2A context every run)' },
        ],
      },
      {
        key: 'wakeMode',
        label: 'Wake Triggers',
        type: 'select',
        default: 'issues',
        group: 'Protocol & Execution',
        options: [
          { value: 'issues', label: 'Issue assignments & comments' },
          { value: 'assigned_only', label: 'Issue assignments only' },
          { value: 'all', label: 'All wakes (including manual & scheduled)' },
        ],
      },
      {
        key: 'completeStatus',
        label: 'Issue Status on Reply',
        type: 'select',
        default: 'in_review',
        group: 'Protocol & Execution',
        options: [
          { value: 'in_review', label: 'In Review (recommended for human review)' },
          { value: 'done', label: 'Done' },
          { value: 'unchanged', label: 'Keep unchanged' },
        ],
        hint: 'Status to set on the Paperclip issue after posting a completed A2A answer (unless the agent sets status explicitly via paperclip-actions).',
      },
      {
        key: 'paperclipAccessMode',
        label: 'Paperclip Capabilities Mode',
        type: 'select',
        default: 'actions',
        group: 'Paperclip Capabilities',
        options: [
          { value: 'actions', label: 'Full Context + Structured Actions (recommended, JWT stays local)' },
          { value: 'full_api', label: 'Full Live Paperclip API + MCP + Actions (for trusted autonomous agents)' },
          { value: 'text_only', label: 'Text-only reply (strict minimal mode)' },
        ],
        hint: 'Controls how the A2A agent uses Paperclip features (subtasks, documents, work products, status updates, approvals, team delegation, live API/MCP).',
      },
      {
        key: 'includeCompanyContext',
        label: 'Include Company & Thread Context',
        type: 'toggle',
        default: true,
        group: 'Paperclip Capabilities',
        hint: 'Provide team roster, active projects/goals, issue documents, work products, and recent comments to the A2A agent.',
      },
      {
        key: 'timeoutSec',
        label: 'Timeout (seconds)',
        type: 'number',
        default: DEFAULT_TIMEOUT_SEC,
        group: 'Protocol & Execution',
      },
      {
        key: 'pollIntervalMs',
        label: 'Poll Interval (ms)',
        type: 'number',
        default: DEFAULT_POLL_INTERVAL_MS,
        group: 'Protocol & Execution',
      },
      {
        key: 'instructions',
        label: 'System Instructions (optional)',
        type: 'textarea',
        group: 'Prompt & Safety',
        hint: 'Stable role or safety instructions prepended to briefs sent to this A2A agent.',
      },
      {
        key: 'neutralizeMentions',
        label: 'Neutralize @mentions in replies',
        type: 'toggle',
        default: true,
        group: 'Prompt & Safety',
        hint: 'Replaces @ with ＠ in posted issue comments to prevent unintended agent mention loops.',
      },
      {
        key: 'allowInsecureRemoteHttp',
        label: 'Allow remote HTTP (dev only)',
        type: 'toggle',
        default: false,
        group: 'Advanced',
        hint: 'Unsafe dev-only override allowing plain HTTP for non-loopback A2A or Paperclip URLs.',
      },
      {
        key: 'paperclipApiUrl',
        label: 'Paperclip API URL (optional)',
        type: 'text',
        group: 'Advanced',
        hint: 'Override local Paperclip API base URL (defaults to http://127.0.0.1:3100/api).',
      },
      {
        key: 'extraHeaders',
        label: 'Extra Headers (JSON)',
        type: 'textarea',
        group: 'Advanced',
        hint: 'Optional JSON object of additional non-secret HTTP headers sent to the A2A agent.',
      },
      {
        key: 'receiptTexts',
        label: 'Ignored Receipt Texts (one per line)',
        type: 'textarea',
        group: 'Advanced',
        hint: 'Exact transport acknowledgement strings rejected as non-answers.',
      },
      {
        key: 'receiptPrefixes',
        label: 'Ignored Receipt Prefixes (one per line)',
        type: 'textarea',
        group: 'Advanced',
        hint: 'Response prefixes rejected as non-answers.',
      },
      {
        key: 'commentJournalPath',
        label: 'Durable Comment Journal Path (optional)',
        type: 'text',
        group: 'Advanced',
        hint: 'Absolute path to a shared pre-initialized SQLite journal for durable coalesced comment wakes (requires Python 3 and commentCutover).',
      },
      {
        key: 'commentCutover',
        label: 'Durable Comment Journal Cutover (ISO 8601)',
        type: 'text',
        group: 'Advanced',
        hint: 'Explicit ISO 8601 timestamp with timezone matching the initialized journal cutover (e.g. 2026-12-22T00:00:00Z).',
      },
      {
        key: 'commentLeaseSec',
        label: 'Durable Comment Lease (seconds, optional)',
        type: 'number',
        group: 'Advanced',
        hint: 'Issue lock lease duration. Automatically raised to at least max(300, timeoutSec + 60).',
      },
      {
        key: 'commentMaxAttempts',
        label: 'Durable Comment Max Attempts (optional)',
        type: 'number',
        group: 'Advanced',
        hint: 'Pre-dispatch retry limit per queued comment/assignment before quarantine (default: 3).',
      },
    ],
  };
}

export const sessionCodec = {
  deserialize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const contextId = readString(raw.contextId);
    const taskId = readString(raw.taskId);
    const issueId = readString(raw.issueId);
    const endpoint = readString(raw.endpoint);
    const strategy = readString(raw.strategy);
    const agentCardName = readString(raw.agentCardName);
    if (!contextId && !taskId) return null;
    return {
      ...(contextId ? { contextId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(issueId ? { issueId } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(strategy ? { strategy } : {}),
      ...(agentCardName ? { agentCardName } : {}),
    };
  },
  serialize(params) {
    return this.deserialize(params);
  },
  getDisplayId(params) {
    if (!params) return null;
    return readString(params.contextId) ?? readString(params.taskId);
  },
};

export function normalizeAdapterConfig(rawConfig = {}) {
  const cfg = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  const allowInsecureRemoteHttp = readBool(cfg.allowInsecureRemoteHttp, false);
  const endpoint = normalizeEndpointUrl(cfg.endpoint, {
    label: 'A2A endpoint',
    allowInsecureRemoteHttp,
    appendTrailingSlash: true,
  });
  const cardUrl = readString(cfg.cardUrl)
    ? normalizeEndpointUrl(cfg.cardUrl, {
        label: 'Agent Card URL',
        allowInsecureRemoteHttp,
        appendTrailingSlash: false,
      })
    : '';
  const authType = ['none', 'bearer', 'basic', 'api_key'].includes(cfg.authType) ? cfg.authType : 'none';
  const extraHeaders = parseExtraHeaders(cfg.extraHeaders);
  const authHeaders = buildAuthHeaders({
    authType,
    authToken: cfg.authToken,
    authUsername: cfg.authUsername,
    authHeaderName: cfg.authHeaderName,
    extraHeaders,
  });

  const protocolMode = ['auto', 'a2a-0.3', 'a2a-1.0'].includes(cfg.protocolMode) ? cfg.protocolMode : 'auto';
  const transportMode = ['auto', 'streaming', 'polling'].includes(cfg.transportMode) ? cfg.transportMode : 'auto';
  const sessionStrategy = ['issue', 'agent', 'run'].includes(cfg.sessionStrategy) ? cfg.sessionStrategy : 'issue';
  const wakeMode = ['issues', 'assigned_only', 'all'].includes(cfg.wakeMode) ? cfg.wakeMode : 'issues';
  const completeStatus = ['in_review', 'done', 'unchanged'].includes(cfg.completeStatus) ? cfg.completeStatus : 'in_review';
  const paperclipAccessMode = ['actions', 'full_api', 'text_only'].includes(cfg.paperclipAccessMode) ? cfg.paperclipAccessMode : 'actions';
  const includeCompanyContext = readBool(cfg.includeCompanyContext, true);
  const timeoutSec = readPositiveNumber(cfg.timeoutSec, DEFAULT_TIMEOUT_SEC, { min: 5, max: 3600 });
  const pollIntervalMs = readPositiveNumber(cfg.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS, { min: 100, max: 30000 });
  const expectedCardName = readString(cfg.expectedCardName) || '';
  const instructions = typeof cfg.instructions === 'string' ? cfg.instructions.trim() : '';
  const neutralizeMentions = readBool(cfg.neutralizeMentions, true);
  const commentJournalPath = readString(cfg.commentJournalPath) || '';
  const commentCutover = readString(cfg.commentCutover) || '';
  const rawCommentLeaseSec = readOptionalInt(cfg.commentLeaseSec, { min: 1 });
  const commentLeaseSec = rawCommentLeaseSec !== undefined
    ? Math.max(300, timeoutSec + 60, rawCommentLeaseSec)
    : undefined;
  const commentMaxAttempts = readOptionalInt(cfg.commentMaxAttempts, { min: 1 });
  const commentLockWaitSteps = readOptionalInt(cfg.commentLockWaitSteps, { min: 0 });
  const commentLockPollMs = readOptionalInt(cfg.commentLockPollMs, { min: 1 });
  if ((commentJournalPath || commentCutover) && (!isAbsolute(commentJournalPath) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(commentCutover) || !Number.isFinite(Date.parse(commentCutover)))) {
    throw new A2ABoundaryError('Comment journal requires an absolute path and an explicit ISO 8601 cutover with timezone', 'INVALID_CONFIG');
  }
  const paperclipApiRaw = readString(cfg.paperclipApiUrl) ||
    readString(process.env.PAPERCLIP_API_URL) ||
    readString(process.env.CONTINUUM_PAPERCLIP_API_URL) ||
    DEFAULT_PAPERCLIP_API;
  let paperclipApiUrl = normalizeEndpointUrl(paperclipApiRaw, {
    label: 'Paperclip API URL',
    allowInsecureRemoteHttp,
    appendTrailingSlash: false,
  }).replace(/\/$/, '');
  if (!paperclipApiUrl.endsWith('/api')) {
    paperclipApiUrl += '/api';
  }

  return {
    endpoint,
    cardUrl,
    expectedCardName,
    authType,
    authHeaders,
    protocolMode,
    transportMode,
    sessionStrategy,
    wakeMode,
    completeStatus,
    paperclipAccessMode,
    includeCompanyContext,
    timeoutSec,
    pollIntervalMs,
    instructions,
    neutralizeMentions,
    commentJournalPath,
    commentCutover,
    ...(commentLeaseSec !== undefined ? { commentLeaseSec } : {}),
    ...(commentMaxAttempts !== undefined ? { commentMaxAttempts } : {}),
    ...(commentLockWaitSteps !== undefined ? { commentLockWaitSteps } : {}),
    ...(commentLockPollMs !== undefined ? { commentLockPollMs } : {}),
    allowInsecureRemoteHttp,
    paperclipApiUrl,
    receiptTexts: parseListField(cfg.receiptTexts),
    receiptPrefixes: parseListField(cfg.receiptPrefixes),
  };
}

function makeResult(exitCode, summary, extra = {}) {
  return {
    exitCode,
    signal: null,
    timedOut: false,
    summary,
    errorMessage: null,
    ...extra,
  };
}

function sanitizeReplyText(text, neutralizeMentions) {
  let cleaned = normalizeLineEndings(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim();
  if (neutralizeMentions) {
    cleaned = cleaned.replace(/@/g, '＠');
  }
  return cleaned;
}

function isReceiptOrEcho(answer, sentText, briefText, receiptTexts, receiptPrefixes) {
  const normAnswer = normalizeLineEndings(answer).trim();
  if (!normAnswer) return true;
  if (/^pong[.!]?$/i.test(normAnswer)) return true;
  if (sentText && normAnswer === normalizeLineEndings(sentText).trim()) return true;
  if (briefText && normAnswer === normalizeLineEndings(briefText).trim()) return true;
  if (receiptTexts.some(r => normAnswer === normalizeLineEndings(r).trim())) return true;
  if (receiptPrefixes.some(p => normAnswer.startsWith(normalizeLineEndings(p).trim()))) return true;
  return false;
}

function resolveSessionContextId(runtime, config, issueId) {
  if (config.sessionStrategy === 'run') return null;
  const params = sessionCodec.deserialize(runtime?.sessionParams);
  if (!params?.contextId) return null;
  if (params.endpoint && canonicalCompareUrl(params.endpoint) !== canonicalCompareUrl(config.endpoint)) {
    return null;
  }
  if (config.sessionStrategy === 'issue') {
    if (!issueId || params.issueId !== issueId) return null;
  }
  return params.contextId;
}

function buildAssignmentPrompt({ issue, instructions }) {
  const parts = [];
  if (instructions) parts.push(instructions);
  const header = [
    issue.identifier ? `Issue: ${issue.identifier}` : null,
    issue.title ? `Title: ${issue.title}` : null,
  ].filter(Boolean).join('\n');
  if (header) parts.push(header);
  const desc = typeof issue.description === 'string' ? issue.description.trim() : '';
  if (desc) parts.push(desc);
  return parts.join('\n\n').trim();
}

function buildCommentPrompt({ issue, comment, instructions, hasExistingContext }) {
  const parts = [];
  if (!hasExistingContext && instructions) parts.push(instructions);
  if (!hasExistingContext) {
    const header = [
      issue.identifier ? `Issue: ${issue.identifier}` : null,
      issue.title ? `Title: ${issue.title}` : null,
    ].filter(Boolean).join('\n');
    if (header) parts.push(header);
    const desc = typeof issue.description === 'string' ? issue.description.trim() : '';
    if (desc) parts.push(`Original issue description:\n${desc}`);
  }
  const commentBody = typeof comment?.body === 'string' ? comment.body.trim() : '';
  parts.push(`New comment:\n${commentBody}`);
  return parts.join('\n\n').trim();
}

export function createA2AAdapter({
  fetcher = globalThis.fetch,
  delay = wait,
  clock = Date.now,
  defaultConfig = {},
} = {}) {
  const adapter = {
    type: ADAPTER_TYPE,
    label: ADAPTER_LABEL,
    supportsLocalAgentJwt: true,
    supportsInstructionsBundle: true,
    instructionsPathKey: 'instructionsFilePath',
    listSkills: listA2ASkills,
    syncSkills: syncA2ASkills,
    models: [],
    sessionCodec,
    getConfigSchema,
    agentConfigurationDoc:
      'Universal full-capability Paperclip adapter for any AI agent implementing the Agent2Agent (A2A) JSON-RPC protocol (v0.3 / v1.0). Supports Agent Card discovery, SSE streaming + polling, Bearer/Basic/API-Key auth, multi-turn contextId sessions, AGENTS.md instructions bundle, Paperclip Skills injection, full company/issue/document context, structured Paperclip Actions (subtasks, documents, work products, approvals, status/assignee updates), optional live Paperclip API + MCP access, usage/cost reporting, and cancellation.',

    async onHireApproved(payload, adapterConfig = {}) {
      try {
        const config = normalizeAdapterConfig({ ...defaultConfig, ...adapterConfig });
        const signal = AbortSignal.timeout(15000);
        const discovered = await discoverAgentCard({
          endpoint: config.endpoint,
          cardUrl: config.cardUrl,
          expectedCardName: config.expectedCardName,
          protocolMode: config.protocolMode,
          authHeaders: config.authHeaders,
          fetcher,
          delay,
          signal,
          allowInsecureRemoteHttp: config.allowInsecureRemoteHttp,
        });
        const client = createA2AClient({
          endpoint: discovered.rpcEndpoint || config.endpoint,
          authHeaders: config.authHeaders,
          protocolFamily: discovered.protocolFamily || detectProtocolFamily(discovered.card, config.protocolMode),
          tenant: discovered.tenant || '',
          fetcher,
          delay,
          runId: `hire-${payload.agentId}`,
        });
        await client.sendAndAwait({
          message: {
            role: 'user',
            messageId: `hire-${payload.sourceId || payload.agentId}`,
            parts: [{ kind: 'text', text: payload.message || `You have been approved and hired as "${payload.agentName}" in Paperclip company ${payload.companyId}.` }],
            metadata: { paperclip: { event: 'hire_approved', ...payload } },
          },
          useStreaming: false,
          signal,
        });
        return { ok: true, detail: { endpoint: config.endpoint, peer: discovered.card.name } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    async testEnvironment(ctx = {}) {
      const checks = [];
      const merged = { ...defaultConfig, ...(ctx.config || {}) };
      let config;
      try {
        config = normalizeAdapterConfig(merged);
        checks.push({
          code: 'a2a-config',
          level: 'info',
          message: `Configured A2A endpoint ${config.endpoint} (auth: ${config.authType}, transport: ${config.transportMode}, protocol: ${config.protocolMode}).`,
        });
      } catch (err) {
        checks.push({
          code: 'a2a-config',
          level: 'error',
          message: err instanceof Error ? err.message : 'Invalid A2A adapter configuration',
          hint: 'Set a valid A2A endpoint URL and auth configuration in the agent settings.',
        });
        return {
          adapterType: ADAPTER_TYPE,
          status: 'fail',
          checks,
          testedAt: new Date().toISOString(),
        };
      }

      try {
        const signal = AbortSignal.timeout(8000);
        const discovered = await discoverAgentCard({
          endpoint: config.endpoint,
          cardUrl: config.cardUrl,
          expectedCardName: config.expectedCardName,
          protocolMode: config.protocolMode,
          authHeaders: config.authHeaders,
          fetcher,
          delay,
          signal,
          allowInsecureRemoteHttp: config.allowInsecureRemoteHttp,
        });
        const { card, capabilities, skills, securitySchemes } = discovered;
        const family = discovered.protocolFamily || detectProtocolFamily(card, config.protocolMode);
        checks.push({
          code: 'a2a-agent-card',
          level: 'info',
          message: `Connected to A2A agent "${card.name || 'Unnamed'}" (v${card.version || '?'}, protocol ${discovered.selectedInterface?.protocolVersion || card.protocolVersion || family}, streaming: ${capabilities.streaming ? 'yes' : 'no'}, skills: ${skills.length}).`,
        });

        if (discovered.crossOriginInterfaceUrl) {
          checks.push({
            code: 'a2a-card-url-diff',
            level: 'info',
            message: `Agent Card interface advertises cross-origin URL ${discovered.crossOriginInterfaceUrl}; keeping configured endpoint ${config.endpoint} to preserve credential isolation.`,
            hint: 'This is normal behind a tunnel/proxy; credentials and RPC traffic stay pinned to your configured origin.',
          });
        } else if (card.url) {
          try {
            if (canonicalCompareUrl(card.url) !== canonicalCompareUrl(config.endpoint)) {
              checks.push({
                code: 'a2a-card-url-diff',
                level: 'info',
                message: `Agent Card advertises URL ${card.url}, while adapter is configured for ${config.endpoint}.`,
                hint: 'This is normal behind a tunnel/proxy; requests will still go to your configured endpoint.',
              });
            }
          } catch {
            checks.push({
              code: 'a2a-card-url-invalid',
              level: 'warn',
              message: `Agent Card url "${card.url}" is not a valid absolute URL.`,
            });
          }
        }

        const schemeKeys = Object.keys(securitySchemes);
        if (schemeKeys.length > 0 && config.authType === 'none') {
          checks.push({
            code: 'a2a-auth-hint',
            level: 'info',
            message: `Agent Card declares securitySchemes (${schemeKeys.join(', ')}), while adapter auth is set to "none".`,
            hint: 'If the agent rejects unauthenticated requests, configure Authentication in agent settings.',
          });
        }
      } catch (err) {
        checks.push({
          code: 'a2a-agent-card',
          level: 'error',
          message: err instanceof Error ? err.message : 'Failed to fetch A2A Agent Card',
          hint: 'Verify the A2A agent is running and serves /.well-known/agent-card.json or /.well-known/agent.json.',
        });
      }

      if (config.commentJournalPath) {
        try {
          const probe = await probeCommentJournal({
            path: config.commentJournalPath,
            cutover: config.commentCutover,
          });
          checks.push({
            code: 'a2a-comment-journal',
            level: 'info',
            message: `Durable comment journal verified at ${config.commentJournalPath} (open issues: ${probe.openCount}).`,
          });
        } catch (err) {
          checks.push({
            code: 'a2a-comment-journal',
            level: 'error',
            message: err instanceof Error ? err.message : 'Durable comment journal check failed',
            hint: 'Initialize the SQLite journal with "node bin/install.mjs init-journal --path <abs-path> --cutover <iso8601>" and ensure python3 is installed.',
          });
        }
      }

      const status = checks.some(c => c.level === 'error')
        ? 'fail'
        : checks.some(c => c.level === 'warn')
          ? 'warn'
          : 'pass';

      return {
        adapterType: ADAPTER_TYPE,
        status,
        checks,
        testedAt: new Date().toISOString(),
      };
    },

    async execute(ctx) {
      const log = async (line, stream = 'stdout') => {
        try {
          await ctx.onLog?.(stream, line.endsWith('\n') ? line : line + '\n');
        } catch {
          // logging must not crash execution
        }
      };

      const wakeReason = readString(ctx.context?.wakeReason) || 'manual';
      const issueId = readString(ctx.context?.issueId) || readString(ctx.context?.taskId);
      const wakeCommentId = readString(ctx.context?.commentId) || readString(ctx.context?.wakeCommentId);

      let config;
      try {
        config = normalizeAdapterConfig({ ...defaultConfig, ...(ctx.config || {}) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid A2A configuration';
        await log(`[a2a:event] type=error data=${JSON.stringify({ message: msg })}`);
        return makeResult(1, 'A2A adapter configuration is invalid', {
          errorMessage: msg,
          errorFamily: 'configuration',
        });
      }

      // Silent no-op helper: exit 0, empty summary, and awaited onLog entry.
      // Paperclip's heartbeat finalizer publishes any non-empty resultJson.summary
      // as an issue comment (legacy_adapter_summary_compatibility), so no-op reasons
      // must stay in the run log and never on the issue thread.
      const silentNoop = async (reason) => {
        await log(`[a2a] ${reason}`);
        return makeResult(0, '');
      };
      const explicitWakeIds = [ctx.context?.commentId, ctx.context?.wakeCommentId, ...(Array.isArray(ctx.context?.wakeCommentIds) ? ctx.context.wakeCommentIds : [])].filter(id => typeof id === 'string');
      const hasExplicitCommentIds = explicitWakeIds.length > 0;
      const recoveryWake = wakeReason === 'a2a_journal_recovery';
      if (recoveryWake && !ctx[durableChild] && (!config.commentJournalPath || !issueId || hasExplicitCommentIds)) {
        return makeResult(1, 'Invalid recovery wake', { errorMessage: 'Recovery requires a journal and issue binding, without comment IDs' });
      }
      if (config.commentJournalPath && !ctx[durableChild] && (recoveryWake || ((config.wakeMode !== 'assigned_only' || wakeReason === 'issue_assigned') && (config.wakeMode !== 'issues' || ISSUE_WAKE_REASONS.has(wakeReason) || (wakeReason === 'manual' && issueId) || hasExplicitCommentIds)))) {
        try {
          // Assignment is an independent wake component and must not disappear
          // when Paperclip coalesces comment IDs into it. A recovery or other
          // unrelated primary reason may still carry coalesced comment IDs.
          const wakeIds = explicitWakeIds;
          const dispatchHook = (callback) => (typeof callback === 'function'
            ? { onDispatch: () => { callback(); ctx.onDispatch?.(); } }
            : {});
          const commentsResult = await processDurableComments({
            ctx, config, issueId, wakeReason, fetcher, readBoundedJson, log, clock,
            isAssignmentWake: wakeReason === 'issue_assigned',
            executeAssignment: (hooks = {}) => adapter.execute({
              ...ctx,
              ...dispatchHook(hooks.onDispatch),
              runtime: hooks.sessionParams ? { ...ctx.runtime, sessionParams: hooks.sessionParams } : ctx.runtime,
              context: { ...ctx.context, wakeReason: 'issue_assigned' },
              [durableChild]: { assignment: true, wakeIds },
            }),
            executeOne: (commentId, verifiedComment, sessionParams, onDispatch) => adapter.execute({
              ...ctx,
              ...dispatchHook(onDispatch),
              [durableChild]: { commentId, wakeIds },
              context: { ...ctx.context, wakeReason: 'issue_commented', commentId, wakeCommentId: commentId, wakeCommentIds: [commentId], ...(verifiedComment ? { verifiedComment } : {}) },
              runtime: sessionParams ? { ...ctx.runtime, sessionParams } : ctx.runtime,
            }),
          });
          if (commentsResult) return commentsResult;
          if (recoveryWake) return makeResult(1, 'Recovery wake did not enter journal processing');
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          await log(`[a2a:event] type=error data=${JSON.stringify({ message: reason })}`, 'stderr');
          return makeResult(1, 'Comment wake processing failed', { errorMessage: reason });
        }
      }
      if (config.wakeMode === 'assigned_only' && wakeReason !== 'issue_assigned') {
        return await silentNoop(`No external work: wakeReason "${wakeReason}" ignored in assigned_only mode`);
      }
      if (config.wakeMode === 'issues' && !ISSUE_WAKE_REASONS.has(wakeReason) && !(wakeReason === 'manual' && issueId)) {
        const carriesComment = wakeCommentId || (Array.isArray(ctx.context?.wakeCommentIds) && ctx.context.wakeCommentIds.some(id => readString(id)));
        const detail = carriesComment ? '; comment identifiers present, possible coalesced comment requires investigation' : '';
        return await silentNoop(`No external work: wakeReason "${wakeReason}" ignored in issues mode${detail}`);
      }

      let activeTaskId = null;
      let dispatched = false;
      let cancelListener = null;
      let cancelPromise = null;
      let timeoutSignal = null;
      let activeRpcEndpoint = config.endpoint;
      let activeProtocolFamily = config.protocolMode === 'a2a-1.0' ? '1.0' : '0.3';
      let activeRpcTenant = '';

      try {
        if (typeof ctx.onCancellationReady === 'function') {
          await ctx.onCancellationReady();
        }
        ctx.signal?.throwIfAborted();

        timeoutSignal = AbortSignal.timeout(config.timeoutSec * 1000);
        const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;

        await log(`[a2a] Discovering Agent Card at ${config.cardUrl || config.endpoint}`);
        const discovered = await discoverAgentCard({
          endpoint: config.endpoint,
          cardUrl: config.cardUrl,
          expectedCardName: config.expectedCardName,
          protocolMode: config.protocolMode,
          authHeaders: config.authHeaders,
          fetcher,
          delay,
          signal,
          allowInsecureRemoteHttp: config.allowInsecureRemoteHttp,
        });

        const agentCardName = discovered.card.name || 'A2A Agent';
        const protocolFamily = discovered.protocolFamily || detectProtocolFamily(discovered.card, config.protocolMode);
        const rpcEndpoint = discovered.rpcEndpoint || config.endpoint;
        const rpcTenant = discovered.tenant || '';
        activeRpcEndpoint = rpcEndpoint;
        activeProtocolFamily = protocolFamily;
        activeRpcTenant = rpcTenant;
        const useStreaming =
          config.transportMode === 'streaming' ||
          (config.transportMode === 'auto' && discovered.capabilities.streaming);

        await log(`[a2a] Peer "${agentCardName}" ready (protocol v${protocolFamily}, streaming=${useStreaming}, endpoint=${rpcEndpoint}${rpcTenant ? `, tenant=${rpcTenant}` : ''})`);

        await ctx.onMeta?.({
          adapterType: ADAPTER_TYPE,
          command: 'a2a-jsonrpc',
          commandNotes: [
            `endpoint=${rpcEndpoint}`,
            `peer=${agentCardName}`,
            `protocol=${protocolFamily}`,
            `transport=${useStreaming ? 'stream' : 'poll'}`,
            ...(rpcTenant ? [`tenant=${rpcTenant}`] : []),
          ],
          context: { wakeReason, issueId: issueId || undefined },
        });

        // Paperclip API helper (authToken NEVER leaves Paperclip API requests)
        const paperclipRequest = async (path, body, methodOverride = null) => {
          if (!ctx.authToken) {
            throw new A2ABoundaryError('Paperclip did not issue scoped run authToken', 'MISSING_PAPERCLIP_AUTH');
          }
          const headers = {
            Authorization: `Bearer ${ctx.authToken}`,
            'X-Paperclip-Run-Id': ctx.runId || '',
            'Content-Type': 'application/json',
          };
          const method = methodOverride || (body !== undefined ? 'POST' : 'GET');
          const response = await fetcher(`${config.paperclipApiUrl}${path}`, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            redirect: 'error',
            signal,
          });
          return readBoundedJson(response, `Paperclip ${path}`, signal);
        };

        let issue = null;
        let comments = [];
        let attributedComments = [];
        let promptText = '';
        let briefText = '';
        const childCommentId = ctx[durableChild]?.commentId;
        // A durable comment child is identified by its comment ID, not by the
        // run: a retry after a lost confirmation finds the already posted reply.
        const runMarker = childCommentId
          ? `<!-- a2a-run:comment:${createHash('sha256').update(childCommentId).digest('hex')} -->`
          : `<!-- a2a-run:${ctx.runId} -->`;
        const existingContextId = resolveSessionContextId(ctx.runtime, config, issueId);

        if (issueId) {
          issue = await paperclipRequest(`/issues/${issueId}`);
          if (!issue || issue.id !== issueId) {
            throw new A2ABoundaryError('Paperclip issue readback mismatch', 'ISSUE_MISMATCH');
          }
          if (ctx.agent?.companyId && issue.companyId && issue.companyId !== ctx.agent.companyId) {
            throw new A2ABoundaryError('Issue belongs to a different company', 'COMPANY_MISMATCH');
          }

          const rawComments = await paperclipRequest(`/issues/${issueId}/comments`);
          comments = Array.isArray(rawComments) ? rawComments : [];
          if (comments.length > 0) {
            const alreadyPosted = comments.some(
              c => c?.authorAgentId === ctx.agent?.id && typeof c?.body === 'string' && c.body.includes(runMarker),
            );
            if (alreadyPosted) {
              return await silentNoop('This run already posted its result');
            }
          }

          if (COMMENT_WAKE_REASONS.has(wakeReason)) {
            // The durable queue dispatches the snapshot it verified. Using it
            // here closes the edit/delete race between verification and send.
            const verifiedSnapshot = ctx.context?.verifiedComment && ctx.context.verifiedComment.id === wakeCommentId
              ? ctx.context.verifiedComment
              : null;

            let triggerComments = [];
            if (verifiedSnapshot) {
              // Keep the verified snapshot body immutable; enrich missing author
              // fields from the authoritative Paperclip comments readback.
              const liveMatch = comments.find(c => c?.id === verifiedSnapshot.id);
              const enrichedSnap = liveMatch
                ? {
                    ...verifiedSnapshot,
                    authorUserId: verifiedSnapshot.authorUserId ?? liveMatch.authorUserId ?? null,
                    authorAgentId: verifiedSnapshot.authorAgentId ?? liveMatch.authorAgentId ?? null,
                    authorType: verifiedSnapshot.authorType ?? liveMatch.authorType ?? null,
                    onBehalfOfUserId: verifiedSnapshot.onBehalfOfUserId ?? liveMatch.onBehalfOfUserId ?? null,
                  }
                : verifiedSnapshot;
              triggerComments = [enrichedSnap];
            } else {
              const batchedIds = Array.isArray(ctx.context?.wakeCommentIds) ? ctx.context.wakeCommentIds : [];
              const explicitIds = [...new Set([...batchedIds, ctx.context?.commentId, ctx.context?.wakeCommentId].map(readString).filter(Boolean))];
              if (explicitIds.length > 0) {
                triggerComments = explicitIds.map(id => comments.find(c => c?.id === id)).filter(Boolean);
                if (triggerComments.length && triggerComments.length !== explicitIds.length) {
                  throw new A2ABoundaryError('Some explicitly requested comments were not returned by Paperclip', 'COMMENT_MISMATCH');
                }
              } else if (comments.length > 0) {
                triggerComments = [comments.at(-1)];
              }
            }

            const actionable = triggerComments.filter(
              c => c && readString(c.body) && !(ctx.agent?.id && c.authorAgentId === ctx.agent.id),
            );
            if (actionable.length === 0) {
              if (triggerComments.some(c => ctx.agent?.id && c?.authorAgentId === ctx.agent.id)) {
                return await silentNoop('Skipped self-authored comment to prevent reply loop');
              }
              return await silentNoop('No actionable comment body found for comment wake');
            }

            const combinedBody = actionable.length === 1
              ? actionable[0].body.trim()
              : actionable.map((c, idx) => `[Comment ${idx + 1}/${actionable.length}]\n${c.body.trim()}`).join('\n\n');
            attributedComments = actionable;
            briefText = combinedBody;
            promptText = buildCommentPrompt({
              issue,
              comment: { body: combinedBody },
              instructions: '',
              hasExistingContext: Boolean(existingContextId),
            });
          } else {
            // Assignment or manual issue wake
            if (['done', 'cancelled'].includes(issue.status)) {
              return await silentNoop(`Issue is already in terminal status "${issue.status}"`);
            }
            if (wakeReason === 'issue_assigned') {
              // An assignment wake can be stale by the time it is consumed. Never
              // send it to the peer unless the current owner is this agent and
              // Paperclip authoritatively accepts checkout for this run.
              const currentIssue = await paperclipRequest(`/issues/${issueId}`);
              if (currentIssue?.id !== issueId || currentIssue.assigneeAgentId !== ctx.agent.id || !['todo', 'in_progress'].includes(currentIssue.status)) {
                // A repeated assignment wake for an issue that is already waiting
                // for review (or assigned elsewhere) has nothing to deliver.
                return await silentNoop(`Assignment wake is stale: issue status "${currentIssue?.status}" or assignee changed before checkout`);
              }
              // Checkout changes remote state. From this point a lost response
              // is ambiguous even if A2A dispatch has not begun.
              ctx.onDispatch?.();
              await paperclipRequest(`/issues/${issueId}/checkout`, {
                agentId: ctx.agent.id,
                expectedStatuses: ['todo', 'in_progress'],
              });
            } else if (issue.assigneeAgentId === ctx.agent?.id && ['todo', 'in_progress'].includes(issue.status)) {
              try {
                ctx.onDispatch?.();
                await paperclipRequest(`/issues/${issueId}/checkout`, {
                  agentId: ctx.agent.id,
                  expectedStatuses: ['todo', 'in_progress'],
                });
              } catch (err) {
                await log(`[a2a] Checkout notice: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
            briefText = (typeof issue.description === 'string' ? issue.description.trim() : '') || (issue.title || '').trim();
            if (!briefText) {
              throw new A2ABoundaryError('Issue has neither description nor title to send to A2A agent', 'EMPTY_BRIEF');
            }
            promptText = buildAssignmentPrompt({ issue, instructions: '' });
          }
        } else {
          // Non-issue wake (wakeMode === 'all' or heartbeat_timer)
          promptText =
            readString(ctx.context?.prompt) ||
            readString(ctx.context?.message) ||
            config.instructions ||
            'Check your open Paperclip queue and work on the highest-priority task or provide a status update.';
          briefText = promptText;
        }

        // Enrich with Paperclip AGENTS.md bundle, skills, company/issue context & capabilities
        const instructionsBundle = await readInstructionsBundle(ctx.config?.instructionsFilePath);
        const skills = extractRuntimeSkills(ctx.config);
        const enriched =
          config.paperclipAccessMode !== 'text_only' && ctx.authToken
            ? await gatherPaperclipContext({
                paperclipRequest,
                companyId: ctx.agent?.companyId || issue?.companyId,
                agentId: ctx.agent?.id,
                issue,
                comments: ctx[durableChild]?.wakeIds ? comments.filter(c => !ctx[durableChild].wakeIds.includes(c?.id) || c?.id === childCommentId) : comments,
                includeCompanyContext: config.includeCompanyContext,
              })
            : { issue, comments: ctx[durableChild]?.wakeIds ? comments.filter(c => !ctx[durableChild].wakeIds.includes(c?.id) || c?.id === childCommentId) : comments, documents: [], workProducts: [], team: [], users: [], projects: [], goals: [], assignedIssues: [] };

        const attribution = buildSourceAttribution({
          issue,
          triggerComments: attributedComments,
          users: enriched.users || [],
          team: enriched.team || [],
        });

        const contextBlock = formatContextBlock({
          config,
          ctx,
          enriched,
          instructionsBundle,
          skills,
          hasExistingContext: Boolean(existingContextId),
          attribution,
        });
        const fullPromptText = contextBlock ? `${contextBlock}\n\n## Current Request\n${promptText}` : promptText;
        const paperclipMetadata = buildPaperclipMetadata({ config, ctx, enriched, skills, attribution });

        const client = createA2AClient({
          endpoint: rpcEndpoint,
          authHeaders: config.authHeaders,
          protocolFamily,
          tenant: rpcTenant,
          fetcher,
          delay,
          runId: ctx.runId || 'run',
          pollIntervalMs: config.pollIntervalMs,
          maxPolls: Math.max(1, Math.ceil((config.timeoutSec * 1000) / config.pollIntervalMs) + 2),
          onEvent: async (ev) => {
            await log(`[a2a:event] type=${ev.type} data=${JSON.stringify(ev)}`);
          },
        });

        if (ctx.signal) {
          cancelListener = () => {
            if (activeTaskId && !cancelPromise) {
              cancelPromise = client.cancelTask(activeTaskId);
            }
          };
          ctx.signal.addEventListener('abort', cancelListener, { once: true });
        }

        const requestMessage = {
          role: 'user',
          messageId: childCommentId ? createHash('sha256').update(`${ctx.runId || 'run'}\0${childCommentId}`).digest('hex') : ctx.runId || `msg-${Date.now()}`,
          ...(existingContextId ? { contextId: existingContextId } : {}),
          parts: [{ kind: 'text', text: fullPromptText }],
          metadata: { paperclip: paperclipMetadata },
        };

        signal.throwIfAborted();
        ctx.onDispatch?.();
        dispatched = true;
        await log(`[a2a] Dispatching to "${agentCardName}"${existingContextId ? ` (contextId=${existingContextId})` : ''}`);

        const outcome = await client.sendAndAwait({
          message: requestMessage,
          useStreaming,
          signal,
          onTaskCreated: async (taskId, contextId) => {
            activeTaskId = taskId;
            await log(`[a2a] Task created: ${taskId}${contextId ? ` (contextId=${contextId})` : ''}`);
          },
        });

        activeTaskId = null;

        const nextSessionParams = outcome.contextId || outcome.taskId
          ? sessionCodec.serialize({
              contextId: outcome.contextId || existingContextId || undefined,
              taskId: outcome.taskId || undefined,
              issueId: issueId || undefined,
              endpoint: config.endpoint,
              strategy: config.sessionStrategy,
              agentCardName,
            })
          : null;

        if (outcome.state === 'input-required') {
          const questionText = sanitizeReplyText(
            outcome.answer || `${agentCardName} requested additional input to continue.`,
            config.neutralizeMentions,
          );
          let commentId = null;
          if (issueId) {
            const body = `**${agentCardName}** needs input to continue:\n\n${questionText}\n\n${runMarker}`;
            const comment = await paperclipRequest(`/issues/${issueId}/comments`, { body });
            commentId = comment?.id || null;
            if (config.completeStatus !== 'unchanged') {
              try {
                await paperclipRequest(`/issues/${issueId}`, { status: 'blocked' }, 'PATCH');
              } catch (err) {
                await log(`[a2a] Status update to blocked skipped: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
          }
          await log(`[a2a:event] type=message data=${JSON.stringify({ text: questionText })}`);
          return makeResult(0, `${agentCardName} requested input; posted on issue`, {
            sessionParams: nextSessionParams,
            sessionDisplayId: sessionCodec.getDisplayId(nextSessionParams),
            resultJson: {
              state: 'input-required',
              agentCardName,
              taskId: outcome.taskId,
              contextId: outcome.contextId,
              commentId,
              issueId,
            },
          });
        }

        if (outcome.state !== 'completed') {
          throw new A2ABoundaryError(
            `A2A task ended with state "${outcome.state}"${outcome.answer ? `: ${outcome.answer.slice(0, 200)}` : ''}`,
            `A2A_${outcome.state.toUpperCase()}`,
          );
        }

        const rawAnswer = outcome.answer || '';
        const { cleanedText, actions: requestedActions } =
          config.paperclipAccessMode !== 'text_only'
            ? extractPaperclipActions(rawAnswer, outcome.raw)
            : { cleanedText: rawAnswer, actions: [] };

        if (
          (!cleanedText && requestedActions.length === 0) ||
          rawAnswer.length > MAX_ANSWER_CHARS ||
          (requestedActions.length === 0 &&
            isReceiptOrEcho(cleanedText, fullPromptText, briefText, config.receiptTexts, config.receiptPrefixes))
        ) {
          throw new A2ABoundaryError(
            'A2A agent returned an empty, oversized, echo, or receipt-only response',
            'INVALID_ANSWER',
          );
        }

        // Execute any Paperclip actions requested by the A2A agent
        let actionResults = [];
        let explicitStatusUpdated = false;
        if (requestedActions.length > 0 && ctx.authToken) {
          const execRes = await executePaperclipActions({
            actions: requestedActions,
            paperclipRequest,
            companyId: ctx.agent?.companyId || issue?.companyId,
            agentId: ctx.agent?.id,
            currentIssue: issue,
            team: enriched.team,
            onActionLog: async (ev) => {
              if (ev.phase === 'call') {
                await log(`[a2a:event] type=tool_call data=${JSON.stringify({ toolUseId: ev.callId, name: `paperclip.${ev.name}`, input: ev.input })}`);
              } else {
                await log(`[a2a:event] type=tool_result data=${JSON.stringify({ toolUseId: ev.callId, toolName: `paperclip.${ev.name}`, content: JSON.stringify(ev.ok ? ev.output : { error: ev.error }), isError: !ev.ok })}`);
              }
            },
          });
          actionResults = execRes.results;
          explicitStatusUpdated = execRes.explicitStatusUpdated;
        }

        // Report usage / cost to Paperclip billing if provided in A2A metadata
        const billing = extractUsageAndCost(outcome.raw);
        if (billing) {
          try {
            await ctx.onUsage?.({ ...billing, complete: true });
          } catch {
            // billing checkpoint errors must not fail the run
          }
        }

        const formattedAnswer = sanitizeReplyText(
          cleanedText || `Executed ${actionResults.length} Paperclip action(s).`,
          config.neutralizeMentions,
        );
        await log(`[a2a:event] type=message data=${JSON.stringify({ text: formattedAnswer })}`);

        let commentId = null;
        let settledStatus = null;
        if (issueId) {
          const actionFooter =
            actionResults.length > 0
              ? `\n\n_Paperclip actions: ${actionResults.map(r => (r.ok ? `✓ ${r.action}${r.identifier ? ` (${r.identifier})` : ''}` : `✗ ${r.action}: ${r.error}`)).join(', ')}_`
              : '';
          const commentBody = `${formattedAnswer}${actionFooter}\n\n${runMarker}`;
          const comment = await paperclipRequest(`/issues/${issueId}/comments`, { body: commentBody });
          commentId = comment?.id || null;
          if (!explicitStatusUpdated && config.completeStatus !== 'unchanged') {
            try {
              await paperclipRequest(`/issues/${issueId}`, { status: config.completeStatus }, 'PATCH');
              settledStatus = config.completeStatus;
            } catch (err) {
              const isInvalidReviewDisposition =
                config.completeStatus === 'in_review' &&
                err instanceof A2ABoundaryError &&
                err.code === 'HTTP_422' &&
                /invalid_issue_disposition/i.test(err.message);
              if (isInvalidReviewDisposition) {
                try {
                  await log('[a2a] Paperclip requires an explicit review path for in_review; settling issue status to done');
                  await paperclipRequest(`/issues/${issueId}`, { status: 'done' }, 'PATCH');
                  settledStatus = 'done';
                } catch (fallbackErr) {
                  const detail = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
                  await log(`[a2a] Fallback status update to done failed: ${detail}`, 'stderr');
                  return makeResult(1, `A2A response posted, but issue status update failed`, {
                    sessionParams: nextSessionParams,
                    sessionDisplayId: sessionCodec.getDisplayId(nextSessionParams),
                    ...(billing || {}),
                    errorMessage: `Status update failed after posting comment${commentId ? ` ${commentId}` : ''}: ${detail}`,
                    resultJson: {
                      state: 'completed',
                      agentCardName,
                      taskId: outcome.taskId,
                      contextId: outcome.contextId,
                      commentId,
                      issueId,
                      statusUpdateFailed: true,
                      ...(actionResults.length > 0 ? { actions: actionResults } : {}),
                    },
                  });
                }
              } else {
                const detail = err instanceof Error ? err.message : String(err);
                await log(`[a2a] Status update to ${config.completeStatus} failed: ${detail}`, 'stderr');
                return makeResult(1, `A2A response posted, but issue status update to ${config.completeStatus} failed`, {
                  sessionParams: nextSessionParams,
                  sessionDisplayId: sessionCodec.getDisplayId(nextSessionParams),
                  ...(billing || {}),
                  errorMessage: `Status update to ${config.completeStatus} failed after posting comment${commentId ? ` ${commentId}` : ''}: ${detail}`,
                  resultJson: {
                    state: 'completed',
                    agentCardName,
                    taskId: outcome.taskId,
                    contextId: outcome.contextId,
                    commentId,
                    issueId,
                    statusUpdateFailed: true,
                    ...(actionResults.length > 0 ? { actions: actionResults } : {}),
                  },
                });
              }
            }
          }
        }

        return makeResult(
          0,
          issueId
            ? `Completed A2A response from ${agentCardName} posted to issue`
            : `Completed A2A response from ${agentCardName}`,
          {
            sessionParams: nextSessionParams,
            sessionDisplayId: sessionCodec.getDisplayId(nextSessionParams),
            ...(billing || {}),
            resultJson: {
              state: 'completed',
              agentCardName,
              taskId: outcome.taskId,
              contextId: outcome.contextId,
              commentId,
              issueId,
              ...(settledStatus && settledStatus !== config.completeStatus ? { settledStatus } : {}),
              ...(actionResults.length > 0 ? { actions: actionResults } : {}),
            },
          },
        );
      } catch (err) {
        const cancelled = Boolean(ctx.signal?.aborted);
        const timedOut = !cancelled && (Boolean(timeoutSignal?.aborted) || err?.name === 'TimeoutError');
        let cancelConfirmed = false;
        if ((cancelled || timedOut) && activeTaskId) {
          if (!cancelPromise) {
            // Best-effort cancel if abort/timeout fired with an active peer task
            const cancelClient = createA2AClient({
              endpoint: activeRpcEndpoint,
              authHeaders: config.authHeaders,
              protocolFamily: activeProtocolFamily,
              tenant: activeRpcTenant,
              fetcher,
              delay,
              runId: ctx.runId || 'run',
            });
            cancelPromise = cancelClient.cancelTask(activeTaskId);
          }
          cancelConfirmed = Boolean(await cancelPromise);
          await log(`[a2a] Peer cancellation ${cancelConfirmed ? 'confirmed' : 'not confirmed'} for task ${activeTaskId}`);
        }
        const cancelDetail = (cancelled || timedOut) && activeTaskId
          ? `; cancel ${cancelConfirmed ? 'confirmed' : 'not confirmed'}`
          : '';
        const reason =
          err instanceof A2ABoundaryError && !timedOut
            ? err.message
            : cancelled
              ? 'Paperclip cancelled the run'
              : timedOut
                ? `A2A deadline exceeded (${config.timeoutSec}s)`
                : err instanceof Error
                  ? err.message
                  : 'Transport or execution error';

        await log(`[a2a:event] type=error data=${JSON.stringify({ message: reason, ...(cancelled ? { cancelled: true, cancelConfirmed } : {}), ...(timedOut ? { timedOut: true, cancelConfirmed } : {}) })}`, 'stderr');
        const bootstrapRecovery = !dispatched
          ? { kind: 'bootstrap', providerWorkStarted: false }
          : null;
        const cancelMeta = cancelled && (!dispatched || cancelConfirmed)
          ? { state: 'acknowledged', forced: false }
          : null;
        return makeResult(1, (cancelled || timedOut) ? '' : 'A2A execution failed', {
          timedOut,
          ...(cancelled ? { cancelled: true, cancelConfirmed } : {}),
          ...(timedOut && activeTaskId ? { cancelConfirmed } : {}),
          errorMessage: `${reason}${dispatched ? ` (request was dispatched to A2A peer${cancelDetail})` : ''}`,
          errorCode: err instanceof A2ABoundaryError && !timedOut ? err.code : undefined,
          ...(bootstrapRecovery ? { executionRecovery: bootstrapRecovery } : {}),
          ...((bootstrapRecovery || cancelMeta)
            ? {
                resultJson: {
                  ...(bootstrapRecovery ? { executionRecovery: bootstrapRecovery } : {}),
                  ...(cancelMeta ? { executionCancellation: cancelMeta } : {}),
                },
              }
            : {}),
        });
      } finally {
        if (ctx.signal && cancelListener) {
          ctx.signal.removeEventListener('abort', cancelListener);
        }
      }
    },
  };
  return adapter;
}
