// @ts-check
/**
 * A node's main loop: lease jobs up to its capacity, run each with a
 * deadline, renew leases on a heartbeat, and report results. A job whose
 * lease the broker no longer recognises is aborted and its result dropped.
 */

/**
 * @typedef {{ id: string, epoch: number, kind: string, deadlineAt: number }} Lease
 * @param {{
 *   client: { register: (info: any) => Promise<string>, lease: (nodeId: string, capacity: number) => Promise<any[]>, heartbeat: (nodeId: string, leases: { id: string, epoch: number }[]) => Promise<{ renewed: string[], lost: string[] }>, complete: (nodeId: string, jobId: string, epoch: number, result: any) => Promise<void>, fail: (nodeId: string, jobId: string, epoch: number, error: string, usage?: any) => Promise<void> },
 *   info: any,
 *   maxAgentJobs: number,
 *   heartbeatMs: number,
 *   pollMs?: number,
 *   execute: (job: any, signal: AbortSignal) => Promise<any>,
 *   log?: (msg: string) => void,
 *   now?: () => number,
 * }} o
 */
export const createNodeDaemon = ({
  client,
  info,
  maxAgentJobs,
  heartbeatMs,
  pollMs = 2000,
  execute,
  log = () => {},
  now = Date.now,
}) => {
  /** @type {Map<string, { job: Lease, controller: AbortController, timer: ReturnType<typeof setTimeout> }>} */
  const active = new Map();
  /** @type {string | null} */
  let nodeId = null;
  let stopped = false;
  let polling = false;
  let again = false;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pollTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let beatTimer = null;
  /** @type {Set<Promise<void>>} */
  const running = new Set();

  /** @param {any} job */
  const launch = (job) => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort('deadline'),
      Math.max(0, job.deadlineAt - now()),
    );
    active.set(job.id, { job, controller, timer });
    const id = /** @type {string} */ (nodeId);
    const task = (async () => {
      try {
        const result = await execute(job, controller.signal);
        if (controller.signal.aborted && controller.signal.reason !== 'deadline') return;
        await client.complete(id, job.id, job.epoch, result);
      } catch (error) {
        if (controller.signal.aborted && controller.signal.reason !== 'deadline') return;
        const message = error instanceof Error ? error.message : String(error);
        log(`job ${job.id} (${job.kind}) failed on this node: ${message}`);
        await client
          .fail(id, job.id, job.epoch, message, error?.usage)
          .catch((e) => log(`could not report: ${e.message}`));
      } finally {
        clearTimeout(timer);
        active.delete(job.id);
      }
    })()
      .catch((error) => log(`job ${job.id}: ${error.message}`))
      .finally(() => {
        running.delete(task);
        if (!stopped) void poll();
      });
    running.add(task);
  };

  const poll = async () => {
    if (stopped || !nodeId) return;
    if (polling) {
      again = true;
      return;
    }
    polling = true;
    try {
      do {
        again = false;
        const free = maxAgentJobs - active.size;
        if (free <= 0) break;
        const jobs = await client.lease(nodeId, free);
        for (const job of jobs) launch(job);
      } while (again && !stopped);
    } catch (error) {
      log(`lease failed: ${/** @type {Error} */ (error).message}`);
    } finally {
      polling = false;
    }
  };

  const beat = async () => {
    if (stopped || !nodeId || active.size === 0) return;
    try {
      const leases = [...active.values()].map(({ job }) => ({ id: job.id, epoch: job.epoch }));
      const { lost } = await client.heartbeat(nodeId, leases);
      for (const id of lost) {
        const entry = active.get(id);
        if (entry) {
          log(`lost the lease on job ${id}; abandoning it`);
          entry.controller.abort('lost');
        }
      }
    } catch (error) {
      log(`heartbeat failed: ${/** @type {Error} */ (error).message}`);
    }
  };

  return {
    start: async () => {
      nodeId = await client.register(info);
      pollTimer = setInterval(() => void poll(), pollMs);
      beatTimer = setInterval(() => void beat(), heartbeatMs);
      // The process stays up for its server or CLI, not for these timers.
      pollTimer.unref?.();
      beatTimer.unref?.();
      await poll();
      return nodeId;
    },
    /** Lease now instead of at the next poll, e.g. after new work was queued. */
    wake: () => void poll(),
    /** Stop leasing, abort running jobs without reporting them, and wait for them to unwind. */
    stop: async () => {
      stopped = true;
      if (pollTimer) clearInterval(pollTimer);
      if (beatTimer) clearInterval(beatTimer);
      for (const { controller } of active.values()) controller.abort('stopped');
      await Promise.allSettled([...running]);
    },
    activeCount: () => active.size,
  };
};
