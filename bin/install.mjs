#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildAuthHeaders,
  detectProtocolFamily,
  discoverAgentCard,
} from '../a2a-client.mjs';
import { ADAPTER_TYPE } from '../a2a-adapter.mjs';
import {
  clearCommentJournalSession,
  getCommentJournalStatus,
  initCommentJournal,
  resolveCommentJournalEvent,
  unlockCommentJournal,
} from '../durable-comment-wakes.mjs';
import { run as runRecoveryWorker, validateConfig as validateRecoveryConfig } from '../recovery-worker.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur.startsWith('--')) {
      const eq = cur.indexOf('=');
      if (eq !== -1) {
        args[cur.slice(2, eq)] = cur.slice(eq + 1);
      } else {
        const key = cur.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          args[key] = next;
          i++;
        } else {
          args[key] = true;
        }
      }
    } else if (cur === '-h') {
      args.help = true;
    } else if (cur === '-v') {
      args.version = true;
    } else {
      args._.push(cur);
    }
  }
  return args;
}

async function readPackageVersion() {
  try {
    const pkg = JSON.parse(await readFile(resolve(REPO_ROOT, 'package.json'), 'utf8'));
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function normalizePaperclipBase(raw) {
  const value = (raw || process.env.PAPERCLIP_URL || 'http://127.0.0.1:3100').trim().replace(/\/+$/, '');
  return value.endsWith('/api') ? value.slice(0, -4) : value;
}

function printHelp(version = '1.0.0') {
  console.log(`paperclip-a2a v${version} — Universal Paperclip A2A Connector & Operator CLI

Usage:
  paperclip-a2a <command> [options]

Core Commands:
  install                 Install (or hot-reload) a2a_agent in Paperclip (local dir or --npm from npmjs.org)
  connect                 Probe an A2A agent, run test-environment, and create/update agent safely
  probe <endpoint>        Check an A2A agent's Agent Card, protocol, streaming, and auth schemes
  doctor                  Verify Paperclip health, a2a_agent registration, schema, and optional --company agents
  list-agents             List configured a2a_agent instances in a Paperclip company

Durable Journal & Production SRE Commands:
  init-journal            Initialize a shared SQLite durable comment journal (--path, --cutover)
  journal-status          Inspect open durable journal queues, locks, comments, and assignments
  journal-resolve         Transition a comment/assignment state (--from claimed|quarantined|pending --to pending|completed)
  journal-unlock          Release an issue lock after confirming zero claimed events remain (--token)
  journal-clear-session   Clear a stored issue A2A session checkpoint while unlocked
  recovery-worker         Run the standalone durable wake recovery coordinator daemon
  systemd-unit            Print a hardened systemd service unit for the recovery coordinator

Common Options:
  --paperclip <url>       Paperclip base URL (default: $PAPERCLIP_URL or http://127.0.0.1:3100)
  --email <email>         Paperclip board user email (or $PAPERCLIP_EMAIL)
  --password <password>   Paperclip board user password (or $PAPERCLIP_PASSWORD)
  --npm                   Install/update paperclip-a2a-adapter in Paperclip directly from npmjs.org
  --package <name>        Override npm package name when using --npm (default: paperclip-a2a-adapter)
  --package-version <ver> Optional exact npm version when using --npm
  --json                  Print machine-readable JSON output (recommended for AI agents & automation)
  -v, --version           Print package version
  -h, --help              Show this help message

Connect / Probe Options:
  --endpoint <url>        A2A agent base URL (e.g. http://127.0.0.1:18800/)
  --card-url <url>        Optional custom Agent Card URL
  --expected-card <name>  Optional expected Agent Card name pin
  --company <prefix|id>   Paperclip company issuePrefix (e.g. CON), name, or UUID
  --name <name>           Agent name in Paperclip (defaults to Agent Card name)
  --role <role>           Paperclip agent role (default: engineer)
  --auth-type <type>      none | bearer | basic | api_key
  --auth-token <secret>   Secret for bearer / basic / api_key
  --auth-user <user>      Username for basic auth
  --auth-header <name>    Header name for api_key (default: X-API-Key)
  --transport <mode>      auto | streaming | polling
  --session <strategy>    issue | agent | run
  --wake <mode>           issues | assigned_only | all
  --complete-status <s>   in_review | done | unchanged
  --access-mode <mode>    actions | full_api | text_only
  --timeout <sec>         A2A execution timeout in seconds (5..3600)
  --poll-interval <ms>    Task polling interval in milliseconds (100..30000)
  --instructions <text>   Optional system instructions prepended to agent briefs
  --comment-journal <p>   Optional absolute path to pre-initialized SQLite comment journal
  --comment-cutover <iso> Optional ISO 8601 cutover timestamp with timezone
  --comment-lease <sec>   Optional durable comment lock lease in seconds
  --comment-max-attempts  Optional pre-dispatch retry limit before quarantine
  --allow-http            Allow plain HTTP for non-loopback endpoints (dev only)

Journal / Recovery Options:
  --path <abs-path>       Absolute path to SQLite comment journal (or $PAPERCLIP_A2A_JOURNAL)
  --cutover <iso8601>     Journal cutover ISO 8601 timestamp with timezone (or $PAPERCLIP_A2A_CUTOVER)
  --company-id <uuid>     Paperclip company UUID (or --company)
  --agent-id <uuid>       Paperclip agent UUID (or --agent)
  --issue-id <uuid>       Paperclip issue UUID (or --issue)
  --kind <kind>           comment | assignment (for journal-resolve)
  --event-id <id>         Comment UUID (required when --kind comment)
  --from <state>          Expected current state: claimed | quarantined | pending
  --to <state>            Target state: pending | completed
  --token <lock-token>    Expected lock token (for journal-unlock)
  --token-file <abs-path> Path to file containing Paperclip recovery Bearer token
`);
}

async function paperclipAuthHeaders(baseUrl, args, fetcher = globalThis.fetch) {
  const headers = {
    Origin: baseUrl,
    'Content-Type': 'application/json',
  };

  const email = args.email || process.env.PAPERCLIP_EMAIL;
  const password = args.password || process.env.PAPERCLIP_PASSWORD;

  if (email && password) {
    const res = await fetcher(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Paperclip login failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    const setCookies = typeof res.headers?.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers?.get?.('set-cookie')].filter(Boolean);
    const cookie = setCookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');
    if (cookie) headers.Cookie = cookie;
  } else if (args.token || process.env.PAPERCLIP_API_TOKEN) {
    headers.Authorization = `Bearer ${args.token || process.env.PAPERCLIP_API_TOKEN}`;
  }

  return headers;
}

async function apiJson(url, opts = {}, fetcher = globalThis.fetch) {
  const res = await fetcher(url, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  return { ok: res.ok, status: res.status, data };
}

async function resolveCompany(baseUrl, headers, companyQuery, fetcher = globalThis.fetch) {
  const companiesRes = await apiJson(`${baseUrl}/api/companies`, { headers }, fetcher);
  if (!companiesRes.ok || !Array.isArray(companiesRes.data)) {
    throw new Error(`Failed to list Paperclip companies (HTTP ${companiesRes.status})`);
  }
  const activeCompanies = companiesRes.data.filter(c => c.status !== 'archived');
  if (companyQuery) {
    const q = String(companyQuery).trim().toLowerCase();
    const found = companiesRes.data.find(
      c => c.id.toLowerCase() === q || (c.issuePrefix || '').toLowerCase() === q || (c.name || '').toLowerCase() === q,
    );
    if (!found) throw new Error(`Company "${companyQuery}" not found in Paperclip`);
    return found;
  }
  if (activeCompanies.length === 1) {
    return activeCompanies[0];
  }
  throw new Error(
    `Multiple companies found (${activeCompanies.map(c => c.issuePrefix || c.name).join(', ')}); pass --company <prefix|id>`,
  );
}

export async function cmdProbe(args, { fetcher = globalThis.fetch, silent = false } = {}) {
  const endpoint = args.endpoint || args._[1];
  if (!endpoint) throw new Error('probe requires an endpoint URL (e.g. probe http://127.0.0.1:18800/)');
  const authType = args['auth-type'] || 'none';
  const authHeaders = buildAuthHeaders({
    authType,
    authToken: args['auth-token'] || '',
    authUsername: args['auth-user'] || '',
    authHeaderName: args['auth-header'] || 'X-API-Key',
  });
  const signal = AbortSignal.timeout(8000);
  const discovered = await discoverAgentCard({
    endpoint,
    cardUrl: args['card-url'] || '',
    expectedCardName: args['expected-card'] || '',
    authHeaders,
    fetcher,
    signal,
    allowInsecureRemoteHttp: Boolean(args['allow-http']),
  });
  const protocolFamily = discovered.protocolFamily || detectProtocolFamily(discovered.card, 'auto');
  const report = {
    ok: true,
    endpoint: discovered.endpoint,
    rpcEndpoint: discovered.rpcEndpoint || discovered.endpoint,
    resolvedCardUrl: discovered.resolvedCardUrl,
    name: discovered.card.name || null,
    version: discovered.card.version || null,
    protocolVersion: discovered.selectedInterface?.protocolVersion || discovered.card.protocolVersion || protocolFamily,
    protocolFamily,
    ...(discovered.tenant ? { tenant: discovered.tenant } : {}),
    ...(discovered.crossOriginInterfaceUrl ? { crossOriginInterfaceUrl: discovered.crossOriginInterfaceUrl } : {}),
    preferredTransport: discovered.selectedInterface?.protocolBinding || discovered.card.preferredTransport || 'JSONRPC',
    capabilities: discovered.capabilities,
    skillsCount: discovered.skills.length,
    securitySchemes: Object.keys(discovered.securitySchemes),
  };

  if (!silent) {
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`OK: A2A agent "${report.name || 'Unnamed'}" v${report.version || '?'}`);
      console.log(`  Endpoint:  ${report.endpoint}`);
      console.log(`  Card URL:  ${report.resolvedCardUrl}`);
      console.log(`  Protocol:  ${report.protocolVersion} (${report.preferredTransport})`);
      console.log(`  Streaming: ${report.capabilities.streaming ? 'yes' : 'no'}`);
      console.log(`  Skills:    ${report.skillsCount}`);
      if (report.securitySchemes.length) {
        console.log(`  Security:  ${report.securitySchemes.join(', ')}`);
      }
    }
  }
  return report;
}

export async function cmdInstall(args, { fetcher = globalThis.fetch, silent = false } = {}) {
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const headers = await paperclipAuthHeaders(baseUrl, args, fetcher);
  const useNpm = Boolean(args.npm);
  const npmPackage = typeof args.package === 'string' && args.package.trim()
    ? args.package.trim()
    : 'paperclip-a2a-adapter';
  const npmVersion = typeof args['package-version'] === 'string' && args['package-version'].trim()
    ? args['package-version'].trim()
    : undefined;
  const localDir = resolve(args.path || REPO_ROOT);

  let action = 'installed';
  let response;
  if (useNpm) {
    response = await apiJson(`${baseUrl}/api/adapters/install`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        packageName: npmPackage,
        isLocalPath: false,
        ...(npmVersion ? { version: npmVersion } : {}),
      }),
    }, fetcher);
    action = 'installed_from_npm';
  } else {
    const existing = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}`, { headers }, fetcher);
    if (existing.ok && existing.data?.loaded) {
      response = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/reload`, {
        method: 'POST',
        headers,
      }, fetcher);
      action = 'reloaded';
    } else {
      response = await apiJson(`${baseUrl}/api/adapters/install`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ packageName: localDir, isLocalPath: true }),
      }, fetcher);
    }
  }

  if (!response.ok) {
    throw new Error(`Paperclip adapter ${action} failed (HTTP ${response.status}): ${JSON.stringify(response.data)}`);
  }

  const schemaRes = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/config-schema`, { headers }, fetcher);
  const parserRes = await fetcher(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/ui-parser.js`, { headers });

  const report = {
    ok: true,
    action,
    adapterType: ADAPTER_TYPE,
    paperclipUrl: baseUrl,
    ...(useNpm
      ? { packageName: npmPackage, ...(npmVersion ? { requestedVersion: npmVersion } : {}) }
      : { localPath: localDir }),
    fieldsCount: Array.isArray(schemaRes.data?.fields) ? schemaRes.data.fields.length : 0,
    uiParserLoaded: parserRes.ok,
    result: response.data,
  };

  if (!silent) {
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`OK: Adapter "${ADAPTER_TYPE}" ${action} in Paperclip (${baseUrl})`);
      if (useNpm) {
        console.log(`  npm package:    ${npmPackage}${npmVersion ? `@${npmVersion}` : ''}`);
      } else {
        console.log(`  Local path:     ${localDir}`);
      }
      console.log(`  UI schema:      ${report.fieldsCount} fields`);
      console.log(`  UI log parser:  ${report.uiParserLoaded ? 'loaded' : 'not loaded'}`);
    }
  }
  return report;
}

