import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  createOpenCodeRunner,
  createRunner,
  HEADLESS_PERMISSIONS,
} from '../../swarm/node/runner-opencode.js';

/**
 * A fake OpenCode server: one turn per prompt, answered by `reply(text)`.
 * The turn finishes on the first /wait after the prompt.
 */
const fakeServer = async ({
  reply = () => 'done',
  outcome = 'succeeded',
  hangWait = false,
  waitDelayMs = 0,
  failWait = false,
  hangPrompt = false,
  hangInterrupt = false,
} = {}) => {
  const state = { sessions: new Map(), requests: [], seq: 0 };
  const nextId = (p) => `${p}_${String(++state.seq).padStart(4, '0')}`;
  /** Finish the pending turn on `s`: assistant reply, then the idle message. */
  const completeTurn = (/** @type {any} */ s) => {
    if (s.pending === null) return;
    const text = reply(s.pending, s);
    s.pending = null;
    s.readyAt = null;
    s.cost += 0.25;
    s.tokens = { ...s.tokens, input: s.tokens.input + 100, output: s.tokens.output + 20 };
    s.messages.push({
      id: nextId('msg'),
      type: 'assistant',
      agent: s.agent,
      model: { providerID: 'prov', id: 'model-1' },
      content: [
        { type: 'reasoning', text: 'hmm' },
        { type: 'text', text },
      ],
      time: { created: Date.now() },
    });
    s.messages.push({
      id: nextId('msg'),
      type: 'idle',
      outcome,
      time: { created: Date.now() },
    });
  };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = body ? JSON.parse(body) : undefined;
    state.requests.push({
      method: req.method,
      url: req.url,
      body: json,
      auth: req.headers.authorization,
    });
    const send = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(data === undefined ? '' : JSON.stringify(data));
    };
    const u = new URL(req.url, 'http://x');
    const m = u.pathname.match(/^\/api(?:\/experimental)?\/session(?:\/([^/]+))?(?:\/(\w+))?$/);
    if (u.pathname === '/api/agent') {
      return send(200, {
        location: { directory: u.searchParams.get('location[directory]') },
        data: [{ id: 'implementer' }, { id: 'task-reviewer' }],
      });
    }
    if (!m) return send(404, { error: 'nope' });
    const [, id, action] = m;
    if (!id && req.method === 'POST') {
      const s = {
        id: nextId('ses'),
        agent: json.agent,
        location: json.location,
        permissions: json.permissions,
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        messages: [],
        pending: null,
      };
      state.sessions.set(s.id, s);
      return send(200, { data: s });
    }
    const s = state.sessions.get(id);
    if (!s) return send(404, { error: 'SessionNotFound' });
    if (!action && req.method === 'GET')
      return send(200, { data: { id: s.id, cost: s.cost, tokens: s.tokens } });
    if (action === 'agent') {
      s.agent = json.agent;
      return send(204);
    }
    if (action === 'prompt') {
      if (hangPrompt) return; // never answers; the client must abort
      s.messages.push({
        id: nextId('msg'),
        type: 'user',
        text: json.text,
        time: { created: Date.now() },
      });
      s.pending = json.text;
      return send(200, { data: { id: 'inbox' } });
    }
    if (action === 'wait') {
      if (hangWait) return; // never answers; the client must abort
      if (failWait) return send(500, { error: 'wait exploded' });
      if (waitDelayMs && s.pending !== null) {
        // Hold this /wait open until the turn is ready, like a long-running
        // turn: the client may abort and re-call /wait meanwhile.
        s.readyAt ??= Date.now() + waitDelayMs;
        const remaining = Math.max(0, s.readyAt - Date.now());
        if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
        completeTurn(s);
        if (res.destroyed) return; // the client gave up on this chunk
        return send(204);
      }
      completeTurn(s);
      return send(204);
    }
    if (action === 'message') {
      const limit = Number(u.searchParams.get('limit') ?? 50);
      const list = [...s.messages].reverse().slice(0, limit);
      return send(200, { data: list, cursor: {} });
    }
    if (action === 'interrupt') {
      if (hangInterrupt) return; // never answers; cleanup must time out, not hang
      s.interrupted = true;
      return send(200, { data: {} });
    }
    return send(404, { error: 'nope' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    state,
    close: () => {
      // Hung /wait or /prompt handlers (and their keep-alive sockets) would
      // otherwise stall server.close() until a timeout.
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
};

test('a fresh turn creates a session in the worktree and returns its reply and usage', async () => {
  const srv = await fakeServer({ reply: () => 'all good\nSWARM-VERDICT: approve' });
  const runner = createOpenCodeRunner({
    url: srv.url,
    headers: { authorization: 'Basic abc' },
    pollMs: 1,
  });
  const r = await runner.run({
    agent: 'task-reviewer',
    directory: '/tmp/wt',
    prompt: 'review it',
    title: 't',
  });
  assert.equal(r.outcome, 'succeeded');
  assert.equal(r.text, 'all good\nSWARM-VERDICT: approve');
  assert.equal(r.costUsd, 0.25);
  assert.equal(r.inputTokens, 100);
  assert.equal(r.outputTokens, 20);
  assert.equal(r.model, 'prov/model-1');
  const s = srv.state.sessions.get(r.sessionID);
  assert.equal(s.agent, 'task-reviewer');
  assert.deepEqual(s.location, { directory: '/tmp/wt' });
  assert.deepEqual(s.permissions, HEADLESS_PERMISSIONS);
  assert.ok(srv.state.requests.every((q) => q.auth === 'Basic abc'));
  await srv.close();
});

test('resuming a session switches its agent and reports only the new turn', async () => {
  let turn = 0;
  const srv = await fakeServer({ reply: () => `turn ${++turn}` });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  const first = await runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'build' });
  const second = await runner.run({
    agent: 'implementer-deep',
    directory: '/tmp/wt',
    prompt: 'fix',
    sessionID: first.sessionID,
  });
  assert.equal(second.sessionID, first.sessionID);
  assert.equal(second.text, 'turn 2');
  assert.equal(second.costUsd, 0.25, 'cost is the delta for this turn');
  assert.equal(srv.state.sessions.get(first.sessionID).agent, 'implementer-deep');
  assert.equal(srv.state.sessions.size, 1);
  await srv.close();
});

