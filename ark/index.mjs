import { adapterFor } from '../bridge.mjs';
export const type = 'continuum_ark';
export const label = 'Continuum · Ark';
export const createServerAdapter = () => adapterFor('Ark');
