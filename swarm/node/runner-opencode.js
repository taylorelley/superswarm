// @ts-check
/**
 * Drive one agent turn on an OpenCode 2 server over its HTTP API. The node
 * calls `run` once per job (or per in-job gate retry). The API surface used
 * is small and listed in docs/swarm.md ("Verified against").
 */

/**
 * Headless sessions have no one to answer a permission prompt, so an `ask`
 * rule would stall the job until its deadline. Applied on top of the
 * agent's own rules. The worktree is disposable; the scope guard and the
 * review decide what survives.
 */
export const HEADLESS_PERMISSIONS = [{ action: '*', resource: '*', effect: 'allow' }];

export class OpenCodeError extends Error {
  /** @param {string} method @param {string} path @param {number} status @param {string} body */
  constructor(method, path, status, body) {
    super(`OpenCode ${method} ${path} answered ${status}: ${body.slice(0, 300)}`);
    this.status = status;
  }
}

/**
 * @typedef {{ sessionID: string, text: string, outcome: string, costUsd: number, inputTokens: number, outputTokens: number, model: string | null }} TurnResult
 * @typedef {{ agent: string, directory: string, prompt: string, sessionID?: string | null, title?: string, signal?: AbortSignal }} TurnRequest
 */

/** Default bound for one POST /wait chunk; see `waitTimeoutMs` below. */
const DEFAULT_WAIT_TIMEOUT_MS = 60_000;

/** Default bound for best-effort interrupt cleanup; see `interruptTimeoutMs`. */
const DEFAULT_INTERRUPT_TIMEOUT_MS = 5_000;

/**
 * @param {{ url: string | null, headers?: Record<string, string>, fetchImpl?: typeof fetch, pollMs?: number, sleep?: (ms: number) => Promise<void>, waitTimeoutMs?: number, interruptTimeoutMs?: number }} o
 */
