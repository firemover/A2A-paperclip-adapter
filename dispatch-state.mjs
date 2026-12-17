import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

// A trusted local operator, not a Paperclip issue, provisions this directory (0700).
// A single issue can be dispatched at most once, even on a different run or peer.
export const briefHash = text => createHash('sha256').update(text, 'utf8').digest('hex');

export function peerFingerprint({ name, endpoint, cardEndpoint = endpoint, protocolProfile, expectedCardName, bindingKey, adapterType, receiptTexts = [], receiptPrefixes = [] }) {
  return createHash('sha256')
    .update(JSON.stringify({
      adapterType,
      name,
      bindingKey,
      endpoint,
      cardEndpoint,
      expectedCardName,
      protocolProfile,
      receiptTexts,
      receiptPrefixes,
    }), 'utf8')
    .digest('hex');
}

export function dispatchState(directory = new URL('./operator-state/', import.meta.url)) {
  return {
    async approved({ issueId, agentId, companyId, text, peerFingerprint: peerFp }) {
      let file;
      try {
        file = await open(new URL(`${issueId}.approved.json`, directory), constants.O_RDONLY | constants.O_NOFOLLOW);
        const info = await file.stat();
        if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid() || info.size > 4096) return false;
        const a = JSON.parse(await file.readFile('utf8'));
        return a.issueId === issueId && a.agentId === agentId && a.companyId === companyId &&
          a.briefSha256 === briefHash(text) &&
          a.peerFingerprint === peerFp;
      } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ELOOP' || e instanceof SyntaxError) return false;
        throw e;
      } finally { await file?.close(); }
    },
    async reserve({ issueId, companyId, agentId, runId, approvedHash, peerFingerprint: peerFp }) {
      let file;
      try {
        file = await open(new URL(`${issueId}.dispatch.json`, directory), 'wx', 0o600);
      } catch (e) {
        if (e.code === 'EEXIST') return null;
        throw e;
      }
      try {
        await file.writeFile(JSON.stringify({
          issueId, companyId, agentId, runId, approvedHash, peerFingerprint: peerFp, at: new Date().toISOString(),
        }) + '\n');
        await file.sync();
      } finally { await file.close(); }
      const dir = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
      try { await dir.sync(); } finally { await dir.close(); }
      return { async record(event) {
        const log = await open(new URL(`${issueId}.dispatch.json`, directory), 'a');
        try { await log.appendFile(JSON.stringify(event) + '\n'); await log.sync(); }
        finally { await log.close(); }
      } };
    },
  };
}