export async function cmdListAgents(args, { fetcher = globalThis.fetch, silent = false } = {}) {
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const headers = await paperclipAuthHeaders(baseUrl, args, fetcher);
  const company = await resolveCompany(baseUrl, headers, args.company, fetcher);
  const agentsRes = await apiJson(`${baseUrl}/api/companies/${company.id}/agents`, { headers }, fetcher);
  if (!agentsRes.ok || !Array.isArray(agentsRes.data)) {
    throw new Error(`Failed to list agents (HTTP ${agentsRes.status})`);
  }
  const a2aAgents = agentsRes.data
    .filter(a => a.adapterType === ADAPTER_TYPE)
    .map(a => ({
      id: a.id,
      name: a.name,
      role: a.role || null,
      status: a.status || null,
      endpoint: a.adapterConfig?.endpoint || null,
      sessionStrategy: a.adapterConfig?.sessionStrategy || 'issue',
      completeStatus: a.adapterConfig?.completeStatus || 'in_review',
      paperclipAccessMode: a.adapterConfig?.paperclipAccessMode || 'actions',
      durableJournalEnabled: Boolean(a.adapterConfig?.commentJournalPath),
    }));

  const report = {
    ok: true,
    company: { id: company.id, name: company.name, issuePrefix: company.issuePrefix },
    count: a2aAgents.length,
    agents: a2aAgents,
  };

  if (!silent) {
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`A2A agents in ${company.name} (${company.issuePrefix}): ${a2aAgents.length}`);
      for (const a of a2aAgents) {
        console.log(`  - ${a.name} (${a.id}) [${a.status || '?'}] -> ${a.endpoint || '(no endpoint)'}${a.durableJournalEnabled ? ' [durable-journal]' : ''}`);
      }
    }
  }
  return report;
}