export const createOpenCodeRunner = ({
  url,
  headers = {},
  fetchImpl = fetch,
  pollMs = 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // One POST /wait may hold at most this long. It must stay well under
  // undici's 300s default headersTimeout: a single unbounded /wait made
  // long turns die with "fetch failed" after ~300s. /wait is re-callable
  // and the run loop re-checks recentMessages either way, so expiring a
  // chunk and polling again is safe; the session keeps running meanwhile.
  waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
  // Bound for best-effort interrupt cleanup. Give-up cleanup awaits the
  // interrupt before rethrowing the original error, so an interrupt call
  // that never answers must time out on its own instead of hanging the
  // rejection (and masking the real failure) indefinitely.
  interruptTimeoutMs = DEFAULT_INTERRUPT_TIMEOUT_MS,
}) => {
  if (!url) {
    throw new Error(
      'opencode.url is not set: start `opencode serve` and put its URL in superswarm.json as opencode.url (see docs/swarm.md)',
    );
  }
  // Settings JSON can carry null or a string here (the destructuring default
  // only covers undefined), and that must not silently disable chunking and
  // bring back the 300s kill: any non-number/non-finite value falls back to
  // the default. An explicit finite <= 0 still disables the chunk timer.
  const chunkTimeoutMs =
    typeof waitTimeoutMs === 'number' && Number.isFinite(waitTimeoutMs)
      ? waitTimeoutMs
      : DEFAULT_WAIT_TIMEOUT_MS;
  // Same settings-JSON hazard as above: only a positive finite number is
  // honoured. Unlike the chunk timer there is no "disable" value here --
  // an unbounded interrupt cleanup is exactly the hang this bound exists
  // to prevent, so <= 0 falls back to the default too.
  const interruptBoundMs =
    typeof interruptTimeoutMs === 'number' &&
    Number.isFinite(interruptTimeoutMs) &&
    interruptTimeoutMs > 0
      ? interruptTimeoutMs
      : DEFAULT_INTERRUPT_TIMEOUT_MS;
  const base = url.replace(/\/+$/, '');

  /** @param {string} method @param {string} path @param {unknown} [body] @param {AbortSignal} [signal] */
  const call = async (method, path, body, signal) => {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const text = await response.text();
    if (!response.ok) throw new OpenCodeError(method, path, response.status, text);
    return text ? JSON.parse(text) : null;
  };

  const session = (/** @type {string} */ id) => `/api/session/${encodeURIComponent(id)}`;

  /** Newest first. @param {string} id */
  const recentMessages = async (id) =>
    /** @type {any[]} */ (
      (await call('GET', `${session(id)}/message?order=desc&limit=100`)).data ?? []
    );

  /**
   * Messages newer than `markerId`, oldest first. With no marker, all of them.
   * @param {any[]} desc @param {string | null} markerId
   */
  const newerThan = (desc, markerId) => {
    const out = [];
    for (const m of desc) {
      if (markerId && m.id === markerId) break;
      out.push(m);
    }
    return out.reverse();
  };

  /**
   * Best-effort interrupt; never rejects. Without a caller signal the call
   * bounds itself by `interruptTimeoutMs`, so even the fire-and-forget
   * abort listener cannot leave a hung request dangling. Callers that need
   * a specific bound (give-up cleanup) pass their own signal.
   * @param {string} id @param {AbortSignal} [signal]
   */
  const interrupt = async (id, signal) => {
    await call(
      'POST',
      `${session(id)}/interrupt`,
      undefined,
      signal ?? AbortSignal.timeout(interruptBoundMs),
    ).catch(() => {});
  };

  /**
   * One bounded POST /wait. Resolves when the server answers OR when the
   * chunk expires: an expired chunk is not an error, the turn is simply
   * still running and the caller re-polls. Throws the job signal's reason
   * when the job aborts, and any genuine failure (network, 5xx) as-is.
   * Expiry is classified by our own timer marker below, never by matching
   * the aborted fetch's error name or message.
   * @param {string} id @param {AbortSignal} [signal]
   */
  const waitChunk = async (id, signal) => {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const controller = new AbortController();
    const chunkExpired = new Error('wait chunk expired');
    let expired = false;
    const timer =
      chunkTimeoutMs > 0
        ? setTimeout(() => {
            expired = true;
            controller.abort(chunkExpired);
          }, chunkTimeoutMs)
        : null;
    const onJobAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onJobAbort, { once: true });
    try {
      await call(
        'POST',
        `/api/experimental/session/${encodeURIComponent(id)}/wait`,
        undefined,
        controller.signal,
      );
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (expired) return;
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onJobAbort);
    }
  };

  /**
   * Run one turn and wait for the session to go idle.
   * @param {TurnRequest} req
   * @returns {Promise<TurnResult>}
   */
  const run = async ({ agent, directory, prompt, sessionID = null, title, signal }) => {
    let id = sessionID;
    if (id) {
      await call('POST', `${session(id)}/agent`, { agent });
    } else {
      const created = await call('POST', '/api/session', {
        agent,
        title: title ?? `superswarm: ${agent}`,
        location: { directory },
        permissions: HEADLESS_PERMISSIONS,
      });
      id = /** @type {string} */ (created.data.id);
    }
    const sid = id;
    const before = (await call('GET', session(sid))).data;
    const marker = (await recentMessages(sid))[0]?.id ?? null;

    const onAbort = () => void interrupt(sid);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await call('POST', `${session(sid)}/prompt`, { text: prompt }, signal);
      /** @type {any} */
      let idle = null;
      /** @type {any[]} */
      let fresh = [];
      while (!idle) {
        if (signal?.aborted) throw signal.reason ?? new Error('aborted');
        await waitChunk(sid, signal);
        fresh = newerThan(await recentMessages(sid), marker);
        idle = fresh.find((m) => m.type === 'idle');
        if (!idle) await sleep(pollMs);
      }
      const after = (await call('GET', session(sid))).data;
      const replies = fresh.filter((m) => m.type === 'assistant');
      const text = replies
        .flatMap((m) => (m.content ?? []).filter((c) => c.type === 'text').map((c) => c.text))
        .join('\n');
      const lastModel = replies.at(-1)?.model;
      return {
        sessionID: sid,
        text,
        outcome: idle.outcome,
        costUsd: Math.max(0, (after.cost ?? 0) - (before.cost ?? 0)),
        inputTokens: Math.max(0, (after.tokens?.input ?? 0) - (before.tokens?.input ?? 0)),
        outputTokens: Math.max(0, (after.tokens?.output ?? 0) - (before.tokens?.output ?? 0)),
        model: lastModel ? `${lastModel.providerID}/${lastModel.id}` : null,
      };
    } catch (error) {
      // Giving up on this turn: interrupt best-effort so the session does
      // not keep running orphaned (interrupt already swallows errors). On a
      // job-signal abort the listener above has already interrupted too;
      // a second interrupt is harmless. The cleanup gets its own short,
      // independent timeout -- never the job signal, which may already be
      // aborted -- so a hung interrupt cannot delay or mask the original
      // error being rethrown below.
      await interrupt(sid, AbortSignal.timeout(interruptBoundMs));
      throw error;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };

  /** Agent ids the server offers in `directory`. @param {string} directory */
  const listAgents = async (directory) => {
    const r = await call(
      'GET',
      `/api/agent?location%5Bdirectory%5D=${encodeURIComponent(directory)}`,
    );
    return /** @type {string[]} */ ((r.data ?? []).map((/** @type {any} */ a) => a.id));
  };

  return { run, interrupt, listAgents };
};

/** The runner the node uses, from `swarm` settings. @param {any} swarm */
export const createRunner = (swarm) =>
  createOpenCodeRunner({
    url: swarm.opencode?.url ?? null,
    headers: swarm.opencode?.headers ?? {},
    waitTimeoutMs: swarm.opencode?.waitTimeoutMs,
    interruptTimeoutMs: swarm.opencode?.interruptTimeoutMs,
  });