test('a failed turn reports its outcome', async () => {
  const srv = await fakeServer({ outcome: 'failed' });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  const r = await runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'x' });
  assert.equal(r.outcome, 'failed');
  await srv.close();
});

test('aborting a turn interrupts the session and rejects', async () => {
  const srv = await fakeServer({ hangWait: true });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  const controller = new AbortController();
  const pending = runner.run({
    agent: 'implementer',
    directory: '/tmp/wt',
    prompt: 'x',
    signal: controller.signal,
  });
  setTimeout(() => controller.abort('deadline'), 50);
  await assert.rejects(pending);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok([...srv.state.sessions.values()][0].interrupted);
  await srv.close();
});

test('a turn longer than one /wait chunk still completes, by re-polling /wait', async () => {
  const srv = await fakeServer({ reply: () => 'slow done', waitDelayMs: 250 });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1, waitTimeoutMs: 40 });
  const r = await runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'x' });
  assert.equal(r.outcome, 'succeeded');
  assert.equal(r.text, 'slow done');
  const waits = srv.state.requests.filter((q) => q.url.includes('/wait'));
  assert.ok(waits.length >= 2, `expected >= 2 /wait requests, saw ${waits.length}`);
  assert.ok(![...srv.state.sessions.values()][0].interrupted, 'no interrupt on the happy path');
  await srv.close();
});

test('a genuine /wait failure interrupts the session instead of orphaning it', async () => {
  const srv = await fakeServer({ failWait: true });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1, waitTimeoutMs: 40 });
  await assert.rejects(
    runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'x' }),
    (e) => e.status === 500,
  );
  assert.ok([...srv.state.sessions.values()][0].interrupted, 'session was interrupted');
  await srv.close();
});

test('a hung interrupt during give-up cleanup still rejects with the original error, bounded', async () => {
  const srv = await fakeServer({ failWait: true, hangInterrupt: true });
  try {
    const runner = createOpenCodeRunner({
      url: srv.url,
      pollMs: 1,
      waitTimeoutMs: 40,
      interruptTimeoutMs: 100,
    });
    const started = Date.now();
    // Race so a regression (unbounded cleanup) fails in ~2s instead of
    // hanging the suite; srv.close() in finally then destroys the hung
    // interrupt socket, letting the pending run settle.
    const result = await Promise.race([
      runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'x' }).then(
        () => 'resolved',
        (e) => e,
      ),
      new Promise((res) => setTimeout(() => res('hung'), 2000)),
    ]);
    assert.notEqual(result, 'hung', 'run() rejected promptly despite the hung interrupt');
    assert.equal(
      result.status,
      500,
      'the original /wait error is rethrown, not the cleanup outcome',
    );
    assert.ok(Date.now() - started < 2000, `cleanup bounded, took ${Date.now() - started}ms`);
  } finally {
    await srv.close();
  }
});