export async function cmdDoctor(args, { fetcher = globalThis.fetch, silent = false } = {}) {
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const health = await apiJson(`${baseUrl}/api/health`, {}, fetcher);
  const headers = await paperclipAuthHeaders(baseUrl, args, fetcher);
  const adapter = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}`, { headers }, fetcher);
  const schema = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/config-schema`, { headers }, fetcher);
  const parser = await fetcher(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/ui-parser.js`, { headers });

  let companyReport = null;
  let agentsHealthy = true;
  if (args.company) {
    const company = await resolveCompany(baseUrl, headers, args.company, fetcher);
    const agentsRes = await apiJson(`${baseUrl}/api/companies/${company.id}/agents`, { headers }, fetcher);
    const a2aAgents = Array.isArray(agentsRes.data)
      ? agentsRes.data.filter(a => a.adapterType === ADAPTER_TYPE)
      : [];
    const checks = [];
    for (const a of a2aAgents) {
      const envRes = await apiJson(`${baseUrl}/api/companies/${company.id}/adapters/${ADAPTER_TYPE}/test-environment`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ adapterConfig: a.adapterConfig || {} }),
      }, fetcher);
      const status = envRes.data?.status || (envRes.ok ? 'pass' : 'fail');
      if (status === 'fail' || !envRes.ok) agentsHealthy = false;
      checks.push({
        id: a.id,
        name: a.name,
        endpoint: a.adapterConfig?.endpoint || null,
        status,
        checks: envRes.data?.checks || [],
      });
    }
    companyReport = {
      id: company.id,
      name: company.name,
      issuePrefix: company.issuePrefix,
      agents: checks,
    };
  }

  const report = {
    ok: Boolean(health.ok && adapter.ok && adapter.data?.loaded && schema.ok && parser.ok && agentsHealthy),
    paperclipUrl: baseUrl,
    health: health.ok ? health.data : { error: `HTTP ${health.status}` },
    adapterRegistered: Boolean(adapter.ok && adapter.data?.loaded),
    adapterVersion: adapter.data?.version || null,
    configSchemaFields: Array.isArray(schema.data?.fields) ? schema.data.fields.length : 0,
    uiParserLoaded: parser.ok,
    ...(companyReport ? { company: companyReport } : {}),
  };

  if (!silent) {
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Paperclip (${baseUrl}): ${health.ok ? 'healthy' : 'UNREACHABLE'}`);
      console.log(`Adapter ${ADAPTER_TYPE}: ${report.adapterRegistered ? `loaded (v${report.adapterVersion || '?'})` : 'NOT INSTALLED'}`);
      console.log(`Config schema: ${report.configSchemaFields} fields`);
      console.log(`UI parser:     ${report.uiParserLoaded ? 'loaded' : 'missing'}`);
      if (companyReport) {
        console.log(`Company ${companyReport.name} (${companyReport.issuePrefix}): ${companyReport.agents.length} A2A agent(s)`);
        for (const a of companyReport.agents) {
          console.log(`  - ${a.name}: ${a.status.toUpperCase()} (${a.endpoint || 'no endpoint'})`);
        }
      }
    }
  }
  if (!report.ok) process.exitCode = 1;
  return report;
}

