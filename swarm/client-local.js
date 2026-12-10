// @ts-check
/**
 * The local node's connection to the scheduler: direct calls in the
 * broker's process, with the same async shape the phase-3 HTTP client will
 * have. `onChange` lets the broker wake the integrator after a result.
 */

/** @param {{ scheduler: ReturnType<typeof import('./scheduler.js').createScheduler>, onChange?: () => void }} o */
export const createLocalClient = ({ scheduler, onChange = () => {} }) => ({
  /** @param {any} info */
  register: async (info) => scheduler.registerNode(info),
  /** @param {string} nodeId @param {number} capacity */
  lease: async (nodeId, capacity) => scheduler.lease(nodeId, capacity),
  /** @param {string} nodeId @param {{ id: string, epoch: number }[]} leases */
  heartbeat: async (nodeId, leases) => scheduler.heartbeat(nodeId, leases),
  /** @param {string} nodeId @param {string} jobId @param {number} epoch @param {any} result */
  complete: async (nodeId, jobId, epoch, result) => {
    scheduler.complete(nodeId, jobId, epoch, result);
    onChange();
  },
  /** @param {string} nodeId @param {string} jobId @param {number} epoch @param {string} error @param {any} [usage] */
  fail: async (nodeId, jobId, epoch, error, usage) => {
    scheduler.failJob(nodeId, jobId, epoch, error, usage);
    onChange();
  },
});
