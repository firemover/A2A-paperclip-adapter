import { readFile } from 'node:fs/promises';
import { createPeerAdapter } from '../bridge.mjs';

async function loadProfile() {
  const raw = JSON.parse(await readFile(new URL('./peer.json', import.meta.url), 'utf8'));
  return raw;
}

const profile = await loadProfile();

export const type = profile.adapterType;
export const label = `Continuum · ${profile.name}`;
export const createServerAdapter = () => createPeerAdapter(profile);