function buildExplicitAdapterConfigPatch(args, endpoint) {
  const patch = { endpoint };
  if (args['card-url'] !== undefined) patch.cardUrl = args['card-url'];
  if (args['expected-card'] !== undefined) patch.expectedCardName = args['expected-card'];
  if (args['auth-type'] !== undefined) patch.authType = args['auth-type'];
  if (args['auth-token'] !== undefined) patch.authToken = args['auth-token'];
  if (args['auth-user'] !== undefined) patch.authUsername = args['auth-user'];
  if (args['auth-header'] !== undefined) patch.authHeaderName = args['auth-header'];
  if (args.transport !== undefined) patch.transportMode = args.transport;
  if (args.session !== undefined) patch.sessionStrategy = args.session;
  if (args.wake !== undefined) patch.wakeMode = args.wake;
  if (args['complete-status'] !== undefined) patch.completeStatus = args['complete-status'];
  if (args['access-mode'] !== undefined) patch.paperclipAccessMode = args['access-mode'];
  if (args.timeout !== undefined) patch.timeoutSec = Number(args.timeout);
  if (args['poll-interval'] !== undefined) patch.pollIntervalMs = Number(args['poll-interval']);
  if (args.instructions !== undefined) patch.instructions = args.instructions;
  if (args['comment-journal'] !== undefined) patch.commentJournalPath = args['comment-journal'];
  if (args['comment-cutover'] !== undefined) patch.commentCutover = args['comment-cutover'];
  if (args['comment-lease'] !== undefined) patch.commentLeaseSec = Number(args['comment-lease']);
  if (args['comment-max-attempts'] !== undefined) patch.commentMaxAttempts = Number(args['comment-max-attempts']);
  if (args['allow-http'] !== undefined) patch.allowInsecureRemoteHttp = Boolean(args['allow-http']);
  return patch;
}

