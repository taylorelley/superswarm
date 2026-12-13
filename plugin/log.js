// @ts-check
/**
 * Logging and error containment for the OpenCode plugin. A throw out of an
 * OpenCode hook fails the operation it intercepts, and a throw out of a
 * transform silently drops that registration, so every body is wrapped in
 * `guard` or `guardSync`, which log and return a fallback instead.
 */

const PREFIX = '[superswarm/opencode]';
const debugOn = () => /^(1|true|yes|on)$/i.test(process.env.SUPERSWARM_DEBUG ?? '');

/** @param {...unknown} args */
export const debug = (...args) => {
  if (debugOn()) console.error(PREFIX, ...args);
};
/** @param {...unknown} args */
export const warn = (...args) => console.warn(PREFIX, ...args);
/** @param {...unknown} args */
export const error = (...args) => console.error(PREFIX, ...args);

/** @param {unknown} err */
const describe = (err) => (err instanceof Error && err.stack ? err.stack : err);

/**
 * Run `fn`, returning `fallback` if it throws or rejects.
 * @template T @param {string} label @param {() => T | Promise<T>} fn @param {T} [fallback]
 */
export const guard = async (label, fn, fallback) => {
  try {
    return await fn();
  } catch (err) {
    error(`${label} failed:`, describe(err));
    return fallback;
  }
};

/**
 * Synchronous `guard`, for transforms (OpenCode requires them synchronous).
 * @template T @param {string} label @param {() => T} fn @param {T} [fallback]
 */
export const guardSync = (label, fn, fallback) => {
  try {
    return fn();
  } catch (err) {
    error(`${label} failed:`, describe(err));
    return fallback;
  }
};

/**
 * Wrap a hook so a throw never escapes into the host.
 * @param {string} label @param {(...args: any[]) => unknown} fn
 */
export const guardHook =
  (label, fn) =>
  async (/** @type {any[]} */ ...args) => {
    await guard(label, () => fn(...args));
  };
