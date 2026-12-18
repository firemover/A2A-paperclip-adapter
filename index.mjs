const q = new URL(import.meta.url).search;
const adapterMod = await import(`./a2a-adapter.mjs${q}`);

export const type = adapterMod.ADAPTER_TYPE;
export const label = adapterMod.ADAPTER_LABEL;

export function createServerAdapter(options = {}) {
  return adapterMod.createA2AAdapter(options);
}

export const createA2AAdapter = adapterMod.createA2AAdapter;
export const getConfigSchema = adapterMod.getConfigSchema;
export const sessionCodec = adapterMod.sessionCodec;
export { createPeerAdapter, normalizePeerProfile, configurationFailureAdapter } from './bridge.mjs';
export { briefHash, dispatchState, peerFingerprint } from './dispatch-state.mjs';