export async function cmdConnect(args, { fetcher = globalThis.fetch, silent = false } = {}) {
  const endpoint = args.endpoint || args._[1];
  if (!endpoint) throw new Error('connect requires --endpoint <url>');
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const headers = await paperclipAuthHeaders(baseUrl, args, fetcher);

  const adapterCheck = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}`, { headers }, fetcher);
  if (!adapterCheck.ok || !adapterCheck.data?.loaded) {
    await cmdInstall({ ...args, json: false }, { fetcher, silent: Boolean(args.json || silent) });
  }

  const probe = await cmdProbe({ ...args, endpoint, json: false }, { fetcher, silent: Boolean(args.json || silent) });
  const company = await resolveCompany(baseUrl, headers, args.company, fetcher);

  const agentName = args.name || probe.name || 'A2A Agent';
  const agentsRes = await apiJson(`${baseUrl}/api/companies/${company.id}/agents`, { headers }, fetcher);
  const existingSummary = Array.isArray(agentsRes.data)
    ? agentsRes.data.find(a => a.adapterType === ADAPTER_TYPE && a.name === agentName)
    : null;

  let existingDetail = null;
  if (existingSummary) {
    const detailRes = await apiJson(`${baseUrl}/api/agents/${existingSummary.id}`, { headers }, fetcher);
    existingDetail = detailRes.ok && detailRes.data ? detailRes.data : existingSummary;
  }

  const defaults = {
    authType: 'none',
    transportMode: 'auto',
    sessionStrategy: 'issue',
    wakeMode: 'issues',
    paperclipAccessMode: 'actions',
  };
  const explicitPatch = buildExplicitAdapterConfigPatch(args, probe.endpoint);
  const adapterConfig = existingDetail
    ? { ...(existingDetail.adapterConfig || {}), ...explicitPatch }
    : { ...defaults, ...explicitPatch };

  const envRes = await apiJson(`${baseUrl}/api/companies/${company.id}/adapters/${ADAPTER_TYPE}/test-environment`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ adapterConfig }),
  }, fetcher);
  if (!envRes.ok || envRes.data?.status === 'fail') {
    throw new Error(`Paperclip test-environment failed: ${JSON.stringify(envRes.data)}`);
  }

  let agentRes;
  let agentAction;
  if (existingDetail) {
    const patchBody = {
      adapterConfig,
      ...(args.role ? { role: args.role } : {}),
      ...(existingDetail.configurationRevision
        ? { expectedConfigurationRevision: existingDetail.configurationRevision }
        : {}),
    };
    agentRes = await apiJson(`${baseUrl}/api/agents/${existingDetail.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(patchBody),
    }, fetcher);
    agentAction = 'updated';
  } else {
    agentRes = await apiJson(`${baseUrl}/api/companies/${company.id}/agents`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: agentName,
        role: args.role || 'engineer',
        adapterType: ADAPTER_TYPE,
        adapterConfig,
      }),
    }, fetcher);
    agentAction = 'created';
  }

  if (!agentRes.ok) {
    throw new Error(`Failed to ${agentAction} agent (HTTP ${agentRes.status}): ${JSON.stringify(agentRes.data)}`);
  }

  const report = {
    ok: true,
    action: agentAction,
    company: { id: company.id, name: company.name, issuePrefix: company.issuePrefix },
    agent: {
      id: agentRes.data?.id || agentRes.data?.agent?.id || existingDetail?.id,
      name: agentName,
      adapterType: ADAPTER_TYPE,
    },
    endpoint: probe.endpoint,
    testEnvironmentStatus: envRes.data?.status,
  };

  if (!silent) {
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`OK: Agent "${agentName}" ${agentAction} in company ${company.name} (${company.issuePrefix})`);
      console.log(`  Agent ID:  ${report.agent.id}`);
      console.log(`  Endpoint:  ${probe.endpoint}`);
      console.log(`  Env check: ${report.testEnvironmentStatus}`);
    }
  }
  return report;
}

