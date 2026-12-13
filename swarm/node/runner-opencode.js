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

/**
 * @param {{ url: string | null, headers?: Record<string, string>, fetchImpl?: typeof fetch, pollMs?: number, sleep?: (ms: number) => Promise<void> }} o
 */
export const createOpenCodeRunner = ({
  url,
  headers = {},
  fetchImpl = fetch,
  pollMs = 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) => {
  if (!url) {
    throw new Error(
      'opencode.url is not set: start `opencode serve` and put its URL in superswarm.json as opencode.url (see docs/swarm.md)',
    );
  }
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

  /** @param {string} id */
  const interrupt = async (id) => {
    await call('POST', `${session(id)}/interrupt`).catch(() => {});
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
      await call('POST', `${session(sid)}/prompt`, { text: prompt });
      /** @type {any} */
      let idle = null;
      /** @type {any[]} */
      let fresh = [];
      while (!idle) {
        if (signal?.aborted) throw signal.reason ?? new Error('aborted');
        await call(
          'POST',
          `/api/experimental/session/${encodeURIComponent(sid)}/wait`,
          undefined,
          signal,
        );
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
  });
