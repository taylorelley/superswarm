import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runDoctor } from '../../swarm/doctor.js';
import { tmpDir } from './helpers/git-fixture.mjs';

/** Fake OpenCode server whose /api/agent answers [] `emptyFor` times first. */
const fakeAgents = async ({ emptyFor = 0 } = {}) => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    const data = calls <= emptyFor ? [] : [{ id: 'implementer' }];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls: () => calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const doctorWith = (url) =>
  runDoctor({
    repoRoot: null,
    settings: {
      swarm: {
        enabled: true,
        verify: null,
        runner: 'opencode',
        opencode: { url, headers: {} },
        home: tmpDir('swarm-doctor-home'),
      },
      agents: {},
    },
    workflow: { id: 'p', version: '1', agents: ['implementer'] },
  });

test('doctor re-checks the roster when agents show up on a later listing', async (t) => {
  const srv = await fakeAgents({ emptyFor: 1 });
  t.after(() => srv.close());
  const checks = await doctorWith(srv.url);
  const opencode = checks.find((c) => c.name === 'opencode');
  assert.equal(opencode.ok, true, opencode.detail);
  assert.match(opencode.detail, /roster present/);
  assert.ok(srv.calls() >= 2, `expected a retry, saw ${srv.calls()} listings`);
});

test('doctor still reports truly missing agents after its bounded retries', async (t) => {
  const srv = await fakeAgents({ emptyFor: 99 });
  t.after(() => srv.close());
  const checks = await doctorWith(srv.url);
  const opencode = checks.find((c) => c.name === 'opencode');
  assert.equal(opencode.ok, false);
  assert.match(opencode.detail, /missing agents: implementer/);
  assert.equal(srv.calls(), 3, 'exactly the bounded number of listings');
});