function readJournalCoords(args, { requirePrefix = false } = {}) {
  const path = args.path || args['comment-journal'] || process.env.PAPERCLIP_A2A_JOURNAL;
  const cutover = args.cutover || args['comment-cutover'] || process.env.PAPERCLIP_A2A_CUTOVER;
  if (!path || !cutover) {
    throw new Error('Requires --path <absolute-sqlite-path> and --cutover <ISO-8601-with-tz> (or PAPERCLIP_A2A_JOURNAL / PAPERCLIP_A2A_CUTOVER)');
  }
  const company = args['company-id'] || args.company || process.env.PAPERCLIP_COMPANY_ID || null;
  const agent = args['agent-id'] || args.agent || process.env.PAPERCLIP_AGENT_ID || null;
  const issue = args['issue-id'] || args.issue || null;
  const hasAny = Boolean(company || agent || issue);
  if (requirePrefix && (!company || !agent || !issue)) {
    throw new Error('Requires --company-id <uuid>, --agent-id <uuid>, and --issue-id <uuid>');
  }
  if (hasAny && (!company || !agent || !issue)) {
    throw new Error('Specify all three of --company-id, --agent-id, and --issue-id when filtering by issue prefix');
  }
  return {
    path,
    cutover,
    prefix: company && agent && issue ? [String(company), String(agent), String(issue)] : null,
  };
}

export async function cmdInitJournal(args, { silent = false } = {}) {
  const path = args.path || args['comment-journal'] || process.env.PAPERCLIP_A2A_JOURNAL;
  const cutover = args.cutover || args['comment-cutover'] || process.env.PAPERCLIP_A2A_CUTOVER;
  if (!path || !cutover) {
    throw new Error('init-journal requires --path <absolute-sqlite-path> and --cutover <ISO-8601-with-tz>');
  }
  const report = await initCommentJournal({ path, cutover });
  if (!silent) {
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else console.log(`OK: Initialized durable comment journal at ${path} (cutover: ${cutover})`);
  }
  return report;
}

