#!/usr/bin/env node
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAuthHeaders,
  detectProtocolFamily,
  discoverAgentCard,
} from '../a2a-client.mjs';
import { ADAPTER_TYPE } from '../a2a-adapter.mjs';
import { initCommentJournal } from '../durable-comment-wakes.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function parseArgs(argv) {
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
        if (next && !next.startsWith('--')) {
          args[key] = next;
          i++;
        } else {
          args[key] = true;
        }
      }
    } else if (cur === '-h') {
      args.help = true;
    } else {
      args._.push(cur);
    }
  }
  return args;
}

function normalizePaperclipBase(raw) {
  const value = (raw || process.env.PAPERCLIP_URL || 'http://127.0.0.1:3100').trim().replace(/\/+$/, '');
  return value.endsWith('/api') ? value.slice(0, -4) : value;
}

function printHelp() {
  console.log(`paperclip-a2a — Universal A2A Adapter Installer & CLI

Usage:
  node bin/install.mjs <command> [options]

Commands:
  install                 Install (or reload) a2a_agent in Paperclip from this directory
  connect                 Probe an A2A agent, run Paperclip test-environment, and create/update agent
  probe <endpoint>        Check an A2A agent's Agent Card, protocol, streaming, and auth schemes
  doctor                  Check Paperclip health, a2a_agent registration, config-schema, and ui-parser
  init-journal            Initialize a shared SQLite durable comment journal (--path, --cutover)

Common Options:
  --paperclip <url>       Paperclip base URL (default: $PAPERCLIP_URL or http://127.0.0.1:3100)
  --email <email>         Paperclip board user email (or $PAPERCLIP_EMAIL)
  --password <password>   Paperclip board user password (or $PAPERCLIP_PASSWORD)
  --json                  Print machine-readable JSON output (recommended for AI agents)

Connect / Probe Options:
  --endpoint <url>        A2A agent base URL (e.g. http://127.0.0.1:18800/)
  --card-url <url>        Optional custom Agent Card URL
  --company <prefix|id>   Paperclip company issuePrefix (e.g. CON) or UUID
  --name <name>           Agent name in Paperclip (defaults to Agent Card name)
  --role <role>           Paperclip agent role (default: engineer)
  --auth-type <type>      none | bearer | basic | api_key (default: none)
  --auth-token <secret>   Secret for bearer / basic / api_key
  --auth-user <user>      Username for basic auth
  --auth-header <name>    Header name for api_key (default: X-API-Key)
  --transport <mode>      auto | streaming | polling (default: auto)
  --session <strategy>    issue | agent | run (default: issue)
  --wake <mode>           issues | assigned_only | all (default: issues)
  --access-mode <mode>    actions | full_api | text_only (default: actions)
  --comment-journal <p>   Optional absolute path to pre-initialized SQLite comment journal
  --comment-cutover <iso> Optional ISO 8601 cutover timestamp with timezone
  --allow-http            Allow plain HTTP for non-loopback endpoints (dev only)

Examples:
  node bin/install.mjs install --paperclip http://127.0.0.1:3100
  node bin/install.mjs probe http://127.0.0.1:18800/ --json
  node bin/install.mjs connect --company CON --endpoint http://127.0.0.1:18800/ --name "Ouroboros A2A"
`);
}

async function paperclipAuthHeaders(baseUrl, args) {
  const headers = {
    Origin: baseUrl,
    'Content-Type': 'application/json',
  };

  const email = args.email || process.env.PAPERCLIP_EMAIL;
  const password = args.password || process.env.PAPERCLIP_PASSWORD;

  if (email && password) {
    const res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Paperclip login failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
    const cookie = setCookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');
    if (cookie) headers.Cookie = cookie;
  } else if (process.env.PAPERCLIP_API_TOKEN) {
    headers.Authorization = `Bearer ${process.env.PAPERCLIP_API_TOKEN}`;
  }

  return headers;
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  return { ok: res.ok, status: res.status, data };
}

