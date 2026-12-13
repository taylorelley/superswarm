/**
 * A broker's remote side for tests: a real exchange repo, a scheduler with
 * one run of two tasks, and the node HTTPS server on 127.0.0.1. `enroll`
 * makes a node the way `join` would, without the join, and returns its
 * client and the git environment a node uses.
 */
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../../../swarm/store.js';
import { createScheduler } from '../../../swarm/scheduler.js';
import superagent from '../../../packs/superagent/index.js';
import { ensureExchange } from '../../../swarm/exchange.js';
import { git, gitOut } from '../../../swarm/git.js';
import { signToken, ensureSecret } from '../../../swarm/remote/tokens.js';
import { ensureCert } from '../../../swarm/remote/tls.js';
import { startRemoteServer } from '../../../swarm/remote/server.js';
import { createRemoteClient } from '../../../swarm/remote/client.js';
import { makeRepo, tmpDir } from './git-fixture.mjs';

export const task = (n, writeGlobs) => ({
  n,
  title: `T${n}`,
  brief: `### Task ${n}: T${n}\n\n**Files:**\n- Create: \`${writeGlobs[0]}\`\n`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps: [],
});

/** The job settings a test broker sends its nodes. */
export const JOB_SETTINGS = {
  verify: null,
  setup: null,
  setupCache: [],
  setupKeyFiles: [],
  protected: ['.github/**'],
  maxChangedFiles: 100,
  gateRetries: 0,
  planRounds: 3,
  agentsPrefix: '',
  heartbeatMs: 1000,
  pollMs: 100,
};

export const remoteBroker = async (t, { remoteRefusal } = {}) => {
  const repo = await makeRepo();
  const baseSha = await gitOut(repo, ['rev-parse', 'HEAD']);
  const swarmDir = path.join(repo, '.swarm');
  fs.mkdirSync(swarmDir);
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  await git(exchange, ['update-ref', 'refs/heads/swarm/r1', baseSha]);
  const clock = { t: Date.now() };
  const store = openStore(path.join(swarmDir, 'swarm.db'));
  const results = [];
  const scheduler = createScheduler({
    workflow: superagent,
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: { IMPLEMENT: 45 },
    applyResult: ({ result }) => results.push(result),
  });
  scheduler.createRun({
    runId: 'r1',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks: [task(1, ['a.js']), task(2, ['b.js'])] },
    baseSha,
  });
  const tlsFiles = ensureCert(swarmDir, ['127.0.0.1']);
  const secret = ensureSecret(swarmDir);
  const logs = [];
  const remote = await startRemoteServer({
    scheduler,
    store,
    exchange,
    swarmDir,
    cert: tlsFiles.cert,
    key: tlsFiles.key,
    secret,
    host: '127.0.0.1',
    port: 0,
    version: '9.9.9',
    jobSettings: () => JOB_SETTINGS,
    remoteRefusal,
    log: (m) => logs.push(m),
    now: () => clock.t,
  });
  let closed = false;
  const closeRemote = async () => {
    if (!closed) await remote.close();
    closed = true;
  };
  t.after(async () => {
    await closeRemote();
    store.close();
  });
  const url = `https://127.0.0.1:${remote.port}`;
  const certFile = path.join(tmpDir('swarm-cert'), 'cert.pem');
  fs.writeFileSync(certFile, tlsFiles.cert);
  /** A signed join token for this broker. */
  const invite = (uses = 1) => {
    const inv = scheduler.createInvite({ ttlMs: 3_600_000, uses });
    return signToken(secret, {
      v: 1,
      id: inv.id,
      url,
      fp: tlsFiles.fingerprint,
      exp: inv.expiresAt,
    });
  };
  /** A node enrolled directly, its client, and the git environment it uses. */
  const enroll = (name) => {
    const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
    const { nodeId, credential } = scheduler.enrollNode({
      inviteId: inv.id,
      name,
      maxAgentJobs: 2,
      maxVerify: 1,
      versions: {},
    });
    const client = createRemoteClient({
      url,
      cert: tlsFiles.cert,
      fingerprint: tlsFiles.fingerprint,
      nodeId,
      credential,
    });
    const gitEnv = {
      GIT_SSL_CAINFO: certFile,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.${url}/.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Bearer ${nodeId}.${credential}`,
    };
    return { nodeId, credential, client, gitEnv };
  };
  return {
    repo,
    swarmDir,
    exchange,
    store,
    scheduler,
    clock,
    url,
    cert: tlsFiles.cert,
    certFile,
    fingerprint: tlsFiles.fingerprint,
    secret,
    baseSha,
    logs,
    results,
    invite,
    enroll,
    closeRemote,
  };
};