test(
  'aborting while the prompt is in flight rejects promptly and interrupts',
  { timeout: 3000 },
  async () => {
    const srv = await fakeServer({ hangPrompt: true });
    const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1, waitTimeoutMs: 40 });
    const controller = new AbortController();
    const pending = runner.run({
      agent: 'implementer',
      directory: '/tmp/wt',
      prompt: 'x',
      signal: controller.signal,
    });
    setTimeout(() => controller.abort('deadline'), 50);
    await assert.rejects(pending);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok([...srv.state.sessions.values()][0].interrupted);
    await srv.close();
  },
);

test('createRunner passes swarm.opencode.waitTimeoutMs through', async () => {
  const srv = await fakeServer({ reply: () => 'via settings', waitDelayMs: 250 });
  const runner = createRunner({
    opencode: { url: srv.url, headers: {}, waitTimeoutMs: 40 },
  });
  const r = await runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'x' });
  assert.equal(r.text, 'via settings');
  const waits = srv.state.requests.filter((q) => q.url.includes('/wait'));
  assert.ok(waits.length >= 2, `expected >= 2 /wait requests, saw ${waits.length}`);
  await srv.close();
});

test('a non-number waitTimeoutMs (e.g. null from settings) falls back to the default chunk', async (t) => {
  const realSetTimeout = setTimeout;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());
  // In-memory OpenCode: the first /wait hangs until the client aborts that
  // chunk; the turn only completes on a later /wait. A 60s chunk timer is
  // far too long to wait out in real time, so the clock is mocked below.
  const state = { waits: 0, complete: false };
  const json = (data, status = 200) => ({
    ok: status < 300,
    status,
    text: async () => JSON.stringify(data),
  });
  /** @type {typeof fetch} */
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/wait')) {
      state.waits += 1;
      if (state.waits === 1) {
        await new Promise((_, reject) => {
          init.signal?.addEventListener(
            'abort',
            () => reject(init.signal.reason ?? new Error('aborted')),
            { once: true },
          );
        });
      }
      state.complete = true;
      return { ok: true, status: 204, text: async () => '' };
    }
    if (u.includes('/message')) {
      const data = state.complete
        ? [
            { id: 'm3', type: 'idle', outcome: 'succeeded' },
            {
              id: 'm2',
              type: 'assistant',
              model: { providerID: 'prov', id: 'model-1' },
              content: [{ type: 'text', text: 'chunked' }],
            },
            { id: 'm1', type: 'user' },
          ]
        : [{ id: 'm1', type: 'user' }];
      return json({ data });
    }
    if (u.endsWith('/prompt')) return json({ data: { id: 'inbox' } });
    if (u.endsWith('/interrupt')) return json({ data: {} });
    if (u.endsWith('/api/session') && init.method === 'POST')
      return json({ data: { id: 'ses_1' } });
    return json({ data: { id: 'ses_1', cost: 0, tokens: { input: 0, output: 0 } } });
  };
  const runner = createOpenCodeRunner({
    url: 'http://opencode.test',
    fetchImpl,
    pollMs: 1,
    sleep: async () => {},
    // settings JSON can carry null here; it must not disable chunking.
    waitTimeoutMs: /** @type {any} */ (null),
  });
  const pending = runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'x' });
  const outcome = Promise.race([
    pending.then((r) => ({ done: r })),
    new Promise((res) => realSetTimeout(() => res({ hung: true }), 2000)),
  ]);
  const flush = async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
  };
  await flush();
  assert.equal(state.waits, 1, 'first /wait is in flight');
  t.mock.timers.tick(60_000); // fire the default chunk timer, if one was armed
  await flush();
  const { done, hung } = await outcome;
  assert.ok(!hung, 'the default chunk expired and the turn re-polled /wait');
  assert.equal(done.text, 'chunked');
  assert.ok(state.waits >= 2, `expected >= 2 /wait requests, saw ${state.waits}`);
});

test('HTTP errors surface with their status', async () => {
  const srv = await fakeServer();
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  await assert.rejects(
    runner.run({
      agent: 'implementer',
      directory: '/tmp/wt',
      prompt: 'x',
      sessionID: 'ses_missing',
    }),
    (e) => e.status === 404,
  );
  await srv.close();
});

test('listAgents reads the agent ids for a directory', async () => {
  const srv = await fakeServer();
  const runner = createOpenCodeRunner({ url: srv.url });
  assert.deepEqual(await runner.listAgents('/tmp/wt'), ['implementer', 'task-reviewer']);
  assert.match(srv.state.requests.at(-1).url, /location%5Bdirectory%5D=%2Ftmp%2Fwt/);
  await srv.close();
});

test('a missing url is a configuration error', () => {
  assert.throws(() => createOpenCodeRunner({ url: null }), /opencode\.url is not set/);
});