async function cmdProbe(args) {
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
    authHeaders,
    signal,
    allowInsecureRemoteHttp: Boolean(args['allow-http']),
  });
  const protocolFamily = detectProtocolFamily(discovered.card, 'auto');
  const report = {
    ok: true,
    endpoint: discovered.endpoint,
    resolvedCardUrl: discovered.resolvedCardUrl,
    name: discovered.card.name || null,
    version: discovered.card.version || null,
    protocolVersion: discovered.card.protocolVersion || protocolFamily,
    protocolFamily,
    preferredTransport: discovered.card.preferredTransport || 'JSONRPC',
    capabilities: discovered.capabilities,
    skillsCount: discovered.skills.length,
    securitySchemes: Object.keys(discovered.securitySchemes),
  };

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
  return report;
}

async function cmdInstall(args) {
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const headers = await paperclipAuthHeaders(baseUrl, args);
  const localDir = resolve(args.path || REPO_ROOT);

  // Check if already installed
  const existing = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}`, { headers });
  let action = 'installed';
  let response;
  if (existing.ok && existing.data?.loaded) {
    response = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/reload`, {
      method: 'POST',
      headers,
    });
    action = 'reloaded';
  } else {
    response = await apiJson(`${baseUrl}/api/adapters/install`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ packageName: localDir, isLocalPath: true }),
    });
  }

  if (!response.ok) {
    throw new Error(`Paperclip adapter ${action} failed (HTTP ${response.status}): ${JSON.stringify(response.data)}`);
  }

  const schemaRes = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/config-schema`, { headers });
  const parserRes = await fetch(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/ui-parser.js`, { headers });

  const report = {
    ok: true,
    action,
    adapterType: ADAPTER_TYPE,
    paperclipUrl: baseUrl,
    localPath: localDir,
    fieldsCount: Array.isArray(schemaRes.data?.fields) ? schemaRes.data.fields.length : 0,
    uiParserLoaded: parserRes.ok,
    result: response.data,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`OK: Adapter "${ADAPTER_TYPE}" ${action} in Paperclip (${baseUrl})`);
    console.log(`  Local path:     ${localDir}`);
    console.log(`  UI schema:      ${report.fieldsCount} fields`);
    console.log(`  UI log parser:  ${report.uiParserLoaded ? 'loaded' : 'not loaded'}`);
  }
  return report;
}

