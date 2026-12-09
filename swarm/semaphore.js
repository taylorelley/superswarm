// @ts-check
/**
 * At most `limit` concurrent runs. A finishing run hands its slot straight
 * to the next waiter, so a new caller can never slip in between.
 * @param {number} limit
 */
export const createSemaphore = (limit) => {
  let active = 0;
  /** @type {(() => void)[]} */
  const queue = [];
  return {
    /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
    run: async (fn) => {
      if (active < limit) active += 1;
      else await new Promise((resolve) => queue.push(() => resolve(undefined)));
      try {
        return await fn();
      } finally {
        const next = queue.shift();
        if (next) next();
        else active -= 1;
      }
    },
  };
};
