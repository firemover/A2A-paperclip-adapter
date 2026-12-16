import { readFile } from 'node:fs/promises';
import { configurationFailureAdapter, createPeerAdapter, normalizePeerProfile } from '../bridge.mjs';

let profile = null;
try {
  profile = normalizePeerProfile(JSON.parse(await readFile(new URL('./peer.json', import.meta.url), 'utf8')));
} catch {
  // Invalid operator configuration is reported by the adapter, not as a module-load crash.
}

export const type = profile?.adapterType ?? 'continuum_peer';
export const label = profile ? `Continuum · ${profile.name}` : 'Continuum · invalid peer configuration';
export const createServerAdapter = () => profile
  ? createPeerAdapter(profile)
  : configurationFailureAdapter('Peer profile is missing or invalid; no external work was sent');