async function cmdDoctor(args) {
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const health = await apiJson(`${baseUrl}/api/health`);
  const headers = await paperclipAuthHeaders(baseUrl, args);
  const adapter = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}`, { headers });
  const schema = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/config-schema`, { headers });
  const parser = await fetch(`${baseUrl}/api/adapters/${ADAPTER_TYPE}/ui-parser.js`, { headers });

  const report = {
    ok: Boolean(health.ok && adapter.ok && adapter.data?.loaded && schema.ok && parser.ok),
    paperclipUrl: baseUrl,
    health: health.ok ? health.data : { error: `HTTP ${health.status}` },
    adapterRegistered: Boolean(adapter.ok && adapter.data?.loaded),
    adapterVersion: adapter.data?.version || null,
    configSchemaFields: Array.isArray(schema.data?.fields) ? schema.data.fields.length : 0,
    uiParserLoaded: parser.ok,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Paperclip (${baseUrl}): ${health.ok ? 'healthy' : 'UNREACHABLE'}`);
    console.log(`Adapter ${ADAPTER_TYPE}: ${report.adapterRegistered ? `loaded (v${report.adapterVersion || '?'})` : 'NOT INSTALLED'}`);
    console.log(`Config schema: ${report.configSchemaFields} fields`);
    console.log(`UI parser:     ${report.uiParserLoaded ? 'loaded' : 'missing'}`);
  }
  if (!report.ok) process.exitCode = 1;
  return report;
}

async function cmdConnect(args) {
  const endpoint = args.endpoint || args._[1];
  if (!endpoint) throw new Error('connect requires --endpoint <url>');
  const baseUrl = normalizePaperclipBase(args.paperclip);
  const headers = await paperclipAuthHeaders(baseUrl, args);

  // 1. Ensure adapter is installed
  const adapterCheck = await apiJson(`${baseUrl}/api/adapters/${ADAPTER_TYPE}`, { headers });
  if (!adapterCheck.ok || !adapterCheck.data?.loaded) {
    await cmdInstall({ ...args, json: false });
  }

  // 2. Probe A2A agent card
  const probe = await cmdProbe({ ...args, endpoint, json: false });

  // 3. Resolve Paperclip company
  const companiesRes = await apiJson(`${baseUrl}/api/companies`, { headers });
  if (!companiesRes.ok || !Array.isArray(companiesRes.data)) {
    throw new Error(`Failed to list Paperclip companies (HTTP ${companiesRes.status})`);
  }
  const activeCompanies = companiesRes.data.filter(c => c.status !== 'archived');
  let company = null;
  if (args.company) {
    const q = String(args.company).trim().toLowerCase();
    company = companiesRes.data.find(
      c => c.id.toLowerCase() === q || (c.issuePrefix || '').toLowerCase() === q || (c.name || '').toLowerCase() === q,
    );
    if (!company) throw new Error(`Company "${args.company}" not found in Paperclip`);
  } else if (activeCompanies.length === 1) {
    company = activeCompanies[0];
  } else {
    throw new Error(
      `Multiple companies found (${activeCompanies.map(c => c.issuePrefix || c.name).join(', ')}); pass --company <prefix|id>`,
    );
  }

  const adapterConfig = {
    endpoint: probe.endpoint,
    ...(args['card-url'] ? { cardUrl: args['card-url'] } : {}),
    authType: args['auth-type'] || 'none',
    ...(args['auth-token'] ? { authToken: args['auth-token'] } : {}),
    ...(args['auth-user'] ? { authUsername: args['auth-user'] } : {}),
    ...(args['auth-header'] ? { authHeaderName: args['auth-header'] } : {}),
    transportMode: args.transport || 'auto',
    sessionStrategy: args.session || 'issue',
    wakeMode: args.wake || 'issues',
    paperclipAccessMode: args['access-mode'] || 'actions',
    ...(args['comment-journal'] ? { commentJournalPath: args['comment-journal'] } : {}),
    ...(args['comment-cutover'] ? { commentCutover: args['comment-cutover'] } : {}),
    ...(args['allow-http'] ? { allowInsecureRemoteHttp: true } : {}),
  };

  // 4. Run Paperclip test-environment
  const envRes = await apiJson(`${baseUrl}/api/companies/${company.id}/adapters/${ADAPTER_TYPE}/test-environment`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ adapterConfig }),
  });
  if (!envRes.ok || envRes.data?.status === 'fail') {
    throw new Error(`Paperclip test-environment failed: ${JSON.stringify(envRes.data)}`);
  }

  // 5. Create or update agent
  const agentName = args.name || probe.name || 'A2A Agent';
  const agentsRes = await apiJson(`${baseUrl}/api/companies/${company.id}/agents`, { headers });
  const existingAgent = Array.isArray(agentsRes.data)
    ? agentsRes.data.find(a => a.adapterType === ADAPTER_TYPE && a.name === agentName)
    : null;

  let agentRes;
  let agentAction;
  if (existingAgent) {
    agentRes = await apiJson(`${baseUrl}/api/agents/${existingAgent.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ adapterConfig }),
    });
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
    });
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
      id: agentRes.data?.id || agentRes.data?.agent?.id,
      name: agentName,
      adapterType: ADAPTER_TYPE,
    },
    endpoint: probe.endpoint,
    testEnvironmentStatus: envRes.data?.status,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`OK: Agent "${agentName}" ${agentAction} in company ${company.name} (${company.issuePrefix})`);
    console.log(`  Agent ID:  ${report.agent.id}`);
    console.log(`  Endpoint:  ${probe.endpoint}`);
    console.log(`  Env check: ${report.testEnvironmentStatus}`);
  }
  return report;
}

async function cmdInitJournal(args) {
  const path = args.path || args['comment-journal'];
  const cutover = args.cutover || args['comment-cutover'];
  if (!path || !cutover) {
    throw new Error('init-journal requires --path <absolute-sqlite-path> and --cutover <ISO-8601-with-tz>');
  }
  const report = await initCommentJournal({ path, cutover });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`OK: Initialized durable comment journal at ${path} (cutover: ${cutover})`);
  }
  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'install';
  if (args.help || command === 'help') {
    printHelp();
    return;
  }

  try {
    if (command === 'install') await cmdInstall(args);
    else if (command === 'probe') await cmdProbe(args);
    else if (command === 'doctor') await cmdDoctor(args);
    else if (command === 'connect') await cmdConnect(args);
    else if (command === 'init-journal') await cmdInitJournal(args);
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

main();
