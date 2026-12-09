import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createOpenCodeRunner, HEADLESS_PERMISSIONS } from '../../swarm/node/runner-opencode.js';

/**
 * A fake OpenCode server: one turn per prompt, answered by `reply(text)`.
 * The turn finishes on the first /wait after the prompt.
 */
const fakeServer = async ({
  reply = () => 'done',
  outcome = 'succeeded',
  hangWait = false,
} = {}) => {
  const state = { sessions: new Map(), requests: [], seq: 0 };
  const nextId = (p) => `${p}_${String(++state.seq).padStart(4, '0')}`;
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
      if (s.pending !== null) {
        const text = reply(s.pending, s);
        s.pending = null;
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
      }
      return send(204);
    }
    if (action === 'message') {
      const limit = Number(u.searchParams.get('limit') ?? 50);
      const list = [...s.messages].reverse().slice(0, limit);
      return send(200, { data: list, cursor: {} });
    }
    if (action === 'interrupt') {
      s.interrupted = true;
      return send(200, { data: {} });
    }
    return send(404, { error: 'nope' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, state, close: () => new Promise((resolve) => server.close(resolve)) };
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
  assert.throws(() => createOpenCodeRunner({ url: null }), /swarm\.opencode\.url is not set/);
});
