const q = new URL(import.meta.url).search;
const adapterMod = q ? await import(`./a2a-adapter.mjs${q}`) : await import('./a2a-adapter.mjs');

export const type = 'a2a_agent';
export const label = 'A2A Agent (Universal)';

export function createServerAdapter(options = {}) {
  return adapterMod.createA2AAdapter(options);
}

export const createA2AAdapter = (...args) => adapterMod.createA2AAdapter(...args);
export const getConfigSchema = () => adapterMod.getConfigSchema();
export const sessionCodec = {
  deserialize: (raw) => adapterMod.sessionCodec.deserialize(raw),
  serialize: (params) => adapterMod.sessionCodec.serialize(params),
  getDisplayId: (params) => adapterMod.sessionCodec.getDisplayId(params),
};
export { createPeerAdapter, normalizePeerProfile, configurationFailureAdapter } from './bridge.mjs';
export { briefHash, dispatchState, peerFingerprint } from './dispatch-state.mjs';
