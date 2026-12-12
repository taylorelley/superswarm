// @ts-check
/**
 * A node's main loop: lease jobs up to its capacity, run each with a
 * deadline, renew leases on a heartbeat, and report results. A job whose
 * lease the broker no longer recognises is aborted and its result dropped.
 * A report the broker could not be reached for (an error marked
 * `retryable`) is retried for up to `deliverForMs` while the job is still
 * this node's; a result that never arrives is reported as a failure that
 * still carries what the job spent.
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
 *   deliverForMs?: number,
 *   retryDelaysMs?: number[],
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
  deliverForMs = 10 * 60_000,
  retryDelaysMs = [1000, 2000, 5000, 10_000, 30_000],
}) => {
  /** @type {Map<string, { job: Lease, controller: AbortController, timer: ReturnType<typeof setTimeout> }>} */
  const active = new Map();
  /** @type {string | null} */
  let nodeId = null;
  let stopped = false;
  /** Aborted by stop(), so a backoff sleep ends at once. */
  const stopping = new AbortController();
  let polling = false;
  let again = false;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pollTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let beatTimer = null;
  /** @type {Set<Promise<void>>} */
  const running = new Set();

  /**
   * Wait `ms`, or less if the node stops or the job's lease is lost first.
   * @param {number} ms @param {AbortController} controller
   */
  const backoff = (ms, controller) =>
    new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      /** @type {(() => void)} */
      function done() {
        clearTimeout(timer);
        stopping.signal.removeEventListener('abort', done);
        controller.signal.removeEventListener('abort', onAbort);
        resolve(undefined);
      }
      const onAbort = () => {
        if (controller.signal.reason !== 'deadline') done();
      };
      stopping.signal.addEventListener('abort', done);
      controller.signal.addEventListener('abort', onAbort);
    });

  /**
   * Send a report, retrying while the broker cannot be reached.
   * @param {() => Promise<void>} send @param {AbortController} controller
   */
  const deliver = async (send, controller) => {
    const end = now() + deliverForMs;
    const lost = () => controller.signal.aborted && controller.signal.reason !== 'deadline';
    for (let i = 0; ; i += 1) {
      try {
        return await send();
      } catch (error) {
        if (!(/** @type {any} */ (error)?.retryable) || stopped || lost() || now() >= end)
          throw error;
        if (i === 0)
          log(`cannot reach the broker (${/** @type {Error} */ (error).message}); retrying`);
        await backoff(
          Math.min(retryDelaysMs[Math.min(i, retryDelaysMs.length - 1)], end - now()),
          controller,
        );
        // Do not send again for a node that stopped, a lease that is gone, or a spent budget.
        if (stopped || lost() || now() >= end) throw error;
      }
    }
  };

  /** @param {any} job */
  const launch = (job) => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort('deadline'),
      Math.max(0, job.deadlineAt - now()),
    );
    active.set(job.id, { job, controller, timer });
    const id = /** @type {string} */ (nodeId);
    const lost = () => controller.signal.aborted && controller.signal.reason !== 'deadline';
    /** @param {string} message @param {any} usage */
    const reportFailure = (message, usage) =>
      deliver(() => client.fail(id, job.id, job.epoch, message, usage), controller).catch((e) =>
        log(`could not report: ${e.message}`),
      );
    const task = (async () => {
      try {
        /** @type {any} */
        let result;
        try {
          result = await execute(job, controller.signal);
        } catch (error) {
          if (lost()) return;
          const message = error instanceof Error ? error.message : String(error);
          log(`job ${job.id} (${job.kind}) failed on this node: ${message}`);
          await reportFailure(message, /** @type {any} */ (error)?.usage);
          return;
        }
        if (lost()) return;
        try {
          await deliver(() => client.complete(id, job.id, job.epoch, result), controller);
        } catch (error) {
          const message = /** @type {Error} */ (error).message;
          // Stopped, or the lease was lost meanwhile: the broker owns the job again.
          if (lost() || stopped) return;
          log(`could not deliver the result of job ${job.id}: ${message}`);
          // The broker may never see the result: at least count what it spent.
          await reportFailure(`could not deliver the result: ${message}`, result?.usage);
        }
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
        // Stopped while the request was out: the broker's lease expiry recovers these.
        if (stopped) break;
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
      stopping.abort();
      if (pollTimer) clearInterval(pollTimer);
      if (beatTimer) clearInterval(beatTimer);
      for (const { controller } of active.values()) controller.abort('stopped');
      await Promise.allSettled([...running]);
    },
    activeCount: () => active.size,
  };
};