export async function cmdJournalStatus(args, { silent = false } = {}) {
  const { path, cutover, prefix } = readJournalCoords(args, { requirePrefix: false });
  const report = await getCommentJournalStatus({ path, cutover, prefix });
  if (!silent) {
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Durable journal: ${path} (open issues: ${report.openCount})`);
      for (const entry of report.entries) {
        console.log(`  Issue ${entry.issue} (company=${entry.company}, agent=${entry.agent})`);
        console.log(`    Lock:       ${entry.lock || 'none'}`);
        if (entry.assignment) {
          console.log(`    Assignment: ${entry.assignment.state}${entry.assignment.token ? ` (token=${entry.assignment.token})` : ''}`);
        }
        for (const c of entry.comments) {
          console.log(`    Comment ${c.commentId}: ${c.state}${c.reason ? ` (${c.reason})` : ''}${c.token ? ` [token=${c.token}]` : ''}`);
        }
      }
    }
  }
  return report;
}

export async function cmdJournalResolve(args, { silent = false } = {}) {
  const { path, cutover, prefix } = readJournalCoords(args, { requirePrefix: true });
  const kind = args.kind || 'comment';
  const expectedState = args.from || args['expected-state'];
  const newState = args.to || args['new-state'];
  const eventId = args['event-id'] || args.comment || null;
  if (!['comment', 'assignment'].includes(kind)) {
    throw new Error('journal-resolve requires --kind comment|assignment');
  }
  if (kind === 'comment' && !eventId) {
    throw new Error('journal-resolve with --kind comment requires --event-id <comment-uuid>');
  }
  if (!expectedState || !newState) {
    throw new Error('journal-resolve requires --from <claimed|quarantined|pending> and --to <pending|completed>');
  }
  const report = await resolveCommentJournalEvent({
    path,
    cutover,
    prefix,
    kind,
    eventId,
    expectedState,
    newState,
  });
  if (!report.changed) {
    throw new Error(`No matching ${kind} row in state "${expectedState}" was updated (verify current state with journal-status)`);
  }
  if (!silent) {
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else console.log(`OK: Resolved ${kind}${eventId ? ` ${eventId}` : ''} (${expectedState} -> ${newState}) on issue ${prefix[2]}`);
  }
  return report;
}

export async function cmdJournalUnlock(args, { silent = false } = {}) {
  const { path, cutover, prefix } = readJournalCoords(args, { requirePrefix: true });
  const expectedToken = args.token || args['expected-token'];
  if (!expectedToken || typeof expectedToken !== 'string') {
    throw new Error('journal-unlock requires --token <expected-lock-token>');
  }
  const report = await unlockCommentJournal({ path, cutover, prefix, expectedToken });
  if (!report.unlocked) {
    throw new Error('Lock token did not match active lock (check journal-status)');
  }
  if (!silent) {
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else console.log(`OK: Unlocked issue ${prefix[2]} (token=${expectedToken})`);
  }
  return report;
}

export async function cmdJournalClearSession(args, { silent = false } = {}) {
  const { path, cutover, prefix } = readJournalCoords(args, { requirePrefix: true });
  const report = await clearCommentJournalSession({ path, cutover, prefix });
  if (!silent) {
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else console.log(report.cleared ? `OK: Cleared session checkpoint for issue ${prefix[2]}` : `OK: No stored session checkpoint for issue ${prefix[2]}`);
  }
  return report;
}

export function buildSystemdUnit({
  apiUrl,
  company,
  agent,
  path,
  cutover,
  tokenFile,
  nodePath = process.execPath,
  pythonPath = process.env.PAPERCLIP_A2A_PYTHON || 'python3',
  workingDir = REPO_ROOT,
  isSystem = false,
}) {
  const validated = validateRecoveryConfig({ apiUrl, company, agent, path, cutover, tokenFile });
  const q = (val) => `"${String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const wantedBy = isSystem ? 'multi-user.target' : 'default.target';
  const workerScript = resolve(workingDir, 'recovery-worker.mjs');

  return `[Unit]
Description=Paperclip Universal A2A Durable Journal Recovery Coordinator
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${workingDir}
Environment=PAPERCLIP_API_URL=${q(validated.apiUrl)}
Environment=PAPERCLIP_COMPANY_ID=${q(validated.company)}
Environment=PAPERCLIP_AGENT_ID=${q(validated.agent)}
Environment=PAPERCLIP_A2A_JOURNAL=${q(validated.path)}
Environment=PAPERCLIP_A2A_CUTOVER=${q(validated.cutover)}
Environment=PAPERCLIP_RECOVERY_TOKEN_FILE=${q(validated.tokenFile)}
Environment=PAPERCLIP_A2A_PYTHON=${q(pythonPath)}
ExecStart=${nodePath} ${workerScript}
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=${wantedBy}
`;
}

export async function cmdSystemdUnit(args, { silent = false } = {}) {
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const apiUrl = `${baseUrl}/api`;
  const company = args['company-id'] || args.company || process.env.PAPERCLIP_COMPANY_ID;
  const agent = args['agent-id'] || args.agent || process.env.PAPERCLIP_AGENT_ID;
  const path = args.path || args['comment-journal'] || process.env.PAPERCLIP_A2A_JOURNAL;
  const cutover = args.cutover || args['comment-cutover'] || process.env.PAPERCLIP_A2A_CUTOVER;
  const tokenFile = args['token-file'] || process.env.PAPERCLIP_RECOVERY_TOKEN_FILE;
  const unit = buildSystemdUnit({
    apiUrl,
    company,
    agent,
    path,
    cutover,
    tokenFile,
    nodePath: args.node || process.execPath,
    pythonPath: args.python || process.env.PAPERCLIP_A2A_PYTHON || 'python3',
    isSystem: Boolean(args.system),
  });
  const report = { ok: true, serviceName: 'paperclip-a2a-recovery.service', scope: args.system ? 'system' : 'user', unit };
  if (!silent) {
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else process.stdout.write(unit);
  }
  return report;
}

export async function cmdRecoveryWorker(args) {
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const apiUrl = args['api-url'] || process.env.PAPERCLIP_API_URL || `${baseUrl}/api`;
  const config = validateRecoveryConfig({
    apiUrl,
    company: args['company-id'] || args.company || process.env.PAPERCLIP_COMPANY_ID,
    agent: args['agent-id'] || args.agent || process.env.PAPERCLIP_AGENT_ID,
    path: args.path || args['comment-journal'] || process.env.PAPERCLIP_A2A_JOURNAL,
    cutover: args.cutover || args['comment-cutover'] || process.env.PAPERCLIP_A2A_CUTOVER,
    tokenFile: args['token-file'] || process.env.PAPERCLIP_RECOVERY_TOKEN_FILE,
  });
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  await runRecoveryWorker(config, { signal: stop.signal });
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const version = await readPackageVersion();

  if (args.version || args._[0] === 'version') {
    if (args.json) console.log(JSON.stringify({ ok: true, name: 'paperclip-a2a-adapter', version }, null, 2));
    else console.log(version);
    return;
  }

  const command = args._[0] || 'install';
  if (args.help || command === 'help') {
    printHelp(version);
    return;
  }

  try {
    if (command === 'install') await cmdInstall(args);
    else if (command === 'probe') await cmdProbe(args);
    else if (command === 'doctor') await cmdDoctor(args);
    else if (command === 'connect') await cmdConnect(args);
    else if (command === 'list-agents') await cmdListAgents(args);
    else if (command === 'init-journal') await cmdInitJournal(args);
    else if (command === 'journal-status') await cmdJournalStatus(args);
    else if (command === 'journal-resolve') await cmdJournalResolve(args);
    else if (command === 'journal-unlock') await cmdJournalUnlock(args);
    else if (command === 'journal-clear-session') await cmdJournalClearSession(args);
    else if (command === 'systemd-unit') await cmdSystemdUnit(args);
    else if (command === 'recovery-worker') await cmdRecoveryWorker(args);
    else {
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (args.json) {
      console.error(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      console.error(`ERROR: ${message}`);
    }
    process.exitCode = 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  let entry = resolve(process.argv[1]);
  try { entry = realpathSync(entry); } catch { /* keep unresolved path */ }
  return import.meta.url === pathToFileURL(entry).href;
}

if (isMainModule()) {
  main();
}
