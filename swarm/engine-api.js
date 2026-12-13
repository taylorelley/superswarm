// @ts-check
/**
 * Publish the engine API (swarm/pack-api.js) for workflow packs that live
 * in other packages and so cannot import it: they read it from `globalThis`
 * under `ENGINE_API_KEY`. The pack loader calls this before importing a
 * pack; tests that import a pack directly load this module first
 * (`node --import ./swarm/engine-api.js`).
 */
import * as api from './pack-api.js';

/** Make the engine API available to packs. Idempotent. */
export const installEngineApi = () => {
  const g = /** @type {any} */ (globalThis);
  const current = g[api.ENGINE_API_KEY];
  if (current && current.ENGINE_API !== api.ENGINE_API)
    throw new Error(
      `another superswarm (engine API ${current.ENGINE_API}) is loaded in this process`,
    );
  if (!current) g[api.ENGINE_API_KEY] = Object.freeze({ ...api });
};

installEngineApi();
