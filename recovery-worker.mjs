// Standalone recovery coordinator. It only requests Paperclip runs; the adapter
// itself revalidates the issue and serializes access to the shared journal.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const journalScript = fileURLToPath(new URL('./comment_journal.py', import.meta.url));

export function validateConfig(c) {
  const url = new URL(c.apiUrl);
  if (url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid API URL');
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('HTTP API must be loopback');
  if (!c.company || !c.agent || typeof c.path !== 'string' || !isAbsolute(c.path) || !c.cutover || typeof c.tokenFile !== 'string' || !isAbsolute(c.tokenFile)) throw new Error('Missing recovery configuration');
  return { ...c, apiUrl: url.href.replace(/\/$/, '') };
}

function pythonCommand(explicit) {
  const raw = explicit ?? process.env.PAPERCLIP_A2A_PYTHON ?? 'python3';
  return String(raw).trim() || 'python3';
}

export function queryJournal(input, python) {
  return new Promise((resolve, reject) => {
    const py = pythonCommand(python);
    const child = spawn(py, ['-B', journalScript], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', x => { out += x; });
    child.stderr.on('data', x => { err += x; });
    child.on('error', error => {
      if (error?.code === 'ENOENT') {
        reject(new Error(`Comment journal requires Python 3 ("${py}" not found in PATH)`));
      } else {
        reject(error);
      }
    });
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`journal failed: ${err.slice(-500) || `exit code ${code}`}`));
      try { resolve(JSON.parse(out)); } catch { reject(new Error('Invalid journal response')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

export async function scanOnce(config, { journal = queryJournal, fetcher = fetch, tokenReader = readFile, now = Date.now, backoff = new Map(), log = console.error } = {}) {
  const c = validateConfig(config);
  const candidates = await journal({ op: 'list_recovery_candidates', path: c.path, cutover: c.cutover, company: c.company, agent: c.agent });
  if (!Array.isArray(candidates)) throw new Error('Invalid recovery candidates');
  const candidateKeys = new Set(candidates.map(x => JSON.stringify(x)));
  for (const key of backoff.keys()) if (!candidateKeys.has(key)) backoff.delete(key);
  for (const prefix of candidates) {
    if (!Array.isArray(prefix) || prefix.length !== 3 || prefix[0] !== c.company || prefix[1] !== c.agent || typeof prefix[2] !== 'string' || !prefix[2]) throw new Error('Invalid recovery prefix');
    const key = JSON.stringify(prefix);
    const previous = backoff.get(key) || { attempts: 0, next: 0 };
    if (previous.next > now()) continue;
    // Update before network I/O; no response (including 202 skipped) proves delivery.
    const attempts = Math.min(previous.attempts + 1, 8);
    backoff.set(key, { attempts, next: now() + Math.min(300000, 5000 * (2 ** (attempts - 1))) });
    try {
      const token = (await tokenReader(c.tokenFile, 'utf8')).trim();
      if (!token || /[\r\n]/.test(token)) throw new Error('Invalid recovery credential');
      const response = await fetcher(`${c.apiUrl}/agents/${encodeURIComponent(c.agent)}/wakeup`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'on_demand', reason: 'a2a_journal_recovery', payload: { issueId: prefix[2] } }),
      });
      // Do not log bodies: they can contain sensitive data. A successful wake
      // merely requests a run; the journal decides whether work is finished.
      if (!response.ok) log(`[recovery] wake rejected HTTP ${response.status} for ${prefix[2]}`);
    } catch (error) {
      log(`[recovery] wake request failed for ${prefix[2]}: ${error?.name || 'Error'}`);
    }
  }
  return backoff;
}

export async function run(config, { signal, log = console.error } = {}) {
  const c = validateConfig(config);
  const backoff = new Map();
  while (!signal?.aborted) {
    try { await scanOnce(c, { backoff, log }); }
    catch (error) { log(`[recovery] scan failed: ${error?.message || 'unknown error'}`); }
    try { await sleep(5000, undefined, { signal }); } catch (error) { if (!signal?.aborted) throw error; }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  const config = { apiUrl: process.env.PAPERCLIP_API_URL, company: process.env.PAPERCLIP_COMPANY_ID, agent: process.env.PAPERCLIP_AGENT_ID, path: process.env.PAPERCLIP_A2A_JOURNAL, cutover: process.env.PAPERCLIP_A2A_CUTOVER, tokenFile: process.env.PAPERCLIP_RECOVERY_TOKEN_FILE };
  run(config, { signal: stop.signal }).catch(error => { console.error(`[recovery] fatal: ${error.message}`); process.exitCode = 1; });
}
